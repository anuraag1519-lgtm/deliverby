# Privacy Policy — DeliverBy

**Effective Date:** December 24, 2026

DeliverBy ("the extension") is designed to run **100% locally inside your browser**. We respect your privacy and do not collect, transmit, sell, or share any personal information.

## 1. Data Stored Locally
The extension uses Chrome's `chrome.storage.local` solely to remember your preferences on your own device:
- Selected target delivery date (`deliverbyDeadline`)
- Display mode preference (`Dim / Fade` or `Hide`, stored as `deliverbyMode`)
- Optional delivery pincode you choose to enter (`deliverbyPincode`)

This data **never leaves your device**.

## 2. How Delivery Dates Are Checked
- On supported shopping websites (`amazon.in`, `flipkart.com`, `myntra.com`, `ajio.com`, `savana.com`), DeliverBy reads product delivery dates already visible on the page you open.
- When a listing does not show a delivery date on the search page, the extension fetches that product's delivery estimate directly from **the same shopping website** using your own browser session (capped at 20 items per click, max 2 concurrent requests, with automatic pause on rate limits or verification pages).
- Results are cached temporarily in memory for the current tab only and cleared when you close or reload the tab.

## 3. Data We Do NOT Collect
- No developer servers, analytics, telemetry, or crash trackers
- No browsing history or search queries stored or sent anywhere
- No account credentials, payment details, or personal identifiers read or stored
- No ads, affiliate links, or third-party tracking scripts

## 4. Permissions Used
- **`activeTab`**: Connects to the active tab when you click the extension icon.
- **`scripting`**: Injects DeliverBy cleanly if a supported store tab was already open before install/reload.
- **`storage`**: Saves your chosen deadline, display mode, and optional pincode locally.

## 5. Contact & Deletion
You can clear all locally stored preferences at any time by clearing the pincode field, resetting the extension data in Chrome, or uninstalling DeliverBy. For questions, contact the repository maintainer where you obtained this extension.
