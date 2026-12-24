(function (global) {
  'use strict';

  /**
   * Savana DOM selectors are grouped here so they are easy to update
   * if Savana changes its layout.
   * We prefer stable /details/<slug>-<spuId> URLs over generated class names.
   */
  const SELECTORS = {
    // Explicit product card containers (checked before falling back to a[href*="/details/"])
    productCards: [
      '[data-testid*="product-card" i]',
      '[class*="product-card" i]',
      '[class*="ProductCard"]',
      '[class*="goods-item" i]',
      '[class*="goodsItem"]',
    ],

    // Product detail links on Savana (URLs end in /details/<slug>-<spuId>)
    cardProductLink: [
      'a[href*="/details/"]',
    ],

    // Delivery info elements if ever rendered on cards
    cardDeliveryContainers: [
      '[class*="delivery" i]',
      '[class*="shipping" i]',
    ],

    // Used only if a card contains explicit unavailable text
    cardAvailability: [
      '[class*="sold-out" i]',
      '[class*="out-of-stock" i]',
    ],

    // Product page fallback HTML check (unused when fetchFallbackEta runs directly)
    botCheck: [
      'form[action*="captcha" i]',
      '#captcha',
      '#challenge-form',
      '.cf-browser-verification',
    ],
  };

  const DELIVERY_API_URL = 'https://api-shop-in.savana.com/n/api/intention/item/v4/deliveryInfo';

  const UNAVAILABLE_HINT_RE =
    /\b(sold\s+out|out\s+of\s+stock|currently\s+unavailable|not\s+deliverable|cannot\s+be\s+shipped)\b/i;

  const debugLog = (...args) =>
    global.DeliverBySiteConfig && global.DeliverBySiteConfig.log
      ? global.DeliverBySiteConfig.log(...args)
      : undefined;

  // Cached saved pincode for the current Savana session
  let cachedPincode = null;
  let pincodeResolved = false;

  function normalizeText(value) {
    return String(value || '')
      .replace(/[\u00A0\s]+/g, ' ')
      .trim();
  }

  /**
   * Checks whether the URL belongs to Savana.
   */
  function matches(url) {
    try {
      const parsed = new URL(url);
      return /(^|\.)savana\.com$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the current document is a Savana search/listing page.
   */
  function isSearchPage(url, doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    try {
      const parsed = new URL(url);
      const pathname = parsed.pathname;
      if (/^\/details\//i.test(pathname)) {
        return false;
      }
      if (/^\/(cart|bag|checkout|login|account|wishlist|order|help-center)\b/i.test(pathname)) {
        return false;
      }
      if (/^\/(search|activity|collection|category|new|trending|list)\b/i.test(pathname)) {
        return true;
      }
    } catch {
      // Fall through to DOM check
    }
    return Boolean(
      targetDoc && targetDoc.querySelectorAll('a[href*="/details/"]').length >= 2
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

  function isDetailsHref(href) {
    return /\/details\/[^?#]*-\d{4,12}(?:$|[?#/])/i.test(String(href || ''));
  }

  function looksLikeProductCard(el) {
    if (!el || typeof el.querySelector !== 'function') {
      return false;
    }
    const isSelfLink =
      el.tagName &&
      el.tagName.toUpperCase() === 'A' &&
      isDetailsHref(el.getAttribute('href'));
    const hasLink =
      isSelfLink ||
      Boolean(
        Array.from(el.querySelectorAll('a[href*="/details/"]')).some((a) =>
          isDetailsHref(a.getAttribute('href'))
        )
      );
    if (!hasLink) {
      return false;
    }
    const hasImage = Boolean(el.querySelector('img'));
    const hasPrice = /₹\s*\d/.test(el.textContent || '');
    return hasImage || hasPrice;
  }

  /**
   * Returns all valid Savana product cards on the current listing page.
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
        return cards;
      }
    }

    // Fallback: use product /details/ anchor elements directly (or immediate single-card wrapper)
    const links = scope.querySelectorAll(SELECTORS.cardProductLink[0]);
    for (const link of links) {
      if (!isDetailsHref(link.getAttribute('href'))) {
        continue;
      }
      if (!looksLikeProductCard(link) || overlapsExisting(link, cards)) {
        continue;
      }
      cards.push(link);
    }

    return cards;
  }

  /**
   * Extracts a clean Savana product URL without query tracking noise.
   */
  function getProductUrl(card) {
    if (!card) {
      return null;
    }
    let link = null;
    if (
      card.tagName &&
      card.tagName.toUpperCase() === 'A' &&
      isDetailsHref(card.getAttribute('href'))
    ) {
      link = card;
    } else if (typeof card.querySelectorAll === 'function') {
      link = Array.from(card.querySelectorAll(SELECTORS.cardProductLink[0])).find(
        (a) => isDetailsHref(a.getAttribute('href'))
      );
    }
    if (!link) {
      return null;
    }
    try {
      const resolved = new URL(link.getAttribute('href'), 'https://www.savana.com');
      return `${resolved.origin}${resolved.pathname}`;
    } catch {
      return null;
    }
  }

  /**
   * Extracts Savana's numeric spuId from /details/<slug>-<spuId>.
   */
  function extractSpuId(url) {
    const match = String(url || '').match(/\/details\/[^?#]*-(\d{4,12})(?:$|[?#/])/i);
    return match ? match[1] : null;
  }

  /**
   * Returns a stable cache key for a Savana card (SV:<spuId>).
   */
  function getCardId(card) {
    const url = getProductUrl(card);
    if (!url) {
      return null;
    }
    const spuId = extractSpuId(url);
    return spuId ? `SV:${spuId}` : url;
  }

  /**
   * Savana search cards usually don't display delivery dates on the grid,
   * so only extract explicit unavailable states and let fetchFallbackEta query
   * the fast 130ms deliveryInfo API directly.
   */
  function extractDeliveryTexts(card) {
    const candidates = [];
    if (!card || typeof card.querySelectorAll !== 'function') {
      return candidates;
    }
    for (const selector of SELECTORS.cardAvailability) {
      const nodes = card.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (text && UNAVAILABLE_HINT_RE.test(text) && !candidates.includes(text)) {
          candidates.push(text);
        }
      }
    }
    return candidates;
  }

  function parseProductPageHtml() {
    return { isBotCheck: false, texts: [] };
  }

  /**
   * Reads the user's own saved Savana delivery pincode from page UI, cookies, or localStorage.
   */
  function getCurrentPincode(doc) {
    if (cachedPincode) {
      return cachedPincode;
    }
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (targetDoc) {
      const input = targetDoc.querySelector('input[placeholder*="pincode" i]');
      if (input && /^[1-9]\d{5}$/.test(normalizeText(input.value))) {
        return normalizeText(input.value);
      }
    }
    return null;
  }

  function resolveUserPincode() {
    if (pincodeResolved) {
      return cachedPincode;
    }

    const domPin = getCurrentPincode(typeof document !== 'undefined' ? document : null);
    if (domPin) {
      cachedPincode = domPin;
      pincodeResolved = true;
      return cachedPincode;
    }

    try {
      const decodedCookies = decodeURIComponent(document.cookie || '');
      const cookieMatch = decodedCookies.match(
        /(?:pinCode|pincode|pin_code|postalCode)["']?\s*[:=]\s*["']?([1-9]\d{5})/i
      );
      if (cookieMatch) {
        cachedPincode = cookieMatch[1];
        pincodeResolved = true;
        debugLog('Savana pincode from cookie');
        return cachedPincode;
      }
    } catch {
      // Ignore malformed cookie encoding
    }

    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i) || '';
        if (!/(pin|loc|addr|deliv|ship|user)/i.test(key)) {
          continue;
        }
        const val = localStorage.getItem(key) || '';
        const match = val.match(
          /(?:pinCode|pincode|pin_code|postalCode)["']?\s*[:=]\s*["']?([1-9]\d{5})/i
        );
        if (match) {
          cachedPincode = match[1];
          pincodeResolved = true;
          debugLog('Savana pincode from localStorage');
          return cachedPincode;
        }
      }
    } catch {
      // Ignore storage access errors
    }

    pincodeResolved = true;
    return null;
  }

  /**
   * Direct single-call fallback ETA fetcher for Savana (NO product HTML fetch needed!):
   * Calls GET https://api-shop-in.savana.com/n/api/intention/item/v4/deliveryInfo?spuId=...&pinCode=...
   */
  async function fetchFallbackEta(
    url,
    { signal, referenceDate, cacheKey, dateParser, pincode: overridePincode }
  ) {
    const spuId = extractSpuId(url);
    if (!spuId) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: 'Could not extract Savana spuId from URL',
          matchedBy: 'savana:no-spu-id',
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
          matchedBy: 'savana:no-pincode',
        },
      };
    }

    const apiUrl =
      `${DELIVERY_API_URL}?spuId=${encodeURIComponent(spuId)}` +
      `&pinCode=${encodeURIComponent(pincode)}`;

    const res = await fetch(apiUrl, { credentials: 'include', signal });
    if (res.status === 403) {
      return { isBotCheck: true, parsed: null };
    }
    if (!res.ok) {
      const err = new Error(`Savana deliveryInfo HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }

    const json = await res.json();
    const data = json && json.data;
    if (!data) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unknown',
          date: null,
          raw: (json && json.msg) || 'Empty Savana deliveryInfo response',
          matchedBy: 'savana:empty-data',
        },
      };
    }

    if (data.isAvailable === 0) {
      return {
        isBotCheck: false,
        parsed: {
          status: 'unavailable',
          date: null,
          raw: `Not deliverable to ${data.pinCode || pincode}`,
          matchedBy: 'savana:unavailable',
        },
      };
    }

    // Flatten shippingInfo rows and look for delivery message items
    const groups = Array.isArray(data.shippingInfo) ? data.shippingInfo : [];
    const candidateTexts = [];
    for (const group of groups) {
      if (!Array.isArray(group)) {
        continue;
      }
      for (const entry of group) {
        if (!entry || entry.type !== 0 || !entry.content) {
          continue;
        }
        const content = normalizeText(entry.content);
        if (
          entry.deliveryType ||
          /\b(estimated\s+delivery|delivery\s+by|delivers?\s+(?:by|in))\b/i.test(content)
        ) {
          candidateTexts.push(content);
        }
      }
    }

    const activePin = data.pinCode || pincode;
    const citySuffix = data.cityName ? ` · ${data.cityName}` : '';

    for (const text of candidateTexts) {
      const parsed = dateParser.parseDeliveryDate(text, referenceDate);
      if (parsed.status === 'parsed' && parsed.date) {
        return {
          isBotCheck: false,
          parsed: {
            ...parsed,
            raw: `${text} (pincode ${activePin}${citySuffix})`,
            matchedBy: `savana:${parsed.matchedBy || 'api'}`,
          },
        };
      }
    }

    debugLog('Savana deliveryInfo returned no parseable ETA for', cacheKey);
    return {
      isBotCheck: false,
      parsed: {
        status: 'unknown',
        date: null,
        raw: candidateTexts[0] || 'No delivery date in Savana deliveryInfo response',
        matchedBy: 'savana:unmatched',
      },
    };
  }

  /**
   * Keeps the badge inside the card element so Reset Page always removes it cleanly.
   */
  function getBadgeAnchor(card) {
    if (!card) {
      return null;
    }
    return { element: card, position: 'append' };
  }

  const savanaAdapter = {
    id: 'savana',
    name: 'Savana',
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
    if (!global.DeliverByAdapters.some((a) => a.id === savanaAdapter.id)) {
      global.DeliverByAdapters.push(savanaAdapter);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = savanaAdapter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
