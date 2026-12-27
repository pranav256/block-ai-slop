<div align="center">

# NoSlop - AI Video and Article Filter

Filter YouTube videos and hide likely AI-written posts on sites you choose. Both filters run in your browser.

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-blue.svg)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![Version](https://img.shields.io/badge/version-5.2.1-rose.svg)](#)
[![Training Corpus](https://img.shields.io/badge/statistical%20training-local-blueviolet.svg)](community-blocklist.json)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/pranav256/block-ai-slop/pulls)
[![Browser Support](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Brave%20%7C%20Edge%20%7C%20Arc-orange.svg)](#installation)

[Features](#key-features) • [Creator Safety](#creator-safety) • [How It Works](#how-the-engines-work) • [Installation](#installation) • [Chrome Web Store Submission](CHROME_STORE_SUBMISSION_GUIDE.md) • [Privacy Policy](PRIVACY.md) • [Contributing](#contributing)

</div>

---

## Key Features

### Filter articles and posts on a site

Open a blog or feed, click NoSlop in the toolbar, turn on **Filter articles and posts** and approve the site shown. This starts filtering on open tabs for that host and on later visits. The browser remembers the protocol and hostname, including the subdomain. Other sites stay off. Turn the switch off on that site to restore its posts and release access. The master switch pauses filtering everywhere.

Each hidden post has a reason and a **Show post** button. The filter looks for English authorship disclosures and uses a bundled text model for unlabeled English writing. It needs at least 80 words for a model decision. It checks up to 12,000 characters and scores the first 400 word and punctuation tokens. It skips quoted blocks, code and editors. It can miss sites with unfamiliar markup, short previews or writing inside frames. YouTube sensitivity and channel rules apply to videos only.

The model can hide human writing. On a held-out set of English texts from Medium, CC-News, Hacker News, Reddit and LinkedIn, the JavaScript filter gave these results. None of these examples matched an authorship disclosure.

| Test group | Generated texts hidden | Human texts hidden by mistake |
| --- | ---: | ---: |
| At least 80 words | 5,112 of 6,418 (79.7%) | 8 of 4,307 (0.19%) |
| Under 80 words | 0 of 2,856 | 0 of 2,368 |
| All lengths | 5,112 of 9,274 (55.1%) | 8 of 6,675 (0.12%) |

These are results on extracted text. Live pages can include bylines, captions or other text that changes a decision. The test compares original writing with newly generated texts on the same topics. It excludes AI edits and translations. A match cannot establish who wrote a post.

The bundled coefficients come from the human and mirror rows of [VoightKampffLabs/slop-detect-dataset-v6](https://huggingface.co/datasets/VoightKampffLabs/slop-detect-dataset-v6/tree/2cacb746dc7d2c7c7061142b06465ae291f057a9) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). We fitted a sparse logistic regression on 85,687 training samples and rounded the weights to hundredths. To reproduce the measurements, download the three Parquet files from that revision into one directory. Run `uv run scripts/train-articles.py <directory> validation` or `uv run scripts/train-articles.py <directory> test` from the project root. Omitting the split retrains the model and replaces `content/engines/articleModel.js`. Browsing requires no training setup.

### Creator Safety

> **Important Distinction:** Real human creators (such as Neil deGrasse Tyson on *StarTalk*, Steven Bartlett on *The Diary Of A CEO*, or Lex Fridman) frequently interview AI pioneers (like Geoffrey Hinton) and use AI-generated robots or backgrounds in their thumbnails.

NoSlop combines native YouTube synthetic disclosures, exact community channel/video matches, contextual generation disclosures, genre heuristics, and a local nearest-example text model. Verified channels receive protection from weak automatic signals, while explicit production disclosures and exact blocklist matches still apply. Personal allow entries take priority over matching block rules.

Thumbnails alone do not trigger blocking. The text model uses hashed character n-grams, words, and word pairs with both slop and human examples, and abstains when positive-versus-negative evidence is insufficient. Undecided cards can be checked against public YouTube descriptions and channel IDs using bounded, cookie-free requests; classification stays local. These are heuristic scores, not proof of AI authorship or a 99% removal guarantee. See [the algorithm dossier](AUDIT_DOSSIER.md) for validation and limits.

NoSlop prepares the channel index when the list changes. YouTube tabs reuse it, and the popup reads the entry count separately. For posts added together, the filter sends one counter update for the batch.

### Check actual video preview frames

On a visible card, choose **Check video** beside **Slop**. The optional local model examines three YouTube storyboard frames around 15%, 50% and 85% of the available preview timeline. It never starts, seeks, mutes or captures playback. Results remain **Inconclusive** or show a **High visual signal**; the button's tooltip includes separate frame scores. A low score does not establish that a video is human-made, and a high score never automatically blocks it. Use your personal filtering controls to decide.

Install the optional assets once when running from source:

```powershell
node scripts/setup-media.js
```

Reload the unpacked extension and refresh YouTube afterward. The installer downloads a pinned MIT-licensed 23 MB Community Forensics image model and the local ONNX Runtime; the packaged extension includes installed assets and performs no runtime model/code downloads. This image model is experimental on video previews: in a 64-clip pilot, a 0.99 threshold caught 6/24 generated clips and wrongly flagged 1/40 human clips. Smaller previews materially changed scores. This failed our automatic-blocking bar, so inspection stays on demand and advisory. There is no audio classifier or temporal-motion model.

Only one inspection runs at a time, with a 20-second worker budget. It fetches up to three bounded preview images, omits cookies, keeps up to 32 results in background-worker memory, terminates the inference worker after each check and closes its offscreen document after 15 idle seconds. Unavailable/challenged previews remain unknown. This optional work adds CPU/RAM while running; it is excluded from claims about the default text-only filtering path.

Live preview inspection now accepts bounded JPEG and WebP images, including WebP served at a `.jpg` URL. Native inspection of a real video passed. A separate temporal-model experiment on 64 new clips failed its recall gate, so it was not added to the extension; the [dossier](AUDIT_DOSSIER.md#follow-up-access-repair-and-a-separate-temporal-evaluation) contains the reproducible results and remaining access limits.

A later offline GPTTrace v8 CPU pilot recovered two earlier misses on both detailed and reduced-resolution inputs, but took about 4–6 minutes per original scan and timed out before human-control results. It failed the runtime budget and was kept outside the extension. Recall and false-positive safety remain unqualified; [the recorded pilot](AUDIT_DOSSIER.md#gpttrace-v8-cpu-pilot-stopped-after-the-resource-gate-failed) preserves that partial result.

---

## How the Engines Work

```mermaid
flowchart TD
    VideoCard[YouTube Video Card / Feed Item] --> Overrides{Personal override?}
    Overrides -- Allow --> Allow[Keep card]
    Overrides -- Block --> Block[Hide card]
    Overrides -- Neither --> Native{Native synthetic disclosure enabled?}
    Native -- Yes --> Block
    Native -- No --> Community{Enabled community match?}
    Community -- Yes --> Block
    Community -- No --> Score[Genre heuristics and trained text score]
    Score --> Decision{Score >= threshold?}
    Decision -- Yes --> Block[Hide card]
    Decision -- No --> Metadata[Bounded public metadata lookup]
    Metadata --> Recheck[Recheck description and channel ID once]
    Recheck --> Result{Sufficient evidence?}
    Result -- Yes --> Block
    Result -- No --> Allow
```

### Hybrid Scoring Engine *(Default ON)*
Production disclosures, generation tools/hashtags, and specific genre co-occurrences provide signals. Context checks distinguish tutorials, investigations, and negated disclosures. Independent channel/provenance evidence can reinforce a text signal; correlated text formulas share one vote. The nearest-example model contributes only when similar human examples do not explain the wording better.

### Community Blocklist and Model Seeds
The community engine directly matches indexed channel names, handles, IDs, and video IDs. Encoded handles are decoded and channel IDs retain their case. The text model uses 125 handwritten video-text seeds rather than channel handles; local reports teach it additional examples that survive rule changes. The list can be refreshed from GitHub; disabling community filtering leaves personal overrides active.

### Script Statistics
The script analyzer measures repetition, lexical diversity, and sentence rhythm. Repetition requires supporting text evidence before it can block a card; ordinary repeated song lyrics are not proof of generated content.

### Public Metadata Lookup
Undecided cards can lack the description or channel ID needed for a reliable match. NoSlop retrieves only public watch-page metadata from YouTube, without account cookies, and never downloads the video/audio stream. Two requests can run at once with a bounded queue and temporary cache. Errors and rate limits fall back to local filtering. See [privacy details](PRIVACY.md).

### Checking the changes

Reload the unpacked extension from this repository in your browser's extensions page, then refresh existing YouTube tabs. Existing sensitivity choices are preserved; **High** applies the strongest filtering.

For a fresh clone, run `node scripts/setup-media.js` before the native browser/media checks and packaging below. Model and inference-runtime assets are downloaded by setup and are not tracked in Git.

```powershell
Get-ChildItem scripts/test-*.js | ForEach-Object { node $_.FullName; if ($LASTEXITCODE) { throw $_.Name } }
node scripts/test-detector-quality.js --aggressive
node scripts/cdp-benchmark.js
node scripts/live-browser-test.js
node --expose-gc scripts/benchmark-performance.js
node scripts/live-browser-test.js --media
node scripts/cdp-benchmark.js --screenshot --store-assets
node scripts/build-extension-zip.js
```

The quality fixtures are handwritten regression cases, not a representative real-world accuracy benchmark. The Chromium fixture uses real DOM/observer behavior with mocked Chrome APIs and metadata responses. The live-browser test uses the native extension on real YouTube searches without mocks; it needs network access and exits with code 2 when YouTube is unavailable or presents a challenge. Set `NOSLOP_BROWSER` if Chromium is not at a standard installation path.

For paired measurements, provide a separate checkout of baseline commit `f8a41ebe37f295d27aabdb10dc3d5f729d08bcfa` to `node scripts/compare-performance.js <baseline-directory>` and `node scripts/benchmark-browser.js <baseline-directory>`. The scorer comparison includes typed-array backing stores; the browser fixture subtracts an extension-disabled control but excludes browser-native/GPU memory. Both report their coverage explicitly.

`node scripts/test-semantic-parity.js <frozen-baseline-directory>` compares exact model features, decisions and metadata precedence with a saved working tree. `node scripts/benchmark-media.js <fresh-report.json>` measures three real Check video button requests, cache repeats and cooldown cleanup in a disposable browser; Python with psutil is required. Add `--native` only to bypass the button for a separately scoped inspector measurement. The store-asset command above captures the actual popup and clearly labeled example feed, replacing the old copied control-panel generator.

Reproduce the exploratory media pilot with Python, NumPy, ONNX Runtime, PyArrow and FFmpeg installed: `python scripts/evaluate-media.py <outside-repo-directory> --per-group 8`. Dataset revision, source IDs, labels, licenses, hashes and results stay in that directory. This uses dataset-provided labels and FFmpeg preprocessing; it is not a final generalization benchmark. `node scripts/media-browser-fixture.js --fixture <same-directory>` runs browser inference on preview-sized real clips with explicitly intercepted preview transport.

`scripts/live-browser-test.js --media --video <YouTube-id> --report <outside-repo-report.json>` preserves live results and bounded diagnostics. Add `--playback` only for a separate playing-video access probe in its disposable profile; this test permits autoplay, never seeks or changes the rate, and reports irregular/missing samples as inconclusive. The extension itself still uses advisory storyboards.

---

## Installation

Download one ZIP from [GitHub Releases](https://github.com/pranav256/block-ai-slop/releases/latest). Both versions filter YouTube and include the local article model. Article filtering starts off and needs your approval for each site.

| Download | What it includes |
| --- | --- |
| **Lite** (about 59 KB) | Downloads the community list on its first successful sync and saves it locally. Until then, built-in rules and personal lists still work. There is no **Check video** button. |
| **Full** (about 21 MB, filename ends in `-chrome-web-store.zip`) | Includes the community list and the local preview model. **Check video** needs a connection to retrieve YouTube preview images. |

To build Lite from source, run `node scripts/build-extension-zip.js --lite`. The full build also produces Lite and needs the assets from `node scripts/setup-media.js`.

1. Extract the ZIP to a folder you can keep. If you're working from source, you can use the repository folder directly.
2. Open your browser and navigate to `chrome://extensions/` (or `brave://extensions/`).
3. Turn **ON** the **Developer mode** toggle in the top-right corner.
4. Click **Load unpacked** in the top-left corner.
5. Select the folder containing `manifest.json`.
6. Pin **NoSlop** to your browser toolbar. YouTube filtering starts by default. Turn on article filtering separately for each site you choose.

---

## 🤝 Crowdsource Reporting & Training Data

Use personal controls when you decide to hide a channel:

1. Use the controls beside a YouTube video title.
   * **Slop** blocks the channel locally, saves the channel/video details in the report queue, and opens a pre-filled [GitHub issue](https://github.com/pranav256/block-ai-slop/issues/new?template=report-slop.yml).
   * **Check video** in the full build inspects preview frames locally and leaves the decision to you.
2. Use **Export JSON** in the popup to download the local report queue as a JSON file. The extension does not upload the queue automatically.
3. Submitted reports can be reviewed for community entries and model-training data.
4. The community blocklist refreshes every six hours.

---

## 🎛️ Extension Settings & Popup

* **Sensitivity Selector**:
   * **Low (Conservative)**: Threshold = `0.65` (requires a higher statistical score)
   * **Balanced (Default)**: Threshold = `0.50`
   * **High (Aggressive)**: Threshold = `0.35` (lower evidence requirement)
* **Placeholder Mode**:
  * **Off (Default / AdBlock Style)**: Videos completely vanish from the page (`display: none !important;`) with zero leftover whitespace.
  * **On**: Shows the title and a **Show** button in place of each hidden card.
* **Sync Now Button**: Manually refreshes community data from GitHub.
* **Allowlist**: Trusted channels can be exempted by name or handle from the popup's channel controls.

---

## 📁 Repository Structure

```
block-ai-slop/
├── manifest.json                       # Manifest V3 extension configuration
├── community-blocklist.json            # Community channel and video matches
├── .github/
│   └── ISSUE_TEMPLATE/
│       └── report-slop.yml             # Structured crowdsource slop reporting form
├── background/
│   └── background.js                   # Service worker & GitHub community-data sync
├── content/
│   ├── articles.js                     # Optional per-site article and feed filtering
│   ├── content.js                      # Core DOM orchestrator & hover actions
│   ├── content.css                     # Zero-gap hiding rules & unslop UI
│   └── engines/
│       ├── articleEngine.js             # English disclosures and local post scoring
│       ├── articleModel.js              # Bundled word and punctuation weights
│       ├── scoringEngine.js            # Engine 1: Heuristic and trained text scoring
│       ├── semanticEngine.js           # Bounded nearest-example video-text classifier
│       ├── communityEngine.js          # Personal overrides and exact community indexes
│       └── audioScriptEngine.js        # Engine 4: Generic script pattern analysis
├── popup/
│   ├── popup.html                      # Unslop control panel
│   ├── popup.css                       # Graphite design & hairline borders
│   └── popup.js                        # Settings & rule management
├── scripts/
│   ├── update-community-blocklist.js   # Automated training-corpus aggregator
│   ├── cdp-benchmark.js                # DOM/native-popup checks and actual UI asset captures
│   └── build-extension-zip.js          # Automated CWS release packaging script
├── store_assets/                       # 1280x800 screenshots and 920x680/440x280 promo tiles
├── dist/                               # Generated Full and Lite archives
├── icons/                              # 16px, 48px and 128px PNG icons
├── PRIVACY.md                          # Chrome Web Store compliant privacy policy
├── CWS_STORE_LISTING.md                # Pre-formatted store copy & permission justifications
├── CHROME_STORE_SUBMISSION_GUIDE.md    # Step-by-step developer console submission walkthrough
└── README.md
```

---

## Contributing

Contributions are warmly welcomed!
* Contribute reviewed channel identities to [`community-blocklist.json`](community-blocklist.json), and video-text training examples to `content/engines/trainingData.js`. Keep evaluation cases separate from training.
* Open an issue using the [Report AI Slop Template](https://github.com/pranav256/block-ai-slop/issues/new?template=report-slop.yml).

---

## 📄 License

This project is open-source and licensed under the [MIT License](LICENSE).

## Author

Built by **Pranav PK** (`@pranav256`) — [Portfolio](https://pranav256.vercel.app) · [GitHub](https://github.com/pranav256)
