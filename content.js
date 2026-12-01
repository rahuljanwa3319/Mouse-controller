(() => {
  'use strict';

  // Prevent duplicate initialization if injected more than once in the same frame.
  if (window.__mvcControllerInitialized) {
    return;
  }
  window.__mvcControllerInitialized = true;

  const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    forwardSkip: 10,
    backwardSkip: 10,
    doubleClickInterval: 300,
  });

  const LEFT_BUTTON = 0;
  const RIGHT_BUTTON = 2;
  const MAX_DRAG_DISTANCE_PX = 8;
  const MAX_DOUBLE_CLICK_DISTANCE_PX = 32;
  const NATIVE_CONTROLS_BAR_HEIGHT_PX = 48;
  const MIN_VIDEO_SIZE_PX = 40;
  const OSD_HIDE_DELAY_MS = 650;

  const INTERACTIVE_SELECTOR = [
    'a',
    'button',
    'input',
    'textarea',
    'select',
    'option',
    'label',
    'summary',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[role="button"]',
    '[role="link"]',
    '[role="slider"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="tab"]',
    '[role="checkbox"]',
    '[role="switch"]',
    '[role="textbox"]',
    '[role="combobox"]',
    '[role="scrollbar"]',
    // YouTube player UI controls & menus
    '.ytp-chrome-bottom',
    '.ytp-chrome-top',
    '.ytp-popup',
    '.ytp-settings-menu',
    '.ytp-contextmenu',
    '.ytp-ce-element',
    '.ytp-cards-teaser',
    '.ytp-paid-content-overlay',
    '.ytp-autonav-endscreen-upnext-container',
    '.ytp-endscreen-content',
    '.ytp-ad-player-overlay',
    '.ytp-ad-skip-button-container',
    '#player-ads',
    // Netflix player UI controls
    '[data-uia*="controls"]',
    '[data-uia*="timeline"]',
    '[data-uia="player-skip-intro"]',
    '[data-uia="player-skip-recap"]',
    '[data-uia="next-episode-seamless-button"]',
    '.watch-video--bottom-controls-container',
    '.PlayerControlsNeo__all-controls',
    // Amazon Prime Video player UI controls
    '.atvwebplayersdk-bottompanel-container',
    '.atvwebplayersdk-toppanel-container',
    '.atvwebplayersdk-seekbar-container',
    '.atvwebplayersdk-skipelement-button',
    // Common HTML5 player libraries (Video.js, Plyr, MediaElement)
    '.vjs-control-bar',
    '.plyr__controls',
    '.mejs__controls',
  ].join(',');

  let settings = { ...DEFAULT_SETTINGS };

  const pointerDownState = {
    valid: false,
    button: -1,
    x: 0,
    y: 0,
    time: 0,
    video: null,
    wasPlaying: false,
  };

  const lastClickByButton = {
    [LEFT_BUTTON]: null,
    [RIGHT_BUTTON]: null,
  };

  let suppressDblClickUntil = 0;

  let osdHost = null;
  let osdTextEl = null;
  let osdHideTimer = null;

  /**
   * Safely coerce a numeric setting within bounds.
   */
  function sanitizeNumber(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, num));
  }

  /**
   * Merge raw storage values with defaults and apply validation.
   */
  function applySettings(raw) {
    const data = raw || {};
    settings = {
      enabled: typeof data.enabled === 'boolean' ? data.enabled : DEFAULT_SETTINGS.enabled,
      forwardSkip: sanitizeNumber(data.forwardSkip, 1, 600, DEFAULT_SETTINGS.forwardSkip),
      backwardSkip: sanitizeNumber(data.backwardSkip, 1, 600, DEFAULT_SETTINGS.backwardSkip),
      doubleClickInterval: sanitizeNumber(
        data.doubleClickInterval,
        100,
        1000,
        DEFAULT_SETTINGS.doubleClickInterval
      ),
    };
  }

  /**
   * Load settings from chrome.storage.sync and listen for live updates.
   */
  function initStorageSync() {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.sync) {
      return;
    }

    try {
      chrome.storage.sync.get(DEFAULT_SETTINGS, (stored) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          return;
        }
        applySettings(stored);
      });

      chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'sync') {
          return;
        }
        const updated = { ...settings };
        for (const [key, change] of Object.entries(changes)) {
          if (key in DEFAULT_SETTINGS) {
            updated[key] = change.newValue;
          }
        }
        applySettings(updated);
      });
    } catch (_err) {
      // Ignore storage access failures in restricted frames.
    }
  }

  /**
   * Check whether any modifier key is pressed.
   */
  function hasModifierKey(event) {
    return event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
  }

  /**
   * Check whether a video element is currently playing.
   */
  function isVideoPlaying(video) {
    return Boolean(
      video &&
      video.isConnected &&
      !video.paused &&
      !video.ended &&
      video.readyState >= 1
    );
  }

  /**
   * Check whether a video element is visible and has loaded media.
   */
  function isVideoEligible(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected) {
      return false;
    }
    if (video.readyState < 1 && !video.currentSrc && !video.srcObject) {
      return false;
    }
    const rect = video.getBoundingClientRect();
    if (rect.width < MIN_VIDEO_SIZE_PX || rect.height < MIN_VIDEO_SIZE_PX) {
      return false;
    }
    const style = window.getComputedStyle(video);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    return true;
  }

  /**
   * Check whether a viewport coordinate lies inside a DOMRect.
   */
  function isPointInRect(rect, x, y) {
    return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  /**
   * Check if the click lands on the bottom control bar of native <video controls>.
   */
  function isOverNativeVideoControls(video, clientY) {
    if (!video.controls) {
      return false;
    }
    const rect = video.getBoundingClientRect();
    if (rect.height <= 100) {
      return false;
    }
    return rect.bottom - clientY <= NATIVE_CONTROLS_BAR_HEIGHT_PX;
  }

  /**
   * Determine if the event targeted an interactive control, link, button, or menu.
   */
  function isInteractiveTarget(event) {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
    for (const node of path) {
      if (!(node instanceof Element)) {
        continue;
      }
      if (node.tagName === 'VIDEO') {
        // Reached the video element itself; stop checking ancestors unless inside an outer link/button.
        continue;
      }
      if (node.matches && node.matches(INTERACTIVE_SELECTOR)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Collect all candidate video elements in the document (including composedPath).
   */
  function getCandidateVideos(event) {
    const videoSet = new Set(document.querySelectorAll('video'));
    if (event && typeof event.composedPath === 'function') {
      for (const node of event.composedPath()) {
        if (node instanceof HTMLVideoElement) {
          videoSet.add(node);
        }
      }
    }
    return Array.from(videoSet);
  }

  /**
   * Find the best matching active video at (x, y).
   * If recentButtonClick is provided, allows matching that same video even if click #1 paused it.
   */
  function findActiveVideoAtPoint(event, recentButtonClick) {
    const x = event.clientX;
    const y = event.clientY;
    const now = performance.now();

    if (
      recentButtonClick &&
      recentButtonClick.video &&
      recentButtonClick.video.isConnected &&
      now - recentButtonClick.time <= settings.doubleClickInterval &&
      isVideoEligible(recentButtonClick.video)
    ) {
      const prevRect = recentButtonClick.video.getBoundingClientRect();
      if (
        isPointInRect(prevRect, x, y) &&
        !isOverNativeVideoControls(recentButtonClick.video, y)
      ) {
        return recentButtonClick.video;
      }
    }

    const candidates = getCandidateVideos(event);
    let bestVideo = null;
    let bestScore = -1;

    for (const video of candidates) {
      if (!isVideoEligible(video) || !isVideoPlaying(video)) {
        continue;
      }
      const rect = video.getBoundingClientRect();
      if (!isPointInRect(rect, x, y)) {
        continue;
      }
      if (isOverNativeVideoControls(video, y)) {
        continue;
      }

      const area = rect.width * rect.height;
      const audioBonus = !video.muted && video.volume > 0 ? 1e9 : 0;
      const score = audioBonus + area;
      if (score > bestScore) {
        bestScore = score;
        bestVideo = video;
      }
    }

    return bestVideo;
  }

  /**
   * Seek video safely within [0, duration] (or seekable range for live streams).
   */
  function seekVideo(video, deltaSeconds) {
    if (!video || !video.isConnected || video.readyState === 0) {
      return false;
    }

    const current = Number(video.currentTime);
    if (!Number.isFinite(current)) {
      return false;
    }

    let minTime = 0;
    let maxTime = Infinity;

    if (Number.isFinite(video.duration) && video.duration > 0) {
      maxTime = video.duration;
    } else if (video.seekable && video.seekable.length > 0) {
      minTime = Math.max(0, video.seekable.start(0));
      maxTime = video.seekable.end(video.seekable.length - 1);
    }

    const targetTime = Math.min(maxTime, Math.max(minTime, current + deltaSeconds));
    try {
      video.currentTime = targetTime;
      return true;
    } catch (_err) {
      return false;
    }
  }

  /**
   * Create or return an isolated Shadow DOM toast overlay for seek feedback.
   */
  function ensureOsdOverlay() {
    const parent = document.fullscreenElement || document.documentElement;
    if (!parent) {
      return null;
    }

    if (!osdHost) {
      osdHost = document.createElement('div');
      osdHost.id = 'mvc-seek-osd-host';
      osdHost.style.cssText = [
        'position: fixed',
        'top: 0',
        'left: 0',
        'width: 0',
        'height: 0',
        'z-index: 2147483647',
        'pointer-events: none',
      ].join(';');

      const shadow = osdHost.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = `
        .mvc-pill {
          position: fixed;
          transform: translate(-50%, -50%) scale(0.92);
          padding: 8px 14px;
          border-radius: 999px;
          background: rgba(15, 17, 23, 0.86);
          border: 1px solid rgba(255, 255, 255, 0.16);
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
          backdrop-filter: blur(8px);
          color: #f8fafc;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          font-size: 13px;
          font-weight: 600;
          letter-spacing: 0.01em;
          white-space: nowrap;
          opacity: 0;
          transition: opacity 140ms ease, transform 140ms ease;
          pointer-events: none;
          user-select: none;
        }
        .mvc-pill.visible {
          opacity: 1;
          transform: translate(-50%, -50%) scale(1);
        }
      `;
      osdTextEl = document.createElement('div');
      osdTextEl.className = 'mvc-pill';
      shadow.appendChild(style);
      shadow.appendChild(osdTextEl);
    }

    if (osdHost.parentNode !== parent) {
      parent.appendChild(osdHost);
    }

    return osdTextEl;
  }

  /**
   * Show brief visual feedback over the video after skipping forward or backward.
   */
  function showSeekFeedback(video, deltaSeconds) {
    const pill = ensureOsdOverlay();
    if (!pill || !video) {
      return;
    }

    const rect = video.getBoundingClientRect();
    const isForward = deltaSeconds > 0;
    const absSeconds = Math.round(Math.abs(deltaSeconds));

    pill.textContent = isForward ? `+${absSeconds}s ⏩` : `⏪ -${absSeconds}s`;

    const posX = isForward
      ? rect.left + rect.width * 0.72
      : rect.left + rect.width * 0.28;
    const posY = rect.top + rect.height * 0.5;

    pill.style.left = `${Math.round(posX)}px`;
    pill.style.top = `${Math.round(posY)}px`;

    // Restart fade animation cleanly.
    pill.classList.remove('visible');
    void pill.offsetWidth;
    pill.classList.add('visible');

    if (osdHideTimer) {
      clearTimeout(osdHideTimer);
    }
    osdHideTimer = setTimeout(() => {
      if (osdTextEl) {
        osdTextEl.classList.remove('visible');
      }
      osdHideTimer = null;
    }, OSD_HIDE_DELAY_MS);
  }

  function resetPointerDown() {
    pointerDownState.valid = false;
    pointerDownState.button = -1;
    pointerDownState.video = null;
    pointerDownState.wasPlaying = false;
  }

  function onMouseDown(event) {
    if (!settings.enabled) {
      resetPointerDown();
      return;
    }

    if (event.button !== LEFT_BUTTON && event.button !== RIGHT_BUTTON) {
      resetPointerDown();
      return;
    }

    if (hasModifierKey(event) || isInteractiveTarget(event)) {
      resetPointerDown();
      return;
    }

    const prevClick = lastClickByButton[event.button];
    const video = findActiveVideoAtPoint(event, prevClick);
    if (!video) {
      resetPointerDown();
      return;
    }

    pointerDownState.valid = true;
    pointerDownState.button = event.button;
    pointerDownState.x = event.clientX;
    pointerDownState.y = event.clientY;
    pointerDownState.time = performance.now();
    pointerDownState.video = video;
    pointerDownState.wasPlaying = isVideoPlaying(video);
  }

  function onMouseUp(event) {
    if (!settings.enabled || !pointerDownState.valid) {
      return;
    }

    if (event.button !== pointerDownState.button) {
      resetPointerDown();
      return;
    }

    const down = { ...pointerDownState };
    resetPointerDown();

    if (hasModifierKey(event) || isInteractiveTarget(event)) {
      lastClickByButton[event.button] = null;
      return;
    }

    const dragDistance = Math.hypot(event.clientX - down.x, event.clientY - down.y);
    if (dragDistance > MAX_DRAG_DISTANCE_PX) {
      // Ignore drags (e.g. text selection or scrubbing).
      lastClickByButton[event.button] = null;
      return;
    }

    const video = down.video;
    if (!video || !video.isConnected) {
      lastClickByButton[event.button] = null;
      return;
    }

    const now = performance.now();
    const prev = lastClickByButton[event.button];
    const clickDistance = prev
      ? Math.hypot(event.clientX - prev.x, event.clientY - prev.y)
      : Infinity;

    const isDoubleClick =
      prev !== null &&
      prev.video === video &&
      now - prev.time <= settings.doubleClickInterval &&
      clickDistance <= MAX_DOUBLE_CLICK_DISTANCE_PX &&
      (prev.wasPlaying || isVideoPlaying(video));

    if (isDoubleClick) {
      lastClickByButton[event.button] = null;

      if (event.button === LEFT_BUTTON) {
        suppressDblClickUntil = now + 400;
        if (seekVideo(video, settings.forwardSkip)) {
          showSeekFeedback(video, settings.forwardSkip);
        }
      } else if (event.button === RIGHT_BUTTON) {
        if (seekVideo(video, -settings.backwardSkip)) {
          showSeekFeedback(video, -settings.backwardSkip);
        }
      }
      return;
    }

    // Record first click only if the video was actively playing.
    if (down.wasPlaying || isVideoPlaying(video)) {
      lastClickByButton[event.button] = {
        time: now,
        x: event.clientX,
        y: event.clientY,
        video,
        wasPlaying: true,
      };
    } else {
      lastClickByButton[event.button] = null;
    }
  }

  function onDoubleClick(event) {
    if (!settings.enabled || event.button !== LEFT_BUTTON) {
      return;
    }

    if (performance.now() <= suppressDblClickUntil) {
      suppressDblClickUntil = 0;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function onContextMenu(event) {
    if (!settings.enabled) {
      return;
    }

    // Allow users to open the normal context menu anytime by holding a modifier key (e.g. Shift+Right-Click).
    if (hasModifierKey(event) || isInteractiveTarget(event)) {
      return;
    }

    const isOverPointerDownVideo =
      pointerDownState.valid &&
      pointerDownState.button === RIGHT_BUTTON &&
      pointerDownState.video &&
      isVideoPlaying(pointerDownState.video) &&
      isPointInRect(pointerDownState.video.getBoundingClientRect(), event.clientX, event.clientY);

    const overActiveVideo =
      isOverPointerDownVideo ||
      Boolean(findActiveVideoAtPoint(event, lastClickByButton[RIGHT_BUTTON]));

    if (overActiveVideo) {
      // Suppress context menu on actively playing video surface so double right-click can be captured cleanly.
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function initEventListeners() {
    window.addEventListener('mousedown', onMouseDown, { capture: true, passive: true });
    window.addEventListener('mouseup', onMouseUp, { capture: true, passive: true });
    window.addEventListener('dblclick', onDoubleClick, { capture: true, passive: false });
    window.addEventListener('contextmenu', onContextMenu, { capture: true, passive: false });
  }

  initStorageSync();
  initEventListeners();
})();
