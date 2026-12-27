# NoSlop Algorithm and Validation Notes

Updated December 27, 2026 for version 5.2.1.

## Version 5.2.1 measurements

The baseline was the local 5.2.0 tree with the same article weights, before this cleanup. The full ZIP went from 20,953,721 to 20,940,474 bytes. Lite is 59,281 bytes because it omits the preview model and runtime and gets the community list at first sync. The two downloads have different capabilities.

In Brave on Windows, both versions made the same decisions on all 15,949 held-out texts. Median time to classify 1,000 fixed texts fell from 73.5 to 50.0 ms across 11 runs per build. A separate 500-post DOM fixture with mocked messaging hid the same 167 posts and sent one count update instead of 168. Across five measured runs per build, the median wait for all notices fell from 142.4 to 47.7 ms. That includes the change in batching delay from 100 to 16 ms. Median renderer script time fell from 31.8 to 18.6 ms.

In a separate extension page, reading the list from browser storage, initializing the channel index and checking a known handle took a median of 102.4 ms before and 6.7 ms after across 11 passes. The new measurement excludes the one-time index build when community data changes. The popup's storage read fell from 16.3 to 0.27 ms. These numbers measure individual operations on one machine.

The worker now scans incoming YouTube player JSON once. In a Node fixture with a synthetic 900,202-byte response, the median parsing time over five runs fell from 44.16 to 2.13 ms for 16 KiB chunks and from 699.55 to 2.43 ms for 1 KiB chunks. Network and page rendering time are outside this test.

## Version 5.2 measurements and media inspection

Baseline: Git commit `e64ba515660d48be86c587352ba1fe44844d32db`. The text model retains the original features, weights, dot products, abstention and feedback semantics, using an inverted index and shared exact weights. A 400-input parity check compares exact vector weights, rounded evidence and 1,200 filtering decisions across three thresholds against that commit. The community index stores UTF-8 bytes with exact collision resolution. Changed-card scheduling replaces full-feed scans on unrelated mutations.

Three sequential, alternating Node processes per version on an Intel Core 3 100U / Node v24.20.0 produced these medians for the same 5,000 unique titles, 46,884 community entries and 125 training examples:

| Metric | Baseline | Candidate | Change |
| --- | ---: | ---: | ---: |
| Mean scoring wall time per card | 1.8411 ms | 0.1326 ms | 13.89× faster |
| CPU time for the batch | 5,656 ms | 641 ms | 88.7% lower |
| Steady heap plus typed-array buffers | 7.83 MB | 4.55 MB | 41.9% lower |
| Steady JS heap alone | 7.65 MB | 3.33 MB | 56.5% lower |
| Process RSS delta | 43.46 MB | 45.75 MB | 5.3% higher |

Host load varied considerably: baseline wall times ranged from 1.63–2.79 ms/card and candidate from 0.115–0.228 ms/card. CPU accounting supports a large scorer improvement; this is not proof of a 100× gain or a browser-wide reduction. The earlier 0.4258 ms/card baseline remains a different individual run. Combined heap/buffer and RSS results prevent presenting the heap-only reduction as “50% less RAM.” Reproduce with `scripts/compare-performance.js` and a frozen baseline directory. Optional media inference is a separate workload and adds temporary memory/CPU.

The three-run browser fixture used the complete community list and an extension-disabled control. Both versions processed 178 cards, blocked 36 and made 150 metadata fixture requests in every run. After subtracting the control, renderer JS heap fell approximately 34%, main-thread task time for unrelated player DOM updates fell 81%, and scrolling task time fell 12%. Idle task times overlapped the control/noise floor and do not support a percentage claim. This measures local fixture main-thread/JS-heap behavior with mocked APIs, not native browser/worker/GPU RAM, real network latency or long-session stability. The 50% browser-wide resource target remains unmet.

The current metadata regression suite has 41 filtering-positive and 45 human-control cases, including live-reproduced AI Short Film / AI Romance Short Film disclosures and review/tutorial/negation counterexamples. These are still handwritten regression cases; genre-policy matches are not AI authorship labels.

### Actual media pilot

