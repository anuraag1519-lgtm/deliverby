(function () {
  'use strict';

  // Guard against duplicate injection on the same page
  if (window.__deliverByLoaded) {
    return;
  }
  window.__deliverByLoaded = true;

  const LOG_PREFIX = '[DeliverBy]';
  const siteConfig = window.DeliverBySiteConfig || null;
  const limits = (siteConfig && siteConfig.LIMITS) || {};
  const FALLBACK_CONCURRENCY = limits.FALLBACK_CONCURRENCY || 2; // Keep gentle (2–3 max) to avoid rate limits
  const FALLBACK_DELAY_MS = limits.FALLBACK_DELAY_MS || 250;
  const MAX_FALLBACK_FETCHES = limits.MAX_FALLBACK_FETCHES || 20;
  const FALLBACK_MAX_RETRIES =
    typeof limits.FALLBACK_MAX_RETRIES === 'number' ? limits.FALLBACK_MAX_RETRIES : 1;
  const FALLBACK_RETRY_DELAY_MS = limits.FALLBACK_RETRY_DELAY_MS || 600;
  const FETCH_TIMEOUT_MS = limits.FETCH_TIMEOUT_MS || 10000;

  const BADGE_CLASS = 'deliverby-badge';
  const HIDDEN_CLASS = 'deliverby-hidden';
  const DIMMED_CLASS = 'deliverby-dimmed';

  const dateParser = window.DeliverByDateParser;
  const adapters = window.DeliverByAdapters || [];
  const adapter = adapters.find((item) => item.matches(window.location.href)) || null;

  // In-memory cache of fallback product-page fetches for this tab session
  const fallbackCache = new Map();

  let activeRunId = 0;
  let runAbortController = null;
  let lastFilteredHref = null;

  const state = {
    supported: Boolean(adapter),
    isSearchPage: Boolean(adapter && adapter.isSearchPage(window.location.href, document)),
    adapterName: adapter ? adapter.name : null,
    active: false,
    loading: false,
    pendingFallback: 0,
    fallbackSkipped: 0,
    botCheckHit: false,
    rateLimited: false,
    deadline: null,
    mode: 'dim',
    pincode: null,
    counts: {
      match: 0,
      late: 0,
      unknown: 0,
      total: 0,
    },
  };

  function log(...args) {
    if (siteConfig && typeof siteConfig.log === 'function') {
      siteConfig.log(...args);
    }
  }

  function warn(...args) {
    if (siteConfig && typeof siteConfig.warn === 'function') {
      siteConfig.warn(...args);
    }
  }

  /**
   * Combines a parent AbortSignal with a per-request timeout so hung network
   * calls never stall the queue or freeze the popup spinner.
   */
  function createTimeoutSignal(parentSignal, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    const onParentAbort = () => {
      clearTimeout(timer);
      controller.abort();
    };

    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort();
      } else {
        parentSignal.addEventListener('abort', onParentAbort, { once: true });
      }
    }

    return {
      signal: controller.signal,
      cleanup() {
        clearTimeout(timer);
        if (parentSignal) {
          parentSignal.removeEventListener('abort', onParentAbort);
        }
      },
    };
  }

  function sleep(ms, signal) {
    return new Promise((resolve) => {
      if (signal && signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
      }
    });
  }

  function getPublicState() {
    // Handle client-side SPA navigation (Myntra/Ajio/Savana) so stale counts never linger
    if (state.active && lastFilteredHref && window.location.href !== lastFilteredHref) {
      cancelActiveRun();
      state.active = false;
      state.fallbackSkipped = 0;
      state.botCheckHit = false;
      state.rateLimited = false;
      state.counts = { match: 0, late: 0, unknown: 0, total: 0 };
      lastFilteredHref = null;
    }

    return {
      supported: state.supported,
      isSearchPage: Boolean(adapter && adapter.isSearchPage(window.location.href, document)),
      adapterName: state.adapterName,
      active: state.active,
      loading: state.loading,
      pendingFallback: state.pendingFallback,
      fallbackSkipped: state.fallbackSkipped,
      botCheckHit: state.botCheckHit,
      rateLimited: state.rateLimited,
      deadline: state.deadline,
      mode: state.mode,
      pincode: state.pincode,
      supportsPincodeOverride: Boolean(adapter && adapter.supportsPincodeOverride),
      sitePincode:
        adapter && typeof adapter.getCurrentPincode === 'function'
          ? adapter.getCurrentPincode(document)
          : null,
      counts: { ...state.counts },
    };
  }

  function broadcastState() {
    try {
      const maybePromise = chrome.runtime.sendMessage({
        type: 'DELIVERBY_STATE_UPDATE',
        state: getPublicState(),
      });
      // Ignore harmless "Receiving end does not exist" when popup is closed
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // Extension context may be invalidated during reload
    }
  }

  function pickBestParsedResult(texts, referenceDate) {
    let firstUnavailable = null;
    const rawList = Array.isArray(texts) ? texts : [];

    for (const text of rawList) {
      const parsed = dateParser.parseDeliveryDate(text, referenceDate);
      if (parsed.status === 'parsed') {
        return parsed;
      }
      if (parsed.status === 'unavailable' && !firstUnavailable) {
        firstUnavailable = parsed;
      }
    }

    if (firstUnavailable) {
      return firstUnavailable;
    }

    return {
      status: 'unknown',
      date: null,
      startDate: null,
      isRange: false,
      label: null,
      raw: rawList[0] || '',
      matchedBy: rawList.length > 0 ? 'unmatched' : 'no-delivery-text',
    };
  }

  function removeBadge(card) {
    const existing = card.querySelectorAll(`.${BADGE_CLASS}`);
    existing.forEach((node) => node.remove());
  }

  function insertBadge(card, variant, text, tooltip) {
    removeBadge(card);

    const badge = document.createElement('div');
    badge.className = `${BADGE_CLASS} ${BADGE_CLASS}--${variant}`;
    if (tooltip) {
      badge.title = tooltip;
    }

    const dot = document.createElement('span');
    dot.className = `${BADGE_CLASS}__dot`;
    dot.setAttribute('aria-hidden', 'true');

    const label = document.createElement('span');
    label.textContent = text;

    badge.appendChild(dot);
    badge.appendChild(label);

    const anchor = adapter.getBadgeAnchor(card);
    if (!anchor || !anchor.element) {
      card.appendChild(badge);
      return;
    }

    if (anchor.position === 'after' && anchor.element.parentNode) {
      anchor.element.parentNode.insertBefore(badge, anchor.element.nextSibling);
    } else if (anchor.position === 'before' && anchor.element.parentNode) {
      anchor.element.parentNode.insertBefore(badge, anchor.element);
    } else if (anchor.position === 'prepend') {
      anchor.element.prepend(badge);
    } else {
      anchor.element.appendChild(badge);
    }
  }

  function clearCardVisuals(card) {
    card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);
    card.removeAttribute('data-deliverby-status');
    removeBadge(card);
  }

  function applyCardResult(card, parsed, deadlineDate, mode, source) {
    card.classList.remove(HIDDEN_CLASS, DIMMED_CLASS);

    const sourceTag = source === 'fallback' ? ' (from product page)' : '';

    const hasValidDate =
      parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime());

    if (parsed.status === 'parsed' && hasValidDate) {
      const displayLabel =
        parsed.label ||
        dateParser.formatShortDate(parsed.date, new Date()) ||
        parsed.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const onTime = dateParser.isOnOrBefore(parsed.date, deadlineDate);
      const rangeNote = parsed.isRange ? ' — using latest date in range' : '';
      const tooltip = `Raw ETA: "${parsed.raw}"${rangeNote}${sourceTag}`;

      if (onTime) {
        card.setAttribute('data-deliverby-status', 'match');
        insertBadge(card, 'match', `Arrives in time · ${displayLabel}`, tooltip);
        return 'match';
      }

      card.setAttribute('data-deliverby-status', 'late');
      insertBadge(card, 'late', `Too late · ${displayLabel}`, tooltip);
      if (mode === 'hide') {
        card.classList.add(HIDDEN_CLASS);
      } else {
        card.classList.add(DIMMED_CLASS);
      }
      return 'late';
    }

    if (parsed.status === 'unavailable') {
      card.setAttribute('data-deliverby-status', 'unknown');
      insertBadge(
        card,
        'unavailable',
        'Unavailable',
        `Availability: "${parsed.raw}"${sourceTag}`
      );
      return 'unknown';
    }

    card.setAttribute('data-deliverby-status', 'unknown');
    let tooltip;
    if (parsed.matchedBy === 'fallback-cap') {
      tooltip = `Not checked yet (${MAX_FALLBACK_FETCHES}-item safety limit) — click Filter Results again to check`;
    } else if (parsed.matchedBy === 'bot-check' || parsed.matchedBy === 'rate-limit') {
      tooltip = 'Extra checks paused to protect your session — try again shortly';
    } else if (parsed.raw) {
      tooltip = `Could not read delivery date: "${parsed.raw}"${sourceTag}`;
    } else {
      tooltip = `No delivery date found${sourceTag}`;
    }
    insertBadge(card, 'unknown', 'ETA unknown', tooltip);
    return 'unknown';
  }

  function recomputeCounts(cards) {
    const counts = { match: 0, late: 0, unknown: 0, total: cards.length };
    for (const card of cards) {
      const status = card.getAttribute('data-deliverby-status');
      if (status === 'match') {
        counts.match += 1;
      } else if (status === 'late') {
        counts.late += 1;
      } else {
        counts.unknown += 1;
      }
    }
    state.counts = counts;
    return counts;
  }

  function cancelActiveRun() {
    activeRunId += 1;
    if (runAbortController) {
      runAbortController.abort();
      runAbortController = null;
    }
    state.loading = false;
    state.pendingFallback = 0;
  }

  function resetPage() {
    cancelActiveRun();
    if (adapter) {
      const cards = adapter.getProductCards(document);
      for (const card of cards) {
        clearCardVisuals(card);
      }
    }
    state.active = false;
    state.fallbackSkipped = 0;
    state.botCheckHit = false;
    state.rateLimited = false;
    lastFilteredHref = null;
    state.counts = { match: 0, late: 0, unknown: 0, total: 0 };
    log('Page reset — restored all cards and removed badges.');
    broadcastState();
    return getPublicState();
  }

  function normalizePincode(pincode) {
    const clean = String(pincode || '').replace(/\D/g, '');
    return /^[1-9]\d{5}$/.test(clean) ? clean : null;
  }

  function makeCacheKey(cardId, pincode) {
    if (!cardId) {
      return null;
    }
    // Scope cached ETAs by pincode when an adapter overrides per-pincode queries
    const pinScope = adapter && adapter.supportsPincodeOverride ? pincode || 'auto' : 'site';
    return `${pinScope}:${cardId}`;
  }

  async function fetchFallbackEta(url, signal, referenceDate, cacheKey, pincode) {
    const { signal: reqSignal, cleanup } = createTimeoutSignal(signal, FETCH_TIMEOUT_MS);
    try {
      // Allow adapters (e.g. Myntra, Ajio, Savana) to run a same-origin API check
      if (adapter && typeof adapter.fetchFallbackEta === 'function') {
        return await adapter.fetchFallbackEta(url, {
          signal: reqSignal,
          referenceDate,
          cacheKey,
          dateParser,
          pincode,
        });
      }

      const response = await fetch(url, {
        credentials: 'include',
        signal: reqSignal,
      });
      if (!response.ok) {
        const err = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        throw err;
      }
      const html = await response.text();
      const { isBotCheck, texts } = adapter.parseProductPageHtml(html);
      if (isBotCheck) {
        return { isBotCheck: true, parsed: null };
      }
      const parsed = pickBestParsedResult(texts, referenceDate);
      return { isBotCheck: false, parsed };
    } finally {
      cleanup();
    }
  }

  function isRetryableFetchError(err) {
    if (!err) {
      return false;
    }
    // Don't retry client errors (e.g. 403 Forbidden, 404 Not Found, 429 Too Many Requests)
    if (typeof err.status === 'number' && err.status >= 400 && err.status < 500) {
      return false;
    }
    return true;
  }

  async function fetchFallbackEtaWithRetry(url, signal, referenceDate, cacheKey, pincode) {
    const totalAttempts = 1 + FALLBACK_MAX_RETRIES;
    let lastError = null;

    for (let attempt = 1; attempt <= totalAttempts; attempt += 1) {
      if (signal.aborted) {
        throw lastError || new DOMException('Aborted', 'AbortError');
      }
      try {
        // Never retries when isBotCheck is true — returns immediately so circuit breaker trips.
        return await fetchFallbackEta(url, signal, referenceDate, cacheKey, pincode);
      } catch (err) {
        lastError = err;
        if (signal.aborted || attempt === totalAttempts || !isRetryableFetchError(err)) {
          throw err;
        }
        warn(
          `Fallback fetch glitch [${cacheKey}] (${err.message || err}); retrying (${attempt + 1}/${totalAttempts}) in ${FALLBACK_RETRY_DELAY_MS}ms...`
        );
        await sleep(FALLBACK_RETRY_DELAY_MS, signal);
      }
    }

    throw lastError;
  }

  function pauseRemainingQueue(matchedBy, queue, cards, deadlineDate, mode, runId) {
    if (runId !== activeRunId) {
      return;
    }
    if (matchedBy === 'rate-limit') {
      state.rateLimited = true;
    } else {
      state.botCheckHit = true;
    }
    for (let i = 0; i < queue.length; i += 1) {
      const pending = queue[i];
      if (pending.card.getAttribute('data-deliverby-status') === 'checking') {
        applyCardResult(
          pending.card,
          { status: 'unknown', date: null, raw: '', matchedBy },
          deadlineDate,
          mode,
          'fallback'
        );
      }
    }
    state.pendingFallback = 0;
    if (runAbortController) {
      runAbortController.abort();
    }
    recomputeCounts(cards);
    broadcastState();
  }

  async function runFallbackQueue(queue, cards, deadlineDate, mode, referenceDate, runId, signal) {
    let cursor = 0;

    async function worker() {
      while (cursor < queue.length) {
        if (runId !== activeRunId || signal.aborted) {
          return;
        }
        const item = queue[cursor];
        cursor += 1;

        try {
          const result = await fetchFallbackEtaWithRetry(
            item.url,
            signal,
            referenceDate,
            item.cacheKey,
            item.pincode
          );
          if (runId !== activeRunId || signal.aborted) {
            return;
          }

          if (result.isBotCheck) {
            warn('Bot check detected on fallback fetch. Pausing remaining fetches.');
            pauseRemainingQueue('bot-check', queue, cards, deadlineDate, mode, runId);
            return;
          }

          const parsed = result.parsed;
          fallbackCache.set(item.cacheKey, parsed);
          applyCardResult(item.card, parsed, deadlineDate, mode, 'fallback');

          if (parsed.status === 'parsed') {
            log(`Fallback matched [${item.cacheKey}]: "${parsed.raw}" -> ${parsed.label} (${parsed.matchedBy})`);
          } else {
            log(`Fallback ${parsed.status} [${item.cacheKey}]: "${parsed.raw}"`);
          }
        } catch (err) {
          if (signal.aborted || runId !== activeRunId) {
            return;
          }
          // Immediately pause remaining checks if the store asks us to slow down (HTTP 429)
          if (err && err.status === 429) {
            warn(`HTTP 429 rate limit [${item.cacheKey}]. Pausing remaining fetches.`);
            pauseRemainingQueue('rate-limit', queue, cards, deadlineDate, mode, runId);
            return;
          }
          warn(`Fallback fetch failed [${item.cacheKey}]:`, err.message || err);
          applyCardResult(
            item.card,
            { status: 'unknown', date: null, raw: 'Could not check right now' },
            deadlineDate,
            mode,
            'fallback'
          );
        }

        state.pendingFallback = Math.max(0, state.pendingFallback - 1);
        recomputeCounts(cards);
        broadcastState();

        if (cursor < queue.length && !signal.aborted) {
          await sleep(FALLBACK_DELAY_MS, signal);
        }
      }
    }

    const workerCount = Math.min(FALLBACK_CONCURRENCY, queue.length);
    const workers = Array.from({ length: workerCount }, () => worker());
    await Promise.all(workers);

    if (runId === activeRunId) {
      state.loading = false;
      state.pendingFallback = 0;
      recomputeCounts(cards);
      log(
        `Fallback queue complete. Summary: Matching (${state.counts.match}) | Too Late (${state.counts.late}) | Unknown (${state.counts.unknown})`
      );
      broadcastState();
    }
  }

  function filterResults(deadlineIso, mode, pincode) {
    if (!adapter || !dateParser) {
      warn('Adapter or dateParser missing.');
      return getPublicState();
    }

    const deadlineDate = dateParser.parseInputDate(deadlineIso);
    if (!deadlineDate) {
      warn('Invalid deadline date received:', deadlineIso);
      return getPublicState();
    }

    const resolvedMode = mode === 'hide' ? 'hide' : 'dim';
    const resolvedPincode = normalizePincode(pincode);
    const referenceDate = new Date();

    cancelActiveRun();
    const runId = activeRunId;
    runAbortController = new AbortController();
    const { signal } = runAbortController;

    const cards = adapter.getProductCards(document);
    lastFilteredHref = window.location.href;
    state.isSearchPage = adapter.isSearchPage(window.location.href, document);
    state.active = true;
    state.botCheckHit = false;
    state.rateLimited = false;
    state.fallbackSkipped = 0;
    state.deadline = deadlineIso;
    state.mode = resolvedMode;
    state.pincode = resolvedPincode;

    const pinLog = resolvedPincode ? `, pincode: ${resolvedPincode}` : '';
    log(
      `Scanning ${cards.length} product cards (deadline: ${deadlineIso}, mode: ${resolvedMode}${pinLog})...`
    );

    const fallbackQueue = [];
    const unmatchedSamples = [];

    for (const card of cards) {
      const cardId = adapter.getCardId(card);
      const texts = adapter.extractDeliveryTexts(card);
      const domParsed = pickBestParsedResult(texts, referenceDate);

      if (domParsed.status === 'parsed' || domParsed.status === 'unavailable') {
        applyCardResult(card, domParsed, deadlineDate, resolvedMode, 'dom');
        if (domParsed.status === 'parsed') {
          log(`Matched [${cardId || '?'}]: "${domParsed.raw}" -> ${domParsed.label} (${domParsed.matchedBy})`);
        } else {
          log(`Unavailable [${cardId || '?'}]: "${domParsed.raw}"`);
        }
        continue;
      }

      // Check session cache (scoped by pincode for override-capable adapters)
      const cacheKey = makeCacheKey(cardId, resolvedPincode);
      if (cacheKey && fallbackCache.has(cacheKey)) {
        const cached = fallbackCache.get(cacheKey);
        applyCardResult(card, cached, deadlineDate, resolvedMode, 'fallback');
        log(`Cache hit [${cacheKey}]: ${cached.status} (${cached.label || cached.raw || 'none'})`);
        continue;
      }

      unmatchedSamples.push({ cardId, texts });
      const productUrl = adapter.getProductUrl(card);

      if (productUrl && cacheKey) {
        if (fallbackQueue.length < MAX_FALLBACK_FETCHES) {
          card.setAttribute('data-deliverby-status', 'checking');
          insertBadge(
            card,
            'checking',
            'Checking ETA…',
            'No delivery date on card — checking product page'
          );
          fallbackQueue.push({ card, cacheKey, url: productUrl, pincode: resolvedPincode });
        } else {
          state.fallbackSkipped += 1;
          applyCardResult(
            card,
            { status: 'unknown', date: null, raw: '', matchedBy: 'fallback-cap' },
            deadlineDate,
            resolvedMode,
            'dom'
          );
        }
      } else {
        applyCardResult(card, domParsed, deadlineDate, resolvedMode, 'dom');
      }
    }

    if (unmatchedSamples.length > 0) {
      log(`Unmatched cards (${unmatchedSamples.length}):`, unmatchedSamples.slice(0, 10));
    }

    recomputeCounts(cards);
    state.loading = fallbackQueue.length > 0;
    state.pendingFallback = fallbackQueue.length;

    if (state.fallbackSkipped > 0) {
      log(
        `Fallback safety cap (${MAX_FALLBACK_FETCHES}) reached — skipped ${state.fallbackSkipped} extra product-page fetches.`
      );
    }

    log(
      `Initial pass: Matching (${state.counts.match}) | Too Late (${state.counts.late}) | Unknown (${state.counts.unknown}) | Fallback queued (${fallbackQueue.length})`
    );

    if (fallbackQueue.length > 0) {
      runFallbackQueue(
        fallbackQueue,
        cards,
        deadlineDate,
        resolvedMode,
        referenceDate,
        runId,
        signal
      );
    }

    broadcastState();
    return getPublicState();
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) {
      return false;
    }

    switch (message.type) {
      case 'DELIVERBY_GET_STATE':
        sendResponse(getPublicState());
        return true;
      case 'DELIVERBY_FILTER':
        sendResponse(filterResults(message.deadline, message.mode, message.pincode));
        return true;
      case 'DELIVERBY_RESET':
        sendResponse(resetPage());
        return true;
      default:
        return false;
    }
  });

  if (adapter) {
    log(`Loaded ${adapter.name} adapter on ${window.location.href}`);
  }
})();
