(function (global) {
  'use strict';

  /**
   * All Amazon India DOM selectors are grouped here so they are easy to update
   * whenever Amazon changes its markup or class names.
   */
  const SELECTORS = {
    // Search results cards (standard grid/list items with a non-empty ASIN)
    productCards: '[data-component-type="s-search-result"][data-asin]:not([data-asin=""])',

    // Embedded widget/carousel product cards inside search results
    // (e.g. "Trending now" sponsored carousels that omit s-search-result)
    carouselCards: [
      '.s-main-slot li.a-carousel-card',
      '[data-component-type="s-sponsored-carousel"] li.a-carousel-card',
      '.s-search-results li.a-carousel-card',
      'div[data-asin]:not([data-asin=""])[data-cel-widget*="sp_"]',
    ],

    // Search card delivery message containers (checked in priority order)
    cardDeliveryContainers: [
      '[data-cy="delivery-recipe"]',
      '.udm-primary-delivery-message',
      '.s-align-children-center',
    ],

    // Fallback delivery rows (used for carousel/widget cards that lack delivery-recipe)
    cardDeliveryRowFallbacks: [
      '.a-row.a-size-base.a-color-secondary',
      '.a-row.a-size-small.a-color-secondary',
      '.a-row.a-size-base',
      '.a-row.a-size-small',
      'span.a-size-base',
      'span.a-size-small',
    ],

    // Individual delivery lines inside a delivery container
    cardDeliveryLines: [
      '.a-row',
      '[aria-label*="delivery" i]',
      '[aria-label*="Get it" i]',
      '[aria-label*="Arrives" i]',
      'span.a-color-base.a-text-bold',
      'span.a-color-base',
    ],

    // Fallback selectors for availability / out-of-stock notices on cards
    cardAvailability: [
      '.a-color-price',
      '.a-size-base.a-color-secondary',
      'span[aria-label*="unavailable" i]',
      'span[aria-label*="out of stock" i]',
    ],

    // Product link inside a search card
    cardProductLink: [
      '[data-cy="title-recipe"] a.a-link-normal[href]',
      'h2 a.a-link-normal[href]',
      'a.a-link-normal.s-no-outline[href]',
      'a.a-link-normal[href*="/dp/"]',
      'a.a-link-normal[href*="/sspa/click"]',
      'a[href*="/dp/"]',
    ],

    // Where to anchor the injected DeliverBy badge on each card
    cardBadgeAnchors: [
      { selector: '[data-cy="delivery-recipe"]', position: 'after' },
      { selector: '[data-cy="price-recipe"]', position: 'after' },
      { selector: '[data-cy="title-recipe"]', position: 'after' },
      { selector: '.puis-atcb-add-container', position: 'before' },
      { selector: 'h2', position: 'after' },
    ],

    // Product detail page (fallback fetch) delivery selectors in priority order
    productPageDelivery: [
      '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE [data-csa-c-delivery-time]',
      '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE .a-text-bold',
      '#mir-layout-DELIVERY_BLOCK-slot-PRIMARY_DELIVERY_MESSAGE_LARGE',
      '#deliveryBlockMessage [data-csa-c-delivery-time]',
      '#deliveryBlockMessage .a-text-bold',
      '#deliveryBlockMessage',
      '#ddmDeliveryMessage',
      '#fast-track-message',
      '#mir-layout-DELIVERY_BLOCK-slot-SECONDARY_DELIVERY_MESSAGE_LARGE',
    ],

    // Product detail page availability selectors
    productPageAvailability: [
      '#availability span',
      '#availability',
      '#outOfStock',
      '#exports_desktop_outOfStock_buybox_message_feature_div',
      '#unqualifiedBuyBox',
    ],

    // Detect Amazon bot/CAPTCHA page during fallback fetches
    botCheck: [
      'form[action*="/errors/validateCaptcha"]',
      'input#captchacharacters',
    ],
  };

  const DELIVERY_HINT_RE =
    /\b(delivery|deliver(?:ed|able)?|get\s+it|arrives?|overnight|tomorrow|today|same[-\s]?day)\b/i;

  const UNAVAILABLE_HINT_RE =
    /\b(currently\s+unavailable|currently\s+not\s+available|temporarily\s+out\s+of\s+stock|out\s+of\s+stock|no\s+featured\s+offers|not\s+deliverable|cannot\s+be\s+shipped|discontinued)\b/i;

  const ASIN_RE = /^[A-Z0-9]{10}$/i;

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
   * Checks whether the URL belongs to Amazon India.
   */
  function matches(url) {
    try {
      const parsed = new URL(url);
      return /(^|\.)amazon\.in$/i.test(parsed.hostname);
    } catch {
      return false;
    }
  }

  /**
   * Checks whether the current document is an Amazon India search results page.
   */
  function isSearchPage(url, doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    try {
      const parsed = new URL(url);
      if (/^\/s(\/|$)/i.test(parsed.pathname)) {
        return true;
      }
    } catch {
      // Fall through to DOM check
    }
    return Boolean(targetDoc && targetDoc.querySelector(SELECTORS.productCards));
  }

  /**
   * Checks whether a candidate element contains an actual product link or ASIN
   * so banner/header carousel slides are skipped.
   */
  function looksLikeProductCard(el) {
    if (!el || typeof el.querySelector !== 'function') {
      return false;
    }
    const ownAsin = normalizeText(el.getAttribute && el.getAttribute('data-asin'));
    if (ownAsin && ASIN_RE.test(ownAsin)) {
      return true;
    }
    if (el.querySelector('[data-asin]:not([data-asin=""])')) {
      return true;
    }
    return Boolean(el.querySelector('a[href*="/dp/"], a[href*="/sspa/click"]'));
  }

  /**
   * Checks whether `candidate` overlaps (equals, contains, or is inside) any element in `list`.
   */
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

  /**
   * Returns all valid product card elements inside the given root,
   * including standard search results and sponsored/trending carousels.
   */
  function getProductCards(root) {
    const scope = root || (typeof document !== 'undefined' ? document : null);
    if (!scope) {
      return [];
    }

    const cards = Array.from(scope.querySelectorAll(SELECTORS.productCards));

    for (const selector of SELECTORS.carouselCards) {
      const candidates = scope.querySelectorAll(selector);
      for (const candidate of candidates) {
        if (!looksLikeProductCard(candidate)) {
          continue;
        }
        if (overlapsExisting(candidate, cards)) {
          continue;
        }
        cards.push(candidate);
      }
    }

    return cards;
  }

  /**
   * Returns a stable ASIN from the card element, a nested [data-asin], or its product URL.
   */
  function extractAsin(card) {
    if (!card) {
      return null;
    }
    const ownAsin = normalizeText(card.getAttribute('data-asin'));
    if (ownAsin && ASIN_RE.test(ownAsin)) {
      return ownAsin.toUpperCase();
    }
    if (typeof card.querySelector === 'function') {
      const nested = card.querySelector('[data-asin]:not([data-asin=""])');
      const nestedAsin = nested ? normalizeText(nested.getAttribute('data-asin')) : '';
      if (nestedAsin && ASIN_RE.test(nestedAsin)) {
        return nestedAsin.toUpperCase();
      }
      for (const selector of SELECTORS.cardProductLink) {
        const link = card.querySelector(selector);
        if (!link) {
          continue;
        }
        const href = link.getAttribute('href') || '';
        const match = href.match(/\/dp\/([A-Z0-9]{10})/i);
        if (match) {
          return match[1].toUpperCase();
        }
        // Check inside URL-encoded sponsored redirect param (?url=...)
        const encodedMatch = href.match(/%2Fdp%2F([A-Z0-9]{10})/i);
        if (encodedMatch) {
          return encodedMatch[1].toUpperCase();
        }
      }
    }
    return null;
  }

  /**
   * Returns a stable identifier for caching results per card (ASIN preferred).
   */
  function getCardId(card) {
    return extractAsin(card) || getProductUrl(card) || null;
  }

  /**
   * Resolves a clean canonical product URL for fallback fetching.
   * Uses /dp/{ASIN} when a valid ASIN is present to avoid sponsored ad redirect hops.
   */
  function getProductUrl(card) {
    if (!card) {
      return null;
    }

    const asin = extractAsin(card);
    if (asin) {
      return `https://www.amazon.in/dp/${asin}`;
    }

    for (const selector of SELECTORS.cardProductLink) {
      const link = card.querySelector(selector);
      if (!link) {
        continue;
      }
      const href = link.getAttribute('href');
      if (!href || href.startsWith('javascript:')) {
        continue;
      }
      try {
        const resolved = new URL(href, 'https://www.amazon.in');
        // Unwrap sponsored click redirects (/sspa/click?...&url=...)
        if (resolved.pathname.startsWith('/sspa/click')) {
          const inner = resolved.searchParams.get('url');
          if (inner) {
            return new URL(inner, 'https://www.amazon.in').href;
          }
        }
        return resolved.href;
      } catch {
        continue;
      }
    }

    return null;
  }

  /**
   * Extracts candidate delivery/availability text strings from a single search card.
   * Prioritizes dedicated delivery containers so product titles (e.g. "2026 Calendar")
   * are never fed to the date parser.
   */
  function extractDeliveryTexts(card) {
    const candidates = [];
    if (!card) {
      return candidates;
    }

    // 1. Check dedicated delivery containers first
    for (const containerSelector of SELECTORS.cardDeliveryContainers) {
      const containers = card.querySelectorAll(containerSelector);
      for (const container of containers) {
        // Explicit line elements and aria-labels inside the container
        for (const lineSelector of SELECTORS.cardDeliveryLines) {
          const lines = container.querySelectorAll(lineSelector);
          for (const line of lines) {
            const aria = line.getAttribute('aria-label');
            if (aria && (DELIVERY_HINT_RE.test(aria) || UNAVAILABLE_HINT_RE.test(aria))) {
              pushUnique(candidates, aria);
            }
            const text = normalizeText(line.textContent);
            if (text && (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))) {
              pushUnique(candidates, text);
            }
          }
        }

        // Container's own text as fallback inside the delivery recipe
        const containerText = normalizeText(container.textContent);
        if (
          containerText &&
          (DELIVERY_HINT_RE.test(containerText) || UNAVAILABLE_HINT_RE.test(containerText))
        ) {
          pushUnique(candidates, containerText);
        }
      }
    }

    // 2. Fallback: look for explicit delivery aria-labels anywhere on the card
    if (candidates.length === 0) {
      const ariaNodes = card.querySelectorAll(
        '[aria-label*="delivery" i], [aria-label*="Get it" i], [aria-label*="Arrives" i]'
      );
      for (const node of ariaNodes) {
        pushUnique(candidates, node.getAttribute('aria-label'));
      }
    }

    // 3. Fallback for carousel/widget cards that omit [data-cy="delivery-recipe"]
    //    (guard length <= 160 so we never grab a whole multi-field card wrapper)
    if (candidates.length === 0) {
      for (const selector of SELECTORS.cardDeliveryRowFallbacks) {
        const nodes = card.querySelectorAll(selector);
        for (const node of nodes) {
          const text = normalizeText(node.textContent);
          if (
            text &&
            text.length <= 160 &&
            (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text))
          ) {
            pushUnique(candidates, text);
          }
        }
      }
    }

    // 4. Explicit availability / out-of-stock notices on the card
    for (const selector of SELECTORS.cardAvailability) {
      const nodes = card.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent || node.getAttribute('aria-label'));
        if (text && UNAVAILABLE_HINT_RE.test(text)) {
          pushUnique(candidates, text);
        }
      }
    }

    // De-prioritize secondary upsells ("Or fastest delivery ...") when a primary
    // promise is already present.
    candidates.sort((a, b) => {
      const aFastest = /^\s*or\s+fastest\b/i.test(a) ? 1 : 0;
      const bFastest = /^\s*or\s+fastest\b/i.test(b) ? 1 : 0;
      return aFastest - bFastest;
    });

    return candidates;
  }

  /**
   * Parses a fetched Amazon India product detail page HTML string via DOMParser
   * and returns `{ isBotCheck, texts }`.
   */
  function parseProductPageHtml(htmlString) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(htmlString || ''), 'text/html');

    const isBotCheck = SELECTORS.botCheck.some((sel) => Boolean(doc.querySelector(sel)));
    if (isBotCheck) {
      return { isBotCheck: true, texts: [] };
    }

    const texts = [];

    // Check explicit delivery block messages (including Amazon's data-csa-c-delivery-time attr)
    for (const selector of SELECTORS.productPageDelivery) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const attrTime = node.getAttribute('data-csa-c-delivery-time');
        if (attrTime) {
          pushUnique(texts, attrTime);
        }
        const text = normalizeText(node.textContent);
        if (text && (DELIVERY_HINT_RE.test(text) || UNAVAILABLE_HINT_RE.test(text) || attrTime === null)) {
          pushUnique(texts, text);
        }
      }
    }

    // Check availability / out-of-stock block
    for (const selector of SELECTORS.productPageAvailability) {
      const nodes = doc.querySelectorAll(selector);
      for (const node of nodes) {
        const text = normalizeText(node.textContent);
        if (text && UNAVAILABLE_HINT_RE.test(text)) {
          pushUnique(texts, text);
        }
      }
    }

    return { isBotCheck: false, texts };
  }

  /**
   * Finds the best DOM anchor inside a product card for injecting the status badge.
   */
  function getBadgeAnchor(card) {
    if (!card) {
      return null;
    }
    for (const rule of SELECTORS.cardBadgeAnchors) {
      const el = card.querySelector(rule.selector);
      if (el) {
        return { element: el, position: rule.position };
      }
    }
    return { element: card, position: 'append' };
  }

  /**
   * Reads the currently selected delivery pincode shown in Amazon India's header
   * (e.g. "Jabalpur 482005" -> "482005").
   */
  function getCurrentPincode(doc) {
    const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
    if (!targetDoc) {
      return null;
    }
    const loc = targetDoc.querySelector('#glow-ingress-line2, #glow-ingress-block');
    const text = loc ? normalizeText(loc.textContent) : '';
    const match = text.match(/\b([1-9]\d{5})\b/);
    return match ? match[1] : null;
  }

  const amazonAdapter = {
    id: 'amazon-in',
    name: 'Amazon India',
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
    // Prevent duplicate registration if injected more than once
    if (!global.DeliverByAdapters.some((a) => a.id === amazonAdapter.id)) {
      global.DeliverByAdapters.push(amazonAdapter);
    }
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = amazonAdapter;
  }
})(typeof window !== 'undefined' ? window : globalThis);
