'use strict';

(() => {
  const bridge = window.octoPanel;
  const ids = [
    'brightness', 'blur', 'opacity', 'saturation', 'glow_intensity',
    'animation_speed', 'analysis_interval', 'fps', 'fixed_color', 'size_mode', 'video_shadow_opacity', 'video_shadow_blur',
  ];
  const defaults = {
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
  };
  let state = { ...defaults };

  function formatValue(key, value) {
    if (key === 'blur' || key === 'video_shadow_blur') return Math.round(Number(value)) + ' px';
    if (key === 'animation_speed') return Number(value).toFixed(2).replace(/0+$/, '').replace(/\.$/, '') + '×';
    if (key === 'analysis_interval') return Math.round(Number(value)) + ' мс';
    if (key === 'fps') return Math.round(Number(value)) + ' FPS';
    return Math.round(Number(value)) + '%';
  }

  function updateSliderValue(key, value) {
    const output = document.getElementById(key + '-value');
    if (output) output.value = formatValue(key, value);
    if (output) output.textContent = formatValue(key, value);
  }

  function render(next) {
    state = { ...defaults, ...(next || {}) };
    const enabled = document.getElementById('enabled');
    enabled.checked = Boolean(state.enabled);
    const commentsEnabled = document.getElementById('comments_enabled');
    if (commentsEnabled) commentsEnabled.checked = Boolean(state.comments_enabled);
    const hideArrows = document.getElementById('hide_video_arrow_backgrounds_v2');
    if (hideArrows) hideArrows.checked = Boolean(state.hide_video_arrow_backgrounds_v2);
    const hideMore = document.getElementById('hide_more_icon_background_v2');
    if (hideMore) hideMore.checked = Boolean(state.hide_more_icon_background_v2);
    for (const key of ids) {
      const input = document.getElementById(key);
      if (!input) continue;
      input.value = state[key] ?? defaults[key];
      updateSliderValue(key, input.value);
    }
    const mode = state.color_mode === 'fixed' ? 'fixed' : 'auto';
    const radio = document.querySelector('input[name="color_mode"][value="' + mode + '"]');
    if (radio) radio.checked = true;
    document.getElementById('fixed-color-row').hidden = mode !== 'fixed';
    setStatusText(window.__ambientStatus || 'Настройки загружены');
  }

  function setStatusText(status) {
    const text = document.getElementById('status-text');
    const dot = document.getElementById('status-dot');
    if (text) text.textContent = status;
    if (dot) {
      let kind = 'waiting';
      if (status === 'Canvas недоступен — запасной цвет') kind = 'fallback';
      else if (status === 'Подсветка активна' || status === 'Фиксированный цвет') kind = 'active';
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

  function bind() {
    document.getElementById('enabled').addEventListener('change', (event) => {
      send('enabled', event.target.checked);
    });
    const commentsEnabled = document.getElementById('comments_enabled');
    if (commentsEnabled) commentsEnabled.addEventListener('change', (event) => {
      send('comments_enabled', event.target.checked);
    });
    const hideArrows = document.getElementById('hide_video_arrow_backgrounds_v2');
    if (hideArrows) hideArrows.addEventListener('change', (event) => send('hide_video_arrow_backgrounds_v2', event.target.checked));
    const hideMore = document.getElementById('hide_more_icon_background_v2');
    if (hideMore) hideMore.addEventListener('change', (event) => send('hide_more_icon_background_v2', event.target.checked));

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



    document.querySelectorAll('input[name="color_mode"]').forEach((radio) => {
      radio.addEventListener('change', () => {
        if (!radio.checked) return;
        document.getElementById('fixed-color-row').hidden = radio.value !== 'fixed';
        send('color_mode', radio.value);
      });
    });
  }

  function applyTheme(theme) {
    if (!theme) return;
    document.body.dataset.theme = theme.dark ? 'dark' : 'light';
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
        if (data.status) {
          const labels = {
            active: 'Подсветка активна',
            fallback: 'Canvas недоступен — запасной цвет',
            fixed: 'Фиксированный цвет',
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