`scripts/evaluate-media.py` pins Community Forensics INT8 revision `ac6ee457bea904a373065754107451793b56db00` (23,028,026 bytes, MIT) and GPTTrace video dataset revision `31fbe64c2ba7a24f8b5631f1312248155f61fd66`. The model's SHA-256 is `968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd`. Source-hash selection yields 24 generated clips across Kling, Sora and Pika and 40 human controls across ordinary footage, Blender animation, games, screen recordings and archival film. Three frames are sampled at 15%, 50% and 85%. Labels and licenses come from the dataset publisher; original-source identity and overlap with the model's image-training data were not independently verified. No source audio is present.

| Preregistered threshold | Generated flagged | Human flagged | Recall, Wilson 95% interval | False positives, Wilson 95% interval |
| --- | ---: | ---: | --- | --- |
| 0.90 | 13/24 | 3/40 | 54.2%, 35.1–72.1% | 7.5%, 2.6–19.9% |
| 0.99 | 6/24 | 1/40 | 25.0%, 12.0–44.9% | 2.5%, 0.4–12.9% |
| 0.995 | 6/24 | 1/40 | 25.0%, 12.0–44.9% | 2.5%, 0.4–12.9% |

Native Python CPU inference had a median of 1.32 seconds for three frames. The browser fixture performs real WASM inference with browser canvas crops on three preview-sized clips; transport interception requires explicit `--fixture`. Preview resizing/browser preprocessing materially changed generated-video scores (one Kling median fell from 0.959 to approximately 0.07–0.08), and browser inference observed roughly 3.6–9.7 seconds per three frames under varying load. These are different input/preprocessing/runtime conditions, not a runtime parity claim. This pilot fails the automatic recall/false-positive gates. It establishes neither a 100× accuracy improvement nor universal identification.

The shipped **Check video** action therefore reports advisory frame scores and leaves authorship unknown. Low scores do not imply human authorship; high scores do not automatically hide a card. Actual sampled video previews, platform disclosures, filtering policies and user choices remain separate evidence. It does not analyze temporal motion, audio, lipsync, or the full video. Training-free and larger video detectors were researched; GPTTrace was later downloaded only for the offline CPU experiment below and remains outside the extension.

### Access, bounds and verification

The source installer pins/validates model and runtime assets, keeps their licenses/notices, and bundles them locally. Only explicit inspection creates the offscreen document and worker. The inspector accepts HTTPS YouTube image hosts and matching video IDs, omits cookies, rejects redirects, validates JPEG/still WebP dimensions before decode, caps each of three images at 1.5 MB and 4096×4096 pixels, limits inference to one job and one WASM thread, terminates jobs after 20 seconds and closes the document after 15 idle seconds. Up to 32 advisory results persist in background-worker memory. No pixels are uploaded and no video/audio stream is retrieved.

Native offscreen worker boot/input rejection and actual browser model inference passed. DOM regressions cover busy/unavailable/high/low advisory states, keyboard access and preserved visibility; existing creator safety, override, hydration and recycled-node checks remain. Initial live tests returned null metadata; the follow-up below reached and repaired an actual preview-format failure. No Chrome Web Store upload or deployment has occurred.

### Follow-up: access repair and a separate temporal evaluation

The native worker can retrieve public metadata, but requests remain subject to network errors, six-second deadlines and backoff. A fresh playable NASA video (`6VqG3Jazrfs`) exposed a 160×90 storyboard at two-second intervals. Its `.jpg` URL actually returned `image/webp` and RIFF/VP8 bytes. The JPEG-only predecode check rejected it. The inspector now validates still WebP VP8, VP8L and VP8X dimensions as well as JPEG, retaining byte/pixel limits and rejecting animation. A regression failed before this fix and passed afterward.

The same live native extension then downloaded 88,204 bytes of real previews, sampled seconds 32/112/192 and completed local inference in approximately 3.6–5.0 seconds across two runs. Authorship stayed unknown. This proves the tested preview path works; videos without suitable storyboards still correctly report unavailable, and intermittent metadata failures remain possible.

