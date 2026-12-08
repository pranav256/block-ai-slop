"""Frozen local GPTTrace frame-graph evaluation; no extension or global-runtime changes."""
import argparse
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import platform
import statistics
import subprocess
import sys
import tempfile
import time

MODEL_REVISION = "871aa986c6df888d35b6e7747d3d6b5eeac65226"
MODEL_HASH = "ef347d40d026370900653ab707e1dd66087af5686593eecb0b19a6b1c5d90819"
MODEL_BYTES = 633574709
THRESHOLD = 2.0797


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def overlap(row):
    if row["group"].startswith("aigvd-aigvdbench-closed-"):
        return "publisher-eval-only"
    if row.get("id") and int(hashlib.md5(row["id"].encode()).hexdigest(), 16) % 10 == 0:
        return "publisher-holdout"
    return "known-training-source"


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_reference(assets, pins):
    for filename, expected in pins.items():
        if digest(assets / filename) != expected:
            raise ValueError(f"Pinned source mismatch: {filename}")
    reference = load_module("gpttrace_reference", assets / "detector.py")
    original_run = reference.subprocess.run

    def bounded_run(*args, **kwargs):
        kwargs.setdefault("timeout", 30)
        return original_run(*args, **kwargs)

    # Keep official sampling mathematics while bounding external decoder execution.
    class Commands:
        run = staticmethod(bounded_run)

    reference.subprocess = Commands
    return reference


def summarize(rows, mode):
    counts = {}
    for label in ["ai", "human"]:
        selected = [row for row in rows if row["label"] == label]
        scored = [row for row in selected if "medianLogit" in row.get(mode, {})]
        counts[label] = {"total": len(selected), "scored": len(scored),
                         "flagged": sum(row[mode]["flagged"] for row in scored)}
    return counts


def resource_failure(report, limits):
    completed = [row["original"]["wallMs"] for row in report["results"] if "medianLogit" in row.get("original", {})]
    if completed and statistics.median(completed) > limits["medianOriginalWallMsMax"]:
        return "Completed original scans exceed the frozen median time budget"
    peak = report.get("processPeakWorkingSetBytes")
    if peak is not None and peak > limits["peakProcessWorkingSetBytesMax"]:
        return "Process peak exceeds the frozen memory budget"
    return None


