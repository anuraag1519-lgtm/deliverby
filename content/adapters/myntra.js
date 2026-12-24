(function (global) {
  'use strict';

  /**
   * Myntra DOM selectors are grouped here so they are easy to update
   * if Myntra changes its markup.
   */
  const SELECTORS = {
    // Search & category listing product cards
    productCards: [
      'li.product-base',
      '[class*="product-base"]',
    ],

    // Product detail links inside a card (Myntra PDPs end in /<id>/buy)
    cardProductLink: [
      'a[href*="/buy"]',
      'a[href]',
    ],

    // Delivery / Express badges inside a search card
    cardDeliveryContainers: [
      '.product-expressDelivery',
      '.product-deliveryInfo',
      '[class*="delivery" i]',
      '[class*="express" i]',
    ],

    // Metadata footer inside a card for clean badge placement
    cardBadgeAnchors: [
      { selector: '.product-productMetaInfo', position: 'append' },
      { selector: 'a[href*="/buy"]', position: 'append' },
    ],

    // Product detail page delivery / serviceability selectors
    productPageDelivery: [
      '.pincode-serviceabilityTitle',
      '.pincode-serviceabilityItem',
      '[class*="pincode-serviceability" i]',
      '[class*="delivery-info" i]',
      '[class*="deliveryInfo" i]',
      '[class*="edd" i]',
    ],

    // Product detail page availability selectors (whole-product only — avoid per-size badges)
    productPageAvailability: [
      '.pdp-out-of-stock',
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
    /\b(get\s+it\s+(?:by|in|today|tomorrow)|delivery\s+by|usually\s+delivered|delivers?\s+(?:by|in|within|on)|arrives?|express\s+delivery|overnight|tomorrow|today)\b/i;

  const UNAVAILABLE_HINT_RE =
    /\b(currently\s+unavailable|currently\s+out\s+of\s+stock|temporarily\s+out\s+of\s+stock|out\s+of\s+stock|sold\s+out|coming\s+soon|not\s+deliverable|cannot\s+be\s+shipped|not\s+serviceable)\b/i;

  const INLINE_DELIVERY_PATTERNS = [
    /Get\s+it\s+by\s+[A-Za-z0-9,\s–—\-]{3,36}/gi,
    /Delivery\s+by\s+[A-Za-z0-9,\s–—\-]{3,36}/gi,
    /Express\s+delivery\s+by\s+[A-Za-z0-9,\s–—\-]{3,36}/gi,
    /Usually\s+delivered\s+in\s+\d{1,2}(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s+days?/gi,
    /Delivers?\s+(?:by|in)\s+[A-Za-z0-9,\s–—\-]{3,32}/gi,
    /Get\s+it\s+(?:today|tomorrow|in\s+\d{1,2}\s+days?)/gi,
  ];

  const debugLog = (...args) =>
    global.DeliverBySiteConfig && global.DeliverBySiteConfig.log
      ? global.DeliverBySiteConfig.log(...args)
      : undefined;
  const debugWarn = (...args) =>
    global.DeliverBySiteConfig && global.DeliverBySiteConfig.warn
      ? global.DeliverBySiteConfig.warn(...args)
      : undefined;

  // Cached saved pincode for the current Myntra session
  let cachedPincode = null;
  let pincodeResolved = false;

  const SERVICEABILITY_URL = 'https://www.myntra.com/gateway/v2/serviceability/check';
  const LOCATION_CONTEXT_CANDIDATES = [
    'https://www.myntra.com/gateway/v1/location/locationContext',
    'https://www.myntra.com/gateway/v2/location/locationContext',
    'https://www.myntra.com/gateway/v1/locationContext',
  ];

  // Track matched delivery node per card (optional anchor fallback)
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
   * Checks whether the URL belongs to Myntra.
   */
  function matches(url) {
    try {
      const parsed = new URL(url);
      return /(^|\.)myntra\.com$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the current document is a Myntra search or category listing page.
   * Myntra uses clean slug URLs (e.g. /tshirts, /shirts?rawQuery=...) and PDPs end in /buy.
   */
  function isSearchPage(url, doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    try {
      const parsed = new URL(url);
      const pathname = parsed.pathname;
      if (/\/buy\/?$/i.test(pathname)) {
        return false;
      }
      if (/^\/(checkout|cart|bag|login|wishlist|my|account)\b/i.test(pathname)) {
        return false;
      }
      if (parsed.searchParams.has('rawQuery')) {
        return true;
      }
    } catch {
      // Fall through to DOM check
    }
    return Boolean(targetDoc && targetDoc.querySelector('li.product-base'));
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
    const id = normalizeText(el.getAttribute && el.getAttribute('id'));
    if (/^\d{5,12}$/.test(id)) {
      return true;
    }
    return Boolean(el.querySelector('a[href*="/buy"]'));
  }

  /**
   * Returns all valid Myntra product cards on the current listing page.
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
   * Extracts a clean Myntra product URL (https://www.myntra.com/.../<id>/buy).
   */
  function getProductUrl(card) {
    if (!card || typeof card.querySelector !== 'function') {
      return null;
    }

    let link = null;
    for (const selector of SELECTORS.cardProductLink) {
      const candidate = card.querySelector(selector);
      if (candidate && candidate.getAttribute('href')) {
        link = candidate;
        break;
      }
    }
    if (!link) {
      return null;
    }

    const href = link.getAttribute('href');
    if (!href || href.startsWith('javascript:')) {
      return null;
    }

    try {
      const resolved = new URL(href, 'https://www.myntra.com');
      return `${resolved.origin}${resolved.pathname}`;
    } catch {
      return null;
    }
  }

  /**
   * Returns a stable cache key for a Myntra card (MY:<styleId>).
   */
  function getCardId(card) {
    if (!card) {
      return null;
    }
    const id = normalizeText(card.getAttribute && card.getAttribute('id'));
    if (/^\d{5,12}$/.test(id)) {
      return `MY:${id}`;
    }
    const url = getProductUrl(card);
    if (!url) {
      return null;
    }
    const match = url.match(/\/(\d{5,12})\/buy\/?$/i);
    if (match) {
      return `MY:${match[1]}`;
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
   * Extracts candidate delivery/availability text strings from a Myntra search card.
   * Bare "Express Delivery" tags (with no date) are de-prioritized so content.js
   * falls back to the product page to check the real ETA.
   */
  function extractDeliveryTexts(card) {
    const candidates = [];
    if (!card || typeof card.querySelectorAll !== 'function') {
      return candidates;
    }

    let firstMatchedNode = null;

    // 1. Check known delivery containers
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

    // 2. Scan short leaf-ish nodes inside the card
    const textNodes = card.querySelectorAll('div, span, p, h4');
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

    // Prioritize lines containing digits or explicit relative/unavailable terms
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

  function extractFromMyntraScripts(doc, texts) {
    const scripts = doc.querySelectorAll('script');
    const keyPatterns = [
      /"deliveryDate"\s*:\s*"([^"]{3,80})"/gi,
      /"estimatedDeliveryDate"\s*:\s*"([^"]{3,80})"/gi,
      /"deliveryText"\s*:\s*"([^"]{3,80})"/gi,
      /"promiseDate"\s*:\s*"([^"]{3,80})"/gi,
      /"edd"\s*:\s*"([^"]{3,80})"/gi,
    ];

    for (const script of scripts) {
      const content = script.textContent || '';
      if (!content || content.length < 20) {
        continue;
      }
      // Prioritize Myntra's embedded SSR state (window.__myx) and delivery-related scripts
      if (!/(window\.__myx|pdpData|serviceability|deliveryDate|get\s+it\s+by|delivery\s+by|out\s+of\s+stock)/i.test(content)) {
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
   * Parses a fetched Myntra product detail page HTML string via DOMParser.
   * Checks visible serviceability selectors first, then inline SSR window.__myx scripts.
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

    // 1. Explicit delivery / serviceability DOM selectors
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

    // 2. Explicit availability DOM selectors
    for (const selector of SELECTORS.productPageAvailability) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (text && text.length <= 120 && UNAVAILABLE_HINT_RE.test(text)) {
          pushUnique(texts, text);
        }
      }
    }

    // 3. Inline SSR state (window.__myx) and delivery-related scripts
    extractFromMyntraScripts(doc, texts);

    // 4. General short-node scan if still empty
    if (texts.length === 0) {
      const nodes = doc.querySelectorAll('div, span, p');
      for (const node of nodes) {
        if (isLikelyNoiseNode(node) || (node.children && node.children.length > 3)) {
          continue;
        }
        const text = normalizeText(node.textContent);
        if (
          text &&
          text.length <= 140 &&
          (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))
        ) {
          pushUnique(texts, text);
          if (texts.length >= 10) {
            break;
          }
        }
      }
    }

    return { isBotCheck: false, texts };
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

  /**
   * Extracts `window.__myx` JSON object from a parsed Myntra HTML document.
   */
  function extractMyxData(doc) {
    const scripts = doc.querySelectorAll('script');
    for (const script of scripts) {
      const content = script.textContent || '';
      if (!content.includes('window.__myx')) {
        continue;
      }
      const eqIdx = content.indexOf('window.__myx');
      const braceStart = content.indexOf('{', eqIdx);
      if (braceStart === -1) {
        continue;
      }
      const rawJson = content.slice(braceStart).trim().replace(/;\s*$/, '');
      try {
        return JSON.parse(rawJson);
      } catch {
        // Continue in case another script block contains valid JSON
      }
    }
    return null;
  }

  /**
   * Finds a 6-digit Indian pincode inside a string or JSON object.
   */
  function extractPincodeFromValue(value) {
    if (!value) {
      return null;
    }
    if (typeof value === 'string') {
      const direct = value.match(/\b([1-9]\d{5})\b/);
      return direct ? direct[1] : null;
    }
    if (typeof value === 'object') {
      for (const key of ['pincode', 'pinCode', 'postalCode', 'zipCode', 'zip']) {
        if (value[key] && /^[1-9]\d{5}$/.test(String(value[key]))) {
          return String(value[key]);
        }
      }
      for (const nested of Object.values(value)) {
        if (nested && typeof nested === 'object') {
          const found = extractPincodeFromValue(nested);
          if (found) {
            return found;
          }
        }
      }
    }
    return null;
  }

  /**
   * Reads the user's own saved Myntra delivery pincode from cookies/storage
   * (or Myntra's locationContext endpoint). Never hardcodes a pincode.
   */
  async function resolveUserPincode(signal) {
    if (pincodeResolved) {
      return cachedPincode;
    }

    // 1. Check browser cookies (Myntra often stores selected pincode in cookie/address data)
    try {
      const decodedCookies = decodeURIComponent(document.cookie || '');
      const cookieMatch = decodedCookies.match(/(?:pincode|pinCode|pin_code)["']?\s*[:=]\s*["']?([1-9]\d{5})/i);
      if (cookieMatch) {
        cachedPincode = cookieMatch[1];
        pincodeResolved = true;
        debugLog('Myntra pincode from cookie');
        return cachedPincode;
      }
    } catch {
      // Ignore malformed cookie encoding
    }

    // 2. Check localStorage keys mentioning pincode / location / address
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i) || '';
        if (!/(pin|loc|addr|user)/i.test(key)) {
          continue;
        }
        const val = localStorage.getItem(key) || '';
        const match = val.match(/(?:pincode|pinCode|postalCode|zip)["']?\s*[:=]\s*["']?([1-9]\d{5})/i);
        if (match) {
          cachedPincode = match[1];
          pincodeResolved = true;
          debugLog('Myntra pincode from localStorage');
          return cachedPincode;
        }
      }
    } catch {
      // Ignore storage access errors
    }

    // 3. Try Myntra's own same-origin locationContext endpoint
    for (const url of LOCATION_CONTEXT_CANDIDATES) {
      if (signal && signal.aborted) {
        return null;
      }
      try {
        const res = await fetch(url, { credentials: 'include', signal });
        if (!res.ok) {
          continue;
        }
        const data = await res.json();
        const found = extractPincodeFromValue(data);
        if (found) {
          cachedPincode = found;
          pincodeResolved = true;
          debugLog('Myntra pincode from locationContext');
          return cachedPincode;
        }
      } catch {
        // Try next candidate
      }
    }

    pincodeResolved = true;
    debugWarn('Myntra: could not detect saved delivery pincode.');
    return null;
  }

  /**
   * Builds the serviceability check payload item from window.__myx.pdpData.
   */
  function buildServiceabilityItem(pdpData) {
    if (!pdpData || !Array.isArray(pdpData.sizes) || pdpData.sizes.length === 0) {
      return null;
    }

    // Pick first in-stock size; fall back to sizes[0]
    const size =
      pdpData.sizes.find((s) => s && s.available !== false) || pdpData.sizes[0];
    if (!size || !size.skuId) {
      return null;
    }

    const sizeSeller =
      Array.isArray(size.sizeSellerData) && size.sizeSellerData.length > 0
        ? size.sizeSellerData[0]
        : null;
    const seller =
      sizeSeller ||
      pdpData.selectedSeller ||
      (Array.isArray(pdpData.sellers) ? pdpData.sellers[0] : null) ||
      {};

    const sellerId =
      (sizeSeller && (sizeSeller.sellerPartnerId || sizeSeller.sellerId)) ||
      seller.sellerPartnerId ||
      seller.sellerId ||
      '';

    // Extract warehouse IDs (Myntra sends these inside sizeSellerData[0].warehouses or .warehouseIds)
    let warehouses = [];
    if (sizeSeller) {
      if (Array.isArray(sizeSeller.availableInWarehouses)) {
        warehouses = sizeSeller.availableInWarehouses.map(String);
      } else if (Array.isArray(sizeSeller.warehouses)) {
        warehouses = sizeSeller.warehouses.map((w) =>
          String(typeof w === 'object' && w ? w.warehouseId || w.id || '' : w)
        ).filter(Boolean);
      } else if (Array.isArray(sizeSeller.warehouseIds)) {
        warehouses = sizeSeller.warehouseIds.map(String);
      } else if (sizeSeller.warehouseId || sizeSeller.warehouse) {
        warehouses = [String(sizeSeller.warehouseId || sizeSeller.warehouse)];
      }
    }

    const procMap =
      pdpData.serviceability && pdpData.serviceability.procurementTimeInDays;
    let procDays = 2;
    if (sizeSeller && typeof sizeSeller.procurementTimeInDays === 'number') {
      procDays = sizeSeller.procurementTimeInDays;
    } else if (procMap && typeof procMap === 'object') {
      if (typeof procMap[String(size.skuId)] === 'number') {
        procDays = procMap[String(size.skuId)];
      } else if (sellerId && typeof procMap[String(sellerId)] === 'number') {
        procDays = procMap[String(sellerId)];
      } else {
        const vals = Object.values(procMap).filter((v) => typeof v === 'number');
        if (vals.length > 0) {
          procDays = Math.max(...vals);
        }
      }
    }

    const priceValue =
      (pdpData.price && (pdpData.price.discounted || pdpData.price.mrp)) || 0;
    const flags = pdpData.flags || {};
    const articleType =
      (pdpData.articleType && pdpData.articleType.typeName) ||
      (typeof pdpData.articleType === 'string' ? pdpData.articleType : '');

    return {
      itemReferenceId: String(sellerId),
      codValue: Number(priceValue) || 0,
      itemValue: Number(priceValue) || 0,
      isHazmat: Boolean(flags.isHazmat),
      isLarge: Boolean(flags.isLarge),
      isFragile: Boolean(flags.isFragile),
      isJewellery: Boolean(flags.isJewellery),
      isReturnable: flags.isReturnable !== false,
      openBoxPickupEnabled: Boolean(flags.openBoxPickupEnabled),
      tryAndBuyEnabled: Boolean(flags.tryAndBuyEnabled),
      codEnabled: flags.codEnabled !== false,
      launchDate: (pdpData.serviceability && pdpData.serviceability.launchDate) || '',
      procurementTimeInDays: procDays,
      skuId: String(size.skuId),
      articleType,
      availableInWarehouses: warehouses,
    };
  }

  /**
   * Custom 2-step fallback ETA fetcher for Myntra:
   *   1. Fetch product HTML and extract window.__myx.pdpData
   *   2. Call Myntra's same-origin v2/serviceability/check using the user's saved pincode
   */
  async function fetchFallbackEta(url, { signal, referenceDate, cacheKey, dateParser, pincode: overridePincode }) {
    const res = await fetch(url, { credentials: 'include', signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const html = await res.text();
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const bodyText = normalizeText(doc.body ? doc.body.textContent : '').slice(0, 1200);
    const isBotCheck =
      SELECTORS.botCheck.some((sel) => Boolean(doc.querySelector(sel))) ||
      /\b(are\s+you\s+a\s+human|verify\s+you\s+are\s+human|access\s+denied|robot\s+check)\b/i.test(
        bodyText
      );
    if (isBotCheck) {
      return { isBotCheck: true, parsed: null };
    }

    const myx = extractMyxData(doc);
    const pdpData = myx && myx.pdpData;
    if (!pdpData) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'Missing window.__myx.pdpData',
          matchedBy: 'myntra:no-myx',
        },
      };
    }

    // Accurate whole-product stock check from pdpData.flags
    if (pdpData.flags && pdpData.flags.outOfStock === true) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unavailable',
          date: null,
          raw: 'Out of stock',
          matchedBy: 'myntra:flags-oos',
        },
      };
    }

    // Prefer user-entered DeliverBy pincode override when provided; otherwise auto-detect
    const pincode = overridePincode || (await resolveUserPincode(signal));
    if (!pincode) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'No pincode found — enter your 6-digit pincode in the DeliverBy popup',
          matchedBy: 'myntra:no-pincode',
        },
      };
    }

    const item = buildServiceabilityItem(pdpData);
    if (!item || !item.skuId) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'Could not read SKU info from pdpData',
          matchedBy: 'myntra:no-sku',
        },
      };
    }

    const payload = {
      pincode,
      clientReferenceId: `deliverby_${cacheKey || item.skuId}_${Date.now()}`,
      clientId: '2297',
      consolidationEnabled: false,
      items: [item],
      nonWorkingDays: [],
      paymentMode: 'ALL',
      serviceType: 'FORWARD',
      shippingMethod: 'ALL',
    };

    const apiRes = await fetch(SERVICEABILITY_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!apiRes.ok) {
      const err = new Error(`Serviceability HTTP ${apiRes.status}`);
      err.status = apiRes.status;
      throw err;
    }

    const data = await apiRes.json();
    if (data && data.serviceable === false) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unavailable',
          date: null,
          raw: `Not deliverable to ${pincode}`,
          matchedBy: 'myntra:not-serviceable',
        },
      };
    }

    const itemEntry =
      data &&
      Array.isArray(data.itemServiceabilityEntries) &&
      data.itemServiceabilityEntries[0];
    if (!itemEntry || itemEntry.serviceable === false) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unavailable',
          date: null,
          raw: `Not deliverable to ${pincode}`,
          matchedBy: 'myntra:item-not-serviceable',
        },
      };
    }

    const deliveryEntry =
      Array.isArray(itemEntry.serviceabilityEntries) &&
      itemEntry.serviceabilityEntries.find(
        (e) => e && e.serviceType === 'DELIVERY' && typeof e.promiseDate === 'number'
      );

    if (!deliveryEntry) {
      debugLog('Myntra serviceability returned no promiseDate for', cacheKey);
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'No promiseDate in serviceability response',
          matchedBy: 'myntra:no-promise-date',
        },
      };
    }

    const rawPromise = deliveryEntry.promiseDate;
    // Normalize seconds -> milliseconds if ever returned as a 10-digit epoch
    const promiseMs =
      rawPromise > 0 && rawPromise < 1e12 ? rawPromise * 1000 : rawPromise;
    const startRaw = new Date(promiseMs);
    if (Number.isNaN(startRaw.getTime())) {
      debugLog('Myntra invalid promiseDate for', cacheKey);
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: `Invalid promiseDate: ${String(rawPromise)}`,
          matchedBy: 'myntra:invalid-promise-date',
        },
      };
    }

    const startDate = new Date(
      startRaw.getFullYear(),
      startRaw.getMonth(),
      startRaw.getDate()
    );
    const rangeDays =
      typeof deliveryEntry.range === 'number' &&
      Number.isFinite(deliveryEntry.range) &&
      deliveryEntry.range > 0 &&
      deliveryEntry.range <= 120
        ? Math.round(deliveryEntry.range)
        : 0;
    // Use latest date if Myntra provides a delivery range (conservative for hard deadlines)
    const finalDate = new Date(
      startDate.getFullYear(),
      startDate.getMonth(),
      startDate.getDate() + rangeDays
    );
    const fallbackLabel = finalDate.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    const label =
      (dateParser && dateParser.formatShortDate(finalDate, referenceDate)) ||
      fallbackLabel;

    return {
      isBotCheck: false,
      parsed: {
        status: 'parsed',
        date: finalDate,
        startDate,
        isRange: rangeDays > 0,
        label,
        raw: `Delivery by ${label} (pincode ${pincode})`,
        matchedBy: 'myntra:serviceability-v2',
      },
    };
  }

  function getCurrentPincode() {
    return cachedPincode || null;
  }

  const myntraAdapter = {
    id: 'myntra',
    name: 'Myntra',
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
    if (!global.DeliverByAdapters.some((a) => a.id === myntraAdapter.id)) {
      global.DeliverByAdapters.push(myntraAdapter);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = myntraAdapter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