Detailed playback pixels were readable in a fresh browser profile from a playing 854×480 video. The diagnostic captured 16 distinct increasing frame times without changing play/pause, rate or seeking. It used a **test-only autoplay-policy override** and the page's main context; it does not prove extension-isolated capture or paused/feed capture. Timing gaps reached 1.168 seconds in the first playing run and 0.634 seconds in the final run, so the strict consecutive 8-fps input gate remains **inconclusive**. The final native preview analysis passed in 3.95 seconds; the overall cadence-enabled harness correctly retained an inconclusive outcome. No playback capture was added to the product.

The follow-up froze 64 new publisher-labeled clips (24 Kling/Sora/Pika, 40 ordinary footage/animation/CGI/game/screen/archival controls), excluding previous pilot byte hashes and normalized original-source IDs. The earlier 40 human clips were used only to set a SPLIT threshold; none of the 24 new generated or 40 new human scores selected it. Source IDs, per-row licenses, hashes, both manifests, protocol and raw scores are saved in [research/media-evaluation.json](research/media-evaluation.json). Eight three-frame contact sheets were visually inspected: controls include human footage, actual game HUDs, animation work and app interfaces. This broad domain coverage is provisional; scene matching, unseen creators/films/styles, original-source authorship and model-pretraining disjointness are not independently established. No user-specific missed links were supplied.

