# DeliverBy — Delivery Deadline Filter

Filter e-commerce search results by **delivery deadline** — directly inside your own browser, with zero servers, zero tracking, and zero affiliate spam.

## Supported Stores
| Store | Domain | Custom Pincode Override (Logged Out) |
|---|---|---|
| Amazon India | `amazon.in` | Uses active site pincode |
| Flipkart | `flipkart.com` | Uses active site pincode |
| Myntra | `myntra.com` | ✅ Yes |
| Ajio | `ajio.com` | ✅ Yes |
| Savana | `savana.com` | ✅ Yes |

## Features
- **Deadline-first filtering:** Pick a target arrival date (defaults to +3 days).
- **Dim or Hide late items:** Keep late items faded at 30% opacity (brightens on hover) with red ETA badges, or hide them completely.
- **Safe for hard deadlines:** For date ranges like `29 Dec - 2 Jan`, DeliverBy uses the **latest** date and handles Dec → Jan year rollover automatically.
- **Optional pincode override:** Check delivery dates on Myntra, Ajio, and Savana even while logged out or shopping for another city.
- **Built-in safety protections:** 2 concurrent request limit, 20-item batch cap per click, 10-second timeouts, single retry on transient errors, and automatic pause on CAPTCHA or HTTP 429 rate limits.
- **100% local & private:** See [PRIVACY.md](./PRIVACY.md).

## Install Locally (Chrome)
1. Open `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select this `deliverby-extension/` folder
4. Open a search page on any supported store, click **DeliverBy**, choose your date, and click **Filter Results**!

## Architecture
- `content/siteConfig.js` — Single source of truth for supported stores, limits, and debug flag (`DEBUG: false` for production)
- `content/dateParser.js` — Robust relative/absolute/range/rollover delivery date parser
- `content/adapters/<store>.js` — Modular store adapter (`amazon.js`, `flipkart.js`, `myntra.js`, `ajio.js`, `savana.js`)
- `content/content.js` & `content/content.css` — Orchestrator, throttled queue, badges, lossless reset
- `popup/` — Minimal dark/light UI with `chrome.storage.local` persistence
