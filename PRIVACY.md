# Privacy Policy for NoSlop — AI Video Blocker for YouTube

**Last updated:** December 12, 2026

## 1. Overview
NoSlop ("we", "our", or "the extension") is an open-source browser extension developed to score and hide low-effort generated content on YouTube using local statistical analysis.

NoSlop does not record automatic watch/search history or send browsing activity to a classification service. Your chosen settings, personal rules and reports persist in browser storage as described below. NoSlop does not sell this data.

---

## 2. What Data We Collect
NoSlop does not collect account identity or analytics. User-created settings, rules and reports are described in section 3. Specifically:
* **No Personally Identifiable Information (PII):** We do not collect names, email addresses, IP addresses, location data, or device identifiers.
* **No Browsing History or Search Tracking:** We do not track or record what videos you watch, what you search for, or what channels you subscribe to.
* **No Telemetry or Analytics:** We do not embed Google Analytics, Mixpanel, Sentry, or any third-party analytics trackers.

---

## 3. Local Processing and Stored Preferences
All detection mechanisms operate strictly on your local machine inside the browser:
* **DOM Inspection:** The content script inspects video titles, channel names, and YouTube's native metadata disclaimers (e.g., "Altered or synthetic content") directly within the active YouTube tab to calculate whether a card is AI-generated slop.
* **Local In-Memory Evaluation:** Metadata strings are evaluated in RAM using regular expressions and hash set lookups. Once a video card is evaluated, the result is cached only for the duration of the page session.
* **Public Metadata Lookup:** For undecided visible or nearby video cards, the background worker can request the video's public YouTube watch page to read its description and channel ID. Requests omit account cookies and reject redirects. The video ID and your network IP address are necessarily visible to YouTube. Classification remains local; no metadata is sent to an external AI service.
* **Temporary Cache:** Up to 256 metadata results are held in the background worker's memory, normally for 30 minutes or until the worker stops. Requests are limited to two at a time, 24 waiting requests, six seconds and 3 MB per response. Rate limits and network errors pause new requests. Failed lookups leave cards subject to the existing local signals.
* **Local Feedback:** Reports and bounded training examples are stored in browser local storage. Personal channel rules and settings use browser sync storage, which may sync through your browser account. These are user-created preferences and reports, not an automatic watch-history log.
* **No External Classification:** Detection is local. Clicking **Report Slop** opens a pre-filled GitHub issue with the selected details; nothing is submitted automatically.
* **Optional Frame Inspection:** Clicking **Check video** requests the video's public storyboard preview images from YouTube's `ytimg.com` hosts, with account cookies omitted and redirects rejected. Up to three images (1.5 MB each, at most 4096×4096 pixels) provide three timeline samples. Pixels and model inference remain local in a single disposable worker; audio and full video streams are not downloaded. No playback controls are changed. A 20-second timeout terminates the worker, and the hidden document closes after 15 idle seconds. Up to 32 advisory results stay in background-worker memory until it stops. Preview quality, a missing storyboard or a model error can leave authorship unknown.
* **Optional Model Assets:** Source users can run the setup script to download a pinned model from Hugging Face and a pinned inference runtime from npm with license notices and checksum checks. These files are bundled into a release package when present. The installed extension does not download executable code or model weights at runtime. Optional inspection increases temporary CPU/RAM use and does not run automatically.

---

## 4. Permissions Justification
Under Google Chrome Web Store Developer Policies, NoSlop requests only the minimum permissions necessary to function:

| Permission | Purpose |
| :--- | :--- |
| `storage` & `unlimitedStorage` | Used strictly to store your filter toggles, sensitivity threshold, user overrides, and optional local model training data. |
| `alarms` | Schedules automatic community-list refresh one minute after browser startup, then every six hours, without keeping a polling loop alive. |
| `offscreen` | Creates a temporary hidden document to host a disposable worker only when the user asks to inspect video frames. |
| Host: `*://*.youtube.com/*` | Runs content scripts and retrieves public video descriptions/channel IDs for local filtering. |
| Host: `*://*.ytimg.com/*` | Retrieves cookie-free storyboard images only for explicit local frame inspection. |

---

## 5. Network Requests & Third-Party Services
The extension uses these network requests:
* **GitHub Community List Sync:** The background service worker requests the public list on installation/update, one minute after browser startup, then every six hours, and when you click **Sync Now** in the popup. Scheduled refresh continues when filtering switches are off. It sends an HTTP GET request to:
  `https://raw.githubusercontent.com/pranav256/block-ai-slop/main/community-blocklist.json`
  This request retrieves the latest public list of crowdsourced AI channels. No user identifier, token, or search history is attached to this request.

* **YouTube Metadata:** Public watch-page requests described above use the same YouTube host permission already required for filtering. No account cookies or authorization headers are attached. Disable the master switch, or disable both scoring and community filtering, to stop automatic lookups. A personal channel-ID allow entry may require a lookup to resolve its identity before another block rule can apply.

* **Optional Reports:** Clicking **Report Slop** opens GitHub with the selected channel name, channel URL, video title, and video URL in the issue form. The latest 500 distinct reports remain in browser local storage until replaced by newer reports or extension data is cleared. Exporting JSON downloads a copy and does not clear the queue. No report is submitted automatically by NoSlop.
* **Optional Preview Images:** The explicit frame-inspection request discloses the requested video/preview URL and network IP to YouTube's image hosts. No pixels, scores, metadata or video IDs are uploaded to a classification service. The source setup script's model/runtime downloads also expose the requesting network IP to their public hosts; this setup is separate from extension browsing.

---

## 6. Open Source Transparency
NoSlop is entirely open-source under the MIT License. The complete source code, build scripts, and training data can be independently audited at:
[https://github.com/pranav256/block-ai-slop](https://github.com/pranav256/block-ai-slop)

---

## 7. Contact & Inquiries
If you have any questions, feedback, or concerns regarding this privacy policy, please open an issue on GitHub:
[https://github.com/pranav256/block-ai-slop/issues](https://github.com/pranav256/block-ai-slop/issues)
