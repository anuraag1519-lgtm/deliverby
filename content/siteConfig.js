(function (global) {
  'use strict';

  // Set to true only while developing/debugging locally (keeps user DevTools clean and avoids logging pincodes)
  const DEBUG = false;

  /**
   * Shared safety limits for background fallback fetching.
   */
  const LIMITS = {
    FALLBACK_CONCURRENCY: 2,     // Max simultaneous product-page fetches (keep gentle: 2-3)
    FALLBACK_DELAY_MS: 250,      // Delay between sequential fetches per worker
    MAX_FALLBACK_FETCHES: 20,    // Hard cap per Filter click to stay fast and avoid rate limits
    FALLBACK_MAX_RETRIES: 1,     // Retry once on transient network/5xx errors
    FALLBACK_RETRY_DELAY_MS: 600,
    FETCH_TIMEOUT_MS: 10000,     // Abort hung requests after 10s so spinners never freeze
  };

  function log(...args) {
    if (DEBUG) {
      console.log('[DeliverBy]', ...args);
    }
  }

  function warn(...args) {
    if (DEBUG) {
      console.warn('[DeliverBy]', ...args);
    }
  }

  /**
   * Single source of truth for supported e-commerce stores.
   * When adding a new store:
   *   1. Create its adapter under content/adapters/<store>.js
   *      (optional pincode override contract: set `supportsPincodeOverride: true`,
   *       read `pincode` in `fetchFallbackEta()`, and expose `getCurrentPincode(doc)`)
   *   2. Add an entry here
   *   3. Add its match pattern and adapter file to manifest.json
   */
  const SITES = [
    {
      id: 'amazon-in',
      name: 'Amazon India',
      hostPattern: /(^|\.)amazon\.in$/i,
      adapterFile: 'content/adapters/amazon.js',
    },
    {
      id: 'flipkart',
      name: 'Flipkart',
      hostPattern: /(^|\.)flipkart\.com$/i,
      adapterFile: 'content/adapters/flipkart.js',
    },
    {
      id: 'myntra',
      name: 'Myntra',
      hostPattern: /(^|\.)myntra\.com$/i,
      adapterFile: 'content/adapters/myntra.js',
    },
    {
      id: 'ajio',
      name: 'Ajio',
      hostPattern: /(^|\.)ajio\.com$/i,
      adapterFile: 'content/adapters/ajio.js',
    },
    {
      id: 'savana',
      name: 'Savana',
      hostPattern: /(^|\.)savana\.com$/i,
      adapterFile: 'content/adapters/savana.js',
    },
  ];

  function findSiteByUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        return null;
      }
      return SITES.find((site) => site.hostPattern.test(parsed.hostname)) || null;
    } catch {
      return null;
    }
  }

  function getInjectFiles(site) {
    if (!site) {
      return null;
    }
    return {
      css: ['content/content.css'],
      js: [
        'content/siteConfig.js',
        'content/dateParser.js',
        site.adapterFile,
        'content/content.js',
      ],
    };
  }

  function getSupportedNames() {
    return SITES.map((site) => site.name);
  }

  const api = {
    DEBUG,
    LIMITS,
    SITES,
    log,
    warn,
    findSiteByUrl,
    getInjectFiles,
    getSupportedNames,
  };

  if (global) {
    global.DeliverBySiteConfig = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
