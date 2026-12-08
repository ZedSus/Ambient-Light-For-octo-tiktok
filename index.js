'use strict';

/* TikTok Octo Ambient Light — Octo Plugin API v1. */
const PLUGIN_ID = 'app.octo.ambient-light';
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
  analysis_interval: 500,
  fps: 20,
  size_mode: 'fullscreen',
  shadows_enabled: true,
  video_shadow_enabled: true,
  backdrop_shadow_enabled: true,
  shadow_opacity: 68,
  shadow_blur: 36,
  comments_enabled: true,
  dimming_mode: 'off',
  background_dimming: 22,
  backdrop_dimming: 22,
  comments_dimming: 22,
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
  shadow_opacity: [0, 100],
  shadow_blur: [0, 120],
  background_dimming: [0, 80],
  backdrop_dimming: [0, 80],
  comments_dimming: [0, 80],
});

let active = false;
let currentSettings = { ...DEFAULTS };
let currentThemeColor = '#8d7cff';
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
let offThemeChange = null;

function clamp(value, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.min(max, Math.max(min, number));
}

function extractThemeColor(theme) {
  const tokens = theme && theme.tokens && typeof theme.tokens === 'object' ? theme.tokens : {};
  const preferred = theme && theme.dark
    ? ['primaryContainer', 'primary', 'secondaryContainer', 'secondary', 'tertiary']
    : ['primary', 'primaryContainer', 'secondary', 'secondaryContainer', 'tertiary'];
  const normalized = new Map(Object.entries(tokens).map(([key, value]) => [String(key).replace(/[-_\s]/g, '').toLowerCase(), value]));
  const candidates = preferred.map((name) => normalized.get(name.toLowerCase()));
  for (const [key, value] of Object.entries(tokens)) if (/primary|secondary|tertiary|accent/i.test(key)) candidates.push(value);
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const color = candidate.trim();
    if (/^#[0-9a-f]{3,8}$/i.test(color) || /^(rgb|hsl|hwb|lab|lch|oklab|oklch|color)\(/i.test(color)) return color;
  }
  return '#8d7cff';
}

async function refreshThemeColor(theme) {
  try { currentThemeColor = extractThemeColor(theme || await octo.theme.get()); }
  catch (error) { octo.log('[Ambient Light] Не удалось получить цвет темы Octo:', error); }
  return currentThemeColor;
}

function normalizeSettings(values) {
  const source = values && typeof values === 'object' ? values : {};
  const next = { ...DEFAULTS };

  // Plugin activation itself is managed by TikTok Octo; there is no duplicate panel switch.
  next.enabled = true;
  for (const [key, range] of Object.entries(NUMERIC_RANGES)) {
    next[key] = clamp(source[key] ?? DEFAULTS[key], range[0], range[1]);
  }
  next.size_mode = ['fullscreen', 'cover', 'stretch', 'contain'].includes(source.size_mode) ? source.size_mode : DEFAULTS.size_mode;
  next.shadows_enabled = typeof source.shadows_enabled === 'boolean' ? source.shadows_enabled : DEFAULTS.shadows_enabled;
  next.video_shadow_enabled = typeof source.video_shadow_enabled === 'boolean' ? source.video_shadow_enabled : DEFAULTS.video_shadow_enabled;
  next.backdrop_shadow_enabled = typeof source.backdrop_shadow_enabled === 'boolean' ? source.backdrop_shadow_enabled : DEFAULTS.backdrop_shadow_enabled;
  next.comments_enabled = typeof source.comments_enabled === 'boolean' ? source.comments_enabled : DEFAULTS.comments_enabled;
  next.dimming_mode = ['off', 'black', 'theme'].includes(source.dimming_mode)
    ? source.dimming_mode
    : (source.dimming_enabled === true ? 'black' : DEFAULTS.dimming_mode);
  return next;
}

function readSettings() {
  currentSettings = normalizeSettings(octo.settings.get());
}

async function migrateFpsDefault() {
  const marker = 'fps-default-20-migrated';
  try {
    if (await octo.storage.get(marker)) return;
    const stored = octo.settings.get();
    // 8 FPS was the previous built-in default. Move that legacy default to 20
    // once, while preserving any other value the user had explicitly selected.
    if (stored && Number(stored.fps) === 8) await octo.settings.set('fps', 20);
    await octo.storage.set(marker, true);
  } catch (error) {
    octo.log('[Ambient Light] Не удалось обновить значение FPS по умолчанию:', error);
  }
}