def evaluate(args):
    import numpy as np
    import onnxruntime as ort
    import psutil

    if args.report.exists():
        raise ValueError("Refusing to overwrite an evaluation report")
    protocol = json.loads(args.protocol.read_text(encoding="utf-8"))
    if digest(args.manifest) != protocol["manifestSha256"] or protocol["threshold"] != THRESHOLD:
        raise ValueError("Frozen manifest or threshold mismatch")
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    if len({row["sha256"] for row in manifest}) != len(manifest):
        raise ValueError("Duplicate evaluation bytes")
    model = args.assets / "onnx/frames_fp16w.onnx"
    if model.stat().st_size != MODEL_BYTES or digest(model) != MODEL_HASH:
        raise ValueError("GPTTrace model checksum/size mismatch")
    reference = load_reference(args.assets, protocol["sourcePins"])
    cfg = json.loads((args.assets / "config.json").read_text(encoding="utf-8"))
    if (cfg["res"], cfg["T"], cfg["td"], cfg["fps_s"], cfg["thresholds"]["frames"]["served"]) != (448, 16, 8, 4.0, THRESHOLD):
        raise ValueError("Unexpected official input contract")
    chosen = manifest
    if args.pilot:
        chosen = [row for row in manifest if row["sha256"] in protocol["pilotSha256"]]
        if len(chosen) != 4:
            raise ValueError("The pilot must contain exactly four frozen clips")
    previous = None
    if args.reuse:
        previous = json.loads(args.reuse.read_text(encoding="utf-8"))
        if previous["manifestSha256"] != protocol["manifestSha256"] or previous["protocolSha256"] != digest(args.protocol):
            raise ValueError("Cannot reuse scores from different inputs/protocol")
    report = {"model": "GPTTrace-v8-frame-graph", "revision": MODEL_REVISION, "modelSha256": MODEL_HASH,
        "modelBytes": MODEL_BYTES, "weightLicense": "CC-BY-SA-4.0", "codeLicense": "MIT",
        "onnxruntime": ort.__version__, "numpy": np.__version__, "python": sys.version,
        "platform": platform.platform(), "processor": platform.processor(),
        "physicalCores": psutil.cpu_count(logical=False), "logicalCores": psutil.cpu_count(),
        "availableMemoryBeforeBytes": psutil.virtual_memory().available,
        "threads": 1, "provider": "CPUExecutionProvider", "manifestSha256": protocol["manifestSha256"],
        "protocolSha256": digest(args.protocol), "protocol": protocol, "threshold": THRESHOLD,
        "scope": "Offline publisher-labeled failure analysis, not production qualification. Row holdout does not prove prior-model, creator or style disjointness. preview160 is resolution stress on official frames, not native storyboard timing or browser inference. Process memory excludes child FFmpeg/browser/GPU.",
        "complete": False, "status": "running", "results": [],
        "expectedCounts": {label: sum(row["label"] == label for row in chosen) for label in ["ai", "human"]}}
    args.report.parent.mkdir(parents=True, exist_ok=True)

    def save():
        memory = psutil.Process().memory_info()
        report["rssBytes"] = memory.rss
        report["processPeakWorkingSetBytes"] = getattr(memory, "peak_wset", None)
        report["availableMemoryAfterBytes"] = psutil.virtual_memory().available
        report["observedCounts"] = {mode: summarize(report["results"], mode) for mode in ["original", "preview160"]}
        partial = args.report.with_suffix(args.report.suffix + ".partial")
        partial.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        partial.replace(args.report)

    save()
    ort.disable_telemetry_events()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    before = time.perf_counter()
    session = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    report["loadMs"] = (time.perf_counter() - before) * 1000
    report["loadedRssBytes"] = psutil.Process().memory_info().rss
    inputs, outputs = session.get_inputs(), session.get_outputs()
    if len(inputs) != 1 or inputs[0].name != "pixel_values" or inputs[0].shape != [1, 3, 448, 448] or len(outputs) != 1:
        raise ValueError("Unexpected frame-graph signature")
    probe = ((np.arange(3 * 448 * 448, dtype=np.float32) % 251) / 125 - 1).reshape(1, 3, 448, 448)
    start = time.perf_counter()
    actual = float(session.run(None, {"pixel_values": probe})[0].reshape(-1)[0])
    expected = cfg["frames_onnx"]["probe_logit_cpu"][0]
    report["probe"] = {"expectedLogit": expected, "actualLogit": actual,
        "absoluteDrift": abs(actual - expected), "tolerance": 0.0001,
        "inferenceMs": (time.perf_counter() - start) * 1000, "pass": math.isfinite(actual) and abs(actual - expected) <= 0.0001}
    save()
    print(json.dumps({"probe": report["probe"], "loadedRssBytes": report["loadedRssBytes"]}), flush=True)
    if not report["probe"]["pass"]:
        raise ValueError("Official deterministic probe failed")
    for index, row in enumerate(chosen):
        failure = resource_failure(report, protocol["runtimeGates"])
        if failure:
            report["status"], report["stopReason"] = "stopped-resource-gate", failure
            break
        clip = (args.manifest.parent / row["file"]).resolve()
        allowed = (args.manifest.parent / protocol["corpusDirectories"][row["corpus"]]).resolve()
        if clip.parent != allowed or digest(clip) != row["sha256"]:
            raise ValueError(f"Video hash/path mismatch: {row['id']}")
        reused = next((item for item in previous["results"] if item["sha256"] == row["sha256"]), None) if previous else None
        if reused and all("medianLogit" in reused.get(mode, {}) for mode in ["original", "preview160"]):
            report["results"].append(reused | {"reusedFromSha256": digest(args.reuse)})
            save()
            continue
        result = row | {"trainingOverlap": overlap(row)}
        report["results"].append(result)
        save()
        for mode in ["original", "preview160"]:
            wall = time.perf_counter()
            try:
                if mode == "original":
                    frames = reference.frames(str(clip), cfg)
                    if frames is None or frames.shape != (16, 448, 448, 3):
                        raise ValueError("Official sampler could not return all 16 frames")
                    result["sampledFrameSha256"] = hashlib.sha256(frames.tobytes()).hexdigest()
                    result["sourceProbe"] = reference.probe(str(clip))
                else:
                    with tempfile.TemporaryDirectory(prefix="noslop-gpttrace-preview-", dir=args.report.parent) as temporary:
                        preview = Path(temporary) / "preview.mkv"
                        subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(clip),
                            "-vf", "scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2",
                            "-an", "-c:v", "ffv1", str(preview)], check=True, capture_output=True, timeout=30)
                        frames = reference.frames(str(preview), cfg)
                    if frames is None or frames.shape != (16, 448, 448, 3):
                        raise ValueError("Preview stress sampler could not return all 16 frames")
                scores, timings = [], []
                begin, cpu = time.perf_counter(), time.process_time()
                result[mode] = {"status": "in-progress", "frameLogits": scores, "frameInferenceMs": timings}
                save()
                for frame in frames:
                    tensor = (frame.astype(np.float32) / 127.5 - 1).transpose(2, 0, 1)[None].copy()
                    frame_start = time.perf_counter()
                    value = float(session.run(None, {"pixel_values": tensor})[0].reshape(-1)[0])
                    if not math.isfinite(value):
                        raise ValueError("Nonfinite model logit")
                    scores.append(value)
                    timings.append((time.perf_counter() - frame_start) * 1000)
                    save()
                score = statistics.median(scores)
                result[mode] = {"frameLogits": scores, "medianLogit": score, "flagged": score > THRESHOLD,
                    "thresholdMargin": score - THRESHOLD, "nearThresholdAtPublishedDrift": abs(score - THRESHOLD) <= 0.01385,
                    "inferenceMs": (time.perf_counter() - begin) * 1000,
                    "inferenceCpuMs": (time.process_time() - cpu) * 1000,
                    "frameInferenceMs": timings, "wallMs": (time.perf_counter() - wall) * 1000}
            except (ValueError, subprocess.SubprocessError, RuntimeError) as error:
                result[mode] = {"error": str(error), "wallMs": (time.perf_counter() - wall) * 1000}
                if mode == "original":
                    result["preview160"] = {"error": "Original sampling/inference failed; no substituted frames"}
                    break
        save()
        print(json.dumps({"done": index + 1, "total": len(chosen), "corpus": row["corpus"], "group": row["group"],
            "original": result.get("original", {}).get("medianLogit"),
            "preview160": result.get("preview160", {}).get("medianLogit")}), flush=True)
    report["counts"] = {mode: {corpus: summarize([row for row in report["results"] if row["corpus"] == corpus], mode)
        for corpus in sorted({row["corpus"] for row in report["results"]})} for mode in ["original", "preview160"]}
    report["complete"] = len(report["results"]) == len(chosen) and all(
        "medianLogit" in row.get(mode, {}) for row in report["results"] for mode in ["original", "preview160"])
    if report["status"] == "running":
        report["status"] = "complete" if report["complete"] else "incomplete"
    save()
    print(json.dumps({"complete": report["complete"], "counts": report["counts"],
        "processPeakWorkingSetBytes": report["processPeakWorkingSetBytes"]}), flush=True)
    return 0 if report["complete"] else 2


