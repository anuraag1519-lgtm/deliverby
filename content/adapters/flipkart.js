(function (global) {
  'use strict';

  /**
   * Flipkart DOM selectors are grouped here so they are easy to update
   * if Flipkart changes its layout or rotates obfuscated class names.
   * Because Flipkart frequently rotates CSS hashes, we prefer stable
   * attributes (data-id, /p/ URLs) and short text-node scans.
   */
  const SELECTORS = {
    // Primary product card containers on search & category listing pages
    productCards: [
      'div[data-id]:not([data-id=""])',
      'div[data-tkid]:not([data-tkid=""])',
    ],

    // Product detail links inside a card
    cardProductLink: [
      'a[href*="/p/"]',
    ],

    // Known delivery containers (checked first when present)
    cardDeliveryContainers: [
      '[data-testid*="delivery" i]',
      '[class*="delivery" i]',
      '.yiggsN',
    ],

    // Product detail page delivery selectors (checked before SSR JSON fallback)
    productPageDelivery: [
      '[data-testid*="delivery" i]',
      '#deliveryMessage',
      '.hVvnXM',
      '.Xdk9e-',
    ],

    // Product detail page availability selectors
    productPageAvailability: [
      '[data-testid*="availability" i]',
      '.Z8JjpR',
    ],

    // Detect bot / CAPTCHA challenge pages during fallback fetches
    botCheck: [
      'form[action*="captcha" i]',
      '#captcha',
      '.g-recaptcha',
      'iframe[src*="recaptcha" i]',
    ],
  };

  const DELIVERY_HINT_RE =
    /\b(delivery\s+by|usually\s+delivered|delivers?\s+(?:by|in|within|on)|get\s+it\s+(?:by|in|today|tomorrow)|arrives?|free\s+delivery|overnight|tomorrow|today)\b/i;

  const UNAVAILABLE_HINT_RE =
    /\b(currently\s+unavailable|currently\s+out\s+of\s+stock|temporarily\s+out\s+of\s+stock|out\s+of\s+stock|sold\s+out|coming\s+soon|not\s+deliverable|cannot\s+be\s+shipped)\b/i;

  const INLINE_DELIVERY_PATTERNS = [
    /Delivery\s+by\s+[A-Za-z0-9,\s–—\-]{3,36}/gi,
    /Usually\s+delivered\s+in\s+\d{1,2}(?:\s*(?:[-–—]|to)\s*\d{1,2})?\s+days?/gi,
    /Get\s+it\s+by\s+[A-Za-z0-9,\s–—\-]{3,32}/gi,
    /Get\s+it\s+(?:today|tomorrow|in\s+\d{1,2}\s+days?)/gi,
    /Delivers?\s+(?:by|in)\s+[A-Za-z0-9,\s–—\-]{3,32}/gi,
    /Currently\s+(?:unavailable|out\s+of\s+stock)/gi,
    /Temporarily\s+out\s+of\s+stock/gi,
    /Not\s+deliverable(?:\s+to\s+this\s+pincode)?/gi,
  ];

  // Track where we spotted a delivery text node per card so badge placement feels natural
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
   * Checks whether the URL belongs to Flipkart.
   */
  function matches(url) {
    try {
      const parsed = new URL(url);
      return /(^|\.)flipkart\.com$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the current document is a Flipkart search or browse listing page.
   */
  function isSearchPage(url, doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    try {
      const parsed = new URL(url);
      if (/^\/search(\/|$)/i.test(parsed.pathname)) {
        return true;
      }
      if (/\/pr(\/|$)/i.test(parsed.pathname)) {
        return true;
      }
    } catch {
      // Fall through to DOM check
    }
    return Boolean(
      targetDoc && targetDoc.querySelector('div[data-id] a[href*="/p/"]')
    );
  }

  function looksLikeProductCard(el) {
    if (!el || typeof el.querySelector !== 'function') {
      return false;
    }
    return Boolean(el.querySelector(SELECTORS.cardProductLink[0]));
  }

  function isContainedInAny(candidate, list) {
    for (const item of list) {
      if (item === candidate) {
        return true;
      }
      if (typeof item.contains === 'function' && item.contains(candidate)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns all valid product card elements on the current Flipkart listing page.
   * Prefers innermost cards if nested wrappers both carry data-id / data-tkid.
   */
  function getProductCards(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope) {
      return [];
    }

    const candidates = [];
    for (const selector of SELECTORS.productCards) {
      const nodes = scope.querySelectorAll(selector);
      for (const node of nodes) {
        if (!looksLikeProductCard(node) || candidates.includes(node)) {
          continue;
        }
        candidates.push(node);
      }
    }

    // Keep only innermost cards when one candidate wraps another (e.g. grid row wrappers)
    const cards = candidates.filter(
      (candidate) =>
        !candidates.some(
          (other) =>
            other !== candidate &&
            typeof candidate.contains === 'function' &&
            candidate.contains(other)
        )
    );

    // Extra safety dedupe
    const unique = [];
    for (const card of cards) {
      if (!isContainedInAny(card, unique)) {
        unique.push(card);
      }
    }
    return unique;
  }

  /**
   * Extracts a clean product URL preserving `pid` (required by Flipkart for variant lookup)
   * while stripping bulky tracking parameters.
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
      const resolved = new URL(href, 'https://www.flipkart.com');
      const pid = resolved.searchParams.get('pid');
      const clean = `${resolved.origin}${resolved.pathname}`;
      return pid ? `${clean}?pid=${encodeURIComponent(pid)}` : clean;
    } catch {
      return null;
    }
  }

  /**
   * Returns a stable cache key for a Flipkart card (data-id, pid, or /p/itm... ID).
   */
  function getCardId(card) {
    if (!card) {
      return null;
    }

    const dataId = normalizeText(card.getAttribute && card.getAttribute('data-id'));
    if (dataId) {
      return `FK:${dataId}`;
    }

    const url = getProductUrl(card);
    if (!url) {
      return null;
    }

    try {
      const parsed = new URL(url);
      const pid = parsed.searchParams.get('pid');
      if (pid) {
        return `FK:${pid}`;
      }
      const itmMatch = parsed.pathname.match(/\/p\/(itm[a-z0-9]+)/i);
      if (itmMatch) {
        return `FK:${itmMatch[1]}`;
      }
    } catch {
      // Fall back to full URL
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
   * Extracts candidate delivery/availability text strings from a Flipkart search card.
   * Uses explicit containers first, then falls back to short leaf-ish nodes so rotating
   * CSS class names don't break detection.
   */
  function extractDeliveryTexts(card) {
    const candidates = [];
    if (!card || typeof card.querySelectorAll !== 'function') {
      return candidates;
    }

    let firstMatchedNode = null;

    // 1. Check known delivery containers first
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

    // 2. Resilient structural scan across short leaf-ish text nodes
    const textNodes = card.querySelectorAll('div, span, p');
    for (const node of textNodes) {
      if (isLikelyNoiseNode(node)) {
        continue;
      }
      // Skip large wrapper containers or long product titles
      if (node.children && node.children.length > 4) {
        continue;
      }
      const text = normalizeText(node.textContent);
      if (!text || text.length > 140) {
        continue;
      }
      // Skip product title anchors unless they contain explicit availability state
      const insideProductTitleLink =
        node.closest && node.closest('a[href*="/p/"]') && text.length > 55;
      if (insideProductTitleLink && !UNAVAILABLE_HINT_RE.test(text)) {
        continue;
      }
      if (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text)) {
        pushUnique(candidates, text);
        if (!firstMatchedNode) {
          firstMatchedNode = node;
        }
      }
    }

    // Prioritize lines containing digits or explicit relative/unavailable terms over bare "Free delivery"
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

  /**
   * Cleans up trailing JSON punctuation/quotes when extracting delivery phrases
   * from SSR <script> payloads.
   */
  function cleanJsonSnippet(snippet) {
    return normalizeText(
      String(snippet || '')
        .split(/[\\"{}\[\]|]/)[0]
        .replace(/[,:;]+$/, '')
    );
  }

  /**
   * Parses a fetched Flipkart product detail page HTML string via DOMParser.
   * Checks visible delivery nodes first, then scans inline SSR <script> JSON
   * for delivery phrases (e.g. "Delivery by 26 Dec, Saturday").
   */
  function parseProductPageHtml(htmlString) {
    const html = String(htmlString || '');
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');

    const bodyText = normalizeText(doc.body ? doc.body.textContent : '').slice(0, 1200);
    const isBotCheck =
      SELECTORS.botCheck.some((sel) => Boolean(doc.querySelector(sel))) ||
      /\b(are\s+you\s+a\s+human|verify\s+you\s+are\s+human|robot\s+check|access\s+denied)\b/i.test(
        bodyText
      );

    if (isBotCheck) {
      return { isBotCheck: true, texts: [] };
    }

    const texts = [];

    // 1. Explicit delivery DOM selectors
    for (const selector of SELECTORS.productPageDelivery) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (text && text.length <= 160 && (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))) {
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

    // 3. Scan rendered text nodes for explicit delivery phrases
    if (texts.length === 0) {
      const nodes = doc.querySelectorAll('div, span, p');
      for (const node of nodes) {
        if (isLikelyNoiseNode(node) || (node.children && node.children.length > 3)) {
          continue;
        }
        const text = normalizeText(node.textContent);
        if (text && text.length <= 140 && (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))) {
          pushUnique(texts, text);
          if (texts.length >= 10) {
            break;
          }
        }
      }
    }

    // 4. SSR <script> JSON fallback (Flipkart often embeds ETA in window.__INITIAL_STATE__)
    const scripts = doc.querySelectorAll('script');
    for (const script of scripts) {
      const content = script.textContent || '';
      if (!content || content.length < 20) {
        continue;
      }
      if (!/(delivery\s+by|usually\s+delivered|delivers?\s+(?:by|in)|get\s+it\s+(?:by|in|today|tomorrow)|out\s+of\s+stock|currently\s+unavailable)/i.test(content)) {
        continue;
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
            break;
          }
        }
      }
    }

    return { isBotCheck: false, texts };
  }

  /**
   * Finds the best anchor inside a Flipkart product card for the DeliverBy badge.
   */
  function getBadgeAnchor(card) {
    if (!card) {
      return null;
    }

    const deliveryNode = cardDeliveryNodeMap.get(card);
    if (deliveryNode && card.contains(deliveryNode)) {
      const parent = deliveryNode.parentElement;
      const anchorEl =
        deliveryNode.tagName === 'SPAN' &&
        parent &&
        parent !== card &&
        parent.tagName === 'DIV' &&
        parent.children.length <= 4
          ? parent
          : deliveryNode;
      return { element: anchorEl, position: 'after' };
    }

    // Try placing right after the product link block
    const link = card.querySelector && card.querySelector(SELECTORS.cardProductLink[0]);
    if (link) {
      return { element: link, position: 'after' };
    }

    return { element: card, position: 'append' };
  }

  /**
   * Attempts to read any visible delivery pincode shown in Flipkart's header/session UI.
   */
  function getCurrentPincode(doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc) {
      return null;
    }
    const loc = targetDoc.querySelector('[data-testid*="pincode" i], input[placeholder*="pincode" i]');
    if (!loc) {
      return null;
    }
    const text = normalizeText(loc.value || loc.textContent || '');
    const match = text.match(/\b([1-9]\d{5})\b/);
    return match ? match[1] : null;
  }

  const flipkartAdapter = {
    id: 'flipkart',
    name: 'Flipkart',
    supportsPincodeOverride: false,
    selectors: SELECTORS,
    matches,
    isSearchPage,
    getProductCards,
    getCardId,
    getProductUrl,
    extractDeliveryTexts,
    parseProductPageHtml,
    getCurrentPincode,
    getBadgeAnchor,
  };

  if (global) {
    global.DeliverByAdapters = global.DeliverByAdapters || [];
    if (!global.DeliverByAdapters.some((a) => a.id === flipkartAdapter.id)) {
      global.DeliverByAdapters.push(flipkartAdapter);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = flipkartAdapter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
