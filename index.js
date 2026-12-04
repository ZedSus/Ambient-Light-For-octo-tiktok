'use strict';

/* TikTok Octo Ambient Light — Octo Plugin API v1. */
const PLUGIN_ID = 'app.octo.ambient-light';
const PLUGIN_VERSION = '1.0.0';
const STYLE_ID = 'octo-ambient-light-style';
const WINDOW_ID = 'ambient-light-settings';
const ROW_ID = 'ambient-light-settings-row';
const COMMAND_ID = 'ambient-light-open-settings';

const DEFAULTS = Object.freeze({
  enabled: true,
  brightness: 100,
  blur: 42,
  opacity: 78,
  saturation: 135,
  glow_intensity: 70,
  animation_speed: 1,
  color_mode: 'auto',
  fixed_color: '#9B83FF',
  analysis_interval: 500,
  fps: 8,
  size_mode: 'fullscreen',
  video_shadow_opacity: 68,
  video_shadow_blur: 36,
  comments_enabled: true,
  hide_video_arrow_backgrounds_v2: true,
  hide_more_icon_background_v2: true,
});

const NUMERIC_RANGES = Object.freeze({
  brightness: [0, 200],
  blur: [4, 120],
  opacity: [0, 100],
  saturation: [0, 200],
  glow_intensity: [0, 100],
  animation_speed: [0.25, 2.5],
  analysis_interval: [250, 2000],
  fps: [1, 60],
  video_shadow_opacity: [0, 100],
  video_shadow_blur: [0, 120],
});

let active = false;
let currentSettings = { ...DEFAULTS };
let pageCss = '';
let pageCssInstalled = false;
let pageReady = false;
let panelStatus = 'Ожидание видеоплеера';
let offWindowMessage = null;
let offWindowClose = null;
let offPageMessage = null;
let offVideoChange = null;
let offActivate = null;
let offDeactivate = null;
let offPageReady = null;
let offPageNavigate = null;
let offSettingsChange = null;
let offSettingAction = null;

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

function normalizeSettings(values) {
  const source = values && typeof values === 'object' ? values : {};
  const next = { ...DEFAULTS };

  next.enabled = typeof source.enabled === 'boolean' ? source.enabled : DEFAULTS.enabled;
  for (const [key, range] of Object.entries(NUMERIC_RANGES)) {
    next[key] = clamp(source[key] ?? DEFAULTS[key], range[0], range[1]);
  }
  next.color_mode = source.color_mode === 'fixed' ? 'fixed' : 'auto';
  next.size_mode = ['fullscreen', 'cover', 'stretch', 'contain'].includes(source.size_mode) ? source.size_mode : DEFAULTS.size_mode;
  next.comments_enabled = typeof source.comments_enabled === 'boolean' ? source.comments_enabled : DEFAULTS.comments_enabled;
  next.hide_video_arrow_backgrounds_v2 = typeof source.hide_video_arrow_backgrounds_v2 === 'boolean' ? source.hide_video_arrow_backgrounds_v2 : DEFAULTS.hide_video_arrow_backgrounds_v2;
  next.hide_more_icon_background_v2 = typeof source.hide_more_icon_background_v2 === 'boolean' ? source.hide_more_icon_background_v2 : DEFAULTS.hide_more_icon_background_v2;
  next.fixed_color = typeof source.fixed_color === 'string' && /^#[0-9a-f]{6}$/i.test(source.fixed_color)
    ? source.fixed_color
    : DEFAULTS.fixed_color;
  return next;
}

function readSettings() {
  currentSettings = normalizeSettings(octo.settings.get());
}

async function sendPanelState() {
  try {
    const open = await octo.ui.window.isOpen(WINDOW_ID);
    if (!open) return;
    await octo.ui.window.postMessage(WINDOW_ID, {
      type: 'state',
      settings: currentSettings,
      status: panelStatus,
    });
  } catch (error) {
    octo.log('[Ambient Light] Не удалось передать состояние панели:', error);
  }
}

async function setPanelStatus(status) {
  if (panelStatus === status) return;
  panelStatus = status;
  await sendPanelState();
}

async function ensurePageCss() {
  if (pageCssInstalled) return;
  if (!pageCss) pageCss = await octo.assets.read('style.css', 'utf8');
  await octo.page.setCSS(STYLE_ID, pageCss);
  pageCssInstalled = true;
}

