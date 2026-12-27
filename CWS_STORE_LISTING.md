# Chrome Web Store Listing Information & Submission Kit

Use this document to quickly fill in the fields when submitting **NoSlop** to the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole).

---

## 1. Store Listing Metadata

### Product Name (Max 45 chars)
```
NoSlop - AI Video and Article Filter
```

### Short Description / Summary (Max 132 chars)
```
Filter YouTube videos and, on sites you choose, hide likely AI-written articles and posts. Analysis runs in your browser.
```

### Primary Category
```
Productivity  (Alternative: Accessibility or Photos & Video)
```

### Language
```
English (United States)
```

---

## 2. Detailed Store Description (Copy & Paste)

```markdown
NoSlop filters videos in YouTube feeds, search results and recommendations. You can also turn on article filtering one site at a time.

Open the popup on a blog or feed and choose Filter articles and posts. After you approve the site, NoSlop looks for authorship disclosures and checks unlabeled English posts of at least 80 words with a local model. It can miss generated posts or hide human writing. Use Show post to read any match. The article filter keeps the text in your browser.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🎯 WHY NOSLOP IS DIFFERENT: CREATOR-SAFE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Most naive filters block anything with the word "AI" or any video with an AI-generated thumbnail. That breaks real human science educators (like Neil deGrasse Tyson on StarTalk, Steven Bartlett on The Diary Of A CEO, or Veritasium) who discuss AI topics or use Midjourney art in thumbnails.

NoSlop solves this with a multi-signal detection pipeline:
• Local hybrid decisions: native synthetic disclosures, exact community matches, generation text/hashtags, and genre heuristics.
• Trained text features: nearest-example character/word similarity with human controls and an evidence gate.
• Verified channels are protected from weak guesses; explicit production disclosures and exact blocklist matches still apply. Personal allow choices win over matching blocks.
• Undecided cards can use public YouTube descriptions and channel IDs, fetched without account cookies. Classification stays local.
• Thumbnails alone never trigger blocking. Check video preview scores remain advisory and require an explicit user request.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
⚡ LOCAL FILTERING AND PERSONAL CONTROLS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
1. Hybrid Scoring Engine:
   • Uses native synthetic disclosures, generation text/hashtags, and genre heuristics.
   • Adds trained character/word similarity when earlier signals do not already block. Independent evidence can reinforce a decision; correlated text signals share one vote.

2. Community Blocklist:
   • Directly matches indexed channels and video IDs. Video-text training seeds are separate from channel identities.
   • Community data can be refreshed from GitHub every 6 hours.

3. Script Statistics:
   • Measures repetition, lexical diversity and sentence rhythm, requiring supporting text evidence before blocking.

4. 1-Click Hover Actions:
   • Hover over any video card on YouTube to apply a personal override or report it with a pre-filled GitHub issue.

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
🔒 LOCAL CLASSIFICATION AND TRANSPARENT REQUESTS
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
• Zero tracking, zero telemetry, zero analytics.
• Local classification inside your browser; preferences and user reports persist in browser storage.
• Best-effort public metadata lookups send the requested video ID to YouTube, without account cookies. Requests are bounded, cached temporarily and paused on errors/rate limits.
• No automatic browsing-history collection or upload. User-selected reports stay local and can open a pre-filled GitHub issue.
• Fully open-source under the MIT license on GitHub: https://github.com/pranav256/block-ai-slop

```

---

## 3. Privacy & Justification Questionnaire (For Chrome Web Store Review)

When submitting, Google requires you to answer specific compliance questions in the **Privacy** tab:

### Single Purpose Description
```
NoSlop uses local analysis to hide likely generated content on YouTube and on sites where the reader opts into article filtering.
```

### Permission Justifications

#### `activeTab` and `scripting`

The popup reads the current hostname when opened. After approval, the extension injects its bundled article filter into open tabs for that site and registers it for future visits.

#### Optional host permissions for HTTP and HTTPS

The extension requests one protocol and hostname when a reader opts in. It needs access to article text on that site to classify and collapse posts locally. Turning the filter off unregisters the script and requests removal of the site's permission.

#### `storage` & `unlimitedStorage`
```
Required to store user filter preferences, sensitivity, personal overrides, and optional local model training data without hitting browser quota restrictions.
```

#### `alarms`
```
Schedules automatic community-list refresh one minute after browser startup, then every six hours, without a persistent polling loop. Refresh also runs on installation/update and continues when filtering switches are off.
```

#### `offscreen`
```
Hosts a disposable local inference worker only when the user clicks Check video. Three public preview frames are checked locally; the worker has a 20-second budget, and the document closes after 15 idle seconds. Scores remain advisory and never automatically block a video.
```

#### Host Permissions: `*://*.youtube.com/*`
```
Required to inspect and hide YouTube cards, and retrieve public descriptions/channel IDs without account cookies for local classification.
```

#### Host Permissions: `*://*.ytimg.com/*`
```
Required for explicit Check video inspections. Storyboard previews are retrieved from ytimg.com without account cookies; preview pixels and inference stay local, and full video/audio streams are not downloaded.
```

### Remote Code Justification
* **Does this extension use remote code?**
  👉 **Select "No"**. All JavaScript, WebAssembly and installed optional model weights are bundled locally inside the extension package. Optional community data is retrieved as static JSON; preview requests retrieve images, not executable code.

### Data Usage Declarations
In the "Data usage" section:
* Match the declarations to `PRIVACY.md`: public video IDs are requested from YouTube without account cookies; preferences may use browser sync; user reports and training feedback persist locally. No telemetry or external AI classification is used. Do not describe the extension as making no video-specific requests.

---

## 4. Privacy Policy URL
```
https://github.com/pranav256/block-ai-slop/blob/main/PRIVACY.md
```
*(Also available as a GitHub Pages or raw file if needed).*

---

## 5. Support / Contact URL
```
https://github.com/pranav256/block-ai-slop/issues
```