async function sendPanelState() {
  try {
    const open = await octo.ui.window.isOpen(WINDOW_ID);
    if (!open) return;
    await octo.ui.window.postMessage(WINDOW_ID, {
      type: 'state',
      settings: currentSettings,
      status: panelStatus,
      themeColor: currentThemeColor,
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
  const incomingThemeColor = args && typeof args.themeColor === 'string' ? args.themeColor : '#8d7cff';
  const existing = globalThis.__octoAmbientLightController;
  if (existing && existing.__octoAmbientLightBuild === '1.0.2-performance-optimized-20261208') {
    existing.update(incoming, incomingThemeColor);
    return { ok: true, updated: true, controllerBuild: '1.0.2-performance-optimized-20261208' };
  }
  // A page controller survives plugin-file updates while TikTok stays open.
  // Never keep an older closure: stop it cleanly and install this build.
  if (existing && typeof existing.stop === 'function') {
    try { existing.stop(); } catch (_) {}
  }

  const defaults = {
    enabled: true, brightness: 100, blur: 42, opacity: 78, saturation: 135,
    glow_intensity: 70, animation_speed: 1,
    analysis_interval: 500, fps: 20, size_mode: 'fullscreen',
    shadows_enabled: true, video_shadow_enabled: true,
    backdrop_shadow_enabled: true, shadow_opacity: 68, shadow_blur: 36,
    comments_enabled: true,
    dimming_mode: 'off', background_dimming: 22, backdrop_dimming: 22, comments_dimming: 22,
    theme_dimming_color: '#8d7cff'
  };
  const config = Object.assign({}, defaults, incoming, { enabled: true, theme_dimming_color: incomingThemeColor });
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
  let cachedDetailVideo = null;
  let currentIdentity = '';
  let videoDomObserver = null;
  let lastVideoDomMutationAt = 0;
  let observedCurrentVideo = null;
  let currentVideoMediaHandler = null;
  let currentHref = window.location.href;
  let forceVideoReselect = true;
  let lastVideoCandidateAt = 0;
  let lastVideoSelectionScanAt = 0;
  let videoCandidateCount = 0;
  let blockedIdentity = '';
  let lastColor = null;
  let lastStatus = '';
  let lastRect = null;
  let lastShadowRect = null;
  let shadowVisible = false;
  let lastVideoShadowRect = null;
  let videoShadowVisible = false;
  let frameStamp = 0;
  let paintedRectCache = null;
  let detailRouteCache = null;
  let lastDrawnIdentity = '';
  let lastDrawnTime = -1;
  let watchdogId = 0;
  let lastCanvasError = '';
  let lastBackgroundError = '';
  let backgroundBlockedIdentity = '';
  let backgroundRetryAt = 0;
  let frameCount = 0;
  let lastImageScanAt = 0;
  let lastPlayerStripScanAt = 0;
  let lastLayerHostCheckAt = 0;
  let ambientImageCache = [];
  let ambientImageCacheAt = 0;
  let ambientImageCacheRoute = '';
  let ambientImageCacheViewport = '';
  let ambientImageCacheDirty = true;
  const AMBIENT_IMAGE_SCAN_INTERVAL_MS = 900;
  const playerStripMarkerValues = new Map();
  let lastImageGlowCount = 0;
  let lastPhotoSource = '';
  let lastPhotoDrawAt = 0;
  let commentsRefreshTimeout = 0;
  let commentsScrollRefreshTimeout = 0;
  let lastObservedVideoTime = 0;
  let shadowedVideo = null;
  const imageGlowEntries = new Map();
  const imageGlowHostEntries = new Map();
  const videoShadowStyle = new WeakMap();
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
  try { backgroundContext = backgroundCanvas.getContext('2d', { alpha: false, desynchronized: true }); } catch (_) { backgroundContext = null; }
  const backgroundShadow = document.createElement('div');
  backgroundShadow.id = 'octo-ambient-light-background-shadow';
  backgroundShadow.className = 'octo-ambient-light-background-shadow';
  backgroundShadow.setAttribute('aria-hidden', 'true');
  const staleVideoShadow = document.getElementById('octo-ambient-light-video-shadow');
  if (staleVideoShadow && staleVideoShadow.parentNode) staleVideoShadow.parentNode.removeChild(staleVideoShadow);
  const videoShadow = document.createElement('div');
  videoShadow.id = 'octo-ambient-light-video-shadow';
  videoShadow.className = 'octo-ambient-light-video-shadow';
  videoShadow.setAttribute('aria-hidden', 'true');
  layer.appendChild(backgroundFallback);
  layer.appendChild(backgroundCanvas);
  const layerHost = document.body || document.documentElement;
  if (layerHost.firstChild) layerHost.insertBefore(layer, layerHost.firstChild);
  else layerHost.appendChild(layer);
  // A single, video-sized fixed element avoids a second full-viewport
  // compositing plane. It is pointer-transparent and paints only its shadow.
  // Keep the shadow planes as direct children of <html>, not <body> or the
  // TikTok app root. TikTok can apply transforms, containment and overflow rules
  // to body/app wrappers; those must not clip or reposition a viewport shadow.
  const shadowHost = document.documentElement || document.body;
  shadowHost.appendChild(backgroundShadow);
  shadowHost.appendChild(videoShadow);
  videoShadow.style.setProperty('position', 'fixed', 'important');
  videoShadow.style.setProperty('z-index', '2147482990', 'important');
  videoShadow.style.setProperty('display', 'block', 'important');
  videoShadow.style.setProperty('visibility', 'visible', 'important');
  videoShadow.style.setProperty('overflow', 'visible', 'important');
  videoShadow.style.setProperty('pointer-events', 'none', 'important');
  videoShadow.style.setProperty('background', 'transparent', 'important');
  videoShadow.style.setProperty('border', '0', 'important');
  videoShadow.style.setProperty('outline', '0', 'important');
  videoShadow.style.setProperty('filter', 'none', 'important');
  videoShadow.style.setProperty('transform', 'none', 'important');
  videoShadow.style.setProperty('contain', 'none', 'important');
  videoShadow.style.setProperty('clip-path', 'none', 'important');
  videoShadow.style.setProperty('opacity', '0', 'important');
  videoShadow.style.setProperty('box-sizing', 'border-box', 'important');
  videoShadow.style.setProperty('transition', 'opacity 100ms linear', 'important');
  backgroundShadow.style.setProperty('position', 'fixed', 'important');
  backgroundShadow.style.setProperty('z-index', '2147482989', 'important');
  backgroundShadow.style.setProperty('clip-path', 'none', 'important');
  backgroundShadow.style.setProperty('overflow', 'visible', 'important');
  backgroundShadow.style.setProperty('pointer-events', 'none', 'important');
  backgroundShadow.style.setProperty('transform', 'none', 'important');
  backgroundShadow.style.setProperty('contain', 'none', 'important');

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
  let activeCommentPaintHosts = new Set();
  let lastCommentsPanelScanAt = 0;
  let lastValidCommentsPanelAt = 0;
  let lastCommentsListScanAt = 0;
  let lastCommentsPanelRoot = null;
  let commentMutationObserver = null;
  let commentObservedRoot = null;
  let commentObservedRoots = new Set();
  let commentShadowRootsDirty = true;
  let commentScopedRootsDirty = true;
  let commentScopedRootsCache = new WeakMap();
  let openSearchRoots = [document];
  // Retain only nodes which could plausibly be a navigation/comments edge panel.
  // Keeping every node from querySelectorAll('*') made the geometry fallback scan
  // thousands of irrelevant elements on every comments refresh.
  let openSearchElements = [];
  let openSearchRootsDiscoveredAt = 0;
  const OPEN_EDGE_CANDIDATE_SELECTOR = [
    'nav', 'aside', '[role="navigation"]', '[role="complementary"]', '[role="dialog"]',
    '[data-e2e*="comment" i]', '[data-e2e*="sidebar" i]', '[data-e2e*="navigation" i]',
    '[class*="comment" i]', '[class*="sidebar" i]', '[class*="sidenav" i]',
    '[class*="navigation" i]', '[class*="drawer" i]', '[class*="panel" i]'
  ].join(',');
  const shadowPseudoStyleNodes = new Map();
  let edgeSearchDiagnostics = { comments: null };
  const COMMENT_PANEL_GRACE_MS = 650;
  const COMMENTS_PANEL_SCAN_INTERVAL_MS = 1100;
  const COMMENTS_LIST_SCAN_INTERVAL_MS = 1500;

  function refreshOpenSearchRoots(force = false) {
    const now = performance.now();
    const staleRoot = openSearchRoots.some((root) => root !== document && (!root.host || !root.host.isConnected));
    if (!force && !staleRoot && openSearchRootsDiscoveredAt && now - openSearchRootsDiscoveredAt < 45000) return;
    const roots = [document];
    const seenRoots = new Set(roots);
    const candidates = [];
    let cursor = 0;
    let inspected = 0;
    while (cursor < roots.length && inspected < 16000) {
      const current = roots[cursor++];
      let nodes;
      try { nodes = current.querySelectorAll('*'); } catch (_) { continue; }
      // Iterate the live NodeList directly: don't allocate and retain a second
      // array containing the entire TikTok DOM.
      for (let i = 0; i < nodes.length && inspected < 16000; i += 1) {
        const element = nodes[i];
        inspected += 1;
        const shadow = element.shadowRoot;
        if (shadow && shadow.mode === 'open' && !seenRoots.has(shadow)) {
          seenRoots.add(shadow);
          roots.push(shadow);
        }
        if (candidates.length < 2400) {
          try { if (element.matches(OPEN_EDGE_CANDIDATE_SELECTOR)) candidates.push(element); } catch (_) {}
        }
      }
    }
    openSearchRoots = roots;
    openSearchElements = candidates;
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
    if (!roots || commentScopedRootsDirty) {
      roots = [scope];
      const seenRoots = new Set(roots);
      let cursor = 0;
      let inspected = 0;
      while (cursor < roots.length && inspected < 3600) {
        const root = roots[cursor++];
        let all;
        try { all = root.querySelectorAll('*'); } catch (_) { all = []; }
        for (let i = 0; i < all.length && inspected < 3600; i += 1) {
          const element = all[i];
          inspected += 1;
          const shadow = element.shadowRoot;
          if (shadow && shadow.mode === 'open' && !seenRoots.has(shadow)) {
            seenRoots.add(shadow);
            roots.push(shadow);
          }
        }
        const ownShadow = root.shadowRoot;
        if (ownShadow && ownShadow.mode === 'open' && !seenRoots.has(ownShadow)) {
          seenRoots.add(ownShadow);
          roots.push(ownShadow);
        }
      }
      commentScopedRootsCache.set(scope, roots);
      commentScopedRootsDirty = false;
    }
    const found = new Set();
    for (const root of roots) {
      let nodes;
      try { nodes = root.querySelectorAll(selector); } catch (_) { nodes = []; }
      for (let i = 0; i < nodes.length; i += 1) {
        found.add(nodes[i]);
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
    // 30 spatial samples retain broad vertical/edge coverage while reducing
    // repeated elementsFromPoint and ancestor geometry work.
    const yFractions = [0.12, 0.30, 0.50, 0.70, 0.88];
    const xOffsets = [2, 16, 40, 88, 152, 224];
    const stats = new Map();
    const samples = [];
    let sampleIndex = 0;
    for (let row = 0; row < yFractions.length; row += 1) {
      for (let col = 0; col < xOffsets.length; col += 1) {
        const x = side === 'left' ? xOffsets[col] : vw - xOffsets[col];
        const y = Math.round(vh * yFractions[row]);
        const px = Math.max(0, Math.min(vw - 1, Math.round(x)));
        let stack = [];
        try { stack = document.elementsFromPoint(px, y).slice(0, 4); } catch (_) {}
        const sample = { index: sampleIndex, row, col, x: px, y, stackCount: stack.length };
        samples.push(sample);
        for (const hit of stack) {
          let node = hit;
          for (let depth = 0; node && depth < 10; depth += 1, node = parentAcrossOpenRoot(node)) {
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
    style.textContent = '[data-octo-ambient-comment-stable="1"]{transition:none!important;animation:none!important;}[data-octo-ambient-comment-clear="1"]{background:transparent!important;background-color:transparent!important;background-image:none!important;box-shadow:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;transition-property:transform,opacity,left,right,top,bottom,width,height,max-width,max-height!important;}[data-octo-ambient-comment-clear="1"]::before,[data-octo-ambient-comment-clear="1"]::after{background:transparent!important;background-color:transparent!important;background-image:none!important;border-color:transparent!important;outline:none!important;box-shadow:none!important;filter:none!important;}[data-octo-ambient-comment-backdrop="1"]{background:transparent!important;background-color:transparent!important;background-image:none!important;transition-property:transform,opacity,left,right,top,bottom,width,height,max-width,max-height!important;}[data-octo-ambient-comment-backdrop="1"]::before,[data-octo-ambient-comment-backdrop="1"]::after{background:transparent!important;background-color:transparent!important;background-image:none!important;}';
    try { styleHost.appendChild(style); shadowPseudoStyleNodes.set(root, style); } catch (_) {}
  }
  function restoreShadowPseudoStyles() {
    shadowPseudoStyleNodes.forEach((style) => { try { if (style && style.parentNode) style.parentNode.removeChild(style); } catch (_) {} });
    shadowPseudoStyleNodes.clear();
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
  // One opaque base is shared by the fullscreen background and every DOM cover.
  // This prevents different parent backgrounds from tinting otherwise identical
  // semi-transparent Canvas copies in different ways.
  function sharedBaseRgb() {
    const candidates = [
      document.querySelector('[class*="BaseBodyContainer"]'),
      document.querySelector('[class*="DivShareLayoutBase"]'),
      document.querySelector('#main-content-explore_page'),
      document.body,
      document.documentElement,
      uiRoot
    ];
    for (const element of candidates) {
      if (!element) continue;
      const color = parseComputedRgb(getComputedStyle(element).backgroundColor);
      if (color && color.a >= 0.98) return { r: color.r, g: color.g, b: color.b };
    }
    // Matches the opaque base measured on the supplied TikTok page if every
    // outer layout surface is transparent.
    return { r: 14, g: 21, b: 10 };
  }
  function rgbCss(color) {
    return 'rgb(' + Math.round(color.r) + ', ' + Math.round(color.g) + ', ' + Math.round(color.b) + ')';
  }
  function fallbackCompositeColor() {
    const base = sharedBaseRgb();
    const source = lastColor || fallbackColor();
    const amount = effectiveAmbientOpacity();
    return {
      r: Math.round(base.r + (source.r - base.r) * amount),
      g: Math.round(base.g + (source.g - base.g) * amount),
      b: Math.round(base.b + (source.b - base.b) * amount)
    };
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
    let context = null;
    try { context = canvas.getContext('2d', { alpha: true, desynchronized: true }); } catch (_) { context = null; }
    surface.style.opacity = '0';
    fallback.style.opacity = '0';
    canvas.style.opacity = '0';
    surface.appendChild(fallback);
    surface.appendChild(canvas);
    // Placing it first allows normal player content (video, controls, captions) to paint above it.
    host.insertBefore(surface, host.firstChild);

    const entry = { host, surface, fallback, canvas, context, kind, depth, original, childStyles: new Map(), lastWidth: 0, lastHeight: 0, lastDrawAt: 0, lastSourceFrame: -1, lastRectKey: '', lastClipRect: null, frames: 0, attempts: 0, hasDrawn: false, error: '' };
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
      '[class*="DivCommentObjectWrapper"]', '[class*="DivCommentItemWrapper"]',
      '[class*="DivVirtualItemContainer"]', '[class*="DivCommentBarContainer"]',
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
    commentScopedRootsDirty = true;
    commentScopedRootsCache = new WeakMap();
  }
  function isOwnAmbientMutationNode(node) {
    if (!node || node.nodeType !== 1) return false;
    try {
      return node.id === layer.id || node.classList.contains('octo-ambient-light-cover-surface') ||
        node.classList.contains('octo-ambient-light-cover-canvas') ||
        node.classList.contains('octo-ambient-light-cover-fallback') ||
        Boolean(node.closest('#' + layer.id + ', .octo-ambient-light-cover-surface'));
    } catch (_) { return false; }
  }
  function scheduleCommentsMutationRescan(records) {
    if (!records || !records.length) return;
    let panelRelevant = false;
    let listRelevant = false;
    let foundOpenShadowRoot = false;
    const hasOpenShadowRoot = (node) => {
      if (!node || node.nodeType !== 1) return false;
      try {
        if (node.shadowRoot && node.shadowRoot.mode === 'open') return true;
        if (!node.querySelector) return false;
        const descendants = node.querySelectorAll('*');
        for (let i = 0; i < descendants.length && i < 120; i += 1) {
          const shadow = descendants[i].shadowRoot;
          if (shadow && shadow.mode === 'open') return true;
        }
      } catch (_) {}
      return false;
    };
    for (const record of records) {
      if (!record || isOwnAmbientMutationNode(record.target)) continue;
      const target = record.target;
      if (record.type === 'attributes') {
        if (isCommentListNode(target)) listRelevant = true;
        else if (isCommentUiNode(target)) panelRelevant = true;
      } else if (record.type === 'childList') {
        if (target && target.nodeType === 1 && isCommentListNode(target)) listRelevant = true;
        const groups = [record.addedNodes, record.removedNodes];
        for (const group of groups) {
          if (!group) continue;
          for (let i = 0; i < group.length; i += 1) {
            const node = group[i];
            if (isOwnAmbientMutationNode(node)) continue;
            // Check the inserted node's own root cheaply, but avoid walking every
            // descendant of virtualized rows during high-frequency comment scrolls.
            if (!foundOpenShadowRoot && node.shadowRoot && node.shadowRoot.mode === 'open') foundOpenShadowRoot = true;
            const listNode = isCommentListNode(node);
            if (listNode) {
              listRelevant = true;
            } else {
              if (!foundOpenShadowRoot && hasOpenShadowRoot(node)) foundOpenShadowRoot = true;
              if (isCommentUiNode(node)) panelRelevant = true;
            }
          }
        }
        if (!listRelevant && lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected &&
            isWithinAcrossOpenRoots(lastCommentsPanelRoot, target)) {
          // Structural changes inside the selected comments pane are usually
          // virtual-list updates. Keep them on the lightweight list path.
          listRelevant = true;
        }
      }
      if (panelRelevant) break;
    }
    if (foundOpenShadowRoot) {
      // A new open root invalidates both the root index and observer attachments.
      commentShadowRootsDirty = true;
      commentScopedRootsDirty = true;
      commentScopedRootsCache = new WeakMap();
    }
    if (!panelRelevant && !listRelevant) return;
    if (panelRelevant) scheduleCommentsRefresh(180);
    else scheduleCommentsScrollRefresh(120);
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
        commentScopedRootsDirty = true;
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
        commentMutationObserver.observe(observedRoot, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-hidden', 'hidden'] });
        commentObservedRoots.add(observedRoot);
      }
      commentShadowRootsDirty = false;
    } catch (_) {
      disconnectCommentsMutationObserver();
    }
  }

  function findCommentBackdropAncestor(panel, video) {
    if (!panel || !panel.isConnected) return null;
    const panelRect = elementRect(panel);
    const videoRect = video && video.isConnected ? visibleClipRect(video) : null;
    let cursor = panel;
    let found = null;
    while (cursor && cursor !== document && cursor !== document.documentElement) {
      if (cursor.nodeType === 1 && String(cursor.getAttribute('role') || '').toLowerCase() === 'dialog') {
        const rect = elementRect(cursor);
        const containsVideo = video && video.isConnected && isWithinAcrossOpenRoots(cursor, video);
        const overlapsVideo = videoRect && rectsOverlap(rect, videoRect);
        const tightlyWrapsPanel = rect.width >= panelRect.width && rect.height >= panelRect.height &&
          rect.width <= panelRect.width * 1.35 && rect.height <= panelRect.height * 1.35 &&
          rect.left >= panelRect.left - 40 && rect.right <= panelRect.right + 40 &&
          rect.top >= panelRect.top - 40 && rect.bottom <= panelRect.bottom + 40;
        // A detail-view dialog can contain both the player and comments. Clearing
        // that parent makes the video column transparent and exposes an unwanted
        // backing layer. Only a small dialog dedicated to the comments pane is safe.
        if (!containsVideo && !overlapsVideo && tightlyWrapsPanel) found = cursor;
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

  function scheduleCommentsRefresh(delay) {
    if (stopped || !config.comments_enabled) return;
    if (commentsRefreshTimeout) window.clearTimeout(commentsRefreshTimeout);
    commentsRefreshTimeout = window.setTimeout(() => {
      commentsRefreshTimeout = 0;
      if (stopped || !config.comments_enabled) return;
      // Keep the discovered panel/shadow-root index while the same DOM panel
      // remains mounted. A new panel node gets its own WeakMap entry naturally.
      lastCommentsPanelScanAt = 0;
      scanAndCoverCommentsPanel(currentVideo && currentVideo.isConnected ? currentVideo : null);
      if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected) scanAndCoverCommentItems();
      lastCoverLayoutDrawAt = 0;
      if (!rafId && !frameTimerId && document.visibilityState !== 'hidden') scheduleTick();
    }, Math.max(35, Number(delay) || 90));
  }
  function isCommentUiNode(target) {
    let node = target && target.nodeType === 3 ? target.parentElement : target;
    for (let depth = 0; node && depth < 10; depth += 1, node = parentAcrossOpenRoot(node)) {
      if (node.nodeType !== 1) continue;
      const signature = ((node.id || '') + ' ' + classString(node) + ' ' +
        ((node.getAttribute && node.getAttribute('data-e2e')) || '') + ' ' +
        ((node.getAttribute && node.getAttribute('role')) || '') + ' ' +
        ((node.getAttribute && node.getAttribute('aria-label')) || '')).toLowerCase();
      if (/(comment|коммент|reply|discussion|asideonecolumnsidebar|divvirtualitemcontainer|divcommentobjectwrapper|divcommentitemwrapper|divcommentbarcontainer|basecommentcontainer)/i.test(signature)) return true;
    }
    return false;
  }
  function isCommentListNode(target) {
    let node = target && target.nodeType === 3 ? target.parentElement : target;
    for (let depth = 0; node && depth < 12; depth += 1, node = parentAcrossOpenRoot(node)) {
      if (node.nodeType !== 1) continue;
      const signature = ((node.id || '') + ' ' + classString(node) + ' ' +
        ((node.getAttribute && node.getAttribute('data-e2e')) || '')).toLowerCase();
      if (/(divcommentlistcontainer|commentlistcontainer|divvirtualitemcontainer|divcommentobjectwrapper|divcommentitemwrapper|commentobjectwrapper|commentitemwrapper|divcommentitemcontainer)/i.test(signature)) return true;
    }
    return false;
  }

  function isCommentsScrollTarget(target) {
    if (!target || target === document || target === document.documentElement || target === document.body || target === window) return false;
    if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected && isWithinAcrossOpenRoots(lastCommentsPanelRoot, target)) return true;
    return isCommentUiNode(target);
  }
  function scheduleCommentsScrollRefresh(delay) {
    if (stopped || !config.comments_enabled) return;
    if (commentsScrollRefreshTimeout) window.clearTimeout(commentsScrollRefreshTimeout);
    commentsScrollRefreshTimeout = window.setTimeout(() => {
      commentsScrollRefreshTimeout = 0;
      if (stopped || !config.comments_enabled) return;
      // Virtualized comment rows don't change the panel's shadow-root topology.
      // Preserve the scoped-root cache and scan only the live comment list.
      if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected) {
        scanAndCoverCommentItems();
      } else {
        scanAndCoverCommentsPanel(currentVideo && currentVideo.isConnected ? currentVideo : null);
        if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected) scanAndCoverCommentItems();
      }
      lastCoverLayoutDrawAt = 0;
      if (!rafId && !frameTimerId && document.visibilityState !== 'hidden') scheduleTick();
    }, Math.max(80, Number(delay) || 120));
  }
  function handleCommentsScroll(event) {
    if (!isCommentsScrollTarget(event && event.target)) return;
    // Scrolling/virtualizing comments must refresh the local comment surfaces only;
    // it must never invalidate the selected video or its already sampled frame.
    scheduleCommentsScrollRefresh(120);
  }
  function isCommentRelatedInteraction(target) {
    if (isCommentUiNode(target)) return true;
    let node = target;
    for (let depth = 0; node && depth < 7; depth += 1, node = parentAcrossOpenRoot(node)) {
      const signature = ((node.id || '') + ' ' + classString(node) + ' ' +
        (node.getAttribute && (node.getAttribute('data-e2e') || '')) + ' ' +
        (node.getAttribute && (node.getAttribute('aria-label') || '')) + ' ' +
        (node.getAttribute && (node.getAttribute('title') || ''))).toLowerCase();
      if (/(comment|коммент|ответить|reply|discussion)/i.test(signature)) return true;
    }
    return false;
  }
  function handleCommentsInteraction(event) {
    if (isCommentRelatedInteraction(event && event.target)) {
      scheduleCommentsRefresh(70);
      window.setTimeout(() => scheduleCommentsRefresh(80), 210);
      window.setTimeout(() => scheduleCommentsRefresh(90), 480);
    }
  }
  function handleCommentsTransition(event) {
    if (!event || !event.target || isCommentRelatedInteraction(event.target) ||
        (lastCommentsPanelRoot && (event.target === lastCommentsPanelRoot || lastCommentsPanelRoot.contains(event.target)))) {
      scheduleCommentsRefresh(55);
    }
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
    const selectors = [
      'aside', '[role="complementary"]', '[class*="AsideOneColumnSidebar"]',
      '[class*="DivCommentSidebarTransitionWrapper"]', '[class*="BaseCommentContainerStyles"]',
      '[class*="CommentPanel"]', '[class*="comment-panel"]', '[class*="LiveChat"]', '[class*="ChatRoom"]',
      '[class*="DivCommentListContainer"]', '[class*="DivCommentMain"]', '[class*="DivCommentBarContainer"]'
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
      const backdropAncestor = findCommentBackdropAncestor(primaryPanel.element, video);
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
      '[class*="DivCommentObjectWrapper"]', '[class*="DivCommentItemWrapper"]',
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
    const opaqueItemSelectors = ['[class*="DivCommentFooter"]', '[class*="DivCommentInputWrapper"]', '[class*="DivCommentBarContainer"]', '[class*="DivInputAreaContainer"]', '[data-e2e="comment-input"]'];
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
  function detailVideoPlayerHost(video) {
    if (!video || !video.isConnected) return null;
    let fallback = null;
    let parent = video.parentElement;
    for (let depth = 0; parent && depth < 14; depth += 1, parent = parent.parentElement) {
      if (parent === uiRoot || parent === document.body || parent === document.documentElement) break;
      const rect = elementRect(parent);
      if (rect.width < 160 || rect.height < 160) continue;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.001) continue;
      const name = ((parent.id || '') + ' ' + classString(parent) + ' ' + (parent.getAttribute('data-e2e') || '')).toLowerCase();
      const namedMainPlayer = /(divplayercolumn|divvideoplayercontainer|divbasicplayerwrapper|browse-video|browsevideo|xgplayer-container|tiktok-web-player)/i.test(name);
      if (namedMainPlayer) return { element: parent, rect, depth };
      if (!fallback || depth < fallback.depth) fallback = { element: parent, rect, depth };
    }
    return fallback;
  }
  function videoSourceRect(video) {
    if (!video || !video.isConnected) return null;
    const own = elementRect(video);
    // Keep full DOM geometry even when the main player is outside the viewport.
    // Clipping is handled by the drawing stage, not by player discovery.
    if (own.width >= 80 && own.height >= 80) return own;
    const host = isVideoDetailRouteForCurrentPage() ? (detailVideoPlayerHost(video) || videoPlayerHost(video)) : videoPlayerHost(video);
    return host ? host.rect : null;
  }
  function getPaintedVideoRect(video) {
    if (!video || !video.isConnected) return null;
    if (paintedRectCache && paintedRectCache.video === video && paintedRectCache.stamp === frameStamp) return paintedRectCache.rect;
    const rect = computePaintedVideoRect(video);
    paintedRectCache = { video: video, stamp: frameStamp, rect: rect };
    return rect;
  }
  function computePaintedVideoRect(video) {
    const own = elementRect(video);
    const validOwn = own.width >= 80 && own.height >= 80;
    let base = own;
    if (!validOwn) {
      const host = isVideoDetailRouteForCurrentPage() ? (detailVideoPlayerHost(video) || videoPlayerHost(video)) : videoPlayerHost(video);
      base = host ? host.rect : null;
    }
    if (!base || base.width < 80 || base.height < 80) return null;
    const fit = getComputedStyle(video).objectFit || 'fill';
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
  function isVideoDetailRouteForCurrentPage() {
    const path = window.location.pathname;
    if (!detailRouteCache || detailRouteCache.path !== path) {
      detailRouteCache = { path: path, value: /^\/@[^/]+\/(?:video|photo)\//i.test(path) };
    }
    return detailRouteCache.value;
  }
  function isVideoElementRenderable(video) {
    if (!video || !video.isConnected) return false;
    const style = getComputedStyle(video);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const rect = elementRect(video);
    return rect.width >= 40 && rect.height >= 40;
  }
  function detailVideoCandidateInfo(video) {
    if (!video || !video.isConnected) return null;
    const ownRect = elementRect(video);
    const hostInfo = detailVideoPlayerHost(video) || videoPlayerHost(video);
    const rect = ownRect.width >= 80 && ownRect.height >= 80 ? ownRect : (hostInfo && hostInfo.rect);
    if (!rect || rect.width < 80 || rect.height < 80) return null;

    const routeMatch = window.location.pathname.match(/\/(?:video|photo)\/(\d+)/i);
    const routeId = routeMatch ? routeMatch[1] : '';
    let score = Math.min(260000, rect.width * rect.height * 0.32);
    let mainPlayerHint = false;
    let playerEngineHint = false;
    let excludedPreview = false;
    let routeIdMatch = false;
    let depth = 0;
    for (let node = video; node && depth < 16; node = node.parentElement, depth += 1) {
      const signature = ((node.id || '') + ' ' + classString(node) + ' ' +
        (node.getAttribute('data-e2e') || '') + ' ' +
        (node.getAttribute('data-video-id') || '') + ' ' +
        (node.getAttribute('data-item-id') || '')).toLowerCase();
      // Only a nearby player-column/player-wrapper is a strong detail-page hint.
      // Generic xgplayer wrappers also exist on recommendation previews.
      if (depth <= 8 && /(divplayercolumn|divvideoplayercontainer|divbasicplayerwrapper|browse-video|browsevideo|tiktok-web-player)/i.test(signature)) {
        mainPlayerHint = true;
        score += Math.max(180000, 520000 - depth * 18000);
      }
      if (depth <= 7 && /xgplayer/i.test(signature)) {
        playerEngineHint = true;
        score += 25000;
      }
      if (/(divvideoexplorecard|videoexplorecard|divrecommend|recommendation|relatedvideo|feed-video|videofeed|divfeed|livecard)/i.test(signature)) {
        excludedPreview = true;
      }
      if (routeId && [node.getAttribute('data-video-id'), node.getAttribute('data-item-id')]
        .some((value) => value && String(value).includes(routeId))) routeIdMatch = true;
      const linkedPost = node.getAttribute('href');
      if (routeId && linkedPost && new RegExp('(?:video|photo)/' + routeId + '(?:[/?#]|$)', 'i').test(linkedPost)) routeIdMatch = true;
    }
    if (routeIdMatch) score += 1400000;
    const centerX = window.innerWidth / 2, centerY = window.innerHeight / 2;
    const centerDx = rect.left + rect.width / 2 - centerX;
    const centerDy = rect.top + rect.height / 2 - centerY;
    score -= Math.sqrt(centerDx * centerDx + centerDy * centerDy) * 950;
    if (video.readyState >= 3) score += 30000;
    else if (video.readyState >= 1) score += 12000;
    if (!video.paused) score += 9000;
    if (ownRect.width >= 80 && ownRect.height >= 80) score += 18000;
    if (excludedPreview && !mainPlayerHint) score -= 1400000;
    if (routeId && !routeIdMatch) score -= 160000;
    return { video, score, mainPlayerHint, playerEngineHint, excludedPreview, routeIdMatch, rect };
  }
  function pickDetailVideo() {
    const list = document.querySelectorAll('video');
    let best = null;
    for (let i = 0; i < list.length; i += 1) {
      const video = list[i];
      if (!video || !video.isConnected) continue;
      const style = getComputedStyle(video);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const info = detailVideoCandidateInfo(video);
      if (!info || info.excludedPreview && !info.mainPlayerHint) continue;
      if (!best || info.score > best.score) best = info;
    }
    // On detail routes choose by the full player-shell geometry, not viewport
    // visibility: the primary player may be scrolled out of view.
    if (best && (best.mainPlayerHint || best.routeIdMatch || best.rect.width * best.rect.height >= 90000)) return best;
    return null;
  }
  function activeVideo() {
    if (isPhotoDetailRoute()) {
      videoCandidateCount = 0;
      cachedDetailVideo = null;
      return null;
    }
    const isVideoDetailRoute = isVideoDetailRouteForCurrentPage();
    if (isVideoDetailRoute) {
      // TikTok can recycle the same player node while changing the post. Re-score
      // the live DOM instead of trusting a cached element from the previous post.
      const best = pickDetailVideo();
      cachedDetailVideo = best ? best.video : null;
      if (best) {
        videoCandidateCount = 1;
        return best.video;
      }
      videoCandidateCount = 0;
      return null;
    }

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

      const ownRect = elementRect(video);
      const rect = ownRect.width >= 80 && ownRect.height >= 80 && rectVisibleArea(ownRect) >= 8000
        ? ownRect : ((videoPlayerHost(video) || {}).rect || null);
      if (!rect || rect.width < 80 || rect.height < 80) continue;
      const visibleSize = rectVisibleSize(rect);
      const visibleArea = visibleSize.width * visibleSize.height;
      if (visibleSize.width < 80 || visibleSize.height < 80 || visibleArea < 12000) continue;

      const dx = rect.left + rect.width / 2 - centerX, dy = rect.top + rect.height / 2 - centerY;
      const centerPenalty = Math.sqrt(dx * dx + dy * dy) * 1100;
      const playingBonus = video.paused ? 0 : 260000;
      const readyBonus = video.readyState >= 3 ? 65000 : (video.readyState >= 2 ? 20000 : 0);
      const sizeBonus = Math.min(60000, (video.videoWidth * video.videoHeight) / 24);
      const ownRectBonus = ownRect.width >= 80 && ownRect.height >= 80 ? 25000 : 0;
      videoCandidateCount += 1;
      const score = visibleArea + playingBonus + readyBonus + sizeBonus + ownRectBonus - centerPenalty;
      if (score > bestScore) { bestScore = score; best = video; }
    }
    return best;
  }
    const videoElementIds = new WeakMap();
  let nextVideoElementId = 1;
  function videoElementKey(video) {
    if (!video) return '';
    let key = videoElementIds.get(video);
    if (!key) { key = 'video-' + nextVideoElementId++; videoElementIds.set(video, key); }
    return key;
  }
  function identityFor(video) {
    if (!video) return '';
    const mediaIds = [];
    let node = video;
    for (let depth = 0; node && depth < 14; depth += 1, node = node.parentElement) {
      const videoId = node.getAttribute && (node.getAttribute('data-video-id') || node.getAttribute('data-item-id'));
      if (videoId) mediaIds.push(String(videoId));
      const href = node.getAttribute && node.getAttribute('href');
      if (href && /\/(?:video|photo)\/\d+/i.test(href)) mediaIds.push(href);
    }
    return [videoElementKey(video), window.location.pathname, mediaIds.join(','),
      video.currentSrc || '', video.getAttribute('src') || '', video.getAttribute('poster') || '',
      video.videoWidth || 0, video.videoHeight || 0].join('|');
  }
  // When video-frame readback is blocked, do not invent a coloured (purple) glow.
  // Use a restrained neutral fallback; the only explicit player shadow is black.
  function fallbackColor() { return enhanceColor({ r: 34, g: 34, b: 34 }); }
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
  function isPhotoDetailRoute() {
    return /^\/@[^/]+\/photo\//i.test(window.location.pathname);
  }
  function imageSourceFor(element) {
    if (!element) return '';
    return String(element.currentSrc || element.src || element.getAttribute('src') || '').trim();
  }
  function imageSignature(element) {
    const parts = [];
    let node = element;
    for (let depth = 0; node && depth < 6; depth += 1, node = node.parentElement) {
      parts.push((node.id || '') + ' ' + classString(node) + ' ' + (node.getAttribute('data-e2e') || '') + ' ' + (node.getAttribute('aria-label') || ''));
    }
    return parts.join(' ').toLowerCase();
  }
  function scanAmbientImages() {
    const detailPhoto = isPhotoDetailRoute();
    const route = window.location.pathname.toLowerCase();
    const recommendationHeading = Array.from(document.querySelectorAll('h1, h2, h3')).some((heading) => /рекомендац|for you/i.test(heading.textContent || ''));
    const isRecommendationSurface = route === '/' || /(?:foryou|explore|discover|recommend|following|friends|watch)/i.test(route) ||
      recommendationHeading || Boolean(document.querySelector('[data-e2e*="recommend"], [class*="DivRecommend"], [class*="DivExplore"]'));
    const list = document.querySelectorAll('img');
    const candidates = [];
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    for (let i = 0; i < list.length; i += 1) {
      const image = list[i];
      if (!image || !image.isConnected) continue;
      const src = imageSourceFor(image);
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue;
      const style = getComputedStyle(image);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.04) continue;
      const rect = elementRect(image);
      const visible = rectVisibleSize(rect);
      const area = visible.width * visible.height;
      if (rect.width < 112 || rect.height < 112 || visible.width < 92 || visible.height < 92 || area < 18000) continue;
      if ((image.naturalWidth && image.naturalWidth < 120) || (image.naturalHeight && image.naturalHeight < 120)) continue;
      const signature = imageSignature(image);
      if (/(avatar|profilepicture|user-avatar|comment|emoji|sticker|reaction|musiccover|music-cover|gift|chat|inbox|message|badge|icon)/i.test(signature)) continue;
      const photoHint = /(photomode|photo|imagepost|image-post|carousel|recommend|related|explore|feed|browse|post-card|postitem|videoexplorecard)/i.test(signature) || /photomode-image/i.test(src);
      if (!detailPhoto && !photoHint && (!isRecommendationSurface || area < 52000)) continue;
      const dx = rect.left + rect.width / 2 - centerX;
      const dy = rect.top + rect.height / 2 - centerY;
      const centerPenalty = Math.sqrt(dx * dx + dy * dy) * (detailPhoto ? 90 : 65);
      const photoSourceBonus = /photomode-image/i.test(src) ? 250000 : 0;
      const hintBonus = photoHint ? 80000 : 0;
      const score = area + hintBonus + photoSourceBonus - centerPenalty;
      candidates.push({ image, src, rect, area, score, photoHint });
    }
    candidates.sort((a, b) => b.score - a.score);
    if (detailPhoto) return candidates.length ? [candidates[0]] : [];
    // In image recommendation grids, illuminate each sizeable visible card, but
    // cap the count to keep the CSS filter workload predictable.
    const selected = [];
    const seenSources = new Set();
    for (const item of candidates) {
      if (seenSources.has(item.src)) continue;
      if (!item.photoHint && !isRecommendationSurface && selected.length > 0) continue;
      seenSources.add(item.src);
      selected.push(item);
      if (selected.length >= (isRecommendationSurface ? 8 : 4)) break;
    }
    return selected;
  }
  function pickAmbientImages(force = false) {
    const now = performance.now();
    const route = window.location.pathname;
    const viewport = window.innerWidth + 'x' + window.innerHeight;
    const cacheStillValid = ambientImageCache.every((item) => item.image && item.image.isConnected &&
      imageSourceFor(item.image) === item.src);
    if (!force && !ambientImageCacheDirty && route === ambientImageCacheRoute &&
        viewport === ambientImageCacheViewport && cacheStillValid &&
        now - ambientImageCacheAt < AMBIENT_IMAGE_SCAN_INTERVAL_MS) return ambientImageCache;
    ambientImageCache = scanAmbientImages();
    ambientImageCacheAt = now;
    ambientImageCacheRoute = route;
    ambientImageCacheViewport = viewport;
    ambientImageCacheDirty = false;
    return ambientImageCache;
  }
  function findImageGlowHost(image) {
    if (!image || !image.isConnected) return null;
    const imageRect = elementRect(image);
    let node = image.parentElement;
    for (let depth = 0; node && depth < 4; depth += 1, node = node.parentElement) {
      const rect = elementRect(node);
      if (rect.width >= imageRect.width * 0.88 && rect.height >= imageRect.height * 0.88 &&
          rect.width <= imageRect.width * 1.45 && rect.height <= imageRect.height * 1.45) return node;
    }
    return image.parentElement || null;
  }
  function inlineStyleSnapshot(element, property) {
    return { value: element.style.getPropertyValue(property), priority: element.style.getPropertyPriority(property) };
  }
  function restoreInlineStyle(element, property, snapshot) {
    if (!element || !snapshot) return;
    if (snapshot.value) element.style.setProperty(property, snapshot.value, snapshot.priority);
    else element.style.removeProperty(property);
  }
  function imageCssUrl(src) {
    return 'url("' + String(src).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, '') + '")';
  }
  function applyImageGlow(image, src) {
    const host = findImageGlowHost(image);
    if (!host || host === image) return;
    let saved = imageGlowEntries.get(image);
    if (saved && saved.host !== host) {
      restoreImageGlow(image);
      saved = null;
    }
    if (!saved) {
      let hostState = imageGlowHostEntries.get(host);
      if (!hostState) {
        const computed = getComputedStyle(host);
        hostState = {
          position: inlineStyleSnapshot(host, 'position'),
          isolation: inlineStyleSnapshot(host, 'isolation'),
          overflow: inlineStyleSnapshot(host, 'overflow'),
          users: new Set()
        };
        if (computed.position === 'static') host.style.setProperty('position', 'relative', 'important');
        if (computed.isolation !== 'isolate') host.style.setProperty('isolation', 'isolate', 'important');
        // A soft halo should be allowed to extend just outside the image wrapper.
        if (computed.overflowX !== 'visible' || computed.overflowY !== 'visible') host.style.setProperty('overflow', 'visible', 'important');
        imageGlowHostEntries.set(host, hostState);
      }
      const glow = document.createElement('div');
      glow.setAttribute('data-octo-ambient-image-glow-layer', '1');
      glow.setAttribute('aria-hidden', 'true');
      glow.style.setProperty('position', 'absolute', 'important');
      glow.style.setProperty('left', '-18%', 'important');
      glow.style.setProperty('top', '-18%', 'important');
      glow.style.setProperty('width', '136%', 'important');
      glow.style.setProperty('height', '136%', 'important');
      glow.style.setProperty('z-index', '-1', 'important');
      glow.style.setProperty('pointer-events', 'none', 'important');
      glow.style.setProperty('background-repeat', 'no-repeat', 'important');
      glow.style.setProperty('background-position', 'center', 'important');
      glow.style.setProperty('background-size', 'cover', 'important');
      glow.style.setProperty('border-radius', 'inherit', 'important');
      glow.style.setProperty('will-change', 'filter, opacity', 'important');
      host.insertBefore(glow, host.firstChild);
      saved = { host, glow, source: '', hadMarker: image.hasAttribute('data-octo-ambient-image-glow') };
      imageGlowEntries.set(image, saved);
      hostState.users.add(image);
    }
    if (!saved.glow.isConnected) saved.host.insertBefore(saved.glow, saved.host.firstChild);
    const blur = Math.max(12, Math.min(96, Number(config.blur) || 42));
    const alpha = Math.max(0, Math.min(0.95, effectiveAmbientOpacity() * 0.9));
    saved.glow.style.setProperty('background-image', imageCssUrl(src), 'important');
    saved.glow.style.setProperty('filter', 'blur(' + Math.round(blur * 0.72) + 'px) saturate(1.35) brightness(1.12)', 'important');
    saved.glow.style.setProperty('opacity', alpha.toFixed(3), 'important');
    saved.source = src;
    image.setAttribute('data-octo-ambient-image-glow', '1');
  }
  function restoreImageGlow(image) {
    const saved = imageGlowEntries.get(image);
    if (!saved) return;
    if (saved.glow && saved.glow.parentNode) saved.glow.parentNode.removeChild(saved.glow);
    if (!saved.hadMarker) image.removeAttribute('data-octo-ambient-image-glow');
    const host = saved.host;
    const hostState = host && imageGlowHostEntries.get(host);
    if (hostState) {
      hostState.users.delete(image);
      if (hostState.users.size === 0) {
        restoreInlineStyle(host, 'position', hostState.position);
        restoreInlineStyle(host, 'isolation', hostState.isolation);
        restoreInlineStyle(host, 'overflow', hostState.overflow);
        imageGlowHostEntries.delete(host);
      }
    }
    imageGlowEntries.delete(image);
  }
  function restoreAllImageGlows() {
    imageGlowEntries.forEach((saved, image) => restoreImageGlow(image));
    lastImageGlowCount = 0;
  }
  function scanAndApplyImageGlows() {
    if (!config.enabled) { restoreAllImageGlows(); return 0; }
    const selected = pickAmbientImages();
    const desired = new Set(selected.map((item) => item.image));
    imageGlowEntries.forEach((saved, image) => { if (!desired.has(image) || !image.isConnected) restoreImageGlow(image); });
    selected.forEach((item) => {
      applyImageGlow(item.image, item.src);
    });
    lastImageGlowCount = selected.length;
    return selected.length;
  }
  function mixColor(from, to, amount) {
    if (!from) return to;
    return {
      r: Math.round(from.r + (to.r - from.r) * amount),
      g: Math.round(from.g + (to.g - from.g) * amount),
      b: Math.round(from.b + (to.b - from.b) * amount)
    };
  }
  function resizeBackgroundCanvas() {
    if (!backgroundContext) return;
    // One low-resolution shared frame replaces many full-size independently blurred canvases.
    const maxSide = 600;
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
  function dimmingAmount(key) {
    if (config.dimming_mode !== 'black' && config.dimming_mode !== 'theme') return 0;
    return Math.max(0, Math.min(0.8, Number(config[key]) / 100 || 0));
  }
  function dimmingGradient(key) {
    const amount = dimmingAmount(key);
    if (amount <= 0) return 'none';
    if (config.dimming_mode === 'theme') {
      const color = config.theme_dimming_color || '#8d7cff';
      const tint = 'color-mix(in srgb, ' + color + ' ' + Math.round(amount * 100) + '%, transparent)';
      return 'linear-gradient(' + tint + ', ' + tint + ')';
    }
    const black = 'rgba(0, 0, 0, ' + amount.toFixed(3) + ')';
    return 'linear-gradient(' + black + ', ' + black + ')';
  }
  function applyCanvasDimming(context, width, height, key) {
    const amount = dimmingAmount(key);
    if (!context || amount <= 0 || width < 1 || height < 1) return;
    context.save();
    context.filter = 'none';
    if (config.dimming_mode === 'theme') {
      context.globalCompositeOperation = 'multiply';
      context.globalAlpha = amount;
      context.fillStyle = config.theme_dimming_color || '#8d7cff';
    } else {
      context.globalCompositeOperation = 'source-over';
      context.globalAlpha = 1;
      context.fillStyle = 'rgba(0, 0, 0, ' + amount.toFixed(3) + ')';
    }
    context.fillRect(0, 0, width, height);
    context.restore();
  }
  function coverDimmingKey(kind) {
    if (kind === 'comments-panel') return 'comments_dimming';
    if (kind === 'player-container') return 'backdrop_dimming';
    return '';
  }
  function applyFallbackDimming(entry) {
    if (!entry || !entry.fallback) return;
    const key = coverDimmingKey(entry.kind);
    entry.fallback.style.backgroundImage = key ? dimmingGradient(key) : 'none';
    const amount = key ? dimmingAmount(key) : 0;
    entry.fallback.style.filter = amount > 0 && config.dimming_mode === 'theme' ? 'brightness(' + (1 - amount * 0.35).toFixed(3) + ')' : 'none';
  }

  function styleBackground() {
    backgroundCanvas.style.filter = 'none';
    backgroundCanvas.style.opacity = '1';
    backgroundCanvas.style.transform = 'none';
    backgroundFallback.style.background = rgbCss(sharedBaseRgb());
    backgroundFallback.style.backgroundImage = dimmingGradient('background_dimming');
    const backgroundAmount = dimmingAmount('background_dimming');
    backgroundFallback.style.filter = backgroundAmount > 0 && config.dimming_mode === 'theme' ? 'brightness(' + (1 - backgroundAmount * 0.35).toFixed(3) + ')' : 'none';
    backgroundFallback.style.opacity = '0';
  }
  function updateCoverFallbacks() {
    const value = rgbCss(fallbackCompositeColor());
    coverEntries.forEach((entry) => {
      if (entry.fallback) { entry.fallback.style.background = value; applyFallbackDimming(entry); }
      if (entry.canvas) {
        entry.canvas.style.filter = 'none';
        entry.canvas.style.opacity = '1';
      }
    });
    updateVideoShadow(currentVideo);
  }
  function showFallbackPlanes() {
    const value = rgbCss(fallbackCompositeColor());
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.background = value;
    backgroundFallback.style.backgroundImage = dimmingGradient('background_dimming');
    const backgroundAmount = dimmingAmount('background_dimming');
    backgroundFallback.style.filter = backgroundAmount > 0 && config.dimming_mode === 'theme' ? 'brightness(' + (1 - backgroundAmount * 0.35).toFixed(3) + ')' : 'none';
    backgroundFallback.style.opacity = '1';
    coverEntries.forEach((entry) => {
      if (!entry || !entry.host || !entry.host.isConnected || !entry.surface) return;
      if (entry.fallback) {
        entry.fallback.style.background = value;
        applyFallbackDimming(entry);
        entry.fallback.style.opacity = '1';
      }
      if (entry.canvas) entry.canvas.style.opacity = '0';
      entry.fallbackActive = true;
      entry.surface.style.opacity = '1';
    });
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
        const fallbackValue = rgbCss(fallbackCompositeColor());
        coverEntries.forEach((entry) => {
          if (!entry.surface || !entry.host || !entry.host.isConnected) return;
          if (entry.fallback) {
            entry.fallback.style.background = fallbackValue;
            entry.fallback.style.opacity = '1';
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
    const entries = Array.from(coverEntries.values()).filter((entry) => entry.host && entry.host.isConnected && ensureCoverSurfaceAttached(entry));
    entries.forEach((entry) => {
      if (!entry.context) {
        const fallbackValue = rgbCss(fallbackCompositeColor());
        entry.fallback.style.background = fallbackValue;
        applyFallbackDimming(entry);
        entry.fallback.style.opacity = '1';
        entry.canvas.style.opacity = '0';
        entry.fallbackActive = true;
        entry.surface.style.opacity = '1';
        return;
      }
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
      entry.canvas.style.opacity = '1';
      entry.fallback.style.opacity = '0';
      entry.fallbackActive = false;
      entry.surface.style.opacity = entry.hasDrawn ? '1' : '0';
      if (entry.lastSourceFrame === backgroundFrameSequence && entry.lastRectKey === rectKey) return;
      entry.attempts += 1;
      try {
        const dpr = Math.min(1, Math.max(0.5, Number(window.devicePixelRatio) || 1));
        const maxSide = 520;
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
        const localDimmingKey = coverDimmingKey(entry.kind);
        if (localDimmingKey) applyCanvasDimming(ctx, width, height, localDimmingKey);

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
        const fallbackValue = rgbCss(fallbackCompositeColor());
        entry.fallback.style.background = fallbackValue;
        applyFallbackDimming(entry);
        entry.fallback.style.opacity = '1';
        entry.canvas.style.opacity = '0';
        entry.fallbackActive = true;
        entry.surface.style.opacity = '1';
      }
    });
  }

  function drawPhotoBackground(now) {
    const picked = pickAmbientImages();
    const selected = picked && picked.length ? picked[0] : null;
    const image = selected && selected.image;
    if (!image || !image.isConnected || !image.complete || (image.naturalWidth || 0) < 120 || (image.naturalHeight || 0) < 120) {
      if (!lastPhotoSource || now - lastPhotoDrawAt > 700) {
        backgroundCanvas.style.opacity = '0';
        backgroundFallback.style.opacity = '0';
      }
      return false;
    }
    const src = selected.src || imageSourceFor(image);
    const rect = elementRect(image);
    const sourceKey = [window.location.pathname, src, Math.round(rect.width), Math.round(rect.height)].join('|');
    const redrawInterval = Math.max(180, 1000 / targetFpsValue());
    if (sourceKey === lastPhotoSource && now - lastPhotoDrawAt < redrawInterval) {
      backgroundCanvas.style.opacity = '1';
      backgroundFallback.style.opacity = '0';
      return true;
    }
    if (!backgroundContext) {
      showFallbackPlanes();
      return false;
    }
    try {
      resizeBackgroundCanvas();
      const width = backgroundCanvas.width, height = backgroundCanvas.height;
      const scaleX = width / Math.max(1, window.innerWidth);
      const scaleY = height / Math.max(1, window.innerHeight);
      const blur = Math.max(0, Math.min(120, Number(config.blur) || 0));
      const brightness = Math.max(0, Math.min(2, Number(config.brightness) / 100));
      const saturation = Math.max(0, Math.min(2, Number(config.saturation) / 100));
      const base = sharedBaseRgb();
      backgroundContext.save();
      backgroundContext.filter = 'none';
      backgroundContext.globalAlpha = 1;
      backgroundContext.fillStyle = rgbCss(base);
      backgroundContext.fillRect(0, 0, width, height);
      backgroundContext.filter = 'blur(' + (blur * Math.min(scaleX, scaleY)).toFixed(2) + 'px) brightness(' + brightness.toFixed(2) + ') saturate(' + saturation.toFixed(2) + ')';
      backgroundContext.globalAlpha = effectiveAmbientOpacity();
      const mode = ['fullscreen', 'cover', 'stretch', 'contain'].includes(config.size_mode) ? config.size_mode : 'fullscreen';
      if (mode === 'stretch') {
        backgroundContext.drawImage(image, 0, 0, width, height);
      } else {
        let scale = mode === 'contain'
          ? Math.min(width / image.naturalWidth, height / image.naturalHeight)
          : Math.max(width / image.naturalWidth, height / image.naturalHeight);
        if (mode === 'cover') scale *= 1.08;
        const drawWidth = image.naturalWidth * scale;
        const drawHeight = image.naturalHeight * scale;
        backgroundContext.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      }
      backgroundContext.restore();
      applyCanvasDimming(backgroundContext, width, height, 'background_dimming');
      backgroundCanvas.style.opacity = '1';
      backgroundFallback.style.opacity = '0';
      lastBackgroundError = '';
      lastBackgroundFrame = now;
      backgroundFrameSequence += 1;
      lastPhotoSource = sourceKey;
      lastPhotoDrawAt = now;
      lastDrawnIdentity = 'photo:' + sourceKey;
      lastDrawnTime = -1;
      return true;
    } catch (error) {
      try { backgroundContext.restore(); } catch (_) {}
      lastBackgroundError = error && error.name ? error.name : 'PhotoDrawError';
      showFallbackPlanes();
      return false;
    }
  }

  function drawBackground(video, now) {
    if (!backgroundContext) {
      lastBackgroundError = 'Canvas2DUnavailable';
      showFallbackPlanes();
      return;
    }
    if (!video || !video.isConnected) {
      if (isPhotoDetailRoute() && drawPhotoBackground(now)) return;
      backgroundCanvas.style.opacity = '0';
      backgroundFallback.style.opacity = '0';
      return;
    }
    if (!video.videoWidth || !video.videoHeight) {
      showFallbackPlanes();
      return;
    }
    if (video.readyState < 2) {
      // Keep the last good frame briefly during decoder swaps; after that, use
      // the fallback color rather than exposing a transparent player underlay.
      if (lastBackgroundFrame && lastDrawnIdentity === currentIdentity && now - lastBackgroundFrame <= 360) {
        backgroundCanvas.style.opacity = '1';
        backgroundFallback.style.opacity = '0';
        return;
      }
      showFallbackPlanes();
      return;
    }
    if (backgroundBlockedIdentity && backgroundBlockedIdentity === currentIdentity && now < backgroundRetryAt) {
      showFallbackPlanes();
      return;
    }
    if (backgroundBlockedIdentity === currentIdentity) {
      backgroundBlockedIdentity = '';
      backgroundRetryAt = 0;
    }
    // A paused video has no new frames to sample. Keep the last good image instead
    // of repeatedly sampling an opacity-zero/paused renderer or letting it time out.
    // Never keep the previous video's frame after the source changed or was seeked.
    const sourceChanged = lastDrawnIdentity !== currentIdentity || Math.abs((Number(video.currentTime) || 0) - lastDrawnTime) > 0.05;
    if (video.paused && lastBackgroundFrame && backgroundFrameSequence > 0 && !sourceChanged) {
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
      // Compose the video into one opaque page-base frame. The same pixels are
      // then copied into underlay canvases at opacity 1, so the two layers cannot
      // acquire different hues from different parent backgrounds.
      const base = sharedBaseRgb();
      backgroundContext.save();
      backgroundContext.filter = 'none';
      backgroundContext.globalAlpha = 1;
      backgroundContext.fillStyle = rgbCss(base);
      backgroundContext.fillRect(0, 0, width, height);
      backgroundContext.filter = 'blur(' + (blur * Math.min(scaleX, scaleY)).toFixed(2) + 'px) brightness(' + brightness.toFixed(2) + ') saturate(' + saturation.toFixed(2) + ')';
      backgroundContext.globalAlpha = effectiveAmbientOpacity();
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
      applyCanvasDimming(backgroundContext, width, height, 'background_dimming');
      backgroundCanvas.style.opacity = '1';
      backgroundFallback.style.opacity = '0';
      lastBackgroundError = '';
      lastBackgroundFrame = now;
      lastDrawnIdentity = currentIdentity;
      lastDrawnTime = Number(video.currentTime) || 0;
      backgroundFrameSequence += 1;
      frameCount += 1;
    } catch (error) {
      try { backgroundContext.restore(); } catch (_) {}
      lastBackgroundError = error && error.name ? error.name : 'CanvasDrawError';
      backgroundBlockedIdentity = currentIdentity;
      backgroundRetryAt = now + 1800;
      showFallbackPlanes();
    }
  }

  function hideVideoShadowOverlay() {
    if (videoShadow) videoShadow.style.setProperty('opacity', '0', 'important');
    videoShadowVisible = false;
    lastVideoShadowRect = null;
  }
  function restoreVideoShadowFilter(video) {
    if (video) {
      const saved = videoShadowStyle.get(video);
      if (saved) {
        if (saved.filter) video.style.setProperty('filter', saved.filter, saved.filterPriority);
        else video.style.removeProperty('filter');
        videoShadowStyle.delete(video);
      }
      if (shadowedVideo === video) shadowedVideo = null;
    } else if (shadowedVideo) {
      const saved = videoShadowStyle.get(shadowedVideo);
      if (saved) {
        if (saved.filter) shadowedVideo.style.setProperty('filter', saved.filter, saved.filterPriority);
        else shadowedVideo.style.removeProperty('filter');
        videoShadowStyle.delete(shadowedVideo);
      }
      shadowedVideo = null;
    }
    hideVideoShadowOverlay();
  }
  function applyVideoShadowFilter(video, opacity, blur) {
    if (!video || !video.isConnected) {
      hideVideoShadowOverlay();
      shadowedVideo = null;
      return;
    }
    if (shadowedVideo && shadowedVideo !== video) restoreVideoShadowFilter(shadowedVideo);

    // Render outside the TikTok DOM tree. Applying filter: drop-shadow() to the
    // <video> itself gets clipped by TikTok's overflow:hidden player wrappers.
    // This fixed, transparent viewport element is not clipped by those wrappers.
    const painted = getPaintedVideoRect(video) || videoSourceRect(video);
    const clip = visibleClipRect(video);
    if (!painted || !clip || clip.width < 40 || clip.height < 40) {
      hideVideoShadowOverlay();
      shadowedVideo = video;
      return;
    }
    const left = Math.max(painted.left, clip.left);
    const top = Math.max(painted.top, clip.top);
    const right = Math.min(painted.right, clip.right);
    const bottom = Math.min(painted.bottom, clip.bottom);
    const width = right - left;
    const height = bottom - top;
    if (width < 40 || height < 40 || right < 0 || bottom < 0 || left > window.innerWidth || top > window.innerHeight) {
      hideVideoShadowOverlay();
      shadowedVideo = video;
      return;
    }

    const safeBlur = Math.max(1, Math.min(120, Number(blur) || 0));
    const alpha = Math.max(0, Math.min(1, Number(opacity) || 0));
    const offset = Math.max(5, Math.round(safeBlur * 0.42));
    const spread = Math.max(1, Math.round(safeBlur * 0.08));
    const style = videoShadow.style;
    const values = [left, top, width, height, safeBlur, offset, spread, alpha];
    const changed = !lastVideoShadowRect || values.some((value, index) =>
      Math.abs(value - lastVideoShadowRect[index]) > (index < 4 ? 1 : 0.001));
    if (changed) {
      style.setProperty('left', left.toFixed(1) + 'px', 'important');
      style.setProperty('top', top.toFixed(1) + 'px', 'important');
      style.setProperty('width', width.toFixed(1) + 'px', 'important');
      style.setProperty('height', height.toFixed(1) + 'px', 'important');
      const radius = getComputedStyle(video).borderRadius || '0px';
      style.setProperty('border-radius', radius, 'important');
      style.setProperty('box-shadow',
        '0 0 ' + safeBlur + 'px ' + spread + 'px rgba(0, 0, 0, ' + alpha.toFixed(3) + '), ' +
        '0 ' + offset + 'px ' + safeBlur + 'px rgba(0, 0, 0, ' + (alpha * 0.9).toFixed(3) + ')',
        'important');
      lastVideoShadowRect = values;
    }
    style.setProperty('opacity', '1', 'important');
    videoShadowVisible = true;
    shadowedVideo = video;
  }
  // Find the outer painted player region, not only the tight wrapper that
  // TikTok places directly around the video backing. Some layouts add one or
  // two larger column/shell layers around that wrapper; the shadow must follow
  // the largest relevant player surface while avoiding the whole page.
  function videoShadowRegion(video) {
    if (!video || !video.isConnected) return null;
    const mediaRect = getPaintedVideoRect(video) || videoSourceRect(video);
    if (!mediaRect || mediaRect.width < 80 || mediaRect.height < 60) return null;
    let best = null;
    let parent = video.parentElement;
    for (let depth = 0; parent && depth < 16; depth += 1, parent = parent.parentElement) {
      if (parent === uiRoot || parent === document.body || parent === document.documentElement) break;
      const rect = elementRect(parent);
      if (rect.width < mediaRect.width - 3 || rect.height < mediaRect.height - 3) continue;
      const contains = rect.left <= mediaRect.left + 4 && rect.top <= mediaRect.top + 4 &&
        rect.right >= mediaRect.right - 4 && rect.bottom >= mediaRect.bottom - 4;
      if (!contains) continue;
      const style = getComputedStyle(parent);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) <= 0.01) continue;
      const visible = rectVisibleSize(rect);
      if (visible.width < 80 || visible.height < 80) continue;
      // Ignore giant page/content roots. A player frame can be wider/taller
      // than the media, but it must remain a local region of the viewport.
      if (rect.width > window.innerWidth * 0.92 || rect.height > window.innerHeight * 1.08) continue;
      const areaRatio = (rect.width * rect.height) / Math.max(1, mediaRect.width * mediaRect.height);
      if (areaRatio > 3.8) continue;
      const signature = ((parent.id || '') + ' ' + classString(parent) + ' ' +
        (parent.getAttribute('data-e2e') || '')).toLowerCase();
      const playerLike = /(player|video|browse|recommend|feed|column|container|xgplayer)/i.test(signature);
      const painted = hasBackdropPaint(parent);
      // Prefer a painted media/player ancestor. If TikTok uses transparent
      // wrappers, a clearly named player/column ancestor is also acceptable.
      if (!painted && !playerLike) continue;
      const score = (areaRatio * 100) + (painted ? 90 : 0) + (playerLike ? 70 : 0) - depth * 2;
      if (!best || score > best.score) best = { rect, score, depth, element: parent };
    }
    if (best) return best.rect;
    const hostInfo = isVideoDetailRouteForCurrentPage()
      ? (detailVideoPlayerHost(video) || videoPlayerHost(video))
      : videoPlayerHost(video);
    const hostRect = hostInfo && hostInfo.rect;
    if (hostRect && hostRect.width >= mediaRect.width - 3 && hostRect.height >= mediaRect.height - 3 &&
        hostRect.left <= mediaRect.left + 4 && hostRect.top <= mediaRect.top + 4 &&
        hostRect.right >= mediaRect.right - 4 && hostRect.bottom >= mediaRect.bottom - 4) return hostRect;
    return mediaRect;
  }
  // TikTok/Octo builds can add a thin fixed playback strip above the player.
  // The supplied older detail-page diagnostics identify div.css-q1quq8 as a
  // fixed z-index:3000 element; the current homepage dump does not contain it.
  // Match that known element only when its geometry is actually strip-like,
  // and also support semantic progress/control-bar class names from later builds.
  // We clear only the strip's own paint (background, pseudo-elements, border and
  // shadow), preserving its children and their click/keyboard behaviour.
  function restorePlayerStripMarkersExcept(keep) {
    for (const [node, previous] of Array.from(playerStripMarkerValues.entries())) {
      if (keep && keep.has(node)) continue;
      try {
        if (node && node.isConnected) {
          if (previous == null) node.removeAttribute('data-octo-ambient-viewer-strip');
          else node.setAttribute('data-octo-ambient-viewer-strip', previous);
        }
      } catch (_) {}
      playerStripMarkerValues.delete(node);
    }
  }
  function markPlayerStrip(node, keep) {
    if (!node || !node.isConnected) return;
    if (!playerStripMarkerValues.has(node)) {
      playerStripMarkerValues.set(node, node.getAttribute('data-octo-ambient-viewer-strip'));
    }
    node.setAttribute('data-octo-ambient-viewer-strip', '1');
    keep.add(node);
  }
  function neutralizePlayerControlStrip(video) {
    if (!video || !video.isConnected) {
      restorePlayerStripMarkersExcept(new Set());
      return;
    }
    const mediaRect = getPaintedVideoRect(video) || videoSourceRect(video);
    const playerRect = videoShadowRegion(video) || mediaRect;
    if (!mediaRect || !playerRect || mediaRect.width < 120 || mediaRect.height < 100) return;

    const selector = [
      'div.css-q1quq8',
      '[data-e2e="anchoring-playback-chrome"]',
      '[data-e2e="anchoring-playback-chrome"] [class*="DivControlsRow"]',
      '[class*="DivVideoControlBottom"]',
      '[class*="DivPlayerControls"]',
      '[class*="DivVideoControlBar"]',
      '[class*="DivPlayerControlBar"]',
      '[class*="DivVideoProgress"]',
      '[class*="DivPlayerProgress"]',
      '[class*="DivProgressBar"]',
      '[class*="DivSeekBar"]',
      '[class*="DivPlaybackBar"]',
      '[class*="ProgressBar"]',
      '[class*="progress-bar"]',
      '[role="progressbar"]',
      '[data-e2e*="progress"]'
    ].join(',');
    let candidates = [];
    try { candidates = Array.from(document.querySelectorAll(selector)); } catch (_) {}
    const keep = new Set();
    const semanticPattern = /(anchoring-playback-chrome|divplaybackchrome|divcontrolsrow|videocontrolbottom|playercontrols|videocontrolbar|playercontrolbar|videoprogress|playerprogress|progressbar|seekbar|playbackbar|progress)/i;

    for (const node of candidates) {
      if (!node || !node.isConnected || node === video || (node.contains && node.contains(video))) continue;
      const tag = String(node.tagName || '').toLowerCase();
      if (!['div', 'span', 'section', 'aside', 'li'].includes(tag)) continue;
      let rect, computed;
      try { rect = node.getBoundingClientRect(); computed = getComputedStyle(node); } catch (_) { continue; }
      if (!rect || computed.display === 'none' || computed.visibility === 'hidden' || Number(computed.opacity) < 0.02) continue;

      const signature = ((node.id || '') + ' ' + classString(node) + ' ' +
        (node.getAttribute('data-e2e') || '') + ' ' + (node.getAttribute('role') || '')).toLowerCase();
      const knownFixedStrip = node.matches('div.css-q1quq8') && computed.position === 'fixed' && (parseInt(computed.zIndex, 10) || 0) >= 1000;
      const playbackChromeStrip = node.matches('[data-e2e="anchoring-playback-chrome"]') ||
        node.matches('[data-e2e="anchoring-playback-chrome"] [class*="DivControlsRow"]');
      const semanticStrip = semanticPattern.test(signature);
      if (!knownFixedStrip && !playbackChromeStrip && !semanticStrip) continue;

      // TikTok's playback chrome is 64px high; its controls row is 52px.
      // Both are valid targets when they overlap the active player's edge.
      const maxHeight = (knownFixedStrip || playbackChromeStrip) ? 72 : 44;
      if (rect.height < 0.8 || rect.height > maxHeight || rect.width < Math.max(120, mediaRect.width * 0.42)) continue;
      const overlap = Math.max(0, Math.min(rect.right, playerRect.right) - Math.max(rect.left, playerRect.left));
      if (overlap < Math.max(100, mediaRect.width * 0.45)) continue;

      const nearPlayerTop = rect.top <= playerRect.top + 44 && rect.bottom >= playerRect.top - 10;
      const nearPlayerBottom = rect.bottom >= playerRect.bottom - 48 && rect.top <= playerRect.bottom + 12;
      const nearMediaTop = rect.top <= mediaRect.top + 34 && rect.bottom >= mediaRect.top - 8;
      const nearMediaBottom = rect.bottom >= mediaRect.bottom - 38 && rect.top <= mediaRect.bottom + 12;
      if (!(nearPlayerTop || nearPlayerBottom || nearMediaTop || nearMediaBottom)) continue;

      markPlayerStrip(node, keep);
      // Some builds put the coloured track in a thin child instead of the host.
      // Mark only thin, full-width progress descendants; do not touch controls.
      let children = [];
      try { children = Array.from(node.querySelectorAll('[class*="Progress"], [class*="progress"], [class*="Seek"], [class*="seek"], [class*="Track"], [class*="track"]')); } catch (_) {}
      for (const child of children) {
        if (!child || !child.isConnected) continue;
        let childRect;
        try { childRect = child.getBoundingClientRect(); } catch (_) { continue; }
        if (childRect.height < 0.8 || childRect.height > 16 || childRect.width < Math.max(100, mediaRect.width * 0.38)) continue;
        const childOverlap = Math.max(0, Math.min(childRect.right, playerRect.right) - Math.max(childRect.left, playerRect.left));
        if (childOverlap < Math.max(90, mediaRect.width * 0.4)) continue;
        const childNearEdge = childRect.top <= playerRect.top + 50 || childRect.bottom >= playerRect.bottom - 50 ||
          childRect.top <= mediaRect.top + 40 || childRect.bottom >= mediaRect.bottom - 40;
        if (childNearEdge) markPlayerStrip(child, keep);
      }
    }
    restorePlayerStripMarkersExcept(keep);
  }

  // The video frame and its outer player backing use separate transparent
  // viewport planes. The video plane is anchored to the painted media rectangle;
  // the backing plane follows the selected outer player rectangle. Both remain
  // black and independent from the sampled Ambient Light colour.
  function updateVideoShadow(video, knownRect) {
    const masterEnabled = config.shadows_enabled !== false;
    const videoEnabled = masterEnabled && config.video_shadow_enabled !== false;
    const shadowOpacity = Math.max(0, Math.min(1, Number(config.shadow_opacity) / 100));
    const shadowBlur = Math.max(0, Math.min(120, Number(config.shadow_blur) || 0));
    if (videoEnabled && video && shadowOpacity > 0 && shadowBlur > 0) {
      applyVideoShadowFilter(video, shadowOpacity, shadowBlur);
    } else if (shadowedVideo) {
      restoreVideoShadowFilter(shadowedVideo);
    }

    const backdropEnabled = masterEnabled && config.backdrop_shadow_enabled !== false;
    const backdropOpacity = shadowOpacity;
    const backdropBlur = shadowBlur;
    let rect = knownRect !== undefined ? knownRect : null;
    if (!rect && video && video.isConnected) rect = videoShadowRegion(video);
    if (!backdropEnabled || !rect || rect.width < 80 || rect.height < 60 ||
        backdropOpacity <= 0 || backdropBlur <= 0 || rect.bottom < 0 || rect.top > window.innerHeight ||
        rect.right < 0 || rect.left > window.innerWidth) {
      if (shadowVisible) { backgroundShadow.style.opacity = '0'; shadowVisible = false; }
      lastShadowRect = null;
      return;
    }
    const blurSize = Math.max(1, backdropBlur);
    const offset = Math.max(6, Math.round(blurSize * 0.38));
    const values = [rect.left, rect.top, rect.width, rect.height, blurSize, offset, backdropOpacity];
    const changed = !lastShadowRect || values.some((value, index) => Math.abs(value - lastShadowRect[index]) > (index < 4 ? 1.25 : 0.001));
    if (changed) {
      const style = backgroundShadow.style;
      style.left = rect.left.toFixed(1) + 'px';
      style.top = rect.top.toFixed(1) + 'px';
      style.width = rect.width.toFixed(1) + 'px';
      style.height = rect.height.toFixed(1) + 'px';
      style.setProperty('background', 'transparent', 'important');
      style.setProperty('box-shadow', '0 0 ' + blurSize + 'px ' + Math.max(0, Math.round(blurSize * 0.08)) + 'px rgba(0, 0, 0, ' + backdropOpacity.toFixed(3) + '), 0 ' + offset + 'px ' + blurSize + 'px rgba(0, 0, 0, ' + (backdropOpacity * 0.82).toFixed(3) + ')', 'important');
      style.setProperty('clip-path', 'none', 'important');
      style.setProperty('overflow', 'visible', 'important');
      style.setProperty('filter', 'none', 'important');
      style.borderRadius = '0';
      lastShadowRect = values;
    }
    if (!shadowVisible) { backgroundShadow.style.opacity = '1'; shadowVisible = true; }
  }

  function targetFpsValue() { return Math.min(60, Math.max(1, Number(config.fps) || 20)); }
  function scheduleTick() {
    if (stopped || rafId || frameTimerId || document.visibilityState === 'hidden') return;
    // Keep active playback aligned to requestAnimationFrame. Delaying with a timer
    // and then waiting for another rAF added a second frame of latency and made
    // the advertised 60 FPS cap behave closer to 30 FPS on 60 Hz displays.
    const idleWithoutVideo = !currentVideo && lastNoVideoAt && performance.now() - lastNoVideoAt > 3000;
    if (idleWithoutVideo) {
      frameTimerId = window.setTimeout(() => {
        frameTimerId = 0;
        if (!stopped && document.visibilityState !== 'hidden') rafId = requestAnimationFrame(tick);
      }, 500);
    } else {
      rafId = requestAnimationFrame(tick);
    }
  }
  function markLayoutDirty() {
    // Keep the latest layout marked for the next bounded geometry pass. Resetting
    // lastLayout on every scroll event made continuous scrolling force a full
    // computed-style/ancestor walk on every rendered frame.
    lastCoverLayoutDrawAt = 0;
    if (!rafId && !frameTimerId && document.visibilityState !== 'hidden') scheduleTick();
  }
  function handleVisibilityChange() {
    if (document.visibilityState === 'hidden') {
      if (rafId) cancelAnimationFrame(rafId);
      if (frameTimerId) window.clearTimeout(frameTimerId);
      rafId = 0;
      frameTimerId = 0;
      return;
    }
    lastTickAt = 0;
    lastLayout = 0;
    lastCoverScan = 0;
    lastCoverLayoutDrawAt = 0;
    scheduleTick();
  }
  function clearRenderedMediaFrames() {
    lastBackgroundFrame = 0;
    backgroundFrameSequence = 0;
    lastCoverFrameDrawn = -1;
    lastCoverLayoutDrawAt = 0;
    lastDrawnIdentity = '';
    lastDrawnTime = -1;
    lastPhotoSource = '';
    lastPhotoDrawAt = 0;
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.opacity = '0';
    coverEntries.forEach((entry) => {
      entry.hasDrawn = false;
      entry.lastSourceFrame = -1;
      entry.lastRectKey = '';
      if (entry.surface) entry.surface.style.opacity = '0';
      if (entry.canvas) entry.canvas.style.opacity = '0';
      if (entry.fallback) entry.fallback.style.opacity = '0';
    });
  }

  function invalidateVideoSelection(clearCurrent = false) {
    forceVideoReselect = true;
    cachedDetailVideo = null;
    lastVideoSelectionScanAt = 0;
    lastScan = 0;
    lastColor = null;
    currentIdentity = '';
    lastObservedVideoTime = 0;
    clearRenderedMediaFrames();
    if (clearCurrent) {
      currentVideo = null;
      observeCurrentVideo(null);
    }
    if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
    backgroundShadow.style.opacity = '0'; shadowVisible = false;
    lastShadowRect = null;
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.opacity = '0';
    if (!rafId && !frameTimerId && document.visibilityState !== 'hidden') scheduleTick();
  }
  function handleVideoMediaEvent(event) {
    if (!event || !event.currentTarget || event.currentTarget !== currentVideo) return;
    invalidateVideoSelection(false);
    scheduleCommentsRefresh(75);
  }
  function observeCurrentVideo(video) {
    if (observedCurrentVideo === video) return;
    if (observedCurrentVideo && currentVideoMediaHandler) {
      ['loadstart', 'emptied', 'loadedmetadata', 'loadeddata', 'playing', 'seeking', 'seeked', 'ended'].forEach((name) => {
        observedCurrentVideo.removeEventListener(name, currentVideoMediaHandler, true);
      });
    }
    observedCurrentVideo = video || null;
    currentVideoMediaHandler = null;
    if (!video) return;
    currentVideoMediaHandler = handleVideoMediaEvent;
    ['loadstart', 'emptied', 'loadedmetadata', 'loadeddata', 'playing', 'seeking', 'seeked', 'ended'].forEach((name) => {
      video.addEventListener(name, currentVideoMediaHandler, true);
    });
  }
  function handleVideoDomMutation(records) {
    const now = performance.now();
    let videoRelevant = false;
    let panelCommentsRelevant = false;
    let listCommentsRelevant = false;
    let imagesRelevant = false;
    let newOpenShadowHost = false;
    for (const record of records || []) {
      const target = record.target;
      if (record.type === 'attributes') {
        const attributeName = String(record.attributeName || '').toLowerCase();
        if (target && (target.tagName === 'VIDEO' || target.tagName === 'SOURCE') &&
            ['src', 'poster', 'data-video-id', 'data-item-id'].includes(attributeName)) {
          videoRelevant = true;
        } else if (target && ['data-video-id', 'data-item-id'].includes(attributeName) &&
                   target.querySelector && target.querySelector('video, source')) {
          videoRelevant = true;
        }
        if (target && target.tagName === 'IMG' && attributeName === 'src') imagesRelevant = true;
      } else if (record.type === 'childList') {
        const groups = [record.addedNodes, record.removedNodes];
        for (const group of groups) {
          if (!group) continue;
          for (let i = 0; i < group.length; i += 1) {
            const node = group[i];
            if (!node || node.nodeType !== 1 || isOwnAmbientMutationNode(node)) continue;
            let hasMedia = node.tagName === 'VIDEO' || node.tagName === 'SOURCE';
            let hasImage = node.tagName === 'IMG';
            if ((!hasMedia || !hasImage) && node.querySelector) {
              if (!hasMedia) hasMedia = Boolean(node.querySelector('video, source'));
              if (!hasImage) hasImage = Boolean(node.querySelector('img'));
            }
            if (hasMedia) videoRelevant = true;
            if (hasImage) imagesRelevant = true;
            if (!newOpenShadowHost && node.shadowRoot && node.shadowRoot.mode === 'open') newOpenShadowHost = true;
            if (isCommentListNode(node)) listCommentsRelevant = true;
            else if (isCommentUiNode(node)) panelCommentsRelevant = true;
          }
        }
        if (isCommentListNode(target)) listCommentsRelevant = true;
        else if (isCommentUiNode(target)) panelCommentsRelevant = true;
      }
      if (videoRelevant && imagesRelevant && (panelCommentsRelevant || listCommentsRelevant)) break;
    }
    if (newOpenShadowHost) openSearchRootsDiscoveredAt = 0;
    if (imagesRelevant) {
      ambientImageCacheDirty = true;
      lastImageScanAt = 0;
    }
    if (panelCommentsRelevant) scheduleCommentsRefresh(180);
    else if (listCommentsRelevant) scheduleCommentsScrollRefresh(120);
    if (videoRelevant && now - lastVideoDomMutationAt >= 120) {
      lastVideoDomMutationAt = now;
      invalidateVideoSelection(false);
    }
  }
  function handleScrollEnd(event) {
    if (isCommentsScrollTarget(event && event.target)) {
      // Element.scrollend is also dispatched for the independently scrolling
      // comments column. It is not a feed swipe and must not clear currentVideo.
      scheduleCommentsRefresh(55);
      window.setTimeout(() => scheduleCommentsRefresh(70), 190);
      return;
    }
    // A real feed/detail scroll has settled: allow the player selector to switch posts.
    invalidateVideoSelection(true);
    observeCurrentVideo(null);
  }
  function handleWheel(event) {
    if (isCommentsScrollTarget(event && event.target)) {
      scheduleCommentsScrollRefresh(70);
      return;
    }
    // A wheel event can precede the actual feed transition, so rescore the player
    // without clearing the current source until the main scroll settles.
    forceVideoReselect = true;
    cachedDetailVideo = null;
    lastVideoSelectionScanAt = 0;
    markLayoutDirty();
  }
  window.addEventListener('scroll', markLayoutDirty, { passive: true, capture: true });
  window.addEventListener('scrollend', handleScrollEnd, { passive: true, capture: true });
  window.addEventListener('wheel', handleWheel, { passive: true, capture: true });
  document.addEventListener('click', handleCommentsInteraction, true);
  document.addEventListener('scroll', handleCommentsScroll, true);
  document.addEventListener('transitionend', handleCommentsTransition, true);
  document.addEventListener('animationend', handleCommentsTransition, true);
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    videoDomObserver = new MutationObserver(handleVideoDomMutation);
    videoDomObserver.observe(document.documentElement, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['src', 'poster', 'data-video-id', 'data-item-id']
    });
  }
  window.addEventListener('resize', markLayoutDirty, { passive: true });
  if (window.visualViewport) {
    window.visualViewport.addEventListener('scroll', markLayoutDirty, { passive: true });
    window.visualViewport.addEventListener('resize', markLayoutDirty, { passive: true });
  }
  document.addEventListener('visibilitychange', handleVisibilityChange);
  const handleHistoryNavigation = () => {
    forceVideoReselect = true;
    cachedDetailVideo = null;
    lastVideoSelectionScanAt = 0;
    if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
    observeCurrentVideo(null);
    backgroundShadow.style.opacity = '0'; shadowVisible = false;
    lastShadowRect = null;
    currentVideo = null;
    currentIdentity = '';
    lastColor = null;
    lastDrawnIdentity = '';
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.opacity = '0';
    markLayoutDirty();
  };
  window.addEventListener('popstate', handleHistoryNavigation);
  window.addEventListener('hashchange', handleHistoryNavigation);
  window.addEventListener('pageshow', handleHistoryNavigation);
  // Watchdog: if the render loop was lost (page transition, throttled timers) restart it.
  watchdogId = window.setInterval(() => {
    if (stopped || document.visibilityState === 'hidden') return;
    if (performance.now() - lastTickAt > 4000) {
      if (rafId) cancelAnimationFrame(rafId);
      if (frameTimerId) window.clearTimeout(frameTimerId);
      rafId = 0; frameTimerId = 0;
      scheduleTick();
    }
  }, 2000);

  let tickErrorCount = 0;
  let lastNoVideoAt = 0;
  function safeStep(label, fn) {
    try { return fn(); }
    catch (error) {
      tickErrorCount += 1;
      if (tickErrorCount <= 5) { try { console.debug('[Ambient Light] ' + label + ':', error); } catch (_) {} }
      return undefined;
    }
  }
  function resetRouteState() {
    if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
    observeCurrentVideo(null);
    backgroundShadow.style.opacity = '0'; shadowVisible = false;
    lastShadowRect = null;
    currentVideo = null;
    forceVideoReselect = true;
    cachedDetailVideo = null;
    currentIdentity = '';
    lastDrawnIdentity = '';
    lastPhotoSource = '';
    lastPhotoDrawAt = 0;
    lastVideoCandidateAt = 0;
    lastVideoSelectionScanAt = 0;
    blockedIdentity = '';
    backgroundBlockedIdentity = '';
    backgroundRetryAt = 0;
    lastColor = null;
    lastRect = null; lastShadowRect = null;
    lastBackgroundFrame = 0;
    backgroundFrameSequence = 0;
    lastCoverFrameDrawn = -1;
    lastScan = 0;
    lastLayout = 0;
    lastCoverScan = 0;
    lastCoverLayoutDrawAt = 0;
    lastBackgroundError = '';
    lastImageScanAt = 0;
    ambientImageCacheDirty = true;
    ambientImageCacheAt = 0;
    restoreAllImageGlows();
    paintedRectCache = null;
    coverEntries.forEach((entry) => { entry.hasDrawn = false; entry.lastSourceFrame = -1; entry.lastRectKey = ''; if (entry.surface) entry.surface.style.opacity = '0'; });
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.opacity = '0';
    if (shadowVisible) { backgroundShadow.style.opacity = '0'; shadowVisible = false; }
  }
  function tick(now) {
    rafId = 0;
    if (stopped) return;
    const frameInterval = 1000 / targetFpsValue();
    if (lastTickAt && now - lastTickAt < frameInterval - 0.5) {
      scheduleTick();
      return;
    }
    try {
      if (document.visibilityState !== 'hidden') {
        lastTickAt = now;
        frameStamp += 1;
        if (now - lastLayerHostCheckAt >= 1200) {
          lastLayerHostCheckAt = now;
          safeStep('shadow-host', () => {
            const liveShadowHost = document.documentElement || document.body;
            if (backgroundShadow.parentNode !== liveShadowHost) liveShadowHost.appendChild(backgroundShadow);
            if (videoShadow.parentNode !== liveShadowHost) liveShadowHost.appendChild(videoShadow);
            const liveLayerHost = document.body || document.documentElement;
            if (layer.parentNode !== liveLayerHost) {
              if (liveLayerHost.firstChild) liveLayerHost.insertBefore(layer, liveLayerHost.firstChild);
              else liveLayerHost.appendChild(layer);
            }
          });
        }
        const nextHref = window.location.href;
        if (nextHref !== currentHref) {
          // TikTok changes tabs and detail pages without a full reload. Drop the
          // previous route's media reference before selecting the new page player.
          currentHref = nextHref;
          detailRouteCache = null;
          safeStep('route-reset', resetRouteState);
        }
        // Geometry reads (player ancestors, clipping and computed styles) do not
        // need to run at the full canvas FPS. Keep the visual frame loop at the
        // configured rate, but cap the expensive layout pass at 10 Hz.
        const layoutInterval = Math.max(100, 1000 / targetFpsValue());
        if (currentVideo && currentVideo.isConnected) {
          const currentTime = Number(currentVideo.currentTime) || 0;
          const loopedOrRestarted = lastObservedVideoTime > 0.3 && currentTime < lastObservedVideoTime - 0.6;
          if (loopedOrRestarted) {
            clearRenderedMediaFrames();
            lastColor = null;
            lastScan = 0;
            lastShadowRect = null;
            lastObservedVideoTime = currentTime;
            updateVideoShadow(currentVideo);
            scheduleCommentsRefresh(55);
          } else {
            lastObservedVideoTime = currentTime;
          }
        }
        if (now - lastLayout >= layoutInterval) {
          safeStep('select-video', () => {
            const detailRoute = isVideoDetailRouteForCurrentPage();
            const shouldSelectVideo = forceVideoReselect || !currentVideo || !currentVideo.isConnected || (detailRoute && !isVideoElementRenderable(currentVideo)) || now - lastVideoSelectionScanAt >= 300;
            const candidateVideo = shouldSelectVideo ? activeVideo() : currentVideo;
            if (shouldSelectVideo) lastVideoSelectionScanAt = now;
            if (candidateVideo) {
              const previousVideo = currentVideo;
              const identity = identityFor(candidateVideo);
              if (identity !== currentIdentity || previousVideo !== candidateVideo) {
                currentIdentity = identity;
                blockedIdentity = '';
                backgroundBlockedIdentity = '';
                backgroundRetryAt = 0;
                lastColor = null;
                lastScan = 0;
                lastCanvasError = '';
                lastBackgroundError = '';
                lastDrawnIdentity = '';
                lastDrawnTime = -1;
                lastBackgroundFrame = 0;
                backgroundFrameSequence = 0;
                lastCoverFrameDrawn = -1;
                lastPhotoSource = '';
                lastPhotoDrawAt = 0;
                backgroundCanvas.style.opacity = '0';
                backgroundFallback.style.opacity = '0';
                if (shadowVisible) { backgroundShadow.style.opacity = '0'; shadowVisible = false; }
                lastShadowRect = null;
                // Reset every cached frame when the media element or its post identity changes.
                coverEntries.forEach((entry) => { entry.hasDrawn = false; entry.lastSourceFrame = -1; entry.lastRectKey = ''; if (entry.surface) entry.surface.style.opacity = '0'; if (entry.canvas) entry.canvas.style.opacity = '0'; if (entry.fallback) entry.fallback.style.opacity = '0'; });
                lastCoverScan = 0;
                lastPlayerStripScanAt = 0;
                ambientImageCacheDirty = true;
                lastImageScanAt = 0;
                scheduleCommentsRefresh(60);
              }
              currentVideo = candidateVideo;
              lastObservedVideoTime = Number(candidateVideo.currentTime) || 0;
              observeCurrentVideo(candidateVideo);
              forceVideoReselect = false;
              lastVideoCandidateAt = now;
              lastNoVideoAt = 0;
            } else if (!forceVideoReselect && currentVideo && currentVideo.isConnected &&
                       ((isVideoDetailRouteForCurrentPage() && isVideoElementRenderable(currentVideo)) ||
                        (currentVideo.videoWidth > 0 && currentVideo.videoHeight > 0 &&
                         (currentVideo.paused || currentVideo.ended || now - lastVideoCandidateAt < 15000)))) {
              // Keep the selected element during short decoder stalls (readyState 1).
            } else {
              currentVideo = null;
              lastObservedVideoTime = 0;
              observeCurrentVideo(null);
              currentIdentity = '';
              blockedIdentity = '';
              lastColor = null;
              lastRect = null; lastShadowRect = null;
              if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
              backgroundShadow.style.opacity = '0'; shadowVisible = false;
              if (!isPhotoDetailRoute()) {
                backgroundCanvas.style.opacity = '0';
                backgroundFallback.style.opacity = '0';
                coverEntries.forEach((entry) => { if (entry.surface) entry.surface.style.opacity = '0'; });
              }
              if (!lastNoVideoAt) lastNoVideoAt = now;
              forceVideoReselect = false;
            }
            updateVideoShadow(currentVideo);
            lastLayout = now;
          });
        }
        safeStep('draw-background', () => drawBackground(currentVideo, now));
        safeStep('draw-covers', () => drawCoverCanvases(currentVideo, now));
        if (now - lastPlayerStripScanAt >= 1100) {
          lastPlayerStripScanAt = now;
          safeStep('player-strip', () => neutralizePlayerControlStrip(currentVideo));
        }
        if (now - lastCoverScan >= 4000) {
          lastCoverScan = now;
          if (currentVideo) safeStep('cover-scan', () => scanAndCoverTikTokUnderlay(currentVideo));
        }
        if (now - lastImageScanAt >= AMBIENT_IMAGE_SCAN_INTERVAL_MS) {
          lastImageScanAt = now;
          safeStep('image-glow-scan', scanAndApplyImageGlows);
        }
        if (config.comments_enabled && now - lastCommentsPanelScanAt >= COMMENTS_PANEL_SCAN_INTERVAL_MS) {
          safeStep('comments-scan', () => {
            scanAndCoverCommentsPanel(currentVideo);
            if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected && now - lastCommentsListScanAt >= COMMENTS_LIST_SCAN_INTERVAL_MS) {
              scanAndCoverCommentItems();
            }
          });
        }
        safeStep('sample-color', () => {
          const interval = Math.max(250, Number(config.analysis_interval) || 500);
          if (currentVideo && now - lastScan >= interval) {
            lastScan = now;
            const sampled = sampleVideo(currentVideo, currentIdentity);
            if (sampled) {
              const speed = Math.max(0.25, Math.min(2.5, Number(config.animation_speed) || 1));
              lastColor = mixColor(lastColor, sampled, Math.min(0.8, 0.22 * speed)); report('active');
            } else if (blockedIdentity === currentIdentity || !sampleContext || currentVideo.readyState < 2) {
              if (!lastColor) lastColor = fallbackColor();
              report('fallback');
            }
            if (lastColor) updateCoverFallbacks();
          }
        });
        if (!currentVideo) report(lastImageGlowCount > 0 ? 'active' : 'waiting');
      }
    } catch (error) {
      tickErrorCount += 1;
      try { console.debug('[Ambient Light] tick:', error); } catch (_) {}
    } finally {
      // The loop must never die because of one failed frame.
      scheduleTick();
    }
  }

  function refresh() {
    // TikTok may reuse the detail-page DOM while swapping videos on next/previous
    // and browser back/forward. Invalidate the retained source and force a fresh scan.
    forceVideoReselect = true;
    currentHref = window.location.href;
    detailRouteCache = null;
    if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
    observeCurrentVideo(null);
    backgroundShadow.style.opacity = '0'; shadowVisible = false;
    currentVideo = null;
    currentIdentity = '';
    cachedDetailVideo = null;
    lastColor = null;
    lastDrawnIdentity = '';
    lastDrawnTime = -1;
    lastBackgroundFrame = 0;
    lastPhotoSource = '';
    lastPhotoDrawAt = 0;
    backgroundFrameSequence = 0;
    lastRect = null;
    lastShadowRect = null;
    lastImageScanAt = 0;
    ambientImageCacheDirty = true;
    ambientImageCacheAt = 0;
    if (shadowVisible) { backgroundShadow.style.opacity = '0'; shadowVisible = false; }
    backgroundCanvas.style.opacity = '0';
    backgroundFallback.style.opacity = '0';
    lastTickAt = 0;
    lastLayout = 0;
    lastVideoSelectionScanAt = 0;
    lastScan = 0;
    lastCoverScan = 0;
    lastCoverFrameDrawn = -1;
    lastCoverLayoutDrawAt = 0;
    paintedRectCache = null;
    coverEntries.forEach((entry) => {
      entry.lastSourceFrame = -1;
      entry.lastRectKey = '';
      if (entry.surface) entry.surface.style.opacity = '0';
    });
    scheduleTick();
  }
  function update(next, nextThemeColor) {
    const previousFps = targetFpsValue();
    const previousComments = config.comments_enabled;
    const previousDimming = config.dimming_mode + ':' + config.background_dimming + ':' + config.backdrop_dimming + ':' + config.comments_dimming + ':' + config.theme_dimming_color;
    Object.assign(config, next || {});
    config.shadows_enabled = config.shadows_enabled === true;
    config.video_shadow_enabled = config.video_shadow_enabled === true;
    config.backdrop_shadow_enabled = config.backdrop_shadow_enabled === true;
    config.shadow_opacity = Math.max(0, Math.min(100, Number(config.shadow_opacity) || 0));
    config.shadow_blur = Math.max(0, Math.min(120, Number(config.shadow_blur) || 0));
    if (typeof nextThemeColor === 'string' && nextThemeColor) config.theme_dimming_color = nextThemeColor;
    config.fps = Math.min(60, Math.max(1, Number(config.fps) || 20));
    ['background_dimming', 'backdrop_dimming', 'comments_dimming'].forEach((key) => { config[key] = Math.max(0, Math.min(80, Number(config[key]) || 0)); });
    config.dimming_mode = ['off', 'black', 'theme'].includes(config.dimming_mode) ? config.dimming_mode : 'off';
    if (targetFpsValue() !== previousFps) {
      if (frameTimerId) { window.clearTimeout(frameTimerId); frameTimerId = 0; }
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      lastTickAt = 0;
      scheduleTick();
    }
    styleBackground();
    coverEntries.forEach((entry) => { entry.lastSourceFrame = -1; entry.lastRectKey = ''; });
    const nextDimming = config.dimming_mode + ':' + config.background_dimming + ':' + config.backdrop_dimming + ':' + config.comments_dimming + ':' + config.theme_dimming_color;
    if (nextDimming !== previousDimming) { lastBackgroundFrame = 0; lastCoverFrameDrawn = -1; lastPhotoDrawAt = 0; lastLayout = 0; }
    if (previousComments === config.comments_enabled && config.enabled !== false) {
      // Only visual parameters changed: no DOM re-scan needed, the next tick redraws.
    } else if (config.comments_enabled === false) {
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
    } else {
      scanAndCoverCommentsPanel(currentVideo && currentVideo.isConnected ? currentVideo : null);
      if (lastCommentsPanelRoot && lastCommentsPanelRoot.isConnected) scanAndCoverCommentItems();
    }
    lastShadowRect = null;
    lastImageScanAt = 0;
    ambientImageCacheDirty = true;
    ambientImageCacheAt = 0;
    scanAndApplyImageGlows();
    updateVideoShadow(currentVideo);
    if (nextDimming !== previousDimming) scheduleCommentsRefresh(60);
    if (lastColor && currentVideo && blockedIdentity !== currentIdentity) { updateCoverFallbacks(); }
    else if (blockedIdentity === currentIdentity && currentIdentity) { lastColor = fallbackColor(); updateCoverFallbacks(); report('fallback'); }
    if (config.enabled === false) stop();
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (frameTimerId) window.clearTimeout(frameTimerId);
    window.removeEventListener('scroll', markLayoutDirty, true);
    window.removeEventListener('scrollend', handleScrollEnd, true);
    window.removeEventListener('wheel', handleWheel, true);
    document.removeEventListener('click', handleCommentsInteraction, true);
    document.removeEventListener('scroll', handleCommentsScroll, true);
    document.removeEventListener('transitionend', handleCommentsTransition, true);
    document.removeEventListener('animationend', handleCommentsTransition, true);
    if (commentsRefreshTimeout) { window.clearTimeout(commentsRefreshTimeout); commentsRefreshTimeout = 0; }
    if (commentsScrollRefreshTimeout) { window.clearTimeout(commentsScrollRefreshTimeout); commentsScrollRefreshTimeout = 0; }
    if (videoDomObserver) { videoDomObserver.disconnect(); videoDomObserver = null; }
    observeCurrentVideo(null);
    window.removeEventListener('resize', markLayoutDirty);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('scroll', markLayoutDirty);
      window.visualViewport.removeEventListener('resize', markLayoutDirty);
    }
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    window.removeEventListener('popstate', handleHistoryNavigation);
    window.removeEventListener('hashchange', handleHistoryNavigation);
    window.removeEventListener('pageshow', handleHistoryNavigation);
    if (watchdogId) { window.clearInterval(watchdogId); watchdogId = 0; }
    disconnectCommentsMutationObserver();
    lastCommentsPanelRoot = null;
    restoreCoverHosts();
    restoreUnusedCommentPaintOverrides(new Set());
    restoreCommentBackdropOverrides(new Set());
    activeCommentPaintHosts = new Set();
    restoreShadowPseudoStyles();
    restorePlayerStripMarkersExcept(new Set());
    restoreAllImageGlows();
    if (shadowedVideo) restoreVideoShadowFilter(shadowedVideo);
    if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
    if (backgroundShadow && backgroundShadow.parentNode) backgroundShadow.parentNode.removeChild(backgroundShadow);
    if (videoShadow && videoShadow.parentNode) videoShadow.parentNode.removeChild(videoShadow);
    if (uiRoot && uiRootOriginal) {
      if (uiRootOriginal.position) uiRoot.style.setProperty('position', uiRootOriginal.position, uiRootOriginal.positionPriority);
      else uiRoot.style.removeProperty('position');
      if (uiRootOriginal.zIndex) uiRoot.style.setProperty('z-index', uiRootOriginal.zIndex, uiRootOriginal.zIndexPriority);
      else uiRoot.style.removeProperty('z-index');
    }
    try { sampleCanvas.width = 1; sampleCanvas.height = 1; backgroundCanvas.width = 1; backgroundCanvas.height = 1; } catch (_) {}
    if (globalThis.__octoAmbientLightController === controller) globalThis.__octoAmbientLightController = null;
  }
  const controller = { __octoAmbientLightBuild: '1.0.2-performance-optimized-20261208', update: update, stop: stop, refresh: refresh };
  globalThis.__octoAmbientLightController = controller;
  styleBackground();
  if (!config.enabled) { stop(); return { ok: true, enabled: false }; }
  scheduleTick();
  return { ok: true, enabled: true };
})()`;

const PAGE_NAVIGATE_CODE = String.raw`return (() => {
  const controller = globalThis.__octoAmbientLightController;
  if (!controller || controller.__octoAmbientLightBuild !== '1.0.2-performance-optimized-20261208') return false;
  if (typeof controller.refresh === 'function') controller.refresh();
  return true;
})()`;

const PAGE_STOP_CODE = String.raw`return (() => {
  const controller = globalThis.__octoAmbientLightController;
  if (controller && typeof controller.stop === 'function') controller.stop();
  const layer = document.getElementById('octo-ambient-light-layer');
  if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
  const backgroundShadow = document.getElementById('octo-ambient-light-background-shadow');
  if (backgroundShadow && backgroundShadow.parentNode) backgroundShadow.parentNode.removeChild(backgroundShadow);
  const videoShadow = document.getElementById('octo-ambient-light-video-shadow');
  if (videoShadow && videoShadow.parentNode) videoShadow.parentNode.removeChild(videoShadow);
  document.querySelectorAll('img[data-octo-ambient-image-glow="1"]').forEach((image) => { image.style.removeProperty('filter'); image.style.removeProperty('transition'); image.removeAttribute('data-octo-ambient-image-glow'); });
  const staleShadowOverlay = document.getElementById('octo-ambient-light-shadow-overlay');
  if (staleShadowOverlay && staleShadowOverlay.parentNode) staleShadowOverlay.parentNode.removeChild(staleShadowOverlay);
  return true;
})()`;

async function applyPageSettings() {
  if (!active || !pageReady) return;
  try {
      await ensurePageCss();
    const result = await octo.page.run(PAGE_APPLY_CODE, { settings: currentSettings, themeColor: currentThemeColor });
    if (result && result.ok) {
      await setPanelStatus('Поиск видеоплеера');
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
  if (key === 'comments_enabled' || key === 'shadows_enabled' ||
      key === 'video_shadow_enabled' || key === 'backdrop_shadow_enabled') {
    value = Boolean(value);
  } else if (key === 'dimming_mode') {
    value = ['off', 'black', 'theme'].includes(value) ? value : 'off';
  } else if (key in NUMERIC_RANGES) {
    const range = NUMERIC_RANGES[key];
    value = clamp(value, range[0], range[1]);
  }
  try {
    await octo.settings.set(key, value);
    currentSettings[key] = value;
    requestApply();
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
    await migrateFpsDefault();
    readSettings();
    await refreshThemeColor();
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
        if (!active || !pageReady) return;
        onPageNavigated();
      });
      offThemeChange = octo.onThemeChange((theme) => {
        currentThemeColor = extractThemeColor(theme);
        requestApply(0);
        void sendPanelState();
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
  if (applyTimer) { clearTimeout(applyTimer); applyTimer = null; }
  if (navigateTimer) { clearTimeout(navigateTimer); navigateTimer = null; }
  try {
    await octo.page.run(PAGE_STOP_CODE).catch(() => {});
    await octo.page.removeCSS(STYLE_ID).catch(() => {});
  } catch (_) {}
  pageCssInstalled = false;
  if (offWindowMessage) offWindowMessage();
  if (offWindowClose) offWindowClose();
  if (offPageMessage) offPageMessage();
  if (offVideoChange) offVideoChange();
  if (offThemeChange) offThemeChange();
  offWindowMessage = offWindowClose = offPageMessage = offVideoChange = offThemeChange = null;
  await octo.commands.remove(COMMAND_ID).catch(() => {});
  await octo.ui.removePanelRow(ROW_ID).catch(() => {});
  await octo.ui.window.close(WINDOW_ID).catch(() => {});
}

// Full page load: the page lost our CSS and controller, install everything again.
function onPageReady() {
  pageReady = true;
  pageCssInstalled = false;
  requestApply(0);
}

// SPA navigation (back/forward, next/previous video): CSS and controller survive,
// so only ask the controller to re-select the player. Coalesced to avoid piling up
// page.run calls (and the 30 setCSS/min limit) while the user pages quickly.
let navigateTimer = null;
let navigateBusy = false;
function onPageNavigated() {
  pageReady = true;
  if (!active) return;
  if (navigateTimer) clearTimeout(navigateTimer);
  navigateTimer = setTimeout(async () => {
    navigateTimer = null;
    if (navigateBusy) { onPageNavigated(); return; }
    navigateBusy = true;
    try {
      const alive = await octo.page.run(PAGE_NAVIGATE_CODE);
      if (!alive) await applyPageSettings();
    } catch (error) {
      octo.log('[Ambient Light] Не удалось обновить после перехода:', error);
    } finally {
      navigateBusy = false;
    }
  }, 150);
}

let applyTimer = null;
function requestApply(delay = 90) {
  if (applyTimer) clearTimeout(applyTimer);
  applyTimer = setTimeout(() => { applyTimer = null; void applyPageSettings(); }, delay);
}

function onSettingsChanged(values) {
  currentSettings = normalizeSettings(values);
  requestApply();
  void sendPanelState();
}

offActivate = octo.onActivate(activate);
offDeactivate = octo.onDeactivate(deactivate);
offPageReady = octo.onPageReady(onPageReady);
offPageNavigate = octo.onPageNavigate(onPageNavigated);
offSettingsChange = octo.onSettingsChange(onSettingsChanged);