const PAGE_APPLY_CODE = String.raw`return (() => {
  const incoming = args && args.settings ? args.settings : {};
  const existing = globalThis.__octoAmbientLightController;
  if (existing && existing.__octoAmbientLightBuild === '1.0.0') {
    existing.update(incoming);
    return { ok: true, updated: true, controllerBuild: '1.0.0' };
  }
  // A page controller survives plugin-file updates while TikTok stays open.
  // Never keep an older closure: stop it cleanly and install this build.
  if (existing && typeof existing.stop === 'function') {
    try { existing.stop(); } catch (_) {}
  }

  const defaults = {
    enabled: true, brightness: 100, blur: 42, opacity: 78, saturation: 135,
    glow_intensity: 70, animation_speed: 1, color_mode: 'auto',
    fixed_color: '#9B83FF', analysis_interval: 500, fps: 8, size_mode: 'fullscreen',
    video_shadow_opacity: 68, video_shadow_blur: 36, comments_enabled: true, hide_video_arrow_backgrounds_v2: true, hide_more_icon_background_v2: true
  };
  const config = Object.assign({}, defaults, incoming);
  let stopped = false;
  let rafId = 0;
  let frameTimerId = 0;
  let lastTickAt = 0;
  let lastScan = 0;
  let lastLayout = 0;
  let lastBackgroundFrame = 0;
  let backgroundFrameSequence = 0;
  let lastCoverFrameDrawn = -1;
  let lastCoverLayoutDrawAt = 0;
  let currentVideo = null;
  let currentIdentity = '';
  let lastVideoCandidateAt = 0;
  let videoCandidateCount = 0;
  let blockedIdentity = '';
  let lastColor = null;
  let lastStatus = '';
  let lastRect = null;
  let lastShadow = '';
  let lastCanvasError = '';
  let lastBackgroundError = '';
  let frameCount = 0;
  const SAMPLE_SIZE = 24;
  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = SAMPLE_SIZE;
  sampleCanvas.height = SAMPLE_SIZE;
  let sampleContext = null;
  try { sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true, alpha: false }); } catch (_) { sampleContext = null; }

  const layer = document.createElement('div');
  layer.id = 'octo-ambient-light-layer';
  layer.setAttribute('aria-hidden', 'true');
  const backgroundFallback = document.createElement('div');
  backgroundFallback.className = 'octo-ambient-light-fallback';
  const backgroundCanvas = document.createElement('canvas');
  backgroundCanvas.className = 'octo-ambient-light-background';
  let backgroundContext = null;
  try { backgroundContext = backgroundCanvas.getContext('2d', { alpha: true, desynchronized: true }); } catch (_) { backgroundContext = null; }
  const tint = document.createElement('div');
  tint.className = 'octo-ambient-light-tint';
  const backgroundShadow = document.createElement('div');
  backgroundShadow.className = 'octo-ambient-light-background-shadow';
  const glow = document.createElement('div');
  glow.className = 'octo-ambient-light-glow';
  layer.appendChild(backgroundFallback);
  layer.appendChild(backgroundCanvas);
  layer.appendChild(tint);
  // This shadow belongs to the full-window Ambient background plane; the
  // player-local shadow below remains on the video underlay for opaque shells.
  layer.appendChild(backgroundShadow);
  layer.appendChild(glow);
  const layerHost = document.body || document.documentElement;
  if (layerHost.firstChild) layerHost.insertBefore(layer, layerHost.firstChild);
  else layerHost.appendChild(layer);

  const uiRoot = document.querySelector('#app') || document.querySelector('#root') || document.querySelector('[data-e2e="app"]');
  const uiRootOriginal = uiRoot ? {
    position: uiRoot.style.getPropertyValue('position'), positionPriority: uiRoot.style.getPropertyPriority('position'),
    zIndex: uiRoot.style.getPropertyValue('z-index'), zIndexPriority: uiRoot.style.getPropertyPriority('z-index')
  } : null;
  if (uiRoot) {
    const rootStyle = getComputedStyle(uiRoot);
    if (rootStyle.position === 'static') uiRoot.style.setProperty('position', 'relative', 'important');
    if (rootStyle.zIndex === 'auto') uiRoot.style.setProperty('z-index', '1', 'important');
  }

  // Cover TikTok's painted backdrop with our own live video canvas.
  // TikTok nodes and their computed/inline backgrounds are never modified.
  const coverEntries = new Map();
  const coverReport = new Map();
  const COVER_HOST_MARKER = 'octo-ambient-light-cover-host';
  let lastCoverScan = 0;
  let commentItemCandidateReport = [];
  let commentsPanelScanDiagnostics = null;
  let commentsPanelScanCount = 0;
  let commentsListScanCount = 0;
  const commentPaintOverrides = new Map();
  const commentBackdropOverrides = new Map();
  let commentsPanelHostStrategy = 'not-selected';
  let commentsAncestorBackdropCount = 0;
  let videoShadowMode = 'normal-offset';
  let activeCommentPaintHosts = new Set();
  let lastCommentsPanelScanAt = 0;
  let lastValidCommentsPanelAt = 0;
  let lastCommentsListScanAt = 0;
  let lastCommentsPanelRoot = null;
  let commentMutationObserver = null;
  let commentObservedRoot = null;
  let commentObservedRoots = new Set();
  let commentShadowRootsDirty = true;
  let commentMutationRaf = 0;
  let commentMutationCount = 0;
  let lastCommentMutationAt = 0;
  let commentMutationRescanCount = 0;
  let lastCommentMutationRescanAt = 0;
  let commentScopedRootsCache = new WeakMap();
  let commentScopedElementsScanned = 0;
  let openSearchRoots = [document];
  let openSearchElements = [];
  let openSearchRootsDiscoveredAt = 0;
  const shadowPseudoStyleNodes = new Map();
  const arrowControlPaintOverrides = new Map();
  const moreControlPaintOverrides = new Map();
  let lastVideoControlScanAt = 0;
  let videoControlScanDiagnostics = { scanned: 0, arrows: [], more: [], method: 'semantic-button-attributes+icon-shape' };
  let edgeSearchDiagnostics = { comments: null };
  const COMMENT_PANEL_GRACE_MS = 4200;
  const COMMENT_MUTATION_MIN_INTERVAL_MS = 180;

  function refreshOpenSearchRoots(force = false) {
    const now = performance.now();
    const staleRoot = openSearchRoots.some((root) => root !== document && (!root.host || !root.host.isConnected));
    if (!force && !staleRoot && openSearchRootsDiscoveredAt && now - openSearchRootsDiscoveredAt < 8000) return;
    const roots = [document];
    const seenRoots = new Set(roots);
    const elements = [];
    let cursor = 0;
    while (cursor < roots.length && elements.length < 14000) {
      const current = roots[cursor++];
      let nodes = [];
      try { nodes = Array.from(current.querySelectorAll('*')); } catch (_) {}
      for (const element of nodes) {
        elements.push(element);
        const shadow = element.shadowRoot;
        if (shadow && shadow.mode === 'open' && !seenRoots.has(shadow)) {
          seenRoots.add(shadow);
          roots.push(shadow);
        }
        if (elements.length >= 14000) break;
      }
    }
    openSearchRoots = roots;
    openSearchElements = elements;
    openSearchRootsDiscoveredAt = now;
  }
  function queryAllOpenRoots(selector, limit = 2600) {
    refreshOpenSearchRoots();
    const found = new Set();
    for (const root of openSearchRoots) {
      try {
        for (const element of root.querySelectorAll(selector)) {
          found.add(element);
          if (found.size >= limit) return Array.from(found);
        }
      } catch (_) {}
    }
    return Array.from(found);
  }
  function queryWithinOpenRoots(scope, selector, limit = 1800) {
    if (!scope || !scope.isConnected || typeof scope.querySelectorAll !== 'function') return [];
    let roots = commentScopedRootsCache.get(scope);
    if (!roots) {
      roots = [scope];
      const seenRoots = new Set(roots);
      let cursor = 0;
      while (cursor < roots.length && commentScopedElementsScanned < 3000) {
        const root = roots[cursor++];
        let all = [];
        try { all = Array.from(root.querySelectorAll('*')); } catch (_) {}
        commentScopedElementsScanned += all.length;
        for (const element of all) {
          const shadow = element.shadowRoot;
          if (shadow && shadow.mode === 'open' && !seenRoots.has(shadow)) {
            seenRoots.add(shadow);
            roots.push(shadow);
          }
          if (commentScopedElementsScanned >= 3000) break;
        }
        const ownShadow = root.shadowRoot;
        if (ownShadow && ownShadow.mode === 'open' && !seenRoots.has(ownShadow)) {
          seenRoots.add(ownShadow);
          roots.push(ownShadow);
        }
      }
      commentScopedRootsCache.set(scope, roots);
    }
    const found = new Set();
    for (const root of roots) {
      let nodes = [];
      try { nodes = Array.from(root.querySelectorAll(selector)); } catch (_) {}
      for (const element of nodes) {
        found.add(element);
        if (found.size >= limit) return Array.from(found);
      }
    }
    return Array.from(found);
  }

  function parentAcrossOpenRoot(element) {
    if (!element) return null;
    if (element.parentElement) return element.parentElement;
    try { const root = element.getRootNode && element.getRootNode(); return root && root.host ? root.host : null; }
    catch (_) { return null; }
  }
  function isWithinAcrossOpenRoots(parent, child) {
    if (!parent || !child) return false;
    let node = child;
    for (let depth = 0; node && depth < 32; depth += 1, node = parentAcrossOpenRoot(node)) if (node === parent) return true;
    return false;
  }

  // Search by the actual painted edge of the viewport, not by TikTok's CSS names.
  // Repeated elementFromPoint hits are accumulated on every ancestor, including
  // open Shadow DOM hosts. The search does not read comment text or menu labels.
  function edgeGeometryMatches(element, side, vw, vh) {
    if (!element || !element.isConnected || element === document.body || element === document.documentElement || element === layer || element.contains(layer)) return null;
    let r;
    try { r = element.getBoundingClientRect(); } catch (_) { return null; }
    if (!(r.width >= 42 && r.height >= vh * 0.55 && r.top <= vh * 0.28 && r.bottom >= vh * 0.72)) return null;
    if (side === 'left') {
      const maxRight = Math.min(480, Math.max(320, vw * 0.34));
      if (r.left > Math.max(28, vw * 0.02) || r.right < 44 || r.right > maxRight || r.width > maxRight) return null;
    } else {
      const minWidth = Math.max(220, vw * 0.18);
      const maxWidth = Math.min(vw * 0.68, Math.max(520, vw * 0.62));
      if (r.right < vw * 0.94 || r.left < vw * 0.38 || r.left > vw * 0.84 || r.width < minWidth || r.width > maxWidth) return null;
    }
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }

  function findEdgePanelCandidate(side) {
    refreshOpenSearchRoots();
    const vw = window.innerWidth, vh = window.innerHeight;
    const yFractions = [0.10, 0.26, 0.42, 0.58, 0.74, 0.90];
    const xOffsets = side === 'left'
      ? [2, 12, 28, 52, 84, 124, 184, 260]
      : [2, 12, 28, 52, 84, 124, 184, 260];
    const stats = new Map();
    const samples = [];
    let sampleIndex = 0;
    for (let row = 0; row < yFractions.length; row += 1) {
      for (let col = 0; col < xOffsets.length; col += 1) {
        const x = side === 'left' ? xOffsets[col] : vw - xOffsets[col];
        const y = Math.round(vh * yFractions[row]);
        const px = Math.max(0, Math.min(vw - 1, Math.round(x)));
        let stack = [];
        try { stack = document.elementsFromPoint(px, y).slice(0, 5); } catch (_) {}
        const sample = { index: sampleIndex, row, col, x: px, y, stackCount: stack.length };
        samples.push(sample);
        for (const hit of stack) {
          let node = hit;
          for (let depth = 0; node && depth < 14; depth += 1, node = parentAcrossOpenRoot(node)) {
            const rect = edgeGeometryMatches(node, side, vw, vh);
            if (!rect) continue;
            let item = stats.get(node);
            if (!item) { item = { element: node, rect, hitSamples: new Set(), rows: new Set(), cols: new Set() }; stats.set(node, item); }
            item.hitSamples.add(sampleIndex);
            item.rows.add(row);
            item.cols.add(col);
          }
        }
        sampleIndex += 1;
      }
    }

    // Geometry fallback also examines open-root elements that elementFromPoint
    // cannot expose through a shadow boundary.
    let geometryCandidates = 0;
    for (const element of openSearchElements) {
      if (stats.has(element)) continue;
      const rect = edgeGeometryMatches(element, side, vw, vh);
      if (!rect) continue;
      geometryCandidates += 1;
      stats.set(element, { element, rect, hitSamples: new Set(), rows: new Set(), cols: new Set() });
    }

    const candidates = [];
    for (const item of stats.values()) {
      const element = item.element;
      let style;
      try { style = getComputedStyle(element); } catch (_) { continue; }
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) continue;
      const name = ((element.id || '') + ' ' + classString(element) + ' ' + (element.getAttribute('role') || '') + ' ' + (element.getAttribute('data-e2e') || '')).toLowerCase();
      const semantic = side === 'left'
        ? (/(nav|side|menu|sidebar|navigation)/.test(name) || element.tagName.toLowerCase() === 'nav' || element.getAttribute('role') === 'navigation')
        : (/(comment|aside|detail|chat|drawer|panel)/.test(name) || element.tagName.toLowerCase() === 'aside' || element.getAttribute('role') === 'complementary');
      const painted = hasBackdropPaint(element);
      const scrollable = /(auto|scroll)/.test(style.overflowY) || element.scrollHeight > element.clientHeight + 4;
      const hitCount = item.hitSamples.size, rowCount = item.rows.size, colCount = item.cols.size;
      const rowSpread = rowCount ? Math.max(...item.rows) - Math.min(...item.rows) : 0;
      const score = hitCount * 2 + rowCount * 5 + colCount * 2 + (painted ? 3 : 0) + (semantic ? 3 : 0) + (scrollable ? 1 : 0);
      const accepted = rowCount >= 3 && hitCount >= 4 && rowSpread >= 2 &&
        (side === 'left' ? (score >= 20 || (semantic && score >= 17)) : (score >= 19 || (semantic && score >= 16)));
      candidates.push({ element, rect: item.rect, hitCount, rowCount, colCount, rowSpread, score, semantic, painted, scrollable, accepted });
    }
    candidates.sort((a, b) => (Number(b.accepted) - Number(a.accepted)) || (b.score - a.score) || ((b.rect.width * b.rect.height) - (a.rect.width * a.rect.height)));
    const selected = candidates.find((candidate) => candidate.accepted) || null;
    const compact = candidates.slice(0, 8).map((candidate) => ({
      tag: candidate.element.tagName.toLowerCase(), className: classString(candidate.element).slice(0, 110),
      rect: { x: Math.round(candidate.rect.left), y: Math.round(candidate.rect.top), width: Math.round(candidate.rect.width), height: Math.round(candidate.rect.height) },
      hits: candidate.hitCount, rows: candidate.rowCount, columns: candidate.colCount,
      score: candidate.score, semantic: candidate.semantic, painted: candidate.painted,
      scrollable: candidate.scrollable, accepted: candidate.accepted
    }));
    const result = {
      method: 'viewport-edge-hit-test+ancestor-geometry+open-shadow-fallback', side,
      sampledPoints: samples.length, geometryOnlyCandidates: geometryCandidates,
      candidateCount: candidates.length, selected: selected ? {
        tag: selected.element.tagName.toLowerCase(), className: classString(selected.element).slice(0, 140),
        rect: { x: Math.round(selected.rect.left), y: Math.round(selected.rect.top), width: Math.round(selected.rect.width), height: Math.round(selected.rect.height) },
        hits: selected.hitCount, rows: selected.rowCount, columns: selected.colCount, score: selected.score
      } : null,
      candidates: compact,
      samples: samples.filter((sample) => sample.col === 0 || sample.col === 3 || sample.col === 6).map((sample) => ({ x: sample.x, y: sample.y, stackCount: sample.stackCount }))
    };
    edgeSearchDiagnostics.comments = result;
    return selected ? { ...selected, diagnostics: result } : { element: null, diagnostics: result };
  }

  function ensureShadowPseudoClearStyle(element) {
    if (!element || !element.getRootNode) return;
    let root = null;
    try { root = element.getRootNode(); } catch (_) { return; }
    if (!root || shadowPseudoStyleNodes.has(root)) return;
    let styleHost = null;
    if (root === document) styleHost = document.head || document.documentElement;
    else if (root.host && root.mode === 'open') styleHost = root;
    else return;
    if (!styleHost) return;
    const style = document.createElement('style');
    style.setAttribute('data-octo-ambient-owned', 'comment-pseudo-style');
    style.textContent = '[data-octo-ambient-comment-stable="1"]{transition:none!important;animation:none!important;}[data-octo-ambient-comment-clear="1"]{background:transparent!important;background-color:transparent!important;background-image:none!important;box-shadow:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;transition-property:transform,opacity,left,right,top,bottom,width,height,max-width,max-height!important;}[data-octo-ambient-comment-clear="1"]::before,[data-octo-ambient-comment-clear="1"]::after{background:transparent!important;background-color:transparent!important;background-image:none!important;border-color:transparent!important;outline:none!important;box-shadow:none!important;filter:none!important;}[data-octo-ambient-comment-backdrop="1"]{background:transparent!important;background-color:transparent!important;background-image:none!important;transition-property:transform,opacity,left,right,top,bottom,width,height,max-width,max-height!important;}[data-octo-ambient-comment-backdrop="1"]::before,[data-octo-ambient-comment-backdrop="1"]::after{background:transparent!important;background-color:transparent!important;background-image:none!important;}[data-octo-ambient-arrow-clear="1"],[data-octo-ambient-more-clear="1"],[data-octo-ambient-arrow-clear="1"] *,[data-octo-ambient-more-clear="1"] *{background:transparent!important;background-color:transparent!important;background-image:none!important;border-color:transparent!important;outline:none!important;box-shadow:none!important;}[data-octo-ambient-arrow-clear="1"]::before,[data-octo-ambient-arrow-clear="1"]::after,[data-octo-ambient-more-clear="1"]::before,[data-octo-ambient-more-clear="1"]::after,[data-octo-ambient-arrow-clear="1"] *::before,[data-octo-ambient-arrow-clear="1"] *::after,[data-octo-ambient-more-clear="1"] *::before,[data-octo-ambient-more-clear="1"] *::after{background:transparent!important;background-color:transparent!important;background-image:none!important;border-color:transparent!important;outline:none!important;box-shadow:none!important;}';
    try { styleHost.appendChild(style); shadowPseudoStyleNodes.set(root, style); } catch (_) {}
  }
  function restoreShadowPseudoStyles() {
    shadowPseudoStyleNodes.forEach((style) => { try { if (style && style.parentNode) style.parentNode.removeChild(style); } catch (_) {} });
    shadowPseudoStyleNodes.clear();
  }

  function setControlSurfaceTransparent(element, overrides, marker) {
    if (!element || !element.isConnected || !element.style) return;
    if (!overrides.has(element)) {
      overrides.set(element, {
        __hadMarker: element.hasAttribute(marker),
        __markerValue: element.getAttribute(marker),
        background: { value: element.style.getPropertyValue('background'), priority: element.style.getPropertyPriority('background') },
        'background-color': { value: element.style.getPropertyValue('background-color'), priority: element.style.getPropertyPriority('background-color') },
        'background-image': { value: element.style.getPropertyValue('background-image'), priority: element.style.getPropertyPriority('background-image') },
        'box-shadow': { value: element.style.getPropertyValue('box-shadow'), priority: element.style.getPropertyPriority('box-shadow') },
        'border-color': { value: element.style.getPropertyValue('border-color'), priority: element.style.getPropertyPriority('border-color') },
        outline: { value: element.style.getPropertyValue('outline'), priority: element.style.getPropertyPriority('outline') },
        'transition-property': { value: element.style.getPropertyValue('transition-property'), priority: element.style.getPropertyPriority('transition-property') },
        transition: { value: element.style.getPropertyValue('transition'), priority: element.style.getPropertyPriority('transition') },
        animation: { value: element.style.getPropertyValue('animation'), priority: element.style.getPropertyPriority('animation') }
      });
    }
    const apply = (property, value) => {
      if (element.style.getPropertyValue(property).trim() !== value || element.style.getPropertyPriority(property) !== 'important') {
        element.style.setProperty(property, value, 'important');
      }
    };
    apply('background', 'transparent');
    apply('background-color', 'transparent');
    apply('background-image', 'none');
    apply('box-shadow', 'none');
    apply('border-color', 'transparent');
    apply('outline', 'none');
    const transitionParts = String(getComputedStyle(element).transitionProperty || 'all').split(',').map((part) => part.trim()).filter(Boolean);
    const paintTransitions = new Set(['background', 'background-color', 'background-image', 'box-shadow', 'border', 'border-color', 'outline', 'filter', 'backdrop-filter']);
    const safeTransitions = transitionParts.includes('all')
      ? ['transform', 'opacity', 'left', 'right', 'top', 'bottom', 'width', 'height', 'max-width', 'max-height']
      : transitionParts.filter((property) => !paintTransitions.has(property));
    apply('transition-property', safeTransitions.length ? safeTransitions.join(', ') : 'none');
    element.setAttribute(marker, '1');
    ensureShadowPseudoClearStyle(element);
  }
  function restoreControlSurface(element, overrides, marker) {
    const saved = overrides.get(element);
    if (!saved) return;
    // Restore immediately instead of animating the transparent override back to
    // TikTok's original square. A long CSS transition otherwise leaves the
    // control looking transparent for seconds after disabling the setting.
    element.style.setProperty('transition', 'none', 'important');
    element.style.setProperty('transition-property', 'none', 'important');
    try {
      for (const animation of element.getAnimations()) {
        const property = animation && animation.transitionProperty;
        if (['background', 'background-color', 'background-image', 'box-shadow', 'border-color', 'outline'].includes(property)) animation.cancel();
      }
    } catch (_) {}
    void element.offsetWidth;
    for (const property of ['background', 'background-color', 'background-image', 'box-shadow', 'border-color', 'outline', 'animation']) {
      const entry = saved[property] || { value: '', priority: '' };
      if (entry.value) element.style.setProperty(property, entry.value, entry.priority);
      else element.style.removeProperty(property);
    }
    const savedTransition = saved.transition || { value: '', priority: '' };
    const savedTransitionProperty = saved['transition-property'] || { value: '', priority: '' };
    // Restore transition settings on the next frame, after the original paint
    // values have already been restored with transitions disabled.
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (!element || !element.isConnected || !element.style) return;
      if (savedTransition.value) element.style.setProperty('transition', savedTransition.value, savedTransition.priority);
      else element.style.removeProperty('transition');
      if (savedTransitionProperty.value) element.style.setProperty('transition-property', savedTransitionProperty.value, savedTransitionProperty.priority);
      else element.style.removeProperty('transition-property');
    }));
    if (!saved.__hadMarker) element.removeAttribute(marker);
    else if (saved.__markerValue !== null) element.setAttribute(marker, saved.__markerValue);
    overrides.delete(element);
  }
  function restoreUnusedControlOverrides(overrides, keep, marker) {
    overrides.forEach((_saved, element) => {
      if (!keep || !keep.has(element) || !element.isConnected) restoreControlSurface(element, overrides, marker);
    });
  }
  function videoControlSignature(element) {
    const attrs = ['aria-label', 'title', 'data-e2e', 'data-testid', 'name', 'id'];
    const parts = [];
    for (const attr of attrs) {
      const value = element.getAttribute && element.getAttribute(attr);
      if (value) parts.push(value);
    }
    parts.push(classString(element));
    try {
      for (const icon of Array.from(element.querySelectorAll('svg,[data-icon],[class*="Icon"],img')).slice(0, 3)) {
        for (const attr of ['aria-label', 'data-e2e', 'data-testid', 'name', 'class']) {
          const value = icon.getAttribute && icon.getAttribute(attr);
          if (value) parts.push(value);
        }
      }
    } catch (_) {}
    return parts.join(' ').toLowerCase();
  }
  function controlSurfaceLooksPainted(element) {
    if (!element || !element.isConnected) return false;
    const style = getComputedStyle(element);
    const color = parseComputedRgb(style.backgroundColor);
    const pseudoPaint = ['::before', '::after'].some((pseudo) => {
      const ps = getComputedStyle(element, pseudo);
      const pc = parseComputedRgb(ps.backgroundColor);
      return ps.display !== 'none' && ps.visibility !== 'hidden' && ps.content !== 'none' && ps.content !== 'normal' &&
        Boolean((pc && pc.a >= 0.035) || ps.backgroundImage !== 'none' || ps.boxShadow !== 'none');
    });
    return Boolean((color && color.a >= 0.035) || style.backgroundImage !== 'none' ||
      style.boxShadow !== 'none' || style.borderTopStyle !== 'none' || style.borderRightStyle !== 'none' ||
      style.borderBottomStyle !== 'none' || style.borderLeftStyle !== 'none' || pseudoPaint);
  }
  function markControlAndSmallPaintAncestors(button, keep, overrides, marker) {
    const targets = new Set([button]);
    const buttonRect = elementRect(button);
    // Nested wrappers can own the visible square even when the button itself is transparent.
    try {
      for (const child of Array.from(button.querySelectorAll('*')).slice(0, 40)) {
        const r = elementRect(child);
        if (r.width < 5 || r.height < 5 || r.width > buttonRect.width + 2 || r.height > buttonRect.height + 2) continue;
        if (controlSurfaceLooksPainted(child)) targets.add(child);
      }
    } catch (_) {}
    // Include compact surrounding surfaces, but stop before a toolbar or large layout wrapper.
    let parent = button.parentElement;
    for (let depth = 0; parent && depth < 4; depth += 1, parent = parent.parentElement) {
      const r = elementRect(parent);
      if (r.width < 12 || r.height < 12 || r.width > 144 || r.height > 144 || r.width * r.height > 20736) break;
      if (controlSurfaceLooksPainted(parent)) targets.add(parent);
    }
    targets.forEach((element) => {
      setControlSurfaceTransparent(element, overrides, marker);
      keep.add(element);
    });
    return targets.size;
  }
  function controlSurfaceAudit(button, marker) {
    const nodes = [button];
    let parent = button && button.parentElement;
    for (let depth = 0; parent && depth < 3; depth += 1, parent = parent.parentElement) {
      const r = elementRect(parent);
      if (r.width > 160 || r.height > 160) break;
      nodes.push(parent);
    }
    try {
      for (const child of Array.from(button.querySelectorAll('*')).slice(0, 6)) nodes.push(child);
    } catch (_) {}
    return nodes.slice(0, 8).map((element) => {
      const style = getComputedStyle(element);
      const before = getComputedStyle(element, '::before');
      const after = getComputedStyle(element, '::after');
      const r = elementRect(element);
      return { tag: element.tagName.toLowerCase(), className: classString(element).slice(0, 110),
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
        background: style.backgroundColor, backgroundImage: style.backgroundImage !== 'none',
        boxShadow: style.boxShadow !== 'none', border: style.border, transitionProperty: style.transitionProperty, marker: element.getAttribute(marker),
        before: { background: before.backgroundColor, backgroundImage: before.backgroundImage !== 'none', boxShadow: before.boxShadow !== 'none', content: before.content },
        after: { background: after.backgroundColor, backgroundImage: after.backgroundImage !== 'none', boxShadow: after.boxShadow !== 'none', content: after.content } };
    });
  }
  function scanAndStyleVideoControls() {
    lastVideoControlScanAt = performance.now();
    const hideArrows = Boolean(config.hide_video_arrow_backgrounds_v2);
    const hideMore = Boolean(config.hide_more_icon_background_v2);
    const keepArrows = new Set();
    const keepMore = new Set();
    const arrowReport = [];
    const moreReport = [];
    let scanned = 0;
    const videoRect = currentVideo && currentVideo.isConnected ? videoSourceRect(currentVideo) : null;
    const videoHostRect = currentVideo && currentVideo.isConnected ? ((videoPlayerHost(currentVideo) || {}).rect || null) : null;
    if (hideArrows || hideMore) {
      const controls = queryAllOpenRoots('button,[role="button"],[tabindex],[class*="Arrow"],[class*="arrow"],[aria-label],[style*="cursor: pointer"],[style*="cursor:pointer"]', 4200);
      const arrowPattern = /(\bnext\b|\bprev(?:ious)?\b|\bup\b|\bdown\b|arrow|chevron|video.?switch|switch.?video|next.?video|prev.?video|перелист|следующ|предыдущ|вверх|вниз)/i;
      const morePattern = /(\bmore\b|styledmore|more.?button|more.?icon|more.?option|ellipsis|overflow|options?|additional|three.?dots|dots.?more|троеточ|ещ[её]|дополнител|другие.?действия)/i;
      const geometryArrow = (element, r) => {
        const regions = [videoRect, videoHostRect].filter((region) => region && region.width >= 120 && region.height >= 120);
        if (!regions.length) return false;
        const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
        const interactive = element.tagName.toLowerCase() === 'button' || element.getAttribute('role') === 'button' ||
          Number(element.tabIndex) >= 0 || getComputedStyle(element).cursor === 'pointer';
        let hasIcon = false;
        try { hasIcon = Boolean(element.querySelector('svg,img,[data-icon],[class*="Icon"],[class*="icon"]')); } catch (_) {}
        if (!interactive || !hasIcon) return false;
        // Feed navigation is rendered as a compact square 48px button. The
        // 35x42 action-rail icons (like/comment/favorite/share) are not arrows.
        if (r.width < 38 || r.height < 38 || r.width > 68 || r.height > 68 || Math.abs(r.width - r.height) > 14) return false;
        return regions.some((region) => {
          const centerX = (region.left + region.right) / 2, centerY = (region.top + region.bottom) / 2;
          const nearVerticalCenter = Math.abs(cy - centerY) <= region.height * 0.38;
          const onSide = Math.abs(cx - centerX) >= region.width * 0.27;
          const nearRegion = cx >= region.left - 100 && cx <= region.right + 100 &&
            cy >= region.top + region.height * 0.12 && cy <= region.bottom - region.height * 0.12;
          const edgeBand = Math.max(150, region.width * 0.30);
          const nearSideEdge = Math.min(Math.abs(cx - region.left), Math.abs(cx - region.right)) <= edgeBand;
          return nearVerticalCenter && onSide && nearRegion && nearSideEdge;
        });
      };
      for (const element of controls) {
        if (!element || !element.isConnected || element === layer || element.closest && element.closest('#octo-ambient-light-layer')) continue;
        scanned += 1;
        const tag = element.tagName ? element.tagName.toLowerCase() : '';
        const role = element.getAttribute('role');
        const interactive = tag === 'button' || role === 'button' || Number(element.tabIndex) >= 0 || getComputedStyle(element).cursor === 'pointer';
        if (!interactive) continue;
        const r = elementRect(element);
        if (r.width < 20 || r.height < 20 || r.width > 100 || r.height > 100) continue;
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) continue;
        let hasIcon = false;
        try { hasIcon = Boolean(element.querySelector('svg,img,[data-icon],[class*="Icon"],[class*="icon"]')); } catch (_) {}
        if (!hasIcon) continue;
        const signature = videoControlSignature(element);
        const semanticArrow = arrowPattern.test(signature);
        const geometricArrow = !semanticArrow && geometryArrow(element, r);
        if (hideArrows && (semanticArrow || geometricArrow)) {
          const paintTargets = markControlAndSmallPaintAncestors(element, keepArrows, arrowControlPaintOverrides, 'data-octo-ambient-arrow-clear');
          if (arrowReport.length < 24) arrowReport.push({ tag, className: classString(element).slice(0, 140), signature: signature.slice(0, 180), detection: semanticArrow ? 'semantic' : 'video-edge-geometry', paintTargets, paintAudit: controlSurfaceAudit(element, 'data-octo-ambient-arrow-clear'), rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } });
        }
        if (hideMore && morePattern.test(signature)) {
          const paintTargets = markControlAndSmallPaintAncestors(element, keepMore, moreControlPaintOverrides, 'data-octo-ambient-more-clear');
          if (moreReport.length < 24) moreReport.push({ tag, className: classString(element).slice(0, 140), signature: signature.slice(0, 180), detection: 'semantic', paintTargets, paintAudit: controlSurfaceAudit(element, 'data-octo-ambient-more-clear'), rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } });
        }
      }
    }
    // Keep previously identified connected control layers through temporary rerenders.
    if (hideArrows) arrowControlPaintOverrides.forEach((_saved, element) => { if (element && element.isConnected) keepArrows.add(element); });
    if (hideMore) moreControlPaintOverrides.forEach((_saved, element) => { if (element && element.isConnected) keepMore.add(element); });
    restoreUnusedControlOverrides(arrowControlPaintOverrides, hideArrows ? keepArrows : new Set(), 'data-octo-ambient-arrow-clear');
    restoreUnusedControlOverrides(moreControlPaintOverrides, hideMore ? keepMore : new Set(), 'data-octo-ambient-more-clear');
    videoControlScanDiagnostics = {
      scanned, arrowsEnabled: hideArrows, moreEnabled: hideMore,
      arrowTargetCount: keepArrows.size, moreTargetCount: keepMore.size,
      arrows: arrowReport, more: moreReport,
      activeVideoRect: videoRect ? { x: Math.round(videoRect.left), y: Math.round(videoRect.top), width: Math.round(videoRect.width), height: Math.round(videoRect.height) } : null,
      videoHostRect: videoHostRect ? { x: Math.round(videoHostRect.left), y: Math.round(videoHostRect.top), width: Math.round(videoHostRect.width), height: Math.round(videoHostRect.height) } : null,
      method: 'semantic-button-attributes+video-and-player-host-edge-geometry+nested-paint-surfaces'
    };
  }

  function elementRect(element) {
    const r = element.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  }
  function visibleClipRect(element) {
    if (!element || !element.isConnected) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const own = elementRect(element);
    let left = Math.max(0, own.left), top = Math.max(0, own.top);
    let right = Math.min(window.innerWidth, own.right), bottom = Math.min(window.innerHeight, own.bottom);
    for (let parent = parentAcrossOpenRoot(element); parent && right > left && bottom > top; parent = parentAcrossOpenRoot(parent)) {
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.001) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
      const clipsX = /(hidden|clip|auto|scroll)/.test(style.overflowX);
      const clipsY = /(hidden|clip|auto|scroll)/.test(style.overflowY);
      if (!clipsX && !clipsY) continue;
      const pr = elementRect(parent);
      if (clipsX) { left = Math.max(left, pr.left); right = Math.min(right, pr.right); }
      if (clipsY) { top = Math.max(top, pr.top); bottom = Math.min(bottom, pr.bottom); }
    }
    if (right <= left || bottom <= top) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  }
  function rectsOverlap(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }
  function hasVisiblePaint(value) {
    if (!value || value === 'none' || value === 'transparent') return false;
    const text = String(value).trim();
    const rgba = text.match(/^rgba\((.*)\)$/i);
    if (rgba) {
      const parts = rgba[1].split(',').map((part) => part.trim());
      const alpha = Number(parts[3]);
      if (parts.length >= 4 && Number.isFinite(alpha) && alpha <= 0.01) return false;
    }
    return true;
  }
  function hasBackdropPaint(element) {
    const style = getComputedStyle(element);
    const own = hasVisiblePaint(style.backgroundColor) || style.backgroundImage !== 'none' || style.boxShadow !== 'none';
    if (own) return true;
    for (const pseudoName of ['::before', '::after']) {
      const pseudo = getComputedStyle(element, pseudoName);
      if (pseudo.content !== 'none' && pseudo.content !== 'normal' && pseudo.display !== 'none' && pseudo.visibility !== 'hidden' &&
          (hasVisiblePaint(pseudo.backgroundColor) || pseudo.backgroundImage !== 'none' || pseudo.boxShadow !== 'none')) return true;
    }
    return false;
  }
  function parseComputedRgb(value) {
    const match = String(value || '').match(/^rgba?\(([^)]+)\)$/i);
    if (!match) return null;
    const parts = match[1].trim().split(/[\s,\/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.slice(0, 3).some((number) => !Number.isFinite(number))) return null;
    const alpha = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1;
    return { r: parts[0], g: parts[1], b: parts[2], a: alpha };
  }
  function classString(element) {
    return typeof element.className === 'string' ? element.className : '';
  }
  function hasInteractiveDescendant(element) {
    return Boolean(element.querySelector('button,a,input,select,textarea,[role="button"],[contenteditable="true"],video'));
  }
  function syncCoverContentStack(entry) {
    // Deliberately do not rewrite TikTok child styles. The cover surface is a negative-z
    // child of an isolated host, so the host background paints first and all UI children
    // (video renderer, comments, avatars, icons and buttons) remain naturally above it.
    if (entry) entry.childStyles = entry.childStyles || new Map();
  }
  function restoreCoverContentStack(entry) {
    // Kept for lifecycle symmetry. Current builds do not mutate descendant styles.
    if (entry && entry.childStyles) entry.childStyles.clear();
  }
  function createCoverEntry(host, kind, depth) {
    if (!host || !host.isConnected || host === layer || host === document.body || host === document.documentElement || host === uiRoot) return null;
    const existing = coverEntries.get(host);
    if (existing) return existing;

    const original = {
      position: host.style.getPropertyValue('position'),
      positionPriority: host.style.getPropertyPriority('position'),
      isolation: host.style.getPropertyValue('isolation'),
      isolationPriority: host.style.getPropertyPriority('isolation'),
      boxShadow: host.style.getPropertyValue('box-shadow'),
      boxShadowPriority: host.style.getPropertyPriority('box-shadow'),
      hadMarker: host.classList.contains(COVER_HOST_MARKER)
    };
    const computed = getComputedStyle(host);
    if (computed.position === 'static') host.style.setProperty('position', 'relative', 'important');
    if (computed.isolation === 'auto') host.style.setProperty('isolation', 'isolate', 'important');
    // TikTok adds a 1px tinted ring to this wrapper. Its own box-shadow sits outside
    // the canvas cover and survives it. Replace it with the plugin's adjustable shadow.
    if (kind === 'player-container' && computed.boxShadow !== 'none') host.style.setProperty('box-shadow', 'none', 'important');
    host.classList.add(COVER_HOST_MARKER);

    const surface = document.createElement('div');
    surface.className = 'octo-ambient-light-cover-surface';
    surface.dataset.coverKind = kind;
    surface.setAttribute('aria-hidden', 'true');
    const fallback = document.createElement('div');
    fallback.className = 'octo-ambient-light-cover-fallback';
    const canvas = document.createElement('canvas');
    canvas.className = 'octo-ambient-light-cover-canvas';
    const videoShadow = kind === 'player-container' ? document.createElement('div') : null;
    if (videoShadow) videoShadow.className = 'octo-ambient-light-video-shadow';
    let context = null;
    try { context = canvas.getContext('2d', { alpha: true, desynchronized: true }); } catch (_) { context = null; }
    surface.style.opacity = '0';
    fallback.style.opacity = '0';
    canvas.style.opacity = '0';
    surface.appendChild(fallback);
    surface.appendChild(canvas);
    if (videoShadow) surface.appendChild(videoShadow);
    // Placing it first allows normal player content (video, controls, captions) to paint above it.
    host.insertBefore(surface, host.firstChild);

    const entry = { host, surface, fallback, canvas, videoShadow, context, kind, depth, original, childStyles: new Map(), lastWidth: 0, lastHeight: 0, lastDrawAt: 0, lastSourceFrame: -1, lastRectKey: '', lastClipRect: null, frames: 0, attempts: 0, hasDrawn: false, error: '' };
    coverEntries.set(host, entry);
    syncCoverContentStack(entry);
    const r = elementRect(host);
    const key = host.tagName.toLowerCase() + '#' + (host.id || '') + '.' + classString(host).slice(0, 100);
    coverReport.set(key, {
      tag: host.tagName.toLowerCase(), id: String(host.id || '').slice(0, 80),
      className: classString(host).slice(0, 160), kind: kind, depth: depth,
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
      method: 'opaque-video-canvas-cover'
    });
    return entry;
  }
  function restoreCoverEntry(entry) {
    if (!entry) return;
    if (entry.surface && entry.surface.parentNode) entry.surface.parentNode.removeChild(entry.surface);
    restoreCoverContentStack(entry);
    const host = entry.host;
    if (!host || !host.style) return;
    coverReport.forEach((item, key) => {
      if (item && item.kind === entry.kind && item.tag === host.tagName.toLowerCase() &&
          item.id === String(host.id || '') && item.className === classString(host).slice(0, 160)) coverReport.delete(key);
    });
    const saved = entry.original;
    if (saved.position) host.style.setProperty('position', saved.position, saved.positionPriority);
    else host.style.removeProperty('position');
    if (saved.isolation) host.style.setProperty('isolation', saved.isolation, saved.isolationPriority);
    else host.style.removeProperty('isolation');
    if (saved.boxShadow) host.style.setProperty('box-shadow', saved.boxShadow, saved.boxShadowPriority);
    else host.style.removeProperty('box-shadow');
    if (!saved.hadMarker) host.classList.remove(COVER_HOST_MARKER);
  }
  function restoreCoverHosts() {
    restoreUnusedCommentPaintOverrides(new Set());
    restoreUnusedControlOverrides(arrowControlPaintOverrides, new Set(), 'data-octo-ambient-arrow-clear');
    restoreUnusedControlOverrides(moreControlPaintOverrides, new Set(), 'data-octo-ambient-more-clear');
    coverEntries.forEach((entry) => restoreCoverEntry(entry));
    coverEntries.clear();
    coverReport.clear();
  }
  function ensureCoverSurfaceAttached(entry) {
    if (!entry || !entry.host || !entry.host.isConnected || !entry.surface) return false;
    // React may reconcile the class/style/children of the host while keeping the host node.
    if (!entry.host.classList.contains(COVER_HOST_MARKER)) entry.host.classList.add(COVER_HOST_MARKER);
    const hostStyle = getComputedStyle(entry.host);
    if (hostStyle.position === 'static') entry.host.style.setProperty('position', 'relative', 'important');
    if (hostStyle.isolation === 'auto') entry.host.style.setProperty('isolation', 'isolate', 'important');
    if (entry.kind === 'player-container' && hostStyle.boxShadow !== 'none') entry.host.style.setProperty('box-shadow', 'none', 'important');
    if (entry.surface.parentNode !== entry.host) {
      entry.host.insertBefore(entry.surface, entry.host.firstChild);
      entry.surface.style.opacity = entry.hasDrawn ? '1' : '0';
    }
    syncCoverContentStack(entry);
    return entry.surface.isConnected;
  }
  function pruneDisconnectedCovers() {
    coverEntries.forEach((entry, host) => {
      if (host && host.isConnected) return;
      restoreCoverEntry(entry);
      coverEntries.delete(host);
      coverReport.forEach((item, key) => {
        if (item && item.id === String(host && host.id || '') && item.className === classString(host).slice(0, 160)) coverReport.delete(key);
      });
    });
  }
  function scanAndCoverTikTokUnderlay(video) {
    pruneDisconnectedCovers();
    const desired = new Set();
    if (video && video.isConnected) {
      const vr = videoSourceRect(video);
      if (vr && vr.width >= 80 && vr.height >= 80) {
        const ancestors = [];
        let parent = video.parentElement;
        for (let depth = 0; parent && depth < 10; depth += 1, parent = parent.parentElement) {
          if (parent === uiRoot || parent === document.body || parent === document.documentElement) break;
          ancestors.push({ element: parent, depth });
        }
        let selected = null;
        for (const item of ancestors) {
          const element = item.element;
          const r = elementRect(element);
          const name = ((element.id || '') + ' ' + classString(element) + ' ' + (element.getAttribute('data-e2e') || '')).toLowerCase();
          const namedPlayerShell = /(browse-video|divrecommendliveplayercontainer|divrecommendliveplayer|divbasicplayerwrapper|divvideoplayercontainer|xgplayer-container|tiktok-web-player)/i.test(name);
          const containsVideo = r.left <= vr.left + 3 && r.top <= vr.top + 3 && r.right >= vr.right - 3 && r.bottom >= vr.bottom - 3;
          const shellIsUsable = r.width >= vr.width * 0.92 && r.height >= vr.height * 0.92;
          if (containsVideo && shellIsUsable && hasBackdropPaint(element) && namedPlayerShell) {
            selected = item;
            break;
          }
        }
        if (!selected) {
          selected = ancestors.find((item) => {
            const r = elementRect(item.element);
            return r.width >= vr.width * 0.98 && r.height >= vr.height * 0.98 && hasBackdropPaint(item.element);
          }) || null;
        }
        if (selected) {
          desired.add(selected.element);
          createCoverEntry(selected.element, 'player-container', selected.depth);
        }
      }
    }
    // TikTok keeps previous feed cards mounted in the SPA. Only the current source
    // player's nearest painted shell may own a player cover; stale wrappers create
    // visible outlines and waste one full canvas per old card.
    coverEntries.forEach((entry, host) => {
      if ((entry.kind === 'player-container' || entry.kind === 'backdrop-sibling') && !desired.has(host)) {
        restoreCoverEntry(entry);
        coverEntries.delete(host);
        coverReport.forEach((item, key) => {
          if (item && item.kind === entry.kind && item.className === classString(host).slice(0, 160)) coverReport.delete(key);
        });
      }
    });
  }

  function removeCoverKind(kind) {
    coverEntries.forEach((entry, host) => {
      if (entry.kind !== kind) return;
      restoreCoverEntry(entry);
      coverEntries.delete(host);
      const keyPrefix = host.tagName.toLowerCase() + '#' + (host.id || '') + '.';
      coverReport.forEach((item, key) => {
        if (key.startsWith(keyPrefix) && item && item.kind === kind) coverReport.delete(key);
      });
    });
  }
  function findCommentsPanelFromInput() {
    const inputNodes = queryAllOpenRoots('[data-e2e="comment-input"], [class*="DivCommentInputWrapper"], [class*="comment-panel-input"]');
    const minLeft = window.innerWidth * 0.50;
    for (const input of inputNodes) {
      if (!input || !input.isConnected || input.contains(layer)) continue;
      let best = null;
      let parent = parentAcrossOpenRoot(input);
      for (let depth = 0; parent && depth < 16; depth += 1, parent = parentAcrossOpenRoot(parent)) {
        if (parent === document.body || parent === document.documentElement) break;
        const r = elementRect(parent);
        const st = getComputedStyle(parent);
        const qualifies = st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.01 &&
          r.left >= minLeft && r.width >= Math.max(260, window.innerWidth * 0.20) &&
          r.height >= Math.max(260, window.innerHeight * 0.42) && r.right >= window.innerWidth * 0.92 &&
          r.top <= window.innerHeight * 0.34 && r.bottom >= window.innerHeight * 0.68;
        if (qualifies) best = parent;
      }
      if (best) return best;
    }
    return null;
  }
  function findCommentsPanelFromSeeds() {
    const selectors = [
      '[data-e2e="comment-input"]', '[data-e2e="comment-level-1"]',
      '[data-e2e="comment-like-icon"]', '[data-e2e="comment-list"]',
      '[data-e2e="browse-comment-list"]', '[class*="DivCommentListContainer"]',
      '[class*="DivCommentContainer"]', '[class*="DivCommentMain"]',
      '[class*="DivCommentFooter"]', '[class*="DivCommentInputWrapper"]'
    ];
    const seeds = new Set();
    for (const selector of selectors) queryAllOpenRoots(selector).forEach((element) => seeds.add(element));
    const vw = window.innerWidth, vh = window.innerHeight;
    for (const seed of seeds) {
      if (!seed || !seed.isConnected || seed.contains(layer)) continue;
      const seedRect = visibleClipRect(seed);
      if (seedRect.width < 2 || seedRect.height < 2) continue;
      let best = null;
      let parent = parentAcrossOpenRoot(seed);
      for (let depth = 0; parent && depth < 20; depth += 1, parent = parentAcrossOpenRoot(parent)) {
        if (parent === document.body || parent === document.documentElement) break;
        const style = getComputedStyle(parent);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) continue;
        const r = elementRect(parent);
        const isRightPane = r.left >= vw * 0.40 && r.right >= vw * 0.88 &&
          r.width >= Math.max(220, vw * 0.18) && r.width <= vw * 0.62 &&
          r.height >= Math.max(220, vh * 0.38) && r.top <= vh * 0.40 && r.bottom >= vh * 0.64;
        if (isRightPane) best = parent;
      }
      if (best) return best;
    }
    return null;
  }

  function restorePaintOverride(element, overrides) {
    const saved = overrides.get(element);
    if (!saved || !element || !element.style) { overrides.delete(element); return; }
    for (const [property, value] of Object.entries(saved)) {
      if (property.startsWith('__')) continue;
      if (value.value) element.style.setProperty(property, value.value, value.priority);
      else element.style.removeProperty(property);
    }
    if (!saved.__hadPseudoMarker) element.removeAttribute('data-octo-ambient-comment-clear');
    if (saved.__hadStableMarker) element.setAttribute('data-octo-ambient-comment-stable', saved.__stableMarkerValue || '1');
    else element.removeAttribute('data-octo-ambient-comment-stable');
    overrides.delete(element);
  }
  function setPaintTransparent(element, overrides, options = {}) {
    if (!element || !element.isConnected || !element.style) return;
    const clearEdges = Boolean(options.clearEdges);
    if (!overrides.has(element)) overrides.set(element, {
      __hadPseudoMarker: element.hasAttribute('data-octo-ambient-comment-clear'),
      __hadStableMarker: element.hasAttribute('data-octo-ambient-comment-stable'),
      __stableMarkerValue: element.getAttribute('data-octo-ambient-comment-stable') || ''
    });
    const saved = overrides.get(element);
    const lockPaint = Boolean(options.lockPaint);
    const properties = ['background', 'background-color', 'background-image', 'box-shadow', 'backdrop-filter', '-webkit-backdrop-filter', 'transition-property'];
    if (lockPaint) properties.push('transition', 'animation');
    if (clearEdges) properties.push('border-color', 'outline');
    for (const property of properties) {
      if (!(property in saved)) saved[property] = { value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) };
    }
    const apply = (property, value) => {
      if (element.style.getPropertyValue(property).trim() !== value || element.style.getPropertyPriority(property) !== 'important') {
        element.style.setProperty(property, value, 'important');
      }
    };
    // Set the shorthand as well as longhands. TikTok can animate or reapply
    // background-color on shell nodes; the active CSS transition otherwise wins
    // over even an inline !important value and leaves a dark panel visible.
    apply('background', 'transparent');
    apply('background-color', 'transparent');
    apply('background-image', 'none');
    apply('box-shadow', 'none');
    apply('backdrop-filter', 'none');
    apply('-webkit-backdrop-filter', 'none');
    // Prevent only background fading from repainting the dark panel. Preserve TikTok's
    // movement/opacity transitions so opening and closing the comment drawer stays smooth.
    if (lockPaint) {
      // Some TikTok viewer sub-panels repeatedly animate their background between
      // opaque and transparent states. Stop transitions only on these small paint
      // shells; leave the main drawer and interactive controls' motion untouched.
      apply('transition', 'none');
      apply('animation', 'none');
      if (!element.hasAttribute('data-octo-ambient-comment-stable')) element.setAttribute('data-octo-ambient-comment-stable', '1');
    } else {
      const transitionParts = String(getComputedStyle(element).transitionProperty || 'all').split(',').map((part) => part.trim()).filter(Boolean);
      const safeTransitions = transitionParts.includes('all')
        ? ['transform', 'opacity', 'left', 'right', 'top', 'bottom', 'width', 'height', 'max-width', 'max-height', 'margin', 'padding', 'border-radius']
        : transitionParts.filter((property) => !['background', 'background-color', 'background-image'].includes(property));
      apply('transition-property', safeTransitions.length ? safeTransitions.join(', ') : 'none');
    }
    // A persistent stylesheet marker survives React replacing the inline style
    // attribute. The observer below watches child-list changes only, never our
    // own style writes, so freshly mounted TikTok comment blocks are fixed promptly.
    if (!element.hasAttribute('data-octo-ambient-comment-clear')) element.setAttribute('data-octo-ambient-comment-clear', '1');
    ensureShadowPseudoClearStyle(element);
    if (clearEdges) {
      apply('border-color', 'transparent');
      apply('outline', 'none');
    }
  }
  function setCommentPaintTransparent(element, options = {}) { setPaintTransparent(element, commentPaintOverrides, options); }
  function restoreUnusedPaintOverrides(overrides, keep) {
    overrides.forEach((_saved, element) => { if (!keep || !keep.has(element) || !element.isConnected) restorePaintOverride(element, overrides); });
  }
  function restoreUnusedCommentPaintOverrides(keep) { restoreUnusedPaintOverrides(commentPaintOverrides, keep); }
  function disconnectCommentsMutationObserver() {
    if (commentMutationObserver) { try { commentMutationObserver.disconnect(); } catch (_) {} }
    commentMutationObserver = null;
    commentObservedRoot = null;
    commentObservedRoots = new Set();
    commentShadowRootsDirty = true;
    if (commentMutationRaf) { window.clearTimeout(commentMutationRaf); commentMutationRaf = 0; }
  }
  function isOwnAmbientMutationNode(node) {
    if (!node || node.nodeType !== 1) return false;
    try {
      return node.id === layer.id || node.classList.contains('octo-ambient-light-cover-surface') ||
        node.classList.contains('octo-ambient-light-cover-canvas') ||
        node.classList.contains('octo-ambient-light-cover-fallback') ||
        node.classList.contains('octo-ambient-light-video-shadow') ||
        Boolean(node.closest('#' + layer.id + ', .octo-ambient-light-cover-surface'));
    } catch (_) { return false; }
  }
  function scheduleCommentsMutationRescan(records) {
    if (!records || !records.length) return;
    const hasOpenShadowRoot = (node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        if (node.shadowRoot && node.shadowRoot.mode === 'open') return true;
        const descendants = node.querySelectorAll ? node.querySelectorAll('*') : [];
        for (let i = 0; i < descendants.length && i < 180; i += 1) {
          const shadow = descendants[i].shadowRoot;
          if (shadow && shadow.mode === 'open') return true;
        }
      } catch (_) {}
      return false;
    };
    const relevant = records.some((record) => {
      if (isOwnAmbientMutationNode(record.target)) return false;
      const changed = [...Array.from(record.addedNodes || []), ...Array.from(record.removedNodes || [])];
      const external = changed.filter((node) => !isOwnAmbientMutationNode(node));
      if (external.some(hasOpenShadowRoot)) commentShadowRootsDirty = true;
      return external.length > 0;
    });
    if (!relevant || commentMutationRaf || stopped || !config.comments_enabled) return;
    const now = performance.now();
    const wait = Math.max(40, COMMENT_MUTATION_MIN_INTERVAL_MS - (now - lastCommentMutationRescanAt));
    commentMutationRaf = window.setTimeout(() => {
      commentMutationRaf = 0;
      if (stopped || !config.comments_enabled || !lastCommentsPanelRoot || !lastCommentsPanelRoot.isConnected) return;
      commentMutationRescanCount += 1;
      lastCommentMutationRescanAt = performance.now();
      scanAndCoverCommentsPanel(currentVideo && currentVideo.isConnected ? currentVideo : null);
      scanAndCoverCommentItems();
    }, wait);
  }
  function refreshCommentsMutationObserver(panelCandidates) {
    const roots = Array.from(panelCandidates || []).filter((element) => element && element.isConnected && !element.contains(layer));
    roots.sort((a, b) => {
      const stableA = isStableCommentsCoverHost(a) ? 1 : 0;
      const stableB = isStableCommentsCoverHost(b) ? 1 : 0;
      if (stableA !== stableB) return stableB - stableA;
      const ar = elementRect(a), br = elementRect(b);
      return (br.width * br.height) - (ar.width * ar.height);
    });
    const root = roots[0] || null;
    if (!root) { disconnectCommentsMutationObserver(); return; }
    lastCommentsPanelRoot = root;
    if (commentMutationObserver && commentObservedRoot !== root) disconnectCommentsMutationObserver();
    const Observer = window.MutationObserver || globalThis.MutationObserver;
    if (typeof Observer !== 'function') return;
    try {
      if (!commentMutationObserver) {
        commentMutationObserver = new Observer((records) => scheduleCommentsMutationRescan(records));
        commentShadowRootsDirty = true;
      }
      commentObservedRoot = root;
      if (!commentShadowRootsDirty) return;
      // MutationObserver does not cross Shadow DOM boundaries. Discover and
      // attach only when a new shadow host appears, avoiding a full subtree walk
      // on every regular 1.2-second comment scan.
      queryWithinOpenRoots(root, '*', 1);
      const scopedRoots = commentScopedRootsCache.get(root) || [root];
      for (const observedRoot of scopedRoots) {
        if (!observedRoot || commentObservedRoots.has(observedRoot)) continue;
        commentMutationObserver.observe(observedRoot, { childList: true, subtree: true });
        commentObservedRoots.add(observedRoot);
      }
      commentShadowRootsDirty = false;
    } catch (_) {
      disconnectCommentsMutationObserver();
    }
  }

  function findCommentBackdropAncestor(panel) {
    let cursor = panel;
    let found = null;
    while (cursor && cursor !== document && cursor !== document.documentElement) {
      if (cursor.nodeType === 1 && String(cursor.getAttribute('role') || '').toLowerCase() === 'dialog') {
        const r = elementRect(cursor), p = elementRect(panel);
        if (r.width >= p.width && r.height >= p.height && r.left <= p.left + 2 && r.right >= p.right - 2) found = cursor;
      }
      cursor = parentAcrossOpenRoot(cursor);
    }
    return found;
  }
  function setCommentBackdropTransparent(element) {
    if (!element || !element.isConnected || !element.style) return;
    if (!commentBackdropOverrides.has(element)) {
      const saved = {};
      for (const property of ['background', 'background-color', 'background-image', 'transition-property']) {
        saved[property] = { value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) };
      }
      saved.__hadMarker = element.hasAttribute('data-octo-ambient-comment-backdrop');
      commentBackdropOverrides.set(element, saved);
    }
    const apply = (property, value) => {
      if (element.style.getPropertyValue(property).trim() !== value || element.style.getPropertyPriority(property) !== 'important') {
        element.style.setProperty(property, value, 'important');
      }
    };
    apply('background', 'transparent');
    apply('background-color', 'transparent');
    apply('background-image', 'none');
    const transitionParts = String(getComputedStyle(element).transitionProperty || 'all').split(',').map((part) => part.trim()).filter(Boolean);
    const safeTransitions = transitionParts.includes('all')
      ? ['transform', 'opacity', 'left', 'right', 'top', 'bottom', 'width', 'height', 'max-width', 'max-height']
      : transitionParts.filter((property) => !['background', 'background-color', 'background-image'].includes(property));
    apply('transition-property', safeTransitions.length ? safeTransitions.join(', ') : 'none');
    if (!element.hasAttribute('data-octo-ambient-comment-backdrop')) element.setAttribute('data-octo-ambient-comment-backdrop', '1');
    // CSS transitions outrank even !important declarations while active. Cancel
    // only background transitions; keep the drawer's transform/opacity motion.
    try {
      for (const animation of element.getAnimations()) {
        if (['background', 'background-color', 'background-image'].includes(animation && animation.transitionProperty)) animation.cancel();
      }
    } catch (_) {}
    ensureShadowPseudoClearStyle(element);
  }
  function restoreCommentBackdropOverrides(keep) {
    commentBackdropOverrides.forEach((saved, element) => {
      if (keep && keep.has(element) && element && element.isConnected) return;
      if (element && element.style) {
        for (const [property, value] of Object.entries(saved)) {
          if (property.startsWith('__')) continue;
          if (value.value) element.style.setProperty(property, value.value, value.priority);
          else element.style.removeProperty(property);
        }
        if (!saved.__hadMarker) element.removeAttribute('data-octo-ambient-comment-backdrop');
      }
      commentBackdropOverrides.delete(element);
    });
  }
  function findCommentScrollPort(panel, listNode) {
    let parent = listNode;
    while (parent && parent !== panel) {
      const style = getComputedStyle(parent);
      const r = elementRect(parent);
      if (/(auto|scroll)/.test(style.overflowY) && r.width >= 180 && r.height >= 120 &&
          r.left >= elementRect(panel).left - 40 && r.right <= elementRect(panel).right + 40) return parent;
      parent = parentAcrossOpenRoot(parent);
    }
    return listNode;
  }

  function isStableCommentsCoverHost(element) {
    if (!element || !element.isConnected || element.contains(layer)) return false;
    const r = elementRect(element), style = getComputedStyle(element);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) return false;
    const minWidth = Math.max(220, window.innerWidth * 0.18);
    const rightPane = r.left >= window.innerWidth * 0.40 && r.right >= window.innerWidth * 0.88 &&
      r.width >= minWidth && r.width <= window.innerWidth * 0.62 && r.height >= window.innerHeight * 0.70 &&
      r.top <= window.innerHeight * 0.30 && r.bottom >= window.innerHeight * 0.70;
    const scrollable = /(auto|scroll)/.test(style.overflowY) || element.scrollHeight > element.clientHeight + 8;
    return rightPane && !scrollable;
  }
  function removeOtherCommentsPanelCovers(keepHost) {
    coverEntries.forEach((entry, host) => {
      if (entry.kind !== 'comments-panel' || host === keepHost) return;
      restoreCoverEntry(entry);
      coverEntries.delete(host);
      coverReport.forEach((item, key) => {
        if (item && item.kind === 'comments-panel' && item.className === classString(host).slice(0, 160)) coverReport.delete(key);
      });
    });
  }

  function scanAndCoverCommentsPanel(video) {
    commentsPanelScanCount += 1;
    lastCommentsPanelScanAt = performance.now();
    if (!config.comments_enabled) {
      commentsPanelScanDiagnostics = { at: Math.round(lastCommentsPanelScanAt), enabled: false, candidateCount: 0, qualifiedCount: 0, selected: [], method: 'disabled' };
      removeCoverKind('comments-panel');
      removeCoverKind('comments-transition-layer');
      removeCoverKind('comments-content-layer');
      removeCoverKind('comments-list-layer');
      removeCoverKind('comments-item');
      activeCommentPaintHosts = new Set();
      restoreUnusedCommentPaintOverrides(activeCommentPaintHosts);
      restoreCommentBackdropOverrides(new Set());
      disconnectCommentsMutationObserver();
      lastCommentsPanelRoot = null;
      commentsPanelHostStrategy = 'disabled';
      commentsAncestorBackdropCount = 0;
      return;
    }

    commentsAncestorBackdropCount = 0;
    pruneDisconnectedCovers();
    commentScopedRootsCache = new WeakMap();
    commentScopedElementsScanned = 0;
    const selectors = [
      'aside', '[role="complementary"]', '[class*="AsideOneColumnSidebar"]',
      '[class*="DivCommentSidebarTransitionWrapper"]', '[class*="BaseCommentContainerStyles"]',
      '[class*="CommentPanel"]', '[class*="comment-panel"]', '[class*="LiveChat"]', '[class*="ChatRoom"]',
      '[class*="DivCommentListContainer"]', '[class*="DivCommentMain"]'
    ];
    const candidates = new Set();
    selectors.forEach((selector) => queryAllOpenRoots(selector).forEach((element) => candidates.add(element)));
    const inputDerivedPanel = findCommentsPanelFromInput();
    const seedDerivedPanel = findCommentsPanelFromSeeds();
    const edgeDerived = findEdgePanelCandidate('right');
    const edgeDerivedPanel = edgeDerived && edgeDerived.element;
    if (inputDerivedPanel) candidates.add(inputDerivedPanel);
    if (seedDerivedPanel) candidates.add(seedDerivedPanel);
    if (edgeDerivedPanel) candidates.add(edgeDerivedPanel);

    const qualified = [];
    const candidateDetails = [];
    const rejectCounts = { disconnectedOrExcluded: 0, hidden: 0, tooSmall: 0, outsideViewport: 0, notRightPane: 0, noSemanticOrPaint: 0 };
    candidates.forEach((element) => {
      const detail = { tag: element && element.tagName ? element.tagName.toLowerCase() : '', id: String(element && element.id || '').slice(0, 60), className: classString(element).slice(0, 140), rect: null, accepted: false, rejection: '' };
      if (!element || !element.isConnected || element === video || element === layer || element.contains(layer)) {
        rejectCounts.disconnectedOrExcluded += 1; detail.rejection = 'excluded-or-disconnected';
      } else {
        const style = getComputedStyle(element);
        const r = elementRect(element);
        detail.rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
        const name = ((element.id || '') + ' ' + classString(element) + ' ' + (element.getAttribute('data-e2e') || '') + ' ' + (element.getAttribute('role') || '')).toLowerCase();
        const named = element === inputDerivedPanel || element === seedDerivedPanel || element === edgeDerivedPanel ||
          /(comment|asideonecolumnsidebar|divcommentsidebartransitionwrapper|basecommentcontainer|detail|livechat|chatroom|chat-panel)/.test(name);
        const minRightPaneWidth = Math.max(220, window.innerWidth * 0.18);
        const rightPane = r.left >= window.innerWidth * 0.40 && r.right >= window.innerWidth * 0.88 &&
          r.width >= minRightPaneWidth && r.width <= window.innerWidth * 0.62;
        detail.minRightPaneWidth = Math.round(minRightPaneWidth);
        const painted = hasBackdropPaint(element);
        const visible = visibleClipRect(element);
        const isTransition = /divcommentsidebartransitionwrapper/.test(name);
        const isContent = /basecommentcontainer/.test(name);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) { rejectCounts.hidden += 1; detail.rejection = 'hidden-or-transparent'; }
        else if (r.width < 220 || r.height < Math.max(220, window.innerHeight * 0.36)) { rejectCounts.tooSmall += 1; detail.rejection = 'below-minimum-size'; }
        else if (visible.width < 150 || visible.height < Math.max(160, window.innerHeight * 0.25)) { rejectCounts.outsideViewport += 1; detail.rejection = 'outside-visible-clip'; }
        else if (!rightPane) { rejectCounts.notRightPane += 1; detail.rejection = 'not-right-pane-geometry'; }
        else if (!named && !painted) { rejectCounts.noSemanticOrPaint += 1; detail.rejection = 'no-comment-semantic-or-visible-paint'; }
        else {
          detail.accepted = true;
          const score = visible.width * visible.height + (isTransition ? 400000 : 0) + (isContent ? 500000 : 0) + (painted ? 100000 : 0) + (element === edgeDerivedPanel ? 650000 : 0);
          qualified.push({ element, name, score, isTransition, isContent, visible });
        }
      }
      if (candidateDetails.length < 64) candidateDetails.push(detail);
    });

    qualified.sort((a, b) => b.score - a.score);
    if (!qualified.length) {
      if (activeCommentPaintHosts.size && lastValidCommentsPanelAt && performance.now() - lastValidCommentsPanelAt < COMMENT_PANEL_GRACE_MS) {
        commentsPanelScanDiagnostics = { at: Math.round(lastCommentsPanelScanAt), enabled: true, candidateCount: candidates.size,
          qualifiedCount: 0, retainedPreviousPanel: true, retainedPaintCount: activeCommentPaintHosts.size,
          method: 'keep-last-valid-comment-panel-during-dom-transition' };
        return;
      }
      restoreUnusedCommentPaintOverrides(new Set());
      restoreCommentBackdropOverrides(new Set());
      activeCommentPaintHosts = new Set();
      removeCoverKind('comments-panel');
      lastCommentsPanelRoot = null;
      commentsPanelHostStrategy = 'not-found';
      commentsAncestorBackdropCount = 0;
      refreshCommentsMutationObserver([]);
      commentsPanelScanDiagnostics = { at: Math.round(lastCommentsPanelScanAt), enabled: true, candidateCount: candidates.size,
        qualifiedCount: 0, retainedPreviousPanel: false, retainedPaintCount: 0, method: 'no-visible-comment-panel' };
      return;
    }
    lastValidCommentsPanelAt = performance.now();
    const chosen = [];
    const addChosen = (item) => { if (item && !chosen.some((value) => value.element === item.element)) chosen.push(item); };
    addChosen(qualified.find((item) => item.isTransition));
    addChosen(qualified.find((item) => item.isContent));
    addChosen(qualified.find((item) => /asideonecolumnsidebar/.test(item.name)));
    addChosen(qualified.find((item) => item.element === inputDerivedPanel));
    addChosen(qualified.find((item) => item.element === seedDerivedPanel));
    addChosen(qualified.find((item) => item.element === edgeDerivedPanel));
    if (!chosen.length && qualified.length) addChosen(qualified[0]);

    const keepPaint = new Set(Array.from(activeCommentPaintHosts).filter((element) => element && element.isConnected));
    const selectedDetails = [];
    const panelCandidates = new Set(chosen.map((item) => item.element));
    if (inputDerivedPanel && inputDerivedPanel.isConnected) panelCandidates.add(inputDerivedPanel);
    if (seedDerivedPanel && seedDerivedPanel.isConnected) panelCandidates.add(seedDerivedPanel);
    refreshCommentsMutationObserver(panelCandidates);
    const stableInputPanel = isStableCommentsCoverHost(inputDerivedPanel) ? inputDerivedPanel : null;
    const stableSeedPanel = isStableCommentsCoverHost(seedDerivedPanel) ? seedDerivedPanel : null;
    const stableQualifiedPanel = qualified.find((item) => isStableCommentsCoverHost(item.element)) || null;
    const preferredOuterPanel = stableInputPanel || stableSeedPanel || (stableQualifiedPanel && stableQualifiedPanel.element) || null;
    const primaryPanel = qualified.find((item) => /asideonecolumnsidebar/.test(item.name)) ||
      qualified.find((item) => item.isTransition) ||
      (preferredOuterPanel && qualified.find((item) => item.element === preferredOuterPanel)) ||
      qualified[0];
    if (primaryPanel && primaryPanel.element && primaryPanel.element.isConnected) {
      lastCommentsPanelRoot = primaryPanel.element;
      const backdropAncestor = findCommentBackdropAncestor(primaryPanel.element);
      restoreCommentBackdropOverrides(backdropAncestor ? new Set([backdropAncestor]) : new Set());
      if (backdropAncestor) { setCommentBackdropTransparent(backdropAncestor); commentsAncestorBackdropCount = 1; }
      commentsPanelHostStrategy = primaryPanel.element === stableInputPanel ? 'stable-nonscroll-input-ancestor' :
        primaryPanel.element === stableSeedPanel ? 'stable-nonscroll-seed-ancestor' :
        primaryPanel.element === edgeDerivedPanel ? 'edge-hit-tested-fallback' : 'stable-nonscroll-qualified-ancestor';
      // One local copy of the SAME shared Ambient frame belongs on the stable,
      // non-scrolling outer comments wrapper. Putting it inside the scroll list
      // makes the canvas travel with comments and creates seams during scrolling.
      removeOtherCommentsPanelCovers(primaryPanel.element);
      const hadCover = coverEntries.has(primaryPanel.element);
      const commentsCover = createCoverEntry(primaryPanel.element, 'comments-panel', primaryPanel.element === edgeDerivedPanel ? 0 : 1);
      if (commentsCover && !hadCover) {
        commentsCover.lastSourceFrame = -1;
        commentsCover.lastRectKey = '';
      }
      if (commentsCover) {
        selectedDetails.push({ kind: 'comments-ambient-cover', tag: primaryPanel.element.tagName.toLowerCase(),
          className: classString(primaryPanel.element).slice(0, 140), method: 'shared-frame-on-stable-nonscrolling-comments-wrapper' });
      }
      // Clear only the dialog backdrop behind the comments pane. Its background
      // transition is disabled, but transform/opacity transitions remain intact.
      // This prevents TikTok's animated modal color from flashing through between
      // comment paints while the local cover keeps the same shared Ambient frame.
    } else {
      commentsPanelHostStrategy = 'no-stable-panel-fallback';
      commentsAncestorBackdropCount = 0;
    }

    // The local comments cover is not a new video source: it copies the same
    // already-rendered low-resolution Ambient frame used around the player.
    // Structural comment backgrounds are cleared so text and controls remain above it.
    panelCandidates.forEach((element) => {
      if (!element || !element.isConnected) return;
      setCommentPaintTransparent(element, { clearEdges: true });
      keepPaint.add(element);
      const r = elementRect(element);
      selectedDetails.push({
        kind: 'transparent-comment-shell', tag: element.tagName.toLowerCase(),
        className: classString(element).slice(0, 140),
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
        method: 'shared-ambient-behind-page'
      });
    });

    // These are the structural surfaces that can keep an opaque backdrop even
    // when the outer aside and section are already transparent. Query them fresh
    // inside the live panel instead of relying on the cached whole-page DOM walk.
    const explicitSurfaceSelectors = [
      '[class*="DivCommentContainer"]', '[class*="DivCommentListContainer"]',
      '[class*="DivCommentMain"]', '[class*="DivCommentFooter"]',
      '[class*="DivCommentHeader"]', '[class*="DivCommentTitle"]', '[class*="DivCommentCount"]',
      '[class*="DivEnhancedBottomCommentContainer"]', '[class*="DivCommentInputWrapper"]',
      '[class*="DivTextInputContainer"]', '[class*="DivInputAreaContainer"]',
      '[class*="DivDescriptionContentContainer"]', '[class*="DivOverflowContainer"]', '[class*="DivText"]',
      '[data-e2e="comment-input"]', '[data-e2e="comment-text"]'
    ];
    const explicitSeen = new Set();
    const explicitScope = Array.from(panelCandidates).sort((a, b) => {
      const ar = elementRect(a), br = elementRect(b);
      return (br.width * br.height) - (ar.width * ar.height);
    })[0] || edgeDerivedPanel || inputDerivedPanel || seedDerivedPanel;
    if (explicitScope && explicitScope.isConnected) {
      const scopeRect = elementRect(explicitScope);
      const explicitSelector = explicitSurfaceSelectors.join(',');
      for (const element of queryWithinOpenRoots(explicitScope, explicitSelector, 1200)) {
        if (!element || explicitSeen.has(element) || !element.isConnected || element.contains(layer)) continue;
        explicitSeen.add(element);
        const r = elementRect(element), clip = visibleClipRect(element);
        if (r.width < Math.max(130, scopeRect.width * 0.40) || r.height < 18 || clip.width < 100 || clip.height < 12) continue;
        setCommentPaintTransparent(element, { clearEdges: true, lockPaint: true });
        keepPaint.add(element);
        selectedDetails.push({
          kind: 'transparent-comment-inner-surface', tag: element.tagName.toLowerCase(),
          className: classString(element).slice(0, 140),
          rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
          method: 'fresh-panel-subtree-selector'
        });
      }
    }

    // Clear only panel-width backgrounds (comment rows/list wrappers), not the
    // actual text, avatars, images, video, buttons or small reaction chips.
    const scanRoots = explicitScope ? new Set([explicitScope]) : new Set(qualified.slice(0, 1).map((item) => item.element));
    let inspected = 0;
    const seen = new Set();
    scanRoots.forEach((panel) => {
      if (!panel || !panel.isConnected) return;
      const panelRect = elementRect(panel);
      const nodes = [panel, ...queryWithinOpenRoots(panel, 'div, section, main, header, footer, ul, ol, li, form', 1800)];
      for (const element of nodes) {
        if (!element || !element.isConnected || seen.has(element) || element === layer || element.contains(layer)) continue;
        seen.add(element);
        inspected += 1;
        if (inspected > 1600) break;
        if (element === panel) continue;
        const r = elementRect(element);
        const clip = visibleClipRect(element);
        if (r.width < Math.max(180, panelRect.width * 0.76) || r.height < 24 || clip.width < 130 || clip.height < 16) continue;
        const style = getComputedStyle(element);
        const color = parseComputedRgb(style.backgroundColor);
        const alpha = color ? color.a : 0;
        const luma = color ? (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) : 255;
        const hasImage = style.backgroundImage && style.backgroundImage !== 'none';
        const hasShadow = style.boxShadow && style.boxShadow !== 'none';
        const hasBackdropFilter = (style.backdropFilter && style.backdropFilter !== 'none') || (style.webkitBackdropFilter && style.webkitBackdropFilter !== 'none');
        const hasEdge = style.outlineStyle !== 'none' || ['Top', 'Right', 'Bottom', 'Left'].some((side) => parseFloat(style['border' + side + 'Width']) > 0);
        if (!hasImage && !hasShadow && !hasBackdropFilter && !hasEdge && (alpha < 0.04 || luma > 125)) continue;
        setCommentPaintTransparent(element, { clearEdges: true });
        keepPaint.add(element);
      }
    });

    restoreUnusedCommentPaintOverrides(keepPaint);
    activeCommentPaintHosts = keepPaint;
    removeCoverKind('comments-transition-layer');
    removeCoverKind('comments-content-layer');
    removeCoverKind('comments-list-layer');
    removeCoverKind('comments-item');

    commentsPanelScanDiagnostics = {
      at: Math.round(lastCommentsPanelScanAt), enabled: Boolean(config.comments_enabled),
      videoConnected: Boolean(video && video.isConnected), candidateCount: candidates.size,
      qualifiedCount: qualified.length, rejectCounts, candidates: candidateDetails,
      selected: selectedDetails, transparentPaintCount: keepPaint.size,
      minRightPaneWidth: Math.round(Math.max(220, window.innerWidth * 0.18)),
      panelHostStrategy: commentsPanelHostStrategy,
      stableInputPanel: Boolean(stableInputPanel), stableSeedPanel: Boolean(stableSeedPanel),
      commentsCoverEntryCount: Array.from(coverEntries.values()).filter((entry) => entry.kind === 'comments-panel').length,
      ancestorBackdropCleared: commentsAncestorBackdropCount,
      inspectedPaintNodes: inspected, inputPanelFound: Boolean(inputDerivedPanel),
      seedPanelFound: Boolean(seedDerivedPanel), edgeSearch: edgeDerived ? edgeDerived.diagnostics : null, method: 'stable-comments-host+shared-ambient-frame'
    };
  }

  function scanAndCoverCommentItems() {
    commentsListScanCount += 1;
    lastCommentsListScanAt = performance.now();
    commentItemCandidateReport = [];
    if (!config.comments_enabled) {
      removeCoverKind('comments-list-layer');
      removeCoverKind('comments-item');
      activeCommentPaintHosts = new Set();
      restoreUnusedCommentPaintOverrides(activeCommentPaintHosts);
      return;
    }

    const panel = findCommentsPanelFromInput() || findCommentsPanelFromSeeds() || Array.from(activeCommentPaintHosts).find((element) => {
      if (!element || !element.isConnected || element.contains(layer)) return false;
      const r = elementRect(element);
      return r.left >= window.innerWidth * 0.40 && r.right >= window.innerWidth * 0.88 &&
        r.width >= Math.max(220, window.innerWidth * 0.18) && r.width <= window.innerWidth * 0.62 &&
        r.height >= Math.max(220, window.innerHeight * 0.36);
    }) || queryAllOpenRoots('[class*="BaseCommentContainerStyles"]')
      .find((element) => {
        if (!element || !element.isConnected || element.contains(layer)) return false;
        const r = elementRect(element), st = getComputedStyle(element);
        return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.01 &&
          r.width > 240 && r.height > Math.max(260, window.innerHeight * 0.40) && r.left > window.innerWidth * 0.50;
      }) || null;

    if (!panel) {
      const retained = new Set(Array.from(activeCommentPaintHosts).filter((element) => element && element.isConnected));
      if (retained.size && performance.now() - lastValidCommentsPanelAt < COMMENT_PANEL_GRACE_MS) return;
      removeCoverKind('comments-list-layer');
      removeCoverKind('comments-item');
      activeCommentPaintHosts = new Set();
      restoreUnusedCommentPaintOverrides(activeCommentPaintHosts);
      disconnectCommentsMutationObserver();
      lastCommentsPanelRoot = null;
      return;
    }

    const keepPaint = new Set(activeCommentPaintHosts);
    const selectors = ['[class*="DivCommentListContainer"]', '[class*="CommentListContainer"]', '[class*="DivCommentMain"]'];
    let listNode = null;
    for (const selector of selectors) {
      try {
        listNode = queryWithinOpenRoots(panel, selector, 1200).find((element) => {
          if (!element || !element.isConnected || element.contains(layer)) return false;
          const st = getComputedStyle(element), r = elementRect(element), clip = visibleClipRect(element);
          return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.01 &&
            r.width >= Math.max(180, elementRect(panel).width * 0.50) && clip.width >= 160 && clip.height >= 120;
        }) || null;
      } catch (_) { listNode = null; }
      if (listNode) break;
    }

    if (listNode) {
      // Make the actual scroll content transparent; its comments remain real DOM
      // children and are never replaced with a copied video frame.
      setCommentPaintTransparent(listNode);
      keepPaint.add(listNode);
      const scrollHost = findCommentScrollPort(panel, listNode);
      const host = scrollHost || listNode;
      const r = elementRect(host), clip = visibleClipRect(host);
      commentItemCandidateReport.push({
        kind: 'comments-scrollport-transparent', className: classString(host).slice(0, 140),
        contentClassName: classString(listNode).slice(0, 140),
        rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
        visibleClipRect: { x: Math.round(clip.left), y: Math.round(clip.top), width: Math.round(clip.width), height: Math.round(clip.height) },
        backgroundMadeTransparent: true, canvasCopies: false
      });
    }

    // Footer/composer backgrounds are independent in some TikTok layouts.
    const opaqueItemSelectors = ['[class*="DivCommentFooter"]', '[class*="DivCommentInputWrapper"]', '[class*="DivInputAreaContainer"]', '[data-e2e="comment-input"]'];
    for (const selector of opaqueItemSelectors) {
      try {
        queryWithinOpenRoots(panel, selector, 1000).forEach((element) => {
          if (!element.isConnected || element.contains(layer)) return;
          const r = elementRect(element), clip = visibleClipRect(element), style = getComputedStyle(element);
          if (r.width < 120 || r.height < 24 || clip.width < 80 || clip.height < 18) return;
          const color = parseComputedRgb(style.backgroundColor);
          const opaqueBg = style.backgroundImage !== 'none' || Boolean(color && color.a >= 0.04);
          const hasShadow = style.boxShadow !== 'none';
          const hasBackdropFilter = (style.backdropFilter && style.backdropFilter !== 'none') || (style.webkitBackdropFilter && style.webkitBackdropFilter !== 'none');
          if (opaqueBg || hasShadow || hasBackdropFilter) {
            setCommentPaintTransparent(element);
            keepPaint.add(element);
          }
        });
      } catch (_) {}
    }

    restoreUnusedCommentPaintOverrides(keepPaint);
    activeCommentPaintHosts = keepPaint;
    removeCoverKind('comments-list-layer');
    removeCoverKind('comments-item');
  }

  function report(status) {
    if (lastStatus === status) return;
    lastStatus = status;
    try {
      if (typeof octoBridge !== 'undefined' && octoBridge && typeof octoBridge.emit === 'function') {
        octoBridge.emit('ambient-light-status', { status: status });
      }
    } catch (_) {}
  }

  function hexToRgb(hex) {
    const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!match) return { r: 155, g: 131, b: 255 };
    const value = parseInt(match[1], 16);
    return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
  }
  function rgbToHsv(rgb) {
    const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
    let h = 0;
    if (delta) {
      if (max === r) h = ((g - b) / delta) % 6;
      else if (max === g) h = (b - r) / delta + 2;
      else h = (r - g) / delta + 4;
      h *= 60; if (h < 0) h += 360;
    }
    return { h: h, s: max === 0 ? 0 : delta / max, v: max };
  }
  function hsvToRgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
    let rp = 0, gp = 0, bp = 0;
    if (h < 60) [rp, gp, bp] = [c, x, 0];
    else if (h < 120) [rp, gp, bp] = [x, c, 0];
    else if (h < 180) [rp, gp, bp] = [0, c, x];
    else if (h < 240) [rp, gp, bp] = [0, x, c];
    else if (h < 300) [rp, gp, bp] = [x, 0, c];
    else [rp, gp, bp] = [c, 0, x];
    return { r: Math.round((rp + m) * 255), g: Math.round((gp + m) * 255), b: Math.round((bp + m) * 255) };
  }
  function enhanceColor(rgb) {
    const hsv = rgbToHsv(rgb);
    const saturation = Math.max(0, Math.min(2, Number(config.saturation) / 100));
    const brightness = Math.max(0, Math.min(2, Number(config.brightness) / 100));
    return hsvToRgb(hsv.h, Math.min(1, hsv.s * saturation), Math.min(1, hsv.v * brightness));
  }
  function rectVisibleSize(rect) {
    if (!rect) return { width: 0, height: 0 };
    return {
      width: Math.max(0, Math.min(window.innerWidth, rect.right) - Math.max(0, rect.left)),
      height: Math.max(0, Math.min(window.innerHeight, rect.bottom) - Math.max(0, rect.top))
    };
  }
  function rectVisibleArea(rect) {
    const size = rectVisibleSize(rect);
    return size.width * size.height;
  }
  function videoPlayerHost(video) {
    if (!video || !video.isConnected) return null;
    let fallback = null;
    let parent = video.parentElement;
    for (let depth = 0; parent && depth < 12; depth += 1, parent = parent.parentElement) {
      if (parent === uiRoot || parent === document.body || parent === document.documentElement) break;
      const r = elementRect(parent);
      const visibleSize = rectVisibleSize(r);
      if (r.width < 160 || r.height < 160 || visibleSize.width < 80 || visibleSize.height < 80 || rectVisibleArea(r) < 12000) continue;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) continue;
      const name = ((parent.id || '') + ' ' + classString(parent) + ' ' + (parent.getAttribute('data-e2e') || '')).toLowerCase();
      const namedShell = /(browse-video|divrecommendliveplayercontainer|divrecommendliveplayer|divbasicplayerwrapper|divvideoplayercontainer|xgplayer-container|tiktok-web-player)/i.test(name);
      if (namedShell) return { element: parent, rect: r, depth: depth };
      if (!fallback || depth < fallback.depth) fallback = { element: parent, rect: r, depth: depth };
    }
    return fallback;
  }
  function videoSourceRect(video) {
    if (!video || !video.isConnected) return null;
    const own = elementRect(video);
    if (own.width >= 80 && own.height >= 80 && rectVisibleArea(own) >= 8000) return own;
    const host = videoPlayerHost(video);
    return host ? host.rect : null;
  }
  function getPaintedVideoRect(video) {
    if (!video || !video.isConnected) return null;
    const own = elementRect(video);
    const validOwn = own.width >= 80 && own.height >= 80 && rectVisibleArea(own) >= 8000;
    const base = validOwn ? own : (videoPlayerHost(video) || {}).rect;
    if (!base || base.width < 80 || base.height < 80) return null;
    const style = getComputedStyle(video);
    const fit = style.objectFit || 'fill';
    if (validOwn && fit !== 'contain' && fit !== 'scale-down') return base;
    if (fit !== 'contain' && fit !== 'scale-down') return base;
    const width = Number(video.videoWidth) || base.width;
    const height = Number(video.videoHeight) || base.height;
    const scale = fit === 'scale-down'
      ? Math.min(1, base.width / width, base.height / height)
      : Math.min(base.width / width, base.height / height);
    const paintedWidth = width * scale;
    const paintedHeight = height * scale;
    return {
      left: base.left + (base.width - paintedWidth) / 2,
      top: base.top + (base.height - paintedHeight) / 2,
      right: base.left + (base.width + paintedWidth) / 2,
      bottom: base.top + (base.height + paintedHeight) / 2,
      width: paintedWidth,
      height: paintedHeight
    };
  }
  function activeVideo() {
    let best = null, bestScore = -Infinity;
    videoCandidateCount = 0;
    const centerX = window.innerWidth / 2, centerY = window.innerHeight / 2;
    const list = document.querySelectorAll('video');
    for (let i = 0; i < list.length; i += 1) {
      const video = list[i];
      if (!video || !video.isConnected || video.readyState < 2 || !video.videoWidth || !video.videoHeight || (video.ended && video !== currentVideo)) continue;
      const style = getComputedStyle(video);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      let hiddenByAncestor = false;
      let ancestor = video.parentElement;
      for (let depth = 0; ancestor && depth < 8; depth += 1, ancestor = ancestor.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        if (ancestorStyle.display === 'none' || ancestorStyle.visibility === 'hidden') { hiddenByAncestor = true; break; }
      }
      if (hiddenByAncestor) continue;

      // TikTok can temporarily set the playing <video> box to 0x0 while its player shell
      // remains visible and continues presenting frames. Score the shell in that case.
      const ownRect = elementRect(video);
      const rect = ownRect.width >= 80 && ownRect.height >= 80 && rectVisibleArea(ownRect) >= 8000
        ? ownRect : ((videoPlayerHost(video) || {}).rect || null);
      if (!rect || rect.width < 80 || rect.height < 80) continue;
      const visibleSize = rectVisibleSize(rect);
      const visibleArea = visibleSize.width * visibleSize.height;
      if (visibleSize.width < 80 || visibleSize.height < 80 || visibleArea < 12000) continue;

      const dx = rect.left + rect.width / 2 - centerX, dy = rect.top + rect.height / 2 - centerY;
      const centerPenalty = Math.sqrt(dx * dx + dy * dy) * 520;
      const playingBonus = video.paused ? 0 : 900000;
      const retainedPausedBonus = video === currentVideo && video.paused ? 1000000 : 0;
      const readyBonus = video.readyState >= 3 ? 120000 : 0;
      const sizeBonus = Math.min(90000, (video.videoWidth * video.videoHeight) / 16);
      const ownRectBonus = ownRect.width >= 80 && ownRect.height >= 80 ? 45000 : 0;
      videoCandidateCount += 1;
      const score = visibleArea + playingBonus + retainedPausedBonus + readyBonus + sizeBonus + ownRectBonus - centerPenalty;
      if (score > bestScore) { bestScore = score; best = video; }
    }
    return best;
  }
    function identityFor(video) {
    if (!video) return '';
    return [video.currentSrc || '', video.getAttribute('src') || '', video.videoWidth || 0, video.videoHeight || 0].join('|');
  }
  function fallbackColor() { return enhanceColor(hexToRgb(config.fixed_color)); }
  function sampleVideo(video, identity) {
    if (!sampleContext || !video || video.readyState < 2 || !video.videoWidth || !video.videoHeight || blockedIdentity === identity) return null;
    try {
      sampleContext.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      sampleContext.drawImage(video, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      const pixels = sampleContext.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
      let r = 0, g = 0, b = 0, totalWeight = 0, plainR = 0, plainG = 0, plainB = 0, count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const pr = pixels[i], pg = pixels[i + 1], pb = pixels[i + 2];
        const max = Math.max(pr, pg, pb), min = Math.min(pr, pg, pb);
        const luminance = (pr * 0.2126 + pg * 0.7152 + pb * 0.0722) / 255;
        const saturation = max === 0 ? 0 : (max - min) / max;
        plainR += pr; plainG += pg; plainB += pb; count += 1;
        if (luminance < 0.055) continue;
        const weight = 0.35 + saturation * 0.85;
        r += pr * weight; g += pg * weight; b += pb * weight; totalWeight += weight;
      }
      if (!count) return null;
      const raw = totalWeight > 0
        ? { r: r / totalWeight, g: g / totalWeight, b: b / totalWeight }
        : { r: plainR / count, g: plainG / count, b: plainB / count };
      lastCanvasError = '';
      return enhanceColor(raw);
    } catch (error) {
      blockedIdentity = identity;
      lastCanvasError = error && error.name ? error.name : 'CanvasReadError';
      report('fallback');
      return null;
    }
  }
  function mixColor(from, to, amount) {
    if (!from) return to;
    return {
      r: Math.round(from.r + (to.r - from.r) * amount),
      g: Math.round(from.g + (to.g - from.g) * amount),
      b: Math.round(from.b + (to.b - from.b) * amount)
    };
  }
  function updateColorEffects(color) {
    if (!color) return;
    const intensity = Math.max(0, Math.min(1, Number(config.glow_intensity) / 100));
    const opacity = Math.max(0, Math.min(1, Number(config.opacity) / 100)) * intensity;
    const blur = Math.max(1, Number(config.blur) || 1);
    const spread = Math.max(0, blur * 0.34 * intensity);
    const rgb = color.r + ', ' + color.g + ', ' + color.b;
    const shadow = '0 0 ' + blur.toFixed(1) + 'px ' + spread.toFixed(1) + 'px rgba(' + rgb + ', ' + Math.min(1, opacity * 1.15).toFixed(3) + '), ' +
      '0 0 ' + (blur * 1.9).toFixed(1) + 'px ' + (spread * 1.8).toFixed(1) + 'px rgba(' + rgb + ', ' + Math.min(1, opacity * 0.52).toFixed(3) + ')';
    if (shadow !== lastShadow) { glow.style.boxShadow = shadow; lastShadow = shadow; }
    glow.style.opacity = opacity > 0 ? '1' : '0';
  }
  function resizeBackgroundCanvas() {
    if (!backgroundContext) return;
    // One low-resolution shared frame replaces many full-size independently blurred canvases.
    const maxSide = 720;
    const scale = Math.min(1, maxSide / Math.max(window.innerWidth, window.innerHeight));
    const width = Math.max(1, Math.round(window.innerWidth * scale));
    const height = Math.max(1, Math.round(window.innerHeight * scale));
    if (backgroundCanvas.width !== width || backgroundCanvas.height !== height) {
      backgroundCanvas.width = width;
      backgroundCanvas.height = height;
      backgroundFrameSequence += 1;
    }
  }
  function effectiveAmbientOpacity() {
    const intensity = Math.max(0, Math.min(1, Number(config.glow_intensity) / 100));
    return Math.max(0, Math.min(1, Number(config.opacity) / 100)) * (0.25 + 0.75 * intensity);
  }
  function styleBackground() {
    const intensity = Math.max(0, Math.min(1, Number(config.glow_intensity) / 100));
    backgroundCanvas.style.filter = 'none';
    backgroundCanvas.style.opacity = String(effectiveAmbientOpacity());
    backgroundCanvas.style.transform = 'none';
    backgroundFallback.style.background = 'radial-gradient(ellipse at center, ' + config.fixed_color + ' 0%, transparent 76%)';
    backgroundFallback.style.opacity = String(effectiveAmbientOpacity());
    if (config.color_mode === 'fixed') {
      tint.style.backgroundColor = config.fixed_color;
      tint.style.opacity = String(Math.max(0, Math.min(0.35, intensity * 0.22)));
    } else {
      tint.style.opacity = '0';
    }
  }
  function updateCoverFallbacks() {
    const color = lastColor || fallbackColor();
    const value = 'rgb(' + color.r + ', ' + color.g + ', ' + color.b + ')';
    const opacity = String(effectiveAmbientOpacity());
    coverEntries.forEach((entry) => {
      if (entry.fallback) entry.fallback.style.background = 'radial-gradient(ellipse at center, ' + value + ' 0%, ' + value + ' 68%, rgba(' + color.r + ', ' + color.g + ', ' + color.b + ', 1) 100%)';
      if (entry.canvas) {
        entry.canvas.style.filter = 'none';
        entry.canvas.style.opacity = opacity;
      }
    });
    updateVideoShadow(currentVideo);
  }

  function drawVideoViewportCrop(ctx, video, hostRect, pixelWidth, pixelHeight) {
    const vw = Number(video.videoWidth) || 1, vh = Number(video.videoHeight) || 1;
    const screenW = Math.max(1, window.innerWidth), screenH = Math.max(1, window.innerHeight);
    const mode = ['fullscreen', 'cover', 'stretch', 'contain'].includes(config.size_mode) ? config.size_mode : 'fullscreen';
    let scaleX, scaleY, offsetX = 0, offsetY = 0;
    if (mode === 'stretch') {
      scaleX = screenW / vw;
      scaleY = screenH / vh;
    } else {
      let scale = mode === 'contain' ? Math.min(screenW / vw, screenH / vh) : Math.max(screenW / vw, screenH / vh);
      if (mode === 'cover') scale *= 1.12;
      scaleX = scale;
      scaleY = scale;
      offsetX = (screenW - vw * scale) / 2;
      offsetY = (screenH - vh * scale) / 2;
    }
    const pixelX = pixelWidth / Math.max(1, hostRect.width);
    const pixelY = pixelHeight / Math.max(1, hostRect.height);
    const rawLeft = (hostRect.left - offsetX) / scaleX;
    const rawTop = (hostRect.top - offsetY) / scaleY;
    const rawRight = (hostRect.right - offsetX) / scaleX;
    const rawBottom = (hostRect.bottom - offsetY) / scaleY;
    const sx = Math.max(0, rawLeft), sy = Math.max(0, rawTop);
    const sr = Math.min(vw, rawRight), sb = Math.min(vh, rawBottom);
    if (sr <= sx || sb <= sy) return;
    const dx = (sx - rawLeft) * scaleX * pixelX;
    const dy = (sy - rawTop) * scaleY * pixelY;
    const dw = (sr - sx) * scaleX * pixelX;
    const dh = (sb - sy) * scaleY * pixelY;
    ctx.drawImage(video, sx, sy, sr - sx, sb - sy, dx, dy, dw, dh);
  }
  function drawCoverCanvases(video, now) {
    if (!backgroundContext || !backgroundFrameSequence || !backgroundCanvas.width || !backgroundCanvas.height ||
        !lastBackgroundFrame || now - lastBackgroundFrame > 650) {
      if (video && video.isConnected) {
        const color = lastColor || fallbackColor();
        const rgb = color.r + ', ' + color.g + ', ' + color.b;
        const opacity = String(effectiveAmbientOpacity());
        coverEntries.forEach((entry) => {
          if (!entry.surface || !entry.host || !entry.host.isConnected) return;
          if (entry.fallback) {
            entry.fallback.style.background = 'radial-gradient(ellipse at center, rgba(' + rgb + ', 1) 0%, rgba(' + rgb + ', 0.90) 68%, rgba(' + rgb + ', 0.72) 100%)';
            entry.fallback.style.opacity = opacity;
          }
          if (entry.canvas) entry.canvas.style.opacity = '0';
          entry.fallbackActive = true;
          entry.surface.style.opacity = '1';
        });
      } else {
        coverEntries.forEach((entry) => { if (entry.surface && entry.surface.style.opacity !== '0') entry.surface.style.opacity = '0'; });
      }
      return;
    }
    // Cover geometry and copies follow the configurable Ambient Light FPS.
    const targetFps = targetFpsValue();
    const layoutDue = now - lastCoverLayoutDrawAt >= (1000 / targetFps);
    const frameDue = lastCoverFrameDrawn !== backgroundFrameSequence;
    if (!layoutDue && !frameDue) return;
    lastCoverLayoutDrawAt = now;
    lastCoverFrameDrawn = backgroundFrameSequence;
    const entries = Array.from(coverEntries.values()).filter((entry) => entry.host && entry.host.isConnected && entry.context && ensureCoverSurfaceAttached(entry));
    const frameOpacity = effectiveAmbientOpacity();
    entries.forEach((entry) => {
      const hostRect = elementRect(entry.host);
      const clip = visibleClipRect(entry.host);
      if (clip.width < 2 || clip.height < 2 || hostRect.width < 2 || hostRect.height < 2) {
        entry.surface.style.opacity = '0';
        return;
      }
      const rectKey = [hostRect.left, hostRect.top, hostRect.width, hostRect.height, clip.left, clip.top, clip.width, clip.height].map((v) => Math.round(v * 2) / 2).join(':');
      // Restrict tall scroll-list surfaces to their actually visible clipped rectangle.
      // Their full DOM height can exceed 2,000 px even though only ~800 px is on screen.
      entry.surface.style.inset = 'auto';
      if (entry.kind === 'comments-list-layer') {
        // The list content moves during scroll. A zero-height sticky anchor stays
        // at the scrollport's top; its canvas is sized to the currently visible clip.
        entry.surface.style.left = '0px';
        entry.surface.style.top = '0px';
        entry.surface.style.width = '100%';
        entry.surface.style.height = '0px';
        entry.surface.style.right = 'auto';
        entry.surface.style.bottom = 'auto';
        entry.surface.style.setProperty('--octo-cover-height', clip.height.toFixed(1) + 'px');
        entry.surface.style.setProperty('--octo-cover-width', clip.width.toFixed(1) + 'px');
      } else {
        const hostStyle = getComputedStyle(entry.host);
        const borderLeft = parseFloat(hostStyle.borderLeftWidth) || 0;
        const borderTop = parseFloat(hostStyle.borderTopWidth) || 0;
        entry.surface.style.left = (clip.left - hostRect.left - borderLeft).toFixed(1) + 'px';
        entry.surface.style.top = (clip.top - hostRect.top - borderTop).toFixed(1) + 'px';
        entry.surface.style.width = clip.width.toFixed(1) + 'px';
        entry.surface.style.height = clip.height.toFixed(1) + 'px';
        entry.surface.style.right = 'auto';
        entry.surface.style.bottom = 'auto';
      }
      entry.surface.style.overflow = entry.kind === 'comments-list-layer' ? 'visible' : 'hidden';
      entry.canvas.style.opacity = String(frameOpacity);
      entry.fallback.style.opacity = '0';
      entry.fallbackActive = false;
      entry.surface.style.opacity = entry.hasDrawn ? '1' : '0';
      if (entry.lastSourceFrame === backgroundFrameSequence && entry.lastRectKey === rectKey) return;
      entry.attempts += 1;
      try {
        const dpr = Math.min(1, Math.max(0.5, Number(window.devicePixelRatio) || 1));
        const maxSide = 680;
        const scale = Math.min(dpr, maxSide / Math.max(clip.width, clip.height));
        const width = Math.max(1, Math.round(clip.width * scale));
        const height = Math.max(1, Math.round(clip.height * scale));
        if (entry.canvas.width !== width || entry.canvas.height !== height) {
          entry.canvas.width = width;
          entry.canvas.height = height;
          entry.lastWidth = width;
          entry.lastHeight = height;
        }
        const ctx = entry.context;
        ctx.clearRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        try { ctx.imageSmoothingQuality = 'medium'; } catch (_) {}
        ctx.filter = 'none';
        const sourceScaleX = backgroundCanvas.width / Math.max(1, window.innerWidth);
        const sourceScaleY = backgroundCanvas.height / Math.max(1, window.innerHeight);
        const sx = Math.max(0, clip.left * sourceScaleX);
        const sy = Math.max(0, clip.top * sourceScaleY);
        const sr = Math.min(backgroundCanvas.width, clip.right * sourceScaleX);
        const sb = Math.min(backgroundCanvas.height, clip.bottom * sourceScaleY);
        if (sr <= sx || sb <= sy) throw new Error('EmptyViewportCrop');
        ctx.drawImage(backgroundCanvas, sx, sy, sr - sx, sb - sy, 0, 0, width, height);

        // The player is only a backdrop. Expand the clear-out by 2 CSS px to remove
        // antialiased edge contours and guarantee that no ambient pixels sit over video.
        if ((entry.kind === 'player-container' || entry.kind === 'backdrop-sibling') && video && video.isConnected) {
          const painted = getPaintedVideoRect(video);
          if (painted) {
            const pad = 2;
            const left = Math.max(clip.left, painted.left - pad), top = Math.max(clip.top, painted.top - pad);
            const right = Math.min(clip.right, painted.right + pad), bottom = Math.min(clip.bottom, painted.bottom + pad);
            if (right > left && bottom > top) {
              const x = (left - clip.left) * width / clip.width;
              const y = (top - clip.top) * height / clip.height;
              const w = (right - left) * width / clip.width;
              const h = (bottom - top) * height / clip.height;
              ctx.clearRect(x, y, w, h);
            }
          }
        }

        // Parent surfaces must not double-paint nested panels or clipped comment lists.
        entries.forEach((childEntry) => {
          if (childEntry === entry || !entry.host.contains(childEntry.host)) return;
          const childClip = visibleClipRect(childEntry.host);
          const left = Math.max(clip.left, childClip.left), top = Math.max(clip.top, childClip.top);
          const right = Math.min(clip.right, childClip.right), bottom = Math.min(clip.bottom, childClip.bottom);
          if (right <= left || bottom <= top) return;
          const padX = Math.max(1, 2 * width / clip.width);
          const padY = Math.max(1, 2 * height / clip.height);
          const x = Math.max(0, (left - clip.left) * width / clip.width - padX);
          const y = Math.max(0, (top - clip.top) * height / clip.height - padY);
          const w = Math.min(width - x, (right - left) * width / clip.width + padX * 2);
          const h = Math.min(height - y, (bottom - top) * height / clip.height + padY * 2);
          ctx.clearRect(x, y, w, h);
        });
        entry.frames += 1;
        entry.hasDrawn = true;
        entry.lastSourceFrame = backgroundFrameSequence;
        entry.lastRectKey = rectKey;
        entry.lastClipRect = { left: clip.left, top: clip.top, width: clip.width, height: clip.height };
        entry.lastDrawAt = now;
        entry.surface.style.opacity = '1';
        entry.error = '';
      } catch (error) {
        entry.error = error && error.name ? error.name : String(error || 'CanvasDrawError');
        entry.surface.style.opacity = '0';
      }
    });
  }

  function drawBackground(video, now) {
    if (!backgroundContext) {
      backgroundCanvas.style.opacity = '0';
      lastBackgroundError = 'Canvas2DUnavailable';
      return;
    }
    if (!video || !video.isConnected || !video.videoWidth || !video.videoHeight) {
      backgroundCanvas.style.opacity = '0';
      return;
    }
    if (video.readyState < 2) {
      // readyState can briefly fall to HAVE_METADATA when TikTok swaps decoders.
      // Keep the last good Ambient frame for 1.8s instead of blanking every layer.
      if (lastBackgroundFrame && now - lastBackgroundFrame <= 1800) {
        backgroundCanvas.style.opacity = String(effectiveAmbientOpacity());
        return;
      }
      backgroundCanvas.style.opacity = '0';
      return;
    }
    // A paused video has no new frames to sample. Keep the last good image instead
    // of repeatedly sampling an opacity-zero/paused renderer or letting it time out.
    if (video.paused && lastBackgroundFrame && backgroundFrameSequence > 0) {
      lastBackgroundFrame = now;
      return;
    }
    // The shared full-window blur is rendered at the selected FPS (1–60).
    const targetFps = targetFpsValue();
    if (now - lastBackgroundFrame < (1000 / targetFps)) return;
    try {
      resizeBackgroundCanvas();
      const width = backgroundCanvas.width, height = backgroundCanvas.height;
      const scaleX = width / Math.max(1, window.innerWidth);
      const scaleY = height / Math.max(1, window.innerHeight);
      const blur = Math.max(0, Math.min(120, Number(config.blur) || 0));
      const brightness = Math.max(0, Math.min(2, Number(config.brightness) / 100));
      const saturation = Math.max(0, Math.min(2, Number(config.saturation) / 100));
      // Blur is applied once to this small shared frame, then copied to all cover layers.
      backgroundContext.clearRect(0, 0, width, height);
      backgroundContext.save();
      backgroundContext.filter = 'blur(' + (blur * Math.min(scaleX, scaleY)).toFixed(2) + 'px) brightness(' + brightness.toFixed(2) + ') saturate(' + saturation.toFixed(2) + ')';
      const mode = ['fullscreen', 'cover', 'stretch', 'contain'].includes(config.size_mode) ? config.size_mode : 'fullscreen';
      if (mode === 'stretch') {
        backgroundContext.drawImage(video, 0, 0, width, height);
      } else {
        let scale = mode === 'contain'
          ? Math.min(width / video.videoWidth, height / video.videoHeight)
          : Math.max(width / video.videoWidth, height / video.videoHeight);
        if (mode === 'cover') scale *= 1.12;
        const drawWidth = video.videoWidth * scale, drawHeight = video.videoHeight * scale;
        backgroundContext.drawImage(video, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      }
      backgroundContext.restore();
      const opacity = effectiveAmbientOpacity();
      backgroundCanvas.style.opacity = String(opacity);
      backgroundFallback.style.opacity = '0';
      lastBackgroundError = '';
      lastBackgroundFrame = now;
      backgroundFrameSequence += 1;
      frameCount += 1;
    } catch (error) {
      try { backgroundContext.restore(); } catch (_) {}
      lastBackgroundError = error && error.name ? error.name : 'CanvasDrawError';
      backgroundCanvas.style.opacity = '0';
      backgroundFallback.style.opacity = '0';
      coverEntries.forEach((entry) => { if (entry.surface) entry.surface.style.opacity = '0'; });
    }
  }

  // getPaintedVideoRect is defined above activeVideo() and also handles zero-size source boxes.
  function updateVideoShadow(video) {
    const opacity = Math.max(0, Math.min(1, Number(config.video_shadow_opacity) / 100));
    const blur = Math.max(0, Math.min(120, Number(config.video_shadow_blur) || 0));
    let globalShadow = '';
    let globalRadius = '0px';
    if (video && video.isConnected) {
      const videoRect = getPaintedVideoRect(video);
      const hostInfo = videoPlayerHost(video);
      const hostRect = hostInfo && hostInfo.rect ? hostInfo.rect : elementRect(video);
      if (videoRect && hostRect) {
        globalRadius = getComputedStyle(video).borderRadius || '0px';
        const letterboxed = videoRect.width >= hostRect.width * 0.86 && videoRect.height <= hostRect.height * 0.84;
        videoShadowMode = letterboxed ? 'letterbox-no-bottom-drop' : 'normal-offset';
        // A single geometry/style calculation feeds both visible planes, so the
        // sliders always affect the video underlay and the full-window background.
        globalShadow = letterboxed
          ? '0 -8px ' + blur.toFixed(1) + 'px rgba(0, 0, 0, ' + (opacity * 0.38).toFixed(3) + '), ' +
            '-5px 0 ' + blur.toFixed(1) + 'px rgba(0, 0, 0, ' + (opacity * 0.28).toFixed(3) + '), ' +
            '5px 0 ' + blur.toFixed(1) + 'px rgba(0, 0, 0, ' + (opacity * 0.28).toFixed(3) + ')'
          : '0 14px ' + blur.toFixed(1) + 'px ' + Math.max(0, blur * 0.22).toFixed(1) + 'px rgba(0, 0, 0, ' + opacity.toFixed(3) + '), ' +
            '0 3px ' + Math.max(1, blur * 0.48).toFixed(1) + 'px rgba(0, 0, 0, ' + (opacity * 0.82).toFixed(3) + ')';
      }
    }
    backgroundShadow.style.boxShadow = globalShadow || 'none';
    backgroundShadow.style.borderRadius = globalRadius;
    backgroundShadow.style.opacity = globalShadow && opacity > 0 && blur > 0 ? '1' : '0';

    let selected = null;
    if (video && video.isConnected) {
      coverEntries.forEach((entry) => {
        if (entry.kind === 'player-container' && entry.host && entry.host.isConnected && entry.host.contains(video)) {
          if (!selected || entry.depth < selected.depth) selected = entry;
        }
      });
    }
    coverEntries.forEach((entry) => {
      if (!entry.videoShadow) return;
      if (entry !== selected || !globalShadow) { entry.videoShadow.style.opacity = '0'; return; }
      const hostRect = entry.host.getBoundingClientRect();
      const videoRect = getPaintedVideoRect(video);
      if (!videoRect) { entry.videoShadow.style.opacity = '0'; return; }
      entry.videoShadow.style.left = (videoRect.left - hostRect.left).toFixed(1) + 'px';
      entry.videoShadow.style.top = (videoRect.top - hostRect.top).toFixed(1) + 'px';
      entry.videoShadow.style.width = Math.max(0, videoRect.width).toFixed(1) + 'px';
      entry.videoShadow.style.height = Math.max(0, videoRect.height).toFixed(1) + 'px';
      entry.videoShadow.style.borderRadius = globalRadius;
      entry.videoShadow.style.boxShadow = globalShadow;
      entry.videoShadow.style.opacity = opacity > 0 && blur > 0 ? '1' : '0';
    });
  }

  function updateLayout(video) {
    if (!video || !video.isConnected) { glow.style.opacity = '0'; backgroundShadow.style.opacity = '0'; lastRect = null; return; }
    const rect = getPaintedVideoRect(video);
    if (!rect || rect.width < 40 || rect.height < 40 || rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) {
      glow.style.opacity = '0'; backgroundShadow.style.opacity = '0'; lastRect = null; return;
    }
    const radiusText = getComputedStyle(video).borderRadius;
    const values = [rect.left, rect.top, rect.width, rect.height];
    let changed = !lastRect;
    if (lastRect) for (let i = 0; i < values.length; i += 1) if (Math.abs(values[i] - lastRect[i]) > 1.25) { changed = true; break; }
    if (changed) {
      const left = rect.left.toFixed(1) + 'px', top = rect.top.toFixed(1) + 'px';
      const width = rect.width.toFixed(1) + 'px', height = rect.height.toFixed(1) + 'px';
      glow.style.left = left; glow.style.top = top;
      glow.style.width = width; glow.style.height = height;
      backgroundShadow.style.left = left; backgroundShadow.style.top = top;
      backgroundShadow.style.width = width; backgroundShadow.style.height = height;
      lastRect = values;
    }
    if (radiusText) {
      glow.style.borderRadius = radiusText;
      backgroundShadow.style.borderRadius = radiusText;
    }
    glow.style.transitionDuration = Math.max(120, 520 / Math.max(0.25, Number(config.animation_speed) || 1)).toFixed(0) + 'ms';
  }
  function targetFpsValue() { return Math.min(60, Math.max(1, Number(config.fps) || 8)); }
  function scheduleTick() {
    if (stopped || rafId || frameTimerId) return;
    if (document.visibilityState === 'hidden') {
      frameTimerId = window.setTimeout(() => {
        frameTimerId = 0;
        if (!stopped) rafId = requestAnimationFrame(tick);
      }, 1000);
      return;
    }
    const interval = 1000 / targetFpsValue();
    const elapsed = performance.now() - lastTickAt;
    const delay = Math.max(0, interval - elapsed);
    if (delay > 2) {
      frameTimerId = window.setTimeout(() => {
        frameTimerId = 0;
        if (!stopped) rafId = requestAnimationFrame(tick);
      }, delay);
    } else {
      rafId = requestAnimationFrame(tick);
    }
  }
  function tick(now) {
    rafId = 0;
    if (stopped) return;
    if (document.visibilityState !== 'hidden') {
      lastTickAt = now;
      const layoutInterval = 1000 / targetFpsValue();
      if (now - lastLayout >= layoutInterval) {
        const candidateVideo = activeVideo();
        if (candidateVideo) {
          const identity = identityFor(candidateVideo);
          if (identity !== currentIdentity) {
            currentIdentity = identity;
            blockedIdentity = '';
            lastColor = null;
            lastScan = 0;
            // Do not discard the previous good frame while TikTok swaps the
            // decoder for the next SPA video. drawBackground keeps it briefly.
            lastShadow = '';
            lastCanvasError = '';
            lastBackgroundError = '';
            // Reuse connected cover surfaces while switching SPA videos.
            coverEntries.forEach((entry) => { entry.lastSourceFrame = -1; entry.lastRectKey = ''; });
            lastCoverScan = 0;
          }
          currentVideo = candidateVideo;
          lastVideoCandidateAt = now;
        } else if (currentVideo && currentVideo.isConnected &&
                   currentVideo.videoWidth > 0 && currentVideo.videoHeight > 0 &&
                   (currentVideo.paused || currentVideo.ended || now - lastVideoCandidateAt < 5000)) {
          // Keep the selected element during short decoder stalls (readyState 1).
          // The last valid frame remains visible; this avoids an Ambient Light flash-off.
        } else {
          currentVideo = null;
          currentIdentity = '';
          blockedIdentity = '';
          lastColor = null;
          lastRect = null;
          lastShadow = '';
          backgroundCanvas.style.opacity = '0';
          backgroundFallback.style.opacity = '0';
          glow.style.opacity = '0';
          coverEntries.forEach((entry) => {
            if (entry.surface) entry.surface.style.opacity = '0';
            if (entry.videoShadow) entry.videoShadow.style.opacity = '0';
          });
        }
        updateLayout(currentVideo);
        updateVideoShadow(currentVideo);
        lastLayout = now;
      }
      drawBackground(currentVideo, now);
      drawCoverCanvases(currentVideo, now);
      if (now - lastCoverScan >= 1200) {
        if (currentVideo) scanAndCoverTikTokUnderlay(currentVideo);
        scanAndCoverCommentsPanel(currentVideo);
        scanAndCoverCommentItems();
        scanAndStyleVideoControls();
        if (currentVideo) updateVideoShadow(currentVideo);
        lastCoverScan = now;
      }
      const interval = Math.max(250, Number(config.analysis_interval) || 500);
      if (currentVideo && now - lastScan >= interval) {
        lastScan = now;
        if (config.color_mode === 'fixed') { lastColor = fallbackColor(); report('fixed'); }
        else {
          const sampled = sampleVideo(currentVideo, currentIdentity);
          if (sampled) {
            const speed = Math.max(0.25, Math.min(2.5, Number(config.animation_speed) || 1));
            lastColor = mixColor(lastColor, sampled, Math.min(0.8, 0.22 * speed)); report('active');
          } else if (blockedIdentity === currentIdentity || !sampleContext || currentVideo.readyState < 2) {
            if (!lastColor) lastColor = fallbackColor();
            report('fallback');
          }
        }
        if (lastColor) { updateColorEffects(lastColor); updateCoverFallbacks(); }
      }
      if (!currentVideo) report('waiting');
    }
    scheduleTick();
  }

  function refresh() {
    lastTickAt = 0;
    currentIdentity = ''; blockedIdentity = ''; lastColor = null; lastRect = null;
    lastShadow = ''; lastScan = 0; lastBackgroundFrame = 0; lastCanvasError = ''; lastBackgroundError = '';
    lastCoverScan = 0;
    lastCoverFrameDrawn = -1;
    lastCoverLayoutDrawAt = 0;
    openSearchRootsDiscoveredAt = 0;
    coverEntries.forEach((entry) => { entry.lastSourceFrame = -1; entry.lastRectKey = ''; });
    backgroundCanvas.style.opacity = '0';
  }
  function update(next) {
    const previousControlSettings = [config.hide_video_arrow_backgrounds_v2, config.hide_more_icon_background_v2];
    const previousFps = targetFpsValue();
    Object.assign(config, next || {});
    config.fps = Math.min(60, Math.max(1, Number(config.fps) || 8));
    if (targetFpsValue() !== previousFps) {
      if (frameTimerId) { window.clearTimeout(frameTimerId); frameTimerId = 0; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      lastTickAt = 0;
      scheduleTick();
    }
    if (previousControlSettings[0] !== config.hide_video_arrow_backgrounds_v2 || previousControlSettings[1] !== config.hide_more_icon_background_v2) scanAndStyleVideoControls();
    styleBackground();
    coverEntries.forEach((entry) => { entry.lastSourceFrame = -1; entry.lastRectKey = ''; });
    if (config.comments_enabled === false) {
      removeCoverKind('comments-panel');
      removeCoverKind('comments-transition-layer');
      removeCoverKind('comments-content-layer');
      removeCoverKind('comments-list-layer');
      removeCoverKind('comments-item');
      activeCommentPaintHosts = new Set();
      restoreUnusedCommentPaintOverrides(activeCommentPaintHosts);
      restoreCommentBackdropOverrides(new Set());
      disconnectCommentsMutationObserver();
      lastCommentsPanelRoot = null;
    } else { scanAndCoverCommentsPanel(currentVideo); scanAndCoverCommentItems(); }
    scanAndStyleVideoControls();
    updateVideoShadow(currentVideo);
    if (config.color_mode === 'fixed') { lastColor = fallbackColor(); updateColorEffects(lastColor); updateCoverFallbacks(); report('fixed'); }
    else if (lastColor && currentVideo && blockedIdentity !== currentIdentity) { lastShadow = ''; updateColorEffects(lastColor); updateCoverFallbacks(); }
    else if (blockedIdentity === currentIdentity && currentIdentity) { lastColor = fallbackColor(); lastShadow = ''; updateColorEffects(lastColor); updateCoverFallbacks(); report('fallback'); }
    if (config.enabled === false) stop();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (frameTimerId) window.clearTimeout(frameTimerId);
    disconnectCommentsMutationObserver();
    lastCommentsPanelRoot = null;
    restoreCoverHosts();
    restoreUnusedCommentPaintOverrides(new Set());
    restoreCommentBackdropOverrides(new Set());
    activeCommentPaintHosts = new Set();
    restoreUnusedControlOverrides(arrowControlPaintOverrides, new Set(), 'data-octo-ambient-arrow-clear');
    restoreUnusedControlOverrides(moreControlPaintOverrides, new Set(), 'data-octo-ambient-more-clear');
    restoreShadowPseudoStyles();
    if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
    if (uiRoot && uiRootOriginal) {
      if (uiRootOriginal.position) uiRoot.style.setProperty('position', uiRootOriginal.position, uiRootOriginal.positionPriority);
      else uiRoot.style.removeProperty('position');
      if (uiRootOriginal.zIndex) uiRoot.style.setProperty('z-index', uiRootOriginal.zIndex, uiRootOriginal.zIndexPriority);
      else uiRoot.style.removeProperty('z-index');
    }
    try { sampleCanvas.width = 1; sampleCanvas.height = 1; backgroundCanvas.width = 1; backgroundCanvas.height = 1; } catch (_) {}
    if (globalThis.__octoAmbientLightController === controller) globalThis.__octoAmbientLightController = null;
  }
  const controller = { __octoAmbientLightBuild: '1.0.0', update: update, stop: stop, refresh: refresh };
  globalThis.__octoAmbientLightController = controller;
  styleBackground();
  if (!config.enabled) { stop(); return { ok: true, enabled: false }; }
  scheduleTick();
  return { ok: true, enabled: true };
})()`;