def self_check():
    assert overlap({"group": "aigvd-aigvdbench-closed-kling-ai"}) == "publisher-eval-only"
    held = next(str(i) for i in range(100) if int(hashlib.md5(str(i).encode()).hexdigest(), 16) % 10 == 0)
    assert overlap({"group": "hardreal-game-human", "id": held}) == "publisher-holdout"
    assert overlap({"group": "hardreal-game-human", "id": ""}) == "known-training-source"
    assert not statistics.median([THRESHOLD] * 16) > THRESHOLD
    rows = [{"label": "ai", "original": {"medianLogit": 3, "flagged": True, "wallMs": 100}},
            {"label": "human", "original": {"error": "decode failed"}}]
    assert summarize(rows, "original") == {"ai": {"total": 1, "scored": 1, "flagged": 1},
        "human": {"total": 1, "scored": 0, "flagged": 0}}
    limits = {"medianOriginalWallMsMax": 30000, "peakProcessWorkingSetBytesMax": 2 * 1024**3}
    assert resource_failure({"results": rows}, limits) is None
    assert resource_failure({"results": [{"original": {"medianLogit": 3, "wallMs": 240000}}]}, limits)
    assert resource_failure({"results": [], "processPeakWorkingSetBytes": 3 * 1024**3}, limits)
    print("PASS: original-ID holdout, strict threshold, failure accounting and resource-stop conditions")


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-check"]:
        self_check()
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--manifest", type=Path, required=True)
        parser.add_argument("--protocol", type=Path, required=True)
        parser.add_argument("--assets", type=Path, required=True)
        parser.add_argument("--report", type=Path, required=True)
        parser.add_argument("--pilot", action="store_true")
        parser.add_argument("--reuse", type=Path, help="Reuse completed pilot results with the identical frozen protocol")
        sys.exit(evaluate(parser.parse_args()))
