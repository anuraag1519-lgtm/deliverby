(function (global) {
  'use strict';

  /**
   * Ajio DOM selectors are grouped here so they are easy to update
   * if Ajio changes its layout.
   */
  const SELECTORS = {
    // Search & category listing product cards
    productCards: [
      '.rilrtl-products-list__item',
      'div.item[role="gridcell"]',
      'div.item',
    ],

    // Product detail links inside a card (Ajio PDPs use /slug/p/<productCode>)
    cardProductLink: [
      'a[href*="/p/"]',
    ],

    // Delivery / EDD containers on cards (when present)
    cardDeliveryContainers: [
      '.edd',
      '[class*="edd" i]',
      '[class*="delivery" i]',
    ],

    // Card content footer for clean badge placement
    cardBadgeAnchors: [
      { selector: '.contentHolder', position: 'append' },
      { selector: 'a[href*="/p/"]', position: 'append' },
    ],

    // Product detail page delivery / EDD selectors
    productPageDelivery: [
      '.edd-message-success-details-highlighted',
      '.edd-message-success-details',
      '.edd-pincode-msg-details',
      '[class*="edd-message" i]',
      '[class*="delivery-date" i]',
      '[class*="deliveryDate" i]',
    ],

    // Product detail page whole-product availability selectors
    productPageAvailability: [
      '.prod-oos',
      '[class*="out-of-stock" i]',
    ],

    // Bot / CAPTCHA / WAF challenge detection
    botCheck: [
      'form[action*="captcha" i]',
      '#captcha',
      '#challenge-form',
      '.g-recaptcha',
      'iframe[src*="recaptcha" i]',
    ],
  };

  const DELIVERY_HINT_RE =
    /\b(expected\s+delivery|estimated\s+delivery|delivery\s+by|delivers?\s+(?:by|in|within|on)|get\s+it\s+(?:by|in|today|tomorrow)|arrives?|express\s+delivery|free\s+delivery|overnight|tomorrow|today)\b/i;

  const UNAVAILABLE_HINT_RE =
    /\b(currently\s+unavailable|currently\s+out\s+of\s+stock|temporarily\s+out\s+of\s+stock|out\s+of\s+stock|sold\s+out|coming\s+soon|not\s+deliverable|not\s+serviceable|cannot\s+be\s+shipped)\b/i;

  // Only match explicit date-bearing delivery phrases in scripts (never promo strings like "get it by tomorrow")
  const INLINE_DELIVERY_PATTERNS = [
    /Expected\s+Delivery[:\s]+(?:by\s+)?\d{1,2}\s+[A-Za-z]{3,9}(?:\s+\d{4})?/gi,
    /Estimated\s+Delivery[:\s]+(?:by\s+)?\d{1,2}\s+[A-Za-z]{3,9}(?:\s+\d{4})?/gi,
    /Delivery\s+by\s+(?:[A-Za-z]{3,9},?\s+)?\d{1,2}\s+[A-Za-z]{3,9}(?:\s+\d{4})?/gi,
  ];

  const debugLog = (...args) =>
    global.DeliverBySiteConfig && global.DeliverBySiteConfig.log
      ? global.DeliverBySiteConfig.log(...args)
      : undefined;
  const debugWarn = (...args) =>
    global.DeliverBySiteConfig && global.DeliverBySiteConfig.warn
      ? global.DeliverBySiteConfig.warn(...args)
      : undefined;

  // Cached saved pincode for the current Ajio session
  let cachedPincode = null;
  let pincodeResolved = false;

  const SCOPED_VIEW_URL = 'https://www.ajio.com/api/edd/scopedView';

  // Track matched delivery node per card for optional anchor fallback
  const cardDeliveryNodeMap = new WeakMap();

  function normalizeText(value) {
    return String(value || '')
      .replace(/[\u00A0\s]+/g, ' ')
      .trim();
  }

  function pushUnique(list, value) {
    const clean = normalizeText(value);
    if (!clean || list.includes(clean)) {
      return;
    }
    list.push(clean);
  }

  /**
   * Checks whether the URL belongs to Ajio.
   */
  function matches(url) {
    try {
      const parsed = new URL(url);
      return /(^|\.)ajio\.com$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the current document is an Ajio search or category listing page.
   */
  function isSearchPage(url, doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    try {
      const parsed = new URL(url);
      const pathname = parsed.pathname;
      if (/\/p\/[a-z0-9_]+/i.test(pathname)) {
        return false;
      }
      if (/^\/(cart|checkout|login|my-account|wishlist)\b/i.test(pathname)) {
        return false;
      }
      if (/^\/search(\/|$)/i.test(pathname) || /^\/s\/[^/]+/i.test(pathname)) {
        return true;
      }
      if (/\/c\/\d+/i.test(pathname)) {
        return true;
      }
    } catch {
      // Fall through to DOM check
    }
    return Boolean(
      targetDoc &&
        targetDoc.querySelector('.rilrtl-products-list__item, div.item a[href*="/p/"]')
    );
  }

  function overlapsExisting(candidate, list) {
    for (const item of list) {
      if (item === candidate) {
        return true;
      }
      if (typeof item.contains === 'function' && item.contains(candidate)) {
        return true;
      }
      if (typeof candidate.contains === 'function' && candidate.contains(item)) {
        return true;
      }
    }
    return false;
  }

  function looksLikeProductCard(el) {
    if (!el || typeof el.querySelector !== 'function') {
      return false;
    }
    return Boolean(el.querySelector(SELECTORS.cardProductLink[0]));
  }

  /**
   * Returns all valid Ajio product cards on the current listing page.
   */
  function getProductCards(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope) {
      return [];
    }

    const cards = [];
    for (const selector of SELECTORS.productCards) {
      const nodes = scope.querySelectorAll(selector);
      for (const node of nodes) {
        if (!looksLikeProductCard(node) || overlapsExisting(node, cards)) {
          continue;
        }
        cards.push(node);
      }
      if (cards.length > 0) {
        break;
      }
    }
    return cards;
  }

  /**
   * Extracts a clean Ajio product URL (https://www.ajio.com/<slug>/p/<code>).
   */
  function getProductUrl(card) {
    if (!card || typeof card.querySelector !== 'function') {
      return null;
    }
    const link = card.querySelector(SELECTORS.cardProductLink[0]);
    if (!link) {
      return null;
    }
    const href = link.getAttribute('href');
    if (!href || href.startsWith('javascript:')) {
      return null;
    }
    try {
      const resolved = new URL(href, 'https://www.ajio.com');
      return `${resolved.origin}${resolved.pathname}`;
    } catch {
      return null;
    }
  }

  /**
   * Returns a stable cache key for an Ajio card (AJ:<productCode>).
   */
  function getCardId(card) {
    const url = getProductUrl(card);
    if (!url) {
      return null;
    }
    const match = url.match(/\/p\/([a-z0-9_]+)/i);
    if (match) {
      return `AJ:${match[1].toUpperCase()}`;
    }
    return url;
  }

  function isLikelyNoiseNode(node) {
    if (!node || !node.tagName) {
      return true;
    }
    const tag = node.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'SVG' || tag === 'IMG') {
      return true;
    }
    if (node.closest && node.closest('.deliverby-badge')) {
      return true;
    }
    return false;
  }

  /**
   * Extracts candidate delivery/availability text strings from an Ajio search card.
   * Bare "Free Delivery" / "Express Delivery" tags are de-prioritized so content.js
   * falls back to the product page to check the real ETA.
   */
  function extractDeliveryTexts(card) {
    const candidates = [];
    if (!card || typeof card.querySelectorAll !== 'function') {
      return candidates;
    }

    let firstMatchedNode = null;

    for (const selector of SELECTORS.cardDeliveryContainers) {
      const nodes = card.querySelectorAll(selector);
      for (const node of nodes) {
        if (isLikelyNoiseNode(node)) {
          continue;
        }
        const text = normalizeText(node.textContent);
        if (
          text &&
          text.length <= 140 &&
          (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))
        ) {
          pushUnique(candidates, text);
          if (!firstMatchedNode) {
            firstMatchedNode = node;
          }
        }
      }
    }

    const textNodes = card.querySelectorAll('div, span, p');
    for (const node of textNodes) {
      if (isLikelyNoiseNode(node) || (node.children && node.children.length > 3)) {
        continue;
      }
      const text = normalizeText(node.textContent);
      if (!text || text.length > 140) {
        continue;
      }
      if (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text)) {
        pushUnique(candidates, text);
        if (!firstMatchedNode) {
          firstMatchedNode = node;
        }
      }
    }

    candidates.sort((a, b) => {
      const aRich = /\d|\b(today|tomorrow|overnight|unavailable|out\s+of\s+stock|sold\s+out|coming\s+soon)\b/i.test(a) ? 0 : 1;
      const bRich = /\d|\b(today|tomorrow|overnight|unavailable|out\s+of\s+stock|sold\s+out|coming\s+soon)\b/i.test(b) ? 0 : 1;
      return aRich - bRich;
    });

    if (firstMatchedNode) {
      cardDeliveryNodeMap.set(card, firstMatchedNode);
    }

    return candidates;
  }

  function cleanJsonSnippet(snippet) {
    return normalizeText(
      String(snippet || '')
        .split(/[\\"{}\[\]|]/)[0]
        .replace(/[,:;]+$/, '')
    );
  }

  /**
   * Scans inline SSR scripts (e.g. window.__PRELOADED_STATE__) for delivery phrases.
   * Intentionally skips raw unavailable/OOS regexes to avoid false positives from
   * single-size stock messages or UI templates.
   */
  function extractFromAjioScripts(doc, texts) {
    const scripts = doc.querySelectorAll('script');
    const keyPatterns = [
      /"estimatedDeliveryDate"\s*:\s*"([^"]{3,80})"/gi,
      /"expectedDelivery"\s*:\s*"([^"]{3,80})"/gi,
      /"deliveryDate"\s*:\s*"([^"]{3,80})"/gi,
      /"eddMessage"\s*:\s*"([^"]{3,80})"/gi,
      /"edd"\s*:\s*"([^"]{3,80})"/gi,
    ];

    for (const script of scripts) {
      const content = script.textContent || '';
      if (!content || content.length < 20) {
        continue;
      }
      if (!/(PRELOADED_STATE|edd|deliveryDate|expected\s+delivery|estimated\s+delivery|delivery\s+by|get\s+it\s+by)/i.test(content)) {
        continue;
      }

      for (const re of keyPatterns) {
        re.lastIndex = 0;
        let match;
        while ((match = re.exec(content)) !== null) {
          pushUnique(texts, cleanJsonSnippet(match[1]));
          if (texts.length >= 15) {
            return;
          }
        }
      }

      for (const pattern of INLINE_DELIVERY_PATTERNS) {
        pattern.lastIndex = 0;
        let match;
        while ((match = pattern.exec(content)) !== null) {
          const cleaned = cleanJsonSnippet(match[0]);
          if (cleaned && cleaned.length <= 100) {
            pushUnique(texts, cleaned);
          }
          if (texts.length >= 15) {
            return;
          }
        }
      }
    }
  }

  /**
   * Parses a fetched Ajio product detail page HTML string via DOMParser.
   */
  function parseProductPageHtml(htmlString) {
    const html = String(htmlString || '');
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const bodyText = normalizeText(doc.body ? doc.body.textContent : '').slice(0, 1200);
    const isBotCheck =
      SELECTORS.botCheck.some((sel) => Boolean(doc.querySelector(sel))) ||
      /\b(are\s+you\s+a\s+human|verify\s+you\s+are\s+human|access\s+denied|robot\s+check)\b/i.test(
        bodyText
      );

    if (isBotCheck) {
      return { isBotCheck: true, texts: [] };
    }

    const texts = [];

    for (const selector of SELECTORS.productPageDelivery) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (
          text &&
          text.length <= 160 &&
          (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))
        ) {
          pushUnique(texts, text);
        }
      }
    }

    for (const selector of SELECTORS.productPageAvailability) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (text && text.length <= 120 && UNAVAILABLE_HINT_RE.test(text)) {
          pushUnique(texts, text);
        }
      }
    }

    extractFromAjioScripts(doc, texts);

    // Do NOT scan arbitrary page divs/spans for generic words like "tomorrow" / "today"
    // (Ajio includes promo/template strings like "Get it by tomorrow").
    return { isBotCheck: false, texts };
  }

  /**
   * Attempts to read any visible delivery pincode shown in Ajio's header/location UI.
   */
  function getCurrentPincode(doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc) {
      return null;
    }
    const loc = targetDoc.querySelector('[class*="pincode" i], [id*="pincode" i]');
    if (!loc) {
      return null;
    }
    const text = normalizeText(loc.value || loc.textContent || '');
    const match = text.match(/\b([1-9]\d{5})\b/);
    return match ? match[1] : null;
  }

  /**
   * Reads the user's own saved Ajio delivery pincode from the DOM, cookies, or localStorage.
   * Never hardcodes a pincode.
   */
  function resolveUserPincode() {
    if (pincodeResolved) {
      return cachedPincode;
    }

    // 1. Visible pincode UI
    const domPin = getCurrentPincode(typeof document !== 'undefined' ? document : null);
    if (domPin) {
      cachedPincode = domPin;
      pincodeResolved = true;
      debugLog('Ajio pincode from page UI');
      return cachedPincode;
    }

    // 2. Browser cookies
    try {
      const decodedCookies = decodeURIComponent(document.cookie || '');
      const cookieMatch = decodedCookies.match(
        /(?:postalCode|pincode|pinCode|pin_code)["']?\s*[:=]\s*["']?([1-9]\d{5})/i
      );
      if (cookieMatch) {
        cachedPincode = cookieMatch[1];
        pincodeResolved = true;
        debugLog('Ajio pincode from cookie');
        return cachedPincode;
      }
    } catch {
      // Ignore malformed cookie encoding
    }

    // 3. localStorage keys mentioning pin / postal / loc / addr
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i) || '';
        if (!/(pin|postal|loc|addr|edd|user)/i.test(key)) {
          continue;
        }
        const val = localStorage.getItem(key) || '';
        const match = val.match(
          /(?:postalCode|pincode|pinCode|postal)["']?\s*[:=]\s*["']?([1-9]\d{5})/i
        );
        if (match) {
          cachedPincode = match[1];
          pincodeResolved = true;
          debugLog('Ajio pincode from localStorage');
          return cachedPincode;
        }
      }
    } catch {
      // Ignore storage access errors
    }

    pincodeResolved = true;
    debugWarn('Ajio: could not detect saved delivery pincode.');
    return null;
  }

  /**
   * Extracts the Ajio optionCode (e.g. "443090565_black") from a product URL.
   */
  function extractOptionCode(url) {
    const match = String(url || '').match(/\/p\/([a-z0-9_]+)/i);
    return match ? match[1] : null;
  }

  /**
   * Parses Ajio's embedded window.__PRELOADED_STATE__ object from product HTML
   * to extract the exact SKU code(s) for /api/edd/scopedView.
   */
  function extractSkuCandidatesFromHtml(html, optionCode) {
    const candidates = [];
    const baseDigits = String(optionCode || '').split('_')[0];
    const addCandidate = (code) => {
      const clean = normalizeText(code);
      if (clean && !candidates.includes(clean)) {
        candidates.push(clean);
      }
    };

    // 1. Structured lookup from window.__PRELOADED_STATE__ (most accurate)
    const stateMarker = html.indexOf('__PRELOADED_STATE__');
    if (stateMarker !== -1) {
      const eqIdx = html.indexOf('=', stateMarker);
      const braceStart = eqIdx !== -1 ? html.indexOf('{', eqIdx) : -1;
      const scriptEnd = braceStart !== -1 ? html.indexOf('</script>', braceStart) : -1;
      if (braceStart !== -1 && scriptEnd !== -1) {
        const snippet = html.slice(braceStart, scriptEnd);
        // Check variantOptions / productDetails codes matching baseDigits
        if (/^\d{6,14}$/.test(baseDigits)) {
          const preRe = new RegExp(
            `"(?:skuId|productCode|code|variantCode|baseProduct)"\\s*:\\s*"(${baseDigits}\\d{0,5})"`,
            'g'
          );
          let m;
          while ((m = preRe.exec(snippet)) !== null) {
            // Prefer longer SKU codes (variant code > base product code)
            if (m[1].length > baseDigits.length) {
              addCandidate(m[1]);
            }
          }
        }
      }
    }

    // 2. General HTML regex fallback for SKU codes sharing baseDigits
    if (/^\d{6,14}$/.test(baseDigits)) {
      const variantRe = new RegExp(
        `"(?:code|productCode|skuCode|selectedVariantCode)"\\s*:\\s*"(${baseDigits}\\d{1,5})"`,
        'g'
      );
      let match;
      while ((match = variantRe.exec(html)) !== null) {
        addCandidate(match[1]);
        if (candidates.length >= 6) {
          break;
        }
      }
      // Also try plain numeric baseDigits (common for single-size beauty/FMCG items)
      addCandidate(baseDigits);
    }

    // 3. Final fallback: optionCode itself
    addCandidate(optionCode);

    return candidates.slice(0, 3);
  }

  /**
   * Parses Ajio's /api/edd/scopedView JSON response into a normalized DeliverBy result.
   */
  function parseScopedViewResponse(data, pincode, referenceDate, dateParser) {
    const skuList = data && Array.isArray(data.sku) ? data.sku : [];
    if (skuList.length === 0 || !skuList[0] || typeof skuList[0] !== 'object') {
      return {
        status: 'unknown',
        date: null,
        raw: 'Empty sku array in Ajio scopedView response',
        matchedBy: 'ajio:empty-scoped-view',
      };
    }

    const firstSkuKey = Object.keys(skuList[0])[0];
    const variants = firstSkuKey && Array.isArray(skuList[0][firstSkuKey])
      ? skuList[0][firstSkuKey]
      : [];
    const selected = variants.find((v) => v && v.isSelected) || variants[0];
    if (!selected) {
      return {
        status: 'unknown',
        date: null,
        raw: 'No variant details in Ajio scopedView response',
        matchedBy: 'ajio:no-variant',
      };
    }

    if (selected.stock && selected.stock.stockLevelStatus === 'outOfStock') {
      return {
        status: 'unavailable',
        date: null,
        raw: 'Out of stock',
        matchedBy: 'ajio:oos',
      };
    }

    const svc = selected.serviceabilityDetails || {};
    const detail =
      Array.isArray(svc.productDetails) && svc.productDetails.length > 0
        ? svc.productDetails[0]
        : null;

    if (svc.servicability === false || (detail && detail.servicability === false)) {
      return {
        status: 'unavailable',
        date: null,
        raw: `Not deliverable to ${pincode}`,
        matchedBy: 'ajio:not-serviceable',
      };
    }

    const isoDate =
      (detail && typeof detail.dateOfDelivery === 'string' && detail.dateOfDelivery.slice(0, 10)) ||
      (detail && typeof detail.eddUpper === 'string' && detail.eddUpper.slice(0, 10)) ||
      null;

    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
      return {
        status: 'unknown',
        date: null,
        raw: 'No dateOfDelivery in Ajio scopedView response',
        matchedBy: 'ajio:no-dod',
      };
    }

    const finalDate =
      dateParser && typeof dateParser.parseInputDate === 'function'
        ? dateParser.parseInputDate(isoDate)
        : new Date(`${isoDate}T00:00:00`);

    if (!finalDate || Number.isNaN(finalDate.getTime())) {
      return {
        status: 'unknown',
        date: null,
        raw: `Invalid dateOfDelivery: ${isoDate}`,
        matchedBy: 'ajio:invalid-dod',
      };
    }

    const label =
      (dateParser && dateParser.formatShortDate(finalDate, referenceDate)) ||
      finalDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

    return {
      status: 'parsed',
      date: finalDate,
      startDate: finalDate,
      isRange: false,
      label,
      raw: `Delivery by ${label} (pincode ${pincode})`,
      matchedBy: 'ajio:scoped-view',
    };
  }

  /**
   * Custom 2-step fallback ETA fetcher for Ajio:
   *   1. Fetch product HTML to resolve an in-stock SKU productCode
   *   2. Call GET /api/edd/scopedView with the user's pincode (or popup override)
   */
  async function fetchFallbackEta(url, { signal, referenceDate, cacheKey, dateParser, pincode: overridePincode }) {
    const optionCode = extractOptionCode(url);
    if (!optionCode) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'Could not extract Ajio optionCode from URL',
          matchedBy: 'ajio:no-option-code',
        },
      };
    }

    const pincode = overridePincode || resolveUserPincode();
    if (!pincode) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'No pincode found — enter your 6-digit pincode in the DeliverBy popup',
          matchedBy: 'ajio:no-pincode',
        },
      };
    }

    const htmlRes = await fetch(url, { credentials: 'include', signal });
    if (!htmlRes.ok) {
      const err = new Error(`HTTP ${htmlRes.status}`);
      err.status = htmlRes.status;
      throw err;
    }

    const html = await htmlRes.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const bodyText = normalizeText(doc.body ? doc.body.textContent : '').slice(0, 1200);
    const isBotCheck =
      SELECTORS.botCheck.some((sel) => Boolean(doc.querySelector(sel))) ||
      /\b(are\s+you\s+a\s+human|verify\s+you\s+are\s+human|access\s+denied|robot\s+check)\b/i.test(
        bodyText
      );
    if (isBotCheck) {
      return { isBotCheck: true, parsed: null };
    }

    const skuCandidates = extractSkuCandidatesFromHtml(html, optionCode);
    let data = null;
    let lastHttpError = null;
    let usedEddUrl = null;

    for (const skuCode of skuCandidates) {
      if (signal && signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const eddUrl =
        `${SCOPED_VIEW_URL}?productCode=${encodeURIComponent(skuCode)}` +
        `&postalCode=${encodeURIComponent(pincode)}` +
        `&quantity=1&IsExchange=false&optionCode=${encodeURIComponent(optionCode)}`;
      usedEddUrl = eddUrl;

      const apiRes = await fetch(eddUrl, { credentials: 'include', signal });
      if (apiRes.status === 400) {
        lastHttpError = new Error(`Ajio scopedView HTTP 400 (productCode=${skuCode})`);
        lastHttpError.status = 400;
        continue;
      }
      if (!apiRes.ok) {
        const err = new Error(`Ajio scopedView HTTP ${apiRes.status}`);
        err.status = apiRes.status;
        throw err;
      }
      data = await apiRes.json();
      break;
    }

    if (!data) {
      debugLog('Ajio scopedView returned 400 for all SKU candidates:', cacheKey);
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: lastHttpError ? lastHttpError.message : 'Could not resolve SKU for Ajio EDD',
          matchedBy: 'ajio:bad-sku',
        },
      };
    }

    const parsed = parseScopedViewResponse(data, pincode, referenceDate, dateParser);

    if (parsed.status === 'unknown') {
      debugLog('Ajio scopedView returned unknown for', cacheKey);
    }

    return { isBotCheck: false, parsed };
  }

  /**
   * Places the badge cleanly inside the card metadata area so Reset Page
   * always finds and removes it cleanly.
   */
  function getBadgeAnchor(card) {
    if (!card) {
      return null;
    }
    for (const rule of SELECTORS.cardBadgeAnchors) {
      const el = card.querySelector && card.querySelector(rule.selector);
      if (el) {
        return { element: el, position: rule.position };
      }
    }
    const deliveryNode = cardDeliveryNodeMap.get(card);
    if (deliveryNode && card.contains(deliveryNode)) {
      return { element: deliveryNode, position: 'after' };
    }
    return { element: card, position: 'append' };
  }

  const ajioAdapter = {
    id: 'ajio',
    name: 'Ajio',
    supportsPincodeOverride: true,
    selectors: SELECTORS,
    matches,
    isSearchPage,
    getProductCards,
    getCardId,
    getProductUrl,
    extractDeliveryTexts,
    parseProductPageHtml,
    fetchFallbackEta,
    getCurrentPincode,
    getBadgeAnchor,
  };

  if (global) {
    global.DeliverByAdapters = global.DeliverByAdapters || [];
    if (!global.DeliverByAdapters.some((a) => a.id === ajioAdapter.id)) {
      global.DeliverByAdapters.push(ajioAdapter);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ajioAdapter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