const PAGE_STOP_CODE = String.raw`return (() => {
  const controller = globalThis.__octoAmbientLightController;
  if (controller && typeof controller.stop === 'function') controller.stop();
  const layer = document.getElementById('octo-ambient-light-layer');
  if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
  return true;
})()`;

async function applyPageSettings() {
  if (!active || !pageReady) return;
  try {
    if (!currentSettings.enabled) {
      await octo.page.run(PAGE_STOP_CODE);
      if (pageCssInstalled) {
        await octo.page.removeCSS(STYLE_ID).catch(() => {});
        pageCssInstalled = false;
      }
      await setPanelStatus('Выключено');
      return;
    }
    await ensurePageCss();
    const result = await octo.page.run(PAGE_APPLY_CODE, { settings: currentSettings });
    if (result && result.ok) {
      await setPanelStatus(currentSettings.color_mode === 'fixed' ? 'Фиксированный цвет' : 'Поиск видеоплеера');
    }
  } catch (error) {
    octo.log('[Ambient Light] Ошибка применения эффекта:', error);
    await setPanelStatus('Нет доступа к странице — проверьте разрешение page:script');
  }
}


async function openSettings() {
  try {
    await octo.ui.window.open({
      id: WINDOW_ID,
      file: 'panel.html',
      title: 'Ambient Light',
      width: 430,
      height: 720,
      minWidth: 360,
      minHeight: 560,
      resizable: true,
      closeOnEscape: true,
    });
  } catch (error) {
    octo.log('[Ambient Light] Не удалось открыть настройки:', error);
    await octo.notify('Не удалось открыть панель Ambient Light. Проверьте разрешение ui:window.');
  }
}