`scripts/evaluate-temporal.py` runs checksum-pinned [SPLIT](https://github.com/mldljyh/SPLIT/tree/062820b4db407e69e94ef23ae5feb59a5a621fd0) reference methods with a 22,058,321-byte MobileNet-v3 backbone. Detector code is MIT and weights are Apache-2.0. It preserves the released BGR/JPEG preprocessing, 10% long-side crop, 224×224 resize and 16 ordered frames at 8 fps (8 for short clips). A recorded source-hash window replaces the release's nondeterministic multiprocess selection. The frozen threshold, `7.432880401611329`, is the next float above the highest of 40 calibration-human scores. A high-motion human game and CGI clip set this conservative limit. TTR/LSMI scores are not probabilities.

| Model and frozen threshold | New generated flagged | New human flagged | Prior image-model misses recovered | Median local inference |
| --- | ---: | ---: | ---: | ---: |
| Community Forensics image baseline, 0.99; three full-detail frames | 9/24 | 1/40 | Not a new model | 1,120 ms |
| SPLIT-MobileNet, calibrated 7.43288; original consecutive frames | 0/24 | 0/40 | 0/18 | 418 ms |
| SPLIT-MobileNet, same threshold; 160×90 resolution stress | 0/24 | 0/40 | Not rerun | Recorded per clip |

All clips decoded/scored. The resolution-stress variant reduces the same decoded consecutive frames; it is **not** an 8-fps live-storyboard simulation. The existing image model also failed the recall/false-positive gate on these new clips. Its three full-detail frames and the temporal candidate's contiguous input are different methods/input windows; the table is a practical comparison, not controlled architecture attribution. With compatible NumPy 2.2.6/OpenCV 4.12, SPLIT's Python process peaked at approximately 525 MB working set and loaded at 337 MB RSS, including runtime; median clip wall time including decode was 701 ms. A preliminary run with unsupported NumPy 2.5.4 measured 239 ms inference/487 ms wall time and 528 MB peak; the compatible rerun reproduced all 192 video-variant scores and the frozen threshold exactly. Varying host load and concurrent packaging prevent an isolated speed comparison. Child FFmpeg, browser and GPU memory are excluded. This is not a browser latency or memory measurement.

Exploratory post-test threshold checks show the quality tradeoff: SPLIT threshold 1 flags 6/24 generated clips and 13/40 humans; threshold 3 flags 3/24 and 3/40. These were not preregistered operating points and are not replacements for the failed frozen gate. Zero errors in 40 controls cannot establish a 1% false-positive ceiling (one-sided 95% upper bound is approximately 7.2%). No automatic media blocker or production temporal model was enabled.

Reproduce selection with `python scripts/evaluate-media.py <new-directory> --holdout-from <pilot-directory>/manifest.json --prepare-only`, then the existing image baseline with `--evaluate-only --model <pilot-directory>/model_int8.onnx`. For the temporal reference, install CPU PyTorch/torchvision, timm 1.0.20, safetensors, OpenCV, NumPy and psutil in an isolated evaluation environment; run `python scripts/evaluate-temporal.py --calibration <pilot-directory>/manifest.json --evaluation <new-directory>/manifest.json --assets <outside-repo-assets> --report <new-report.json>`. Reports refuse overwrite; model/media assets stay outside the extension. The pinned source, preprocessing, licensing and alternative-model constraints are in [research/video-detectors.md](research/video-detectors.md). A ready browser export was not attempted after this failed reference gate.

### Check video resource retest: December 12

Three analyses of the real NASA video `6VqG3Jazrfs` completed in a fresh Brave profile (Chromium 159.0.8154.59, Intel Core 3 100U, eight logical CPUs). This tests the shipped Community Forensics model. It invokes `inspectVideoFrames` in the actual extension service worker, using public 160×90 storyboards, local WASM inference and the normal cache/cleanup path. Three preceding attempts through the actual button failed before inference: the controls disappeared while the live YouTube page settled. That UI failure remains unresolved; these native-inspector results do not establish a passing button interaction or card-visibility check.

| Scan | Total request | Inference | Extra peak RSS | Extra peak private memory | Mean machine CPU | Cached request |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 8.681 s | 4.830 s | 242.3 MiB | 257.6 MiB | 13.3% | 2 ms |
| 2 | 5.186 s | 4.632 s | 148.0 MiB | 168.2 MiB | 14.2% | 2 ms |
| 3 | 4.274 s | 3.777 s | 137.3 MiB | 151.4 MiB | 13.4% | 3 ms |

These are whole task-browser measurements, including YouTube and other browser processes. Mean scan CPU was approximately 1.06–1.14 fully occupied logical cores, or 13–14% of the eight-thread machine; sampled CPU totals were 9.22, 5.83 and 4.59 seconds. The 444 process-tree samples span 95.9 seconds, with a median interval of 213 ms and maximum gap of 457 ms. CPU phase boundaries are approximate, and CPU used after a process's final sample can be missed. RSS sums can count shared pages more than once; private memory is Windows commit, not physical residency. Extra peaks use the median of the preceding idle phase's last two seconds, rather than an extension-disabled control.

Whole-browser peak RSS was 1,259.4, 1,096.4 and 1,061.3 MiB. After each 18-second cooldown, median RSS over the last two seconds was 948.4, 924.0 and 930.5 MiB; private memory was 583.3, 555.5 and 556.3 MiB. Each inference worker had terminated at completion, the offscreen document was absent at every cooldown checkpoint, and the final idle checkpoint had no active media job. The final four-second browser idle median was 928.1 MiB RSS / 556.1 MiB private memory, below the initial idle median of 1,039.7 / 703.1 MiB. Initial and final browser CPU averaged 1.3% and 4.0% of machine capacity. These short windows and changing host load do not isolate extension idle overhead or establish long-session leak freedom.

Every scan returned the same three frame scores, kept authorship unknown and read 88,204 bytes of preview payload. Cached requests returned identical evidence in 2–3 ms through the native request path. Only the selected in-memory media result was cleared between scans; metadata and HTTP caches were retained. The first scan is therefore not a guaranteed cold download, payload bytes are not wire-traffic measurements, and cached results retain the original scan's inference/download metadata. Playback, seeking and autoplay were not overridden. GPU VRAM, power, temperature, frame rate and detection accuracy were not measured.

The [resource report](research/check-video-resources.json) preserves all three failed UI reports, successful native results, phase summaries, runtime hashes and cleanup checks; [raw process samples](research/check-video-resources.samples.jsonl) allow recalculation. Reproduce with `node scripts/benchmark-media.js <fresh-report.json> --native` using Python with psutil available; omit `--native` to require the actual button path. The sampler self-check, evidence assertions, media regressions and background-validation regressions passed. No task-owned browser/sampler process or temporary profile remained. The source model/runtime and existing 5.2 ZIP were unchanged by this retest. No production fix, publishing or deployment occurred, and heavier detector experiments remain paused.

### Repository cleanup and real button verification: December 12

The cleanup froze the complete working tree before editing, including earlier uncommitted work. The retained snapshot is `noslop-cleanup-baseline-20261212-141102` in the approved OpenCode temporary directory. First-party `.js`, `.py`, `.css` and `.html` are counted identically before and after, excluding vendor code, research, generated/store assets, tool state and Git; new helpers and tests are included. No minification or moved-code reduction is credited.

| Measure | Frozen working tree | Cleaned source | Result |
| --- | ---: | ---: | --- |
| First-party code lines | 7,991 | 6,830 | 14.53% lower; 50% stretch target unmet |
| First-party UTF-8 code bytes | 354,099 | 328,089 | 7.35% lower |
| Runtime code lines | 3,834 | 3,501 | 8.69% lower |
| Tooling code lines | 4,157 | 3,329 | 19.92% lower |
| Full scans for 20 page-data events | 40 | 1 | 97.5% less repeated work |
| Median raw renderer task time for that burst | 158.591 ms | 6.671 ms | 23.77× faster in the defined fixture |

The three alternating browser rounds retained exactly 178 processed cards, 36 blocks and 150 metadata requests per version. An extension-disabled control measured 2.443 ms for the burst; after subtraction the comparison is 156.148 vs 4.228 ms. Final renderer heap above that control fell only 0.82%. Scrolling and idle results varied between runs; they do not establish a general performance multiplier. Scoring/semantic mathematics were unchanged, and the separate Node comparison's per-card median was about 2% slower under varying host load. The large speedup is removal of duplicate scheduled scans, not faster model inference.

Removed the optional thumbnail scanner because it could return at most 0.40 while its caller required at least 0.70, so it could never affect a decision. Its setting/import/CSS, unused thumbnail metadata, broad `tabs` permission and unused `ggpht.com` host were removed together. Existing personal settings/lists were retained. Shared popup handlers and test bootstraps replace duplication, the actual popup/fixture now generate store images instead of a copied control panel, packaging uses native recursive copy with failure cleanup, and old release ZIPs plus an unreferenced hardcoded diagnostic were removed. All earlier research evidence, the actual model, runtime assets and licenses remain.

The missing-button issue now has failing-before/passing-after Chromium regressions: replacing a settled card menu restores a unique working action, and replacing it during an inspection retains the busy state and delivers the result to the current button. Card-owned job state also rejects stale or recycled-video replies. The original live retry reached its initial 25-second hydration deadline; its preserved failure snapshot already contained usable controls. Extending only the harness's readiness budget to 60 seconds allowed an actual-button run to complete. It did not bypass the UI or intercept requests.

That real NASA button run completed three analyses in 10.848 / 4.128 / 5.000 seconds, with inference taking 4.277 / 3.540 / 4.482 seconds and cached clicks 23 / 19 / 8 ms. Cards stayed visible and clean, and authorship stayed unknown. Whole-browser extra peak RSS was 218.60 / 148.83 / 142.66 MiB; extra private memory was 171.61 / 171.08 / 160.86 MiB. Mean machine CPU during the sampled scan windows was 11.94% / 14.15% / 14.55% across eight logical CPUs. All workers terminated; every 18-second cooldown had no offscreen document. Final idle median was 921.14 MiB RSS / 544.84 MiB private, versus 1,002.10 / 664.40 MiB initially. These 458 samples over 100.31 seconds have a median interval of 218 ms. Shared RSS, Windows commit, variable host load and the single-video/cached-metadata setup have the same limits described above; this is not a controlled before/after inference-memory comparison or long-session leak guarantee.

All 13 Node regression scripts, historical/frozen-source model and metadata parity, native DOM/popup/worker checks, keyboard list persistence and icon byte parity passed. Enabled, paused and populated-list popup screenshots were inspected at actual 390/1440 CSS pixels with no horizontal overflow. Missing-runtime packaging fails explicitly and removes staging. Graceful browser shutdown and bounded Windows cleanup retries were tested; no current-task browser/sampler process or temporary profile remained. Source revision `cleanup-a19cd6197567` identifies the tested runtime. The rebuilt 5.2 ZIP contains 31 byte-matched runtime files, is 20,937,218 bytes and has SHA-256 `39402f440c355a7c580c2660fded360057e97bc57ead2cd34a07902b03ee58d5`.

The final shipping review also reproduced a fresh-Windows installer failure when OpenCode's temporary parent folder did not exist. The installer now creates that parent before its staging directory. An isolated before/after check verified the original ENOENT, successful parent creation and cleanup after a simulated download failure without sending network requests. The table includes that extra line and 47 bytes; the tested extension runtime, browser workloads and package are unchanged.

Full source accounting, raw browser/scorer/live reports, the failed readiness attempt, external raw-sample hashes and package checks are in [research/cleanup-results.json](research/cleanup-results.json). Eidova accepted the referenced caller evidence with no remaining findings; this is not independent visual approval. The 50% source target remains unmet and heavier detector work stays paused. These measurements were recorded before committing or pushing; no store publication or deployment was performed.

### GPTTrace v8: CPU pilot stopped after the resource gate failed

The next experiment pinned GPTTrace v8 revision `871aa986c6df888d35b6e7747d3d6b5eeac65226` and locally verified its 633,574,709-byte frame graph (SHA-256 `ef347d40d026370900653ab707e1dd66087af5686593eecb0b19a6b1c5d90819`). Weights are CC BY-SA 4.0; source is separately MIT. It uses all 16 official frames at 448×448, normalized RGB/127.5−1, and a median logit strictly greater than the published `served` threshold of 2.0797. The frame graph ignores frame order despite video fine-tuning. Its official numerical probe passed with absolute drift 0.0000002384.

Before inference, a 107-clip manifest and protocol were frozen: 18 earlier image-model misses, the 64 new evaluation clips, and 25 additional publisher-human controls. The additional controls satisfy the publisher's MD5(original row ID) modulo 10 holdout rule and exclude all earlier normalized source IDs/bytes. Only 3/40 existing evaluation humans meet that rule; the other 37 are known training-source rows. Even the new row holdouts cannot prove independence from prior model training, films, creators or styles. All 107 hashes and source-disjointness checks passed, and six contact sheets covering the new controls and pilot were inspected.

The four-clip pilot selected two earlier misses plus two human holdouts. It hit the external 1,200-second execution limit (exit 143/SIGTERM) after saving both generated clips, before any complete human result. The raw report remains `complete: false`; the 107-clip expansion did not start. Results are preserved in [research/gpttrace-evaluation.json](research/gpttrace-evaluation.json), including the frozen manifest/protocol, exact frame logits, timings, overlap labels and terminal status.

| Completed earlier miss | Original median logit | 160×90 stress median logit | Original scan wall time | Stress scan wall time |
| --- | ---: | ---: | ---: | ---: |
| Kling `1058.mp4`, generated lakeside scene | 6.8280 | 4.0602 | 244.0 s | 229.9 s |
| Pika `1429.mp4`, generated shark scene | 3.4737 | 5.4199 | 362.6 s | 293.4 s |

Both clips were flagged in both paths. The 160×90 input is an offline lossless video reduction retaining official temporal sampling, **not an actual YouTube storyboard or browser-input test**. Two detections cannot establish the target of recovering at least 17/18 earlier misses and catching at least 23/24 new generated clips. No human false-positive rate can be calculated because no human clip completed.

On the Intel Core 3 100U with single-thread ONNX Runtime 1.32.0/NumPy 2.5.5, the two completed original scans had a median of **303.3 seconds**, 10.11× the frozen 30-second budget, including decode; median inference CPU time was 266.0 seconds. Even assigning zero runtime to both unfinished human scans would leave the four-clip median at least 122.0 seconds, so completion cannot rescue this pilot's time gate. The observed process peak at last saved progress was **1.80 GiB**, loaded RSS 1.23 GiB; there is no final peak snapshot at termination, and FFmpeg child/browser/GPU memory is excluded. Available RAM was low and host load varied, so these are measured limits of this CPU run, not all-device limits. After timeout, no task-owned evaluator process remained.

**Decision:** reject this CPU path for integration and stop the larger run. Quality and actual extension-input gates remain unqualified. A GPU or a reduced model would be a separate experiment requiring the same frozen cases and numerical checks. No production model, automatic-blocking rule, package or runtime dependency changed.

The evaluator now saves after every completed frame and stops before another clip if completed scans exceed the frozen resource budget; these safeguards were added after the timeout and checked without rerunning inference. To reproduce with preserved local assets: `python scripts/evaluate-gpttrace.py --manifest <evaluation-directory>/manifest.json --protocol <evaluation-directory>/protocol.json --assets <outside-repo-gpttrace-assets> --report <fresh-report.json> --pilot`. `--self-check` needs no model; `--reuse <prior-report.json>` retains compatible completed rows without rescoring them. Reports refuse overwrite. The frozen local corpus is a failure-analysis artifact, not a redistributed media collection or a complete quality benchmark.

The following notes describe the inherited 5.1 behavior and its November measurements where not superseded above.

## What changed

The previous classifier trained on the first 500 community channel strings and compared videos against one broad centroid. It had no representative video-text controls, lost local learning on some rule changes, and could not combine supporting signals. The feed pipeline also missed descriptions/channel IDs and could hide an entire Shorts shelf or reuse a stale decision.

Version 5.1 fixes these paths. It remains a local heuristic filter, not an AI-authorship verifier. A 99% real-world removal rate has not been established.

## Decision order

1. Matching personal allow rules win. If an allow entry uses a channel ID absent from the card, public metadata is requested before applying other blocks when possible.
2. Matching personal channel blocks work independently of community filtering.
3. Native synthetic badges, explicit production disclosures and exact community matches can block verified channels. Verification protects against weaker guesses, not explicit evidence.
4. Context checks distinguish production disclosures from tutorials, investigations, quoted topics, negations and ambiguous tool names such as Runway or Sora.
5. Specific content-mill formulas cover drama, automated Reddit narration, sensational discovery claims, manipulation bait, synthetic animal stories, brainrot characters and automated income spam. These are filtering policies; a genre formula is not proof of AI authorship.
6. Rules and learned text similarity share a single text vote (their maximum). Separate provenance/hashtag and channel-identity votes combine as `1 - product(1 - vote)`. These are filtering strengths, not calibrated probabilities or a statistical independence claim.
7. Strong repetition can block only with supporting text evidence. Sentence boundaries are measured before punctuation is removed. The optional thumbnail engine remains disabled by default.
8. For undecided cards, a bounded public watch-page lookup supplies the full description and exact channel ID, then the same pipeline runs once more. Requests omit cookies, reject redirects and never retrieve the video/audio stream. Missing data leaves the local decision in place.

Sensitivity thresholds remain 0.35 (High), 0.50 (Balanced) and 0.65 (Low). AI Shorts caps the threshold at 0.40 without blanket blocking Shorts. Existing preferences are preserved.

## Text model

- `trainingData.js` contains 60 positive and 65 human-control examples written for this project. These are synthetic training seeds, not collected or independently labeled videos.
- Text uses signed, hashed character 3–5-grams, words and word pairs in 8,192 dimensions, with square-root frequency weighting and unit normalization.
- A prediction compares the three nearest examples on each side, emphasizing the closest example. This keeps different slop genres separate instead of blending them into a single centroid.
- The model abstains without eight positive examples, a human-control example, positive similarity of 0.38 and a positive-versus-human margin of 0.10. These thresholds are heuristic, not calibrated from a representative population.
- Local feedback is deduplicated by normalized text; the newest label wins. Up to 2,000 examples persist locally and are replayed after rule/corpus changes and across tabs. Prediction retains at most 256 prototypes per label, preserving the built-in controls, plus 256 cached predictions.
- Channel IDs and handles are exact identity evidence, not video-training examples. Encoded handles are decoded, handle punctuation stays distinct and channel-ID case is preserved. Display-name matches remain ambiguous.

## Feed and network handling

- Cards are evaluated near the viewport. Nested Shorts hosts resolve to one grid item, so they are counted and processed once. Both legacy and current grid shelves remain intact when an individual Short is hidden.
- Current lockup classes, legacy cards and mobile Shorts share metadata extraction. Accessibility title text is not mistaken for a native synthetic badge.
- Metadata signatures exclude extension-injected UI. Statistics/report-queue writes do not reset the detector.
- Hidden cards retain their decision until the next one is ready. Recycled nodes, late text-only hydration and offscreen cards are rechecked; Show applies only to the revealed video.
- Inline styles are saved and restored rather than clearing YouTube's layout properties. Asynchronous results are discarded after a settings change or node recycling.
- Public metadata is limited to two concurrent requests, 24 queued requests, six seconds and 3 MB per response. An in-memory cache retains at most 256 results, normally for 30 minutes. Failures cache briefly; rate limits or network errors pause new requests. The cache disappears when the worker stops.
- Only the requested video's player JSON is read, with balanced JSON parsing and a matching video-ID check. Page scripts and recommendation metadata are never executed or treated as the video's disclosure.

## Checks run

`node scripts/test-detector-quality.js` exercises 38 slop and 42 human-content controls on unseen channel names. Both Balanced and High pass all 80 handwritten regression cases. The initial 78-case suite exposed 26 missed slop cases and nine human false positives in the old code; two extra ambiguous-tool controls were subsequently added. This measures regression coverage, not generalization to a real YouTube feed.

All `scripts/test-*.js` programs cover scoring, abstention, feedback replay/correction/bounds, identity matching, public-metadata parsing, request deduplication, concurrency, failure handling, byte limits, backoff, script sentence boundaries, toggles and personal overrides.

`node scripts/cdp-benchmark.js` runs the actual scripts and CSS in headless Chromium against a DOM fixture with mocked Chrome APIs and metadata responses. It checks modern/legacy cards, native labels, Shorts/shelf isolation, late hydration, recycled and revealed cards, settings changes, restored layout styles, public description/ID decisions, personal ID allows and scrolling. It separately verifies the real unpacked extension service worker and popup with native Chrome storage. No mocked result is presented as live-feed detection accuracy.

A local Node run of 5,000 unique-title scores measured about 0.416 ms per card and 6.82 MB additional heap after GC with the bundled 46,884-entry index and 125 training seeds. This is a scorer microbenchmark, not browser idle CPU, network latency or a long-session memory guarantee. Use `node --expose-gc scripts/benchmark-performance.js` to repeat it.

## Limits and next measurement

An earlier public watch-page probe hit Google's challenge/rate-limit response (HTTP 429), and the detector failed open. A subsequent native Chromium test on November 25 successfully loaded real YouTube searches and retrieved the ASUS test video's description and channel ID through the extension worker.

The live test exposed duplicate decisions on nested `ytm-shorts-lockup-view-model` / `ytm-shorts-lockup-view-model-v2` components. They now resolve to the surrounding grid item, with fixture coverage for both nested hosts and shelf isolation. A subsequent live run reported zero nested decisions and zero visibly displayed blocked cards: 14 of 15 processed cards were blocked on an AI short-film search, while all nine processed cards remained visible on a NASA/James Webb search. These are observed filtering counts, not manually labeled accuracy. One tutorial-titled result matched the community blocklist and was hidden; that is a possible false positive requiring review rather than evidence of perfect creator protection.

`node scripts/live-browser-test.js` repeats this native smoke test without mocked Chrome APIs or page data. It uses an isolated temporary profile and reports unavailable/challenged YouTube access as inconclusive (exit code 2), not a passing live test.

A useful 99% target needs a representative labeled video corpus, separate unseen-channel/language evaluation, measured recall and false-positive rates, and threshold calibration. Metadata alone cannot reliably identify an unlabeled generated video with an ordinary title, no identifying channel match and no production disclosure. Better media-level provenance/classification would require a separately validated approach; the existing pixel-texture heuristic is not that approach.

The release package must be rebuilt after source changes with `node scripts/build-extension-zip.js`. No Chrome Web Store submission or deployment is performed by these scripts.
