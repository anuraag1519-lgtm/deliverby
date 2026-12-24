(function () {
  'use strict';

  const STORAGE_KEYS = {
    deadline: 'deliverbyDeadline',
    mode: 'deliverbyMode',
    pincode: 'deliverbyPincode',
  };

  const PINCODE_RE = /^[1-9]\d{5}$/;

  const siteConfig = window.DeliverBySiteConfig;
  const DEFAULT_DAYS_AHEAD = 3;

  const MS_PER_DAY = 24 * 60 * 60 * 1000;

  const el = {
    sitePill: document.getElementById('site-pill'),
    notice: document.getElementById('notice-banner'),
    deadlineInput: document.getElementById('deadline-input'),
    deadlineHint: document.getElementById('deadline-hint'),
    pincodeInput: document.getElementById('pincode-input'),
    pincodeHint: document.getElementById('pincode-hint'),
    pincodeClearBtn: document.getElementById('pincode-clear-btn'),
    pincodeNote: document.getElementById('pincode-note'),
    modeRadios: Array.from(document.querySelectorAll('input[name="mode"]')),
    filterBtn: document.getElementById('filter-btn'),
    resetBtn: document.getElementById('reset-btn'),
    countMatch: document.getElementById('count-match'),
    countLate: document.getElementById('count-late'),
    countUnknown: document.getElementById('count-unknown'),
    statusLine: document.getElementById('status-line'),
  };

  let activeTabId = null;
  let activeSite = null;
  let activeTabIsSearch = false;
  let lastPageState = null;

  function startOfToday() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function toInputDateString(date) {
    const yyyy = date.getFullYear();
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const dd = String(date.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  function parseInputDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) {
      return null;
    }
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  }

  function getDefaultDeadlineIso() {
    const d = startOfToday();
    d.setDate(d.getDate() + DEFAULT_DAYS_AHEAD);
    return toInputDateString(d);
  }

  function getSelectedMode() {
    const checked = el.modeRadios.find((radio) => radio.checked);
    return checked ? checked.value : 'dim';
  }

  function setSelectedMode(mode) {
    const resolved = mode === 'hide' ? 'hide' : 'dim';
    for (const radio of el.modeRadios) {
      radio.checked = radio.value === resolved;
    }
  }

  function updateDeadlineHint() {
    const picked = parseInputDate(el.deadlineInput.value);
    if (!picked) {
      el.deadlineHint.textContent = '';
      return;
    }
    const diffDays = Math.round((picked.getTime() - startOfToday().getTime()) / MS_PER_DAY);
    const weekday = picked.toLocaleDateString(undefined, { weekday: 'short' });

    if (diffDays === 0) {
      el.deadlineHint.textContent = `${weekday} · today`;
    } else if (diffDays === 1) {
      el.deadlineHint.textContent = `${weekday} · tomorrow`;
    } else if (diffDays > 1) {
      el.deadlineHint.textContent = `${weekday} · in ${diffDays}d`;
    } else {
      el.deadlineHint.textContent = `${weekday} · past`;
    }
  }

  function formatShortLabel(iso) {
    const d = parseInputDate(iso);
    if (!d) {
      return iso || '';
    }
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function setNotice(message) {
    if (!message) {
      el.notice.hidden = true;
      el.notice.textContent = '';
      return;
    }
    el.notice.hidden = false;
    el.notice.textContent = message;
  }

  function setSitePill(text, isActive) {
    el.sitePill.textContent = text;
    el.sitePill.classList.toggle('site-pill--active', Boolean(isActive));
  }

  function setStatusLine(text, { loading = false, warn = false } = {}) {
    el.statusLine.classList.toggle('status-line--warn', warn);
    el.statusLine.textContent = '';
    if (loading) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      spinner.setAttribute('aria-hidden', 'true');
      el.statusLine.appendChild(spinner);
    }
    el.statusLine.appendChild(document.createTextNode(text));
  }

  function sanitizePincodeInput(value) {
    return String(value || '').replace(/\D/g, '').slice(0, 6);
  }

  function getValidatedPincode() {
    const raw = sanitizePincodeInput(el.pincodeInput.value);
    if (!raw) {
      return { valid: true, pincode: null };
    }
    if (PINCODE_RE.test(raw)) {
      return { valid: true, pincode: raw };
    }
    return { valid: false, pincode: null };
  }

  function updatePincodeUi() {
    const raw = sanitizePincodeInput(el.pincodeInput.value);
    if (el.pincodeInput.value !== raw) {
      el.pincodeInput.value = raw;
    }

    el.pincodeClearBtn.hidden = raw.length === 0;
    el.pincodeNote.hidden = true;
    el.pincodeNote.textContent = '';
    el.pincodeNote.classList.remove('field__note--ok');

    if (!raw) {
      if (lastPageState && lastPageState.sitePincode) {
        el.pincodeHint.textContent = `Site: ${lastPageState.sitePincode}`;
      } else {
        el.pincodeHint.textContent = 'Optional';
      }
      return;
    }

    if (!PINCODE_RE.test(raw)) {
      el.pincodeHint.textContent = `${raw.length}/6 digits`;
      el.pincodeNote.hidden = false;
      el.pincodeNote.textContent = 'Enter a valid 6-digit Indian pincode (or clear to use site default).';
      return;
    }

    el.pincodeHint.textContent = 'Custom';
    if (!lastPageState || !lastPageState.supported) {
      return;
    }

    if (lastPageState.supportsPincodeOverride) {
      el.pincodeNote.hidden = false;
      el.pincodeNote.classList.add('field__note--ok');
      el.pincodeNote.textContent = `Will fetch ETAs directly for ${raw} (works logged out).`;
      return;
    }

    const sitePin = lastPageState.sitePincode;
    if (sitePin && sitePin === raw) {
      el.pincodeNote.hidden = false;
      el.pincodeNote.classList.add('field__note--ok');
      el.pincodeNote.textContent = `Matches ${lastPageState.adapterName}'s active pincode (${sitePin}).`;
    } else if (sitePin) {
      el.pincodeNote.hidden = false;
      el.pincodeNote.textContent = `${lastPageState.adapterName} uses its own location (${sitePin}) — update the pincode on ${lastPageState.adapterName} for exact ETAs.`;
    } else {
      el.pincodeNote.hidden = false;
      el.pincodeNote.textContent = `${lastPageState.adapterName} uses its site session pincode — set your pincode on ${lastPageState.adapterName} if dates don't show.`;
    }
  }

  function renderState(pageState) {
    lastPageState = pageState || null;
    updatePincodeUi();

    if (!pageState || !pageState.supported) {
      activeTabIsSearch = false;
      const supportedNames = siteConfig.getSupportedNames().join(', ');
      setSitePill('Unsupported', false);
      setNotice(`Open a search page on a supported store (${supportedNames}) to filter results.`);
      el.filterBtn.disabled = true;
      el.resetBtn.disabled = true;
      return;
    }

    activeTabIsSearch = Boolean(pageState.isSearchPage);
    setSitePill(pageState.adapterName || (activeSite && activeSite.name) || 'Store', activeTabIsSearch);

    if (!activeTabIsSearch) {
      setNotice(`Navigate to a search results page on ${pageState.adapterName || 'this store'} to filter listings.`);
      el.filterBtn.disabled = true;
      el.resetBtn.disabled = !pageState.active;
      setStatusLine('Waiting for a search results page.');
      return;
    }

    setNotice('');
    el.filterBtn.disabled = false;
    el.resetBtn.disabled = !pageState.active;

    const counts = pageState.counts || { match: 0, late: 0, unknown: 0, total: 0 };
    el.countMatch.textContent = String(counts.match);
    el.countLate.textContent = String(counts.late);
    el.countUnknown.textContent = String(counts.unknown);

    if (pageState.loading && pageState.pendingFallback > 0) {
      const n = pageState.pendingFallback;
      const moreNote =
        pageState.fallbackSkipped > 0 ? ` · ${pageState.fallbackSkipped} more next` : '';
      setStatusLine(`Checking ${n} ${n === 1 ? 'item' : 'items'}${moreNote}…`, {
        loading: true,
      });
    } else if (pageState.botCheckHit || pageState.rateLimited) {
      setStatusLine('Extra checks paused to protect your session. Try again shortly.', {
        warn: true,
      });
    } else if (pageState.active) {
      const deadlineLabel = formatShortLabel(pageState.deadline);
      const pinNote =
        pageState.pincode && pageState.supportsPincodeOverride
          ? ` · pin ${pageState.pincode}`
          : '';
      const moreNote =
        pageState.fallbackSkipped > 0
          ? ` · ${pageState.fallbackSkipped} unchecked (click Filter again)`
          : '';
      setStatusLine(
        `Filtered ${counts.total} items · deadline ${deadlineLabel}${pinNote} (${pageState.mode === 'hide' ? 'hidden' : 'dimmed'})${moreNote}`
      );
    } else {
      setStatusLine('Pick a deadline and click Filter Results.');
    }
  }

  async function savePreferences() {
    const check = getValidatedPincode();
    const payload = {
      [STORAGE_KEYS.deadline]: el.deadlineInput.value,
      [STORAGE_KEYS.mode]: getSelectedMode(),
    };
    if (check.valid) {
      payload[STORAGE_KEYS.pincode] = check.pincode || '';
    }
    await chrome.storage.local.set(payload);
  }

  async function loadPreferences() {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.deadline,
      STORAGE_KEYS.mode,
      STORAGE_KEYS.pincode,
    ]);
    const todayIso = toInputDateString(startOfToday());
    el.deadlineInput.min = todayIso;

    const savedDeadline = stored[STORAGE_KEYS.deadline];
    const savedDate = parseInputDate(savedDeadline);
    if (savedDate && savedDate >= startOfToday()) {
      el.deadlineInput.value = savedDeadline;
    } else {
      el.deadlineInput.value = getDefaultDeadlineIso();
    }

    const savedPin = sanitizePincodeInput(stored[STORAGE_KEYS.pincode] || '');
    el.pincodeInput.value = PINCODE_RE.test(savedPin) ? savedPin : '';

    setSelectedMode(stored[STORAGE_KEYS.mode] || 'dim');
    updateDeadlineHint();
    updatePincodeUi();
  }

  async function injectContentScripts(tabId) {
    const files = siteConfig.getInjectFiles(activeSite);
    if (!files) {
      throw new Error('No adapter configured for this site.');
    }
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: files.css,
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: files.js,
    });
  }

  async function sendToTab(message) {
    if (activeTabId === null) {
      return null;
    }
    try {
      return await chrome.tabs.sendMessage(activeTabId, message);
    } catch {
      // Tab was likely already open before extension load/reload; inject on demand.
      await injectContentScripts(activeTabId);
      return await chrome.tabs.sendMessage(activeTabId, message);
    }
  }

  async function handleFilterClick() {
    const deadline = el.deadlineInput.value;
    const mode = getSelectedMode();
    if (!deadline) {
      setStatusLine('Please select a target delivery date.', { warn: true });
      return;
    }

    const pinCheck = getValidatedPincode();
    if (!pinCheck.valid) {
      updatePincodeUi();
      setStatusLine('Enter a valid 6-digit pincode, or clear it.', { warn: true });
      el.pincodeInput.focus();
      return;
    }

    await savePreferences();
    el.filterBtn.disabled = true;
    try {
      const nextState = await sendToTab({
        type: 'DELIVERBY_FILTER',
        deadline,
        mode,
        pincode: pinCheck.pincode,
      });
      renderState(nextState);
    } catch (err) {
      setStatusLine(`Could not filter page: ${err.message || err}`, { warn: true });
      el.filterBtn.disabled = !activeTabIsSearch;
    }
  }

  async function handleResetClick() {
    el.resetBtn.disabled = true;
    try {
      const nextState = await sendToTab({ type: 'DELIVERBY_RESET' });
      renderState(nextState);
    } catch (err) {
      setStatusLine(`Could not reset page: ${err.message || err}`, { warn: true });
    }
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (!message || message.type !== 'DELIVERBY_STATE_UPDATE') {
      return;
    }
    if (sender.tab && sender.tab.id !== activeTabId) {
      return;
    }
    renderState(message.state);
  });

  el.deadlineInput.addEventListener('change', () => {
    updateDeadlineHint();
    savePreferences();
  });

  el.pincodeInput.addEventListener('input', () => {
    updatePincodeUi();
    if (getValidatedPincode().valid) {
      savePreferences();
    }
  });

  el.pincodeClearBtn.addEventListener('click', () => {
    el.pincodeInput.value = '';
    updatePincodeUi();
    savePreferences();
    el.pincodeInput.focus();
  });

  for (const radio of el.modeRadios) {
    radio.addEventListener('change', savePreferences);
  }

  el.filterBtn.addEventListener('click', handleFilterClick);
  el.resetBtn.addEventListener('click', handleResetClick);

  async function init() {
    await loadPreferences();

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || typeof tab.id !== 'number') {
      renderState(null);
      return;
    }

    activeTabId = tab.id;
    activeSite = siteConfig.findSiteByUrl(tab.url || '');

    if (!activeSite) {
      renderState(null);
      return;
    }

    try {
      const pageState = await sendToTab({ type: 'DELIVERBY_GET_STATE' });
      renderState(pageState);
    } catch (err) {
      setSitePill(activeSite.name, false);
      setNotice(`Could not connect to this tab. Try reloading the ${activeSite.name} page.`);
      el.filterBtn.disabled = true;
      el.resetBtn.disabled = true;
      setStatusLine(err.message || 'Connection error', { warn: true });
    }
  }

  init();
})();
