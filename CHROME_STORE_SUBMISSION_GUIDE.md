# Chrome Web Store submission for NoSlop

The current runtime is **5.2.1**. Prepare artifacts from the current source before submitting a release.

## Prepare the package

Install pinned model/runtime assets with `node scripts/setup-media.js` if they are missing, then run the [checks in README](README.md#checking-the-changes). Generate the store images and ZIP:

```powershell
node scripts/cdp-benchmark.js --screenshot --store-assets
node scripts/build-extension-zip.js
```

Use the full package for this listing. The separate Lite ZIP omits the frame inspector and the initial community list. Its permissions and features differ from this listing.

The asset command runs the DOM and native-popup checks and captures the current UI. Its feed screenshot is a labeled fixture, not a real-world detection result. Packaging includes installed model/runtime assets and their license notices; development scripts and research data are excluded.

## Upload and review

1. Sign in to the [Chrome Web Store Developer Console](https://chrome.google.com/webstore/devconsole).
2. Create an item or select the existing listing, then upload the generated local file `dist/noslop-v5.2.1-chrome-web-store.zip`.
3. Use [CWS_STORE_LISTING.md](CWS_STORE_LISTING.md) as the source for the product description, purpose, permission explanations and data disclosures. Compare its permission list with `manifest.json` before submission.
4. Review [PRIVACY.md](PRIVACY.md), make the current policy publicly accessible, and enter that URL in the dashboard.
5. Review the listing, distribution choices and required declarations, then submit through the dashboard when the release is approved for publication.

## Store images

| File | Size | Content |
| --- | --- | --- |
| `icons/icon128.png` | 128 × 128 | Store icon |
| `store_assets/screenshot-1-1280x800.png` | 1280 × 800 | Rendered example feed using the actual content script |
| `store_assets/screenshot-2-1280x800.png` | 1280 × 800 | Actual native popup |
| `store_assets/promo-small-440x280.png` | 440 × 280 | Small promotional tile |
| `store_assets/promo-large-920x680.png` | 920 × 680 | Large promotional tile |

Check each image after regeneration. Detection scores are advisory, public metadata/preview requests disclose their URL and network IP to YouTube, and user preferences/reports persist in browser storage. Keep those facts consistent across the listing and privacy policy.
