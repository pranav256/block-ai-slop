"""Reproducible local media pilot; the clips and weights stay outside the release."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import statistics
import subprocess
import time
import urllib.request

MODEL_REVISION = "ac6ee457bea904a373065754107451793b56db00"
MODEL_HASH = "968f113f1107d58bfc73444b6e87020e2d541780ad43b7a1ac3e3b18b86c2bbd"
DATA_REVISION = "31fbe64c2ba7a24f8b5631f1312248155f61fd66"
GROUPS = [
    "aigvd-aigvdbench-closed-kling-ai",
    "aigvd-aigvdbench-closed-sora-ai",
    "aigvd-aigvdbench-closed-pika-ai",
    "aigvd-real-human",
    "hardreal-blender-human",
    "hardreal-game-human",
    "hardreal-screenrec-human",
    "hardreal-prelinger-human",
]


def download(url, target, expected_hash=None):
    if not target.exists():
        partial = target.with_suffix(target.suffix + ".partial")
        with urllib.request.urlopen(url, timeout=60) as response, partial.open("wb") as output:
            while chunk := response.read(1024 * 1024):
                output.write(chunk)
        partial.replace(target)
    if expected_hash and hashlib.sha256(target.read_bytes()).hexdigest() != expected_hash:
        raise ValueError(f"Checksum mismatch: {target.name}")


def source_key(source):
    source = re.sub(r"\|\d+$|#w\d+$", "", source)
    match = re.search(r"Real.zip:videos/([a-zA-Z0-9_-]{11})_", source)
    return f"youtube:{match[1]}" if match else source


def prepare(directory, per_group, holdout_from=None):
    import pyarrow.parquet as pq

    previous = json.loads(holdout_from.read_text(encoding="utf-8")) if holdout_from else []
    excluded_sources = {source_key(row["src"]) for row in previous}
    excluded_hashes = {row["sha256"] for row in previous}
    if holdout_from and (directory / "manifest.json").exists():
        raise ValueError("Refusing to replace a frozen evaluation manifest; use a fresh directory")
    directory.mkdir(parents=True, exist_ok=True)
    model = (holdout_from.parent if holdout_from else directory) / "model_int8.onnx"
    download(f"https://huggingface.co/buildborderless/CommunityForensics-DeepfakeDet-ViT/resolve/{MODEL_REVISION}/onnx/model_int8.onnx", model, MODEL_HASH)
    manifest = []
    for group in GROUPS:
        shard = (holdout_from.parent if holdout_from else directory) / f"{group}.parquet"
        download(f"https://huggingface.co/datasets/nakas/gpttrace-video-v1/resolve/{DATA_REVISION}/{group}/{group}-0000.parquet", shard)
        rows = pq.read_table(shard).to_pylist()
        rows.sort(key=lambda row: hashlib.sha256(row["src"].encode()).hexdigest())
        selected = 0
        for row in rows:
            key = source_key(row["src"])
            digest = hashlib.sha256(row["video"]).hexdigest()
            if key in excluded_sources or digest in excluded_hashes:
                continue
            clip_id = hashlib.sha256(row["src"].encode()).hexdigest()[:20]
            clip = directory / f"{clip_id}.mp4"
            if not clip.exists():
                clip.write_bytes(row["video"])
            manifest.append({key: row[key] for key in ["id", "src", "gen", "group", "label", "licence", "meta"]} | {
                "file": clip.name, "sha256": digest, "sourceKey": key,
                "split": "evaluation" if holdout_from else "pilot", "labelSource": f"nakas/gpttrace-video-v1@{DATA_REVISION}",
            })
            excluded_sources.add(key)
            excluded_hashes.add(digest)
            selected += 1
            if selected == per_group:
                break
        if selected != per_group:
            raise ValueError(f"Insufficient disjoint sources for {group}: {selected}/{per_group}")
        print(f"Prepared {group}: {selected} clips", flush=True)
    if len({row["sha256"] for row in manifest}) != len(manifest):
        raise ValueError("Duplicate video bytes in evaluation corpus")
    (directory / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return model, manifest


def evaluate(directory, model, manifest):
    import numpy as np
    import onnxruntime as ort

    if hashlib.sha256(model.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Image-model checksum mismatch")
    ort.disable_telemetry_events()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    results = []
    mean = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
    std = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)
    for row in manifest:
        clip = directory / row["file"]
        if clip.parent.resolve() != directory.resolve() or hashlib.sha256(clip.read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError(f"Video hash/path mismatch: {row['id']}")
        details = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(clip)]))
        duration = float(details["format"]["duration"])
        scores, milliseconds = [], []
        for fraction in [0.15, 0.50, 0.85]:
            raw = subprocess.check_output([
                "ffmpeg", "-v", "error", "-ss", str(duration * fraction), "-i", str(clip),
                "-frames:v", "1", "-vf", "scale=440:440:force_original_aspect_ratio=increase,crop=384:384", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ])
            pixels = np.frombuffer(raw, dtype=np.uint8).reshape(384, 384, 3).astype(np.float32) / 255
            tensor = ((pixels - mean) / std).transpose(2, 0, 1)[None].copy()
            start = time.perf_counter()
            logit = float(session.run(None, {"pixel_values": tensor})[0].reshape(-1)[0])
            milliseconds.append((time.perf_counter() - start) * 1000)
            scores.append(1 / (1 + math.exp(-max(-100, min(100, logit)))))
        results.append({key: row[key] for key in ["id", "src", "group", "gen", "label", "split", "sha256"]} | {
            "frameScores": scores, "median": statistics.median(scores), "inferenceMs": sum(milliseconds),
        })
        print(json.dumps({"group": row["group"], "median": round(statistics.median(scores), 4), "frames": [round(x, 4) for x in scores]}), flush=True)
        (directory / "results.json").write_text(json.dumps({"modelRevision": MODEL_REVISION, "modelSha256": MODEL_HASH, "runtime": ort.__version__, "thresholdsPreselected": [0.9, 0.99, 0.995], "scope": "Exploratory evaluation, dataset-provided labels; not a calibration or final qualification set. FFmpeg preprocessing differs from browser canvas. No audio in source clips.", "results": results}, indent=2), encoding="utf-8")
    for threshold in [0.9, 0.99, 0.995]:
        by_label = {}
        for label in ["ai", "human"]:
            values = [row for row in results if row["label"] == label]
            by_label[label] = {"count": len(values), "flagged": sum(row["median"] >= threshold for row in values)}
        print(json.dumps({"threshold": threshold, **by_label, "medianInferenceMsPerVideo": statistics.median(row["inferenceMs"] for row in results)}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--per-group", type=int, default=8)
    parser.add_argument("--holdout-from", type=Path, help="Exclude every source and byte hash in this previous pilot manifest")
    parser.add_argument("--prepare-only", action="store_true", help="Freeze the clips and labels without scoring or choosing thresholds")
    parser.add_argument("--evaluate-only", action="store_true", help="Score a previously frozen manifest without changing its selection")
    parser.add_argument("--model", type=Path, help="Existing checksum-pinned image model for --evaluate-only")
    args = parser.parse_args()
    if not 1 <= args.per_group <= 100:
        parser.error("--per-group must be between 1 and 100")
    if args.evaluate_only:
        if args.prepare_only or args.holdout_from:
            parser.error("--evaluate-only cannot prepare or replace a manifest")
        if (args.directory / "results.json").exists():
            raise ValueError("Refusing to overwrite an evaluation report; preserve it and choose a fresh directory")
        eval_model = (args.model or args.directory / "model_int8.onnx").resolve()
        eval_manifest = json.loads((args.directory / "manifest.json").read_text(encoding="utf-8"))
    else:
        eval_model, eval_manifest = prepare(args.directory.resolve(), args.per_group, args.holdout_from.resolve() if args.holdout_from else None)
    if not args.prepare_only:
        evaluate(args.directory.resolve(), eval_model, eval_manifest)