async function handlePanelMessage(event) {
  if (!event || event.id !== WINDOW_ID || !event.data || typeof event.data !== 'object') return;
  const data = event.data;
  if (data.type === 'ready') {
    await sendPanelState();
    return;
  }
  if (data.type !== 'setting') return;
  const key = String(data.key || '');
  if (!(key in DEFAULTS)) return;

  let value = data.value;
  if (key === 'enabled' || key === 'comments_enabled' || key === 'hide_video_arrow_backgrounds_v2' || key === 'hide_more_icon_background_v2') {
    value = Boolean(value);
  } else if (key === 'color_mode') {
    value = value === 'fixed' ? 'fixed' : 'auto';
  } else if (key === 'fixed_color') {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) return;
  } else if (key in NUMERIC_RANGES) {
    const range = NUMERIC_RANGES[key];
    value = clamp(value, range[0], range[1]);
  }
  try {
    await octo.settings.set(key, value);
    currentSettings[key] = value;
    await applyPageSettings();
    await sendPanelState();
  } catch (error) {
    octo.log('[Ambient Light] Ошибка сохранения настройки ' + key + ':', error);
  }
}

async function activate() {
  if (active) return;
  active = true;
  readSettings();
  try {
    try {
      const appState = await octo.app.getState();
      pageReady = Boolean(appState && typeof appState.pageUrl === 'string' && appState.pageUrl.includes('tiktok.com'));
    } catch (_) {
      pageReady = false;
    }
    try {
      offWindowMessage = octo.ui.window.onMessage(handlePanelMessage);
      offWindowClose = octo.ui.window.onClose((event) => {
        if (event && event.id === WINDOW_ID) octo.log('[Ambient Light] Панель настроек закрыта.');
      });
    } catch (error) {
      octo.log('[Ambient Light] События окна недоступны:', error);
    }
    try {
      offPageMessage = octo.page.onMessage('ambient-light-status', (payload) => {
        const labels = {
          active: 'Подсветка активна',
          fallback: 'Canvas недоступен — запасной цвет',
          fixed: 'Фиксированный цвет',
          waiting: 'Ожидание видеоплеера',
          disabled: 'Выключено',
        };
        void setPanelStatus(labels[payload && payload.status] || 'Ambient Light работает');
      });
      offVideoChange = octo.page.onVideoChange(() => {
        if (!active || !currentSettings.enabled || !pageReady) return;
        octo.page.run(
          `const controller = globalThis.__octoAmbientLightController; if (controller && typeof controller.refresh === 'function') controller.refresh(); return true;`,
        ).catch((error) => octo.log('[Ambient Light] Не удалось обновить видео:', error));
      });
    } catch (error) {
      octo.log('[Ambient Light] События видеоплеера недоступны:', error);
    }

    await octo.commands.add({
      id: COMMAND_ID,
      title: 'Настройки Ambient Light',
      description: 'Открыть панель управления подсветкой видео.',
      run: openSettings,
    });
    await octo.ui.panelRow({
      id: ROW_ID,
      label: 'Настройки Ambient Light',
      description: 'Размытое видео на фоне и параметры эффекта.',
      run: openSettings,
    });


    await applyPageSettings();
  } catch (error) {
    octo.log('[Ambient Light] Ошибка активации:', error);
  }
}

