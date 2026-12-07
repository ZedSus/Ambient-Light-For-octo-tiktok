'use strict';

(() => {
  const bridge = window.octoPanel;
  const ids = [
    'brightness', 'blur', 'opacity', 'saturation', 'glow_intensity',
    'animation_speed', 'analysis_interval', 'fps', 'size_mode',
    'shadow_opacity', 'shadow_blur',
    'background_dimming', 'backdrop_dimming', 'comments_dimming',
  ];
  const defaults = {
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
  };
  let state = { ...defaults };

  function formatValue(key, value) {
    if (key === 'blur' || key === 'shadow_blur') return Math.round(Number(value)) + ' px';
    if (key === 'animation_speed') return Number(value).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
    if (key === 'analysis_interval') return Math.round(Number(value)) + ' мс';
    if (key === 'fps') return Math.round(Number(value)) + ' FPS';
    return Math.round(Number(value)) + '%';
  }

  function updateSliderValue(key, value) {
    const output = document.getElementById(key + '-value');
    if (!output) return;
    const formatted = formatValue(key, value);
    output.value = formatted;
    output.textContent = formatted;
  }

  function render(next) {
    state = { ...defaults, ...(next || {}) };
    const commentsEnabled = document.getElementById('comments_enabled');
    if (commentsEnabled) commentsEnabled.checked = Boolean(state.comments_enabled);
    syncDimmingButtons();
    for (const key of ['shadows_enabled', 'video_shadow_enabled', 'backdrop_shadow_enabled']) {
      const input = document.getElementById(key);
      if (input) input.checked = Boolean(state[key]);
    }
    for (const key of ids) {
      const input = document.getElementById(key);
      if (!input) continue;
      input.value = state[key] ?? defaults[key];
      updateSliderValue(key, input.value);
    }
    setStatusText(window.__ambientStatus || 'Настройки загружены');
  }

  function setStatusText(status) {
    const text = document.getElementById('status-text');
    const dot = document.getElementById('status-dot');
    if (text) text.textContent = status;
    if (dot) {
      let kind = 'waiting';
      if (status === 'Canvas недоступен — запасной цвет') kind = 'fallback';
      else if (status === 'Подсветка активна') kind = 'active';
      else if (status === 'Выключено') kind = 'disabled';
      dot.dataset.state = kind;
    }
  }

  function send(key, value) {
    state[key] = value;
    if (bridge && typeof bridge.postMessage === 'function') {
      bridge.postMessage({ type: 'setting', key, value }).catch(() => {});
    }
  }

  function syncDimmingButtons() {
    const blackButton = document.getElementById('dimming-black');
    const themeButton = document.getElementById('dimming-theme');
    const mode = state.dimming_mode || 'off';
    if (blackButton) {
      const active = mode === 'black';
      blackButton.classList.toggle('active', active);
      blackButton.setAttribute('aria-pressed', String(active));
    }
    if (themeButton) {
      const active = mode === 'theme';
      themeButton.classList.toggle('active', active);
      themeButton.setAttribute('aria-pressed', String(active));
    }
  }

  function chooseDimmingMode(mode) {
    const next = state.dimming_mode === mode ? 'off' : mode;
    send('dimming_mode', next);
    syncDimmingButtons();
  }

  function bind() {
    const commentsEnabled = document.getElementById('comments_enabled');
    if (commentsEnabled) commentsEnabled.addEventListener('change', (event) => send('comments_enabled', event.target.checked));
    const blackButton = document.getElementById('dimming-black');
    const themeButton = document.getElementById('dimming-theme');
    if (blackButton) blackButton.addEventListener('click', () => chooseDimmingMode('black'));
    if (themeButton) themeButton.addEventListener('click', () => chooseDimmingMode('theme'));
    for (const key of ['shadows_enabled', 'video_shadow_enabled', 'backdrop_shadow_enabled']) {
      const input = document.getElementById(key);
      if (!input) continue;
      input.addEventListener('change', (event) => {
        const enabled = event.target.checked;
        // Turning an individual shadow back on also lifts the global OFF switch.
        // This keeps the individual control immediately useful after "all shadows off".
        if (enabled && key !== 'shadows_enabled' && !state.shadows_enabled) {
          state.shadows_enabled = true;
          const master = document.getElementById('shadows_enabled');
          if (master) master.checked = true;
          send('shadows_enabled', true);
        }
        send(key, enabled);
      });
    }
    for (const key of ids) {
      const input = document.getElementById(key);
      if (!input) continue;
      if (input.type === 'range') {
        input.addEventListener('input', () => updateSliderValue(key, input.value));
        input.addEventListener('change', () => {
          const value = Number(input.value);
          updateSliderValue(key, value);
          send(key, value);
        });
      } else {
        input.addEventListener('change', () => send(key, input.value));
      }
    }
  }

  function applyTheme(theme) {
    if (!theme) return;
    document.body.dataset.theme = theme.dark ? 'dark' : 'light';
    const tokens = theme.tokens && typeof theme.tokens === 'object' ? theme.tokens : {};
    const accent = tokens.primary || tokens.primaryContainer || tokens.secondary || tokens.tertiary;
    if (typeof accent === 'string' && accent.trim()) document.documentElement.style.setProperty('--accent', accent.trim());
  }

  document.addEventListener('DOMContentLoaded', () => {
    bind();
    if (!bridge) {
      setStatusText('Окно Octo недоступно');
      return;
    }
    try {
      applyTheme(bridge.theme.get());
      bridge.theme.onChange(applyTheme);
    } catch (_) {}
    bridge.onMessage((data) => {
      if (!data || typeof data !== 'object') return;
      if (data.type === 'state') {
        render(data.settings);
        if (typeof data.themeColor === 'string' && data.themeColor) document.documentElement.style.setProperty('--accent', data.themeColor);
        if (data.status) {
          const labels = {
            active: 'Подсветка активна',
            fallback: 'Canvas недоступен — запасной цвет',
            waiting: 'Ожидание видеоплеера',
            disabled: 'Выключено',
          };
          window.__ambientStatus = labels[data.status] || data.status;
          setStatusText(window.__ambientStatus);
        }
      }
    });
    render(state);
    bridge.postMessage({ type: 'ready' }).catch(() => {});
  });
})();
