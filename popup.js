(() => {
  'use strict';

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    forwardSkip: 10,
    backwardSkip: 10,
    doubleClickInterval: 300,
  });

  const els = {
    enabledToggle: document.getElementById('enabledToggle'),
    statusBadge: document.getElementById('statusBadge'),
    settingsPanel: document.getElementById('settingsPanel'),
    forwardSkip: document.getElementById('forwardSkip'),
    backwardSkip: document.getElementById('backwardSkip'),
    doubleClickInterval: document.getElementById('doubleClickInterval'),
    intervalValue: document.getElementById('intervalValue'),
    guideForward: document.getElementById('guideForward'),
    guideBackward: document.getElementById('guideBackward'),
    saveIndicator: document.getElementById('saveIndicator'),
    resetBtn: document.getElementById('resetBtn'),
  };

  let saveFadeTimer = null;

  function clampNumber(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(parsed)));
  }

  function updateStatusUI(enabled) {
    els.statusBadge.textContent = enabled ? 'Active' : 'Disabled';
    els.statusBadge.classList.toggle('status-active', enabled);
    els.statusBadge.classList.toggle('status-disabled', !enabled);
    els.settingsPanel.classList.toggle('is-muted', !enabled);
  }

  function renderSettings(settings) {
    els.enabledToggle.checked = settings.enabled;
    els.forwardSkip.value = settings.forwardSkip;
    els.backwardSkip.value = settings.backwardSkip;
    els.doubleClickInterval.value = settings.doubleClickInterval;

    els.intervalValue.textContent = `${settings.doubleClickInterval} ms`;
    els.guideForward.textContent = `${settings.forwardSkip}s`;
    els.guideBackward.textContent = `${settings.backwardSkip}s`;

    updateStatusUI(settings.enabled);
  }

  function flashSavedIndicator() {
    els.saveIndicator.classList.add('visible');
    if (saveFadeTimer) {
      clearTimeout(saveFadeTimer);
    }
    saveFadeTimer = setTimeout(() => {
      els.saveIndicator.classList.remove('visible');
      saveFadeTimer = null;
    }, 1100);
  }

  function readSettingsFromUI() {
    return {
      enabled: Boolean(els.enabledToggle.checked),
      forwardSkip: clampNumber(els.forwardSkip.value, 1, 600, DEFAULT_SETTINGS.forwardSkip),
      backwardSkip: clampNumber(els.backwardSkip.value, 1, 600, DEFAULT_SETTINGS.backwardSkip),
      doubleClickInterval: clampNumber(
        els.doubleClickInterval.value,
        150,
        700,
        DEFAULT_SETTINGS.doubleClickInterval
      ),
    };
  }

  function persistSettings(settings) {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
      return;
    }
    chrome.storage.sync.set(settings, () => {
      if (chrome.runtime && chrome.runtime.lastError) {
        return;
      }
      flashSavedIndicator();
    });
  }

  function handleSettingsChange(normalizeInputs) {
    const next = readSettingsFromUI();
    if (normalizeInputs) {
      renderSettings(next);
    } else {
      els.intervalValue.textContent = `${next.doubleClickInterval} ms`;
      els.guideForward.textContent = `${next.forwardSkip}s`;
      els.guideBackward.textContent = `${next.backwardSkip}s`;
      updateStatusUI(next.enabled);
    }
    persistSettings(next);
  }

  function loadSettings() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
      renderSettings({ ...DEFAULT_SETTINGS });
      return;
    }

    chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
      if (chrome.runtime && chrome.runtime.lastError) {
        renderSettings({ ...DEFAULT_SETTINGS });
        return;
      }
      renderSettings({
        enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_SETTINGS.enabled,
        forwardSkip: clampNumber(stored.forwardSkip, 1, 600, DEFAULT_SETTINGS.forwardSkip),
        backwardSkip: clampNumber(stored.backwardSkip, 1, 600, DEFAULT_SETTINGS.backwardSkip),
        doubleClickInterval: clampNumber(
          stored.doubleClickInterval,
          150,
          700,
          DEFAULT_SETTINGS.doubleClickInterval
        ),
      });
    });
  }

  function bindEvents() {
    els.enabledToggle.addEventListener('change', () => handleSettingsChange(true));

    els.forwardSkip.addEventListener('input', () => handleSettingsChange(false));
    els.forwardSkip.addEventListener('change', () => handleSettingsChange(true));

    els.backwardSkip.addEventListener('input', () => handleSettingsChange(false));
    els.backwardSkip.addEventListener('change', () => handleSettingsChange(true));

    els.doubleClickInterval.addEventListener('input', () => handleSettingsChange(false));
    els.doubleClickInterval.addEventListener('change', () => handleSettingsChange(true));

    els.resetBtn.addEventListener('click', () => {
      const defaults = { ...DEFAULT_SETTINGS };
      renderSettings(defaults);
      persistSettings(defaults);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    loadSettings();
  });
})();