async function deactivate() {
  if (!active) return;
  active = false;
  pageReady = false;
  try {
    await octo.page.run(PAGE_STOP_CODE).catch(() => {});
    await octo.page.removeCSS(STYLE_ID).catch(() => {});
  } catch (_) {}
  pageCssInstalled = false;
  if (offWindowMessage) offWindowMessage();
  if (offWindowClose) offWindowClose();
  if (offPageMessage) offPageMessage();
  if (offVideoChange) offVideoChange();
  offWindowMessage = offWindowClose = offPageMessage = offVideoChange = null;
  await octo.commands.remove(COMMAND_ID).catch(() => {});
  await octo.ui.removePanelRow(ROW_ID).catch(() => {});
  await octo.ui.window.close(WINDOW_ID).catch(() => {});
}

function onPageReady() {
  pageReady = true;
  pageCssInstalled = false;
  void applyPageSettings();
}

function onSettingsChanged(values) {
  currentSettings = normalizeSettings(values);
  void applyPageSettings();
  void sendPanelState();
}

offActivate = octo.onActivate(activate);
offDeactivate = octo.onDeactivate(deactivate);
offPageReady = octo.onPageReady(onPageReady);
offPageNavigate = octo.onPageNavigate(onPageReady);
offSettingsChange = octo.onSettingsChange(onSettingsChanged);
