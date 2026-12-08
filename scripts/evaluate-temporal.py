"""Local SPLIT-MobileNet experiment; never imports into or changes the extension."""
import argparse
import ast
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import statistics
import subprocess
import tempfile
import time

pilot_spec = importlib.util.spec_from_file_location("media_pilot", Path(__file__).with_name("evaluate-media.py"))
pilot = importlib.util.module_from_spec(pilot_spec)
pilot_spec.loader.exec_module(pilot)
download, source_key = pilot.download, pilot.source_key

SPLIT_REVISION = "062820b4db407e69e94ef23ae5feb59a5a621fd0"
SPLIT_HASH = "d41c0882e6fd4c265594b74c25151b0d3257ee723f9f92e499f7ed135aa6dd77"
ENCODER_REVISION = "96f46a1c52932f27492dff66c72378eb99b443a7"
ENCODER_HASH = "f425af34cc1cead2b5d6211f789a1f30b94835dc32f9c0fcc5a916e4fd2dde85"


def load_detector(assets):
    import timm
    import torch

    assets.mkdir(parents=True, exist_ok=True)
    source = assets / "SPLIT_model.py"
    base = f"https://raw.githubusercontent.com/mldljyh/SPLIT/{SPLIT_REVISION}"
    download(f"{base}/models/SPLIT_model.py", source, SPLIT_HASH)
    download(f"{base}/LICENSE", assets / "SPLIT-LICENSE")
    weights = assets / "mobilenetv3.safetensors"
    download(f"https://huggingface.co/timm/mobilenetv3_large_100.ra_in1k/resolve/{ENCODER_REVISION}/model.safetensors", weights, ENCODER_HASH)
    download(f"https://huggingface.co/timm/mobilenetv3_large_100.ra_in1k/raw/{ENCODER_REVISION}/README.md", assets / "ENCODER-CARD.md")
    # Load the checksum-verified reference class without its unused transformer imports.
    definition = next(node for node in ast.parse(source.read_text(encoding="utf-8")).body if isinstance(node, ast.ClassDef) and node.name == "SPLIT_model")
    namespace = {"torch": torch, "nn": torch.nn, "Transformers": []}
    exec(compile(ast.Module(body=[definition], type_ignores=[]), str(source), "exec"), namespace)
    detector_type = namespace["SPLIT_model"]
    detector = detector_type.__new__(detector_type)
    torch.nn.Module.__init__(detector)
    detector.encoder_type = "MobileNet-v3"
    detector.gamma = 8.0
    detector.encoder_returns_list = False
    detector.encoder = torch.nn.Identity()
    with torch.inference_mode():
        static = torch.zeros(1, 16, 3, 3, 3)
        assert detector.forward_score(static).item() == 0
        motion = torch.arange(16).reshape(1,16,1,1,1) % 2 * torch.arange(27).reshape(1,1,3,3,3)
        assert detector.forward_score(motion.float()).item() > 0
    detector.encoder = timm.create_model("mobilenetv3_large_100.ra_in1k", pretrained=True,
        pretrained_cfg_overlay={"file": str(weights)}, features_only=True, out_indices=(-1,)).eval()
    detector.encoder_returns_list = True
    return detector.eval()


def read_frames(clip, source, scratch, preview=False):
    import cv2
    import numpy as np
    import torch

    details = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(clip)], timeout=20))
    duration = float(details["format"]["duration"])
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("Missing video duration")
    start = math.floor(int(hashlib.sha256(source.encode()).hexdigest()[:8], 16) / 2**32 * max(0, duration-3))
    filters = "fps=8"
    if preview:
        filters += ",scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2"
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-ss", str(start), "-t", "3", "-i", str(clip),
        "-vf", filters, "-frames:v", "16", str(scratch / "%02d.jpg")], check=True, timeout=30, capture_output=True)
    files = sorted(scratch.glob("*.jpg"))
    count = 16 if len(files) >= 16 else 8
    if len(files) < 8:
        raise ValueError("Fewer than eight actual frames; no padding or synthetic motion")
    mean, std = np.array([0.485,0.456,0.406], dtype=np.float32), np.array([0.229,0.224,0.225], dtype=np.float32)
    frames = []
    for file in files[:count]:
        image = cv2.imread(str(file))
        if image is None:
            raise ValueError("Frame decode failed")
        height, width = image.shape[:2]
        crop = int(max(width,height)*0.1)
        image = image[:,crop:width-crop] if width > height else image[crop:height-crop,:]
        image = cv2.resize(image, (224,224), interpolation=cv2.INTER_LINEAR)
        frames.append(((image.astype(np.float32)-mean*255)/(std*255)).transpose(2,0,1))
    return torch.from_numpy(np.stack(frames))[None], start


def score_rows(detector, manifest_file, rows, report, section, output, threshold=None):
    import psutil
    import torch

    results = report[section] = []
    for row in rows:
        clip = manifest_file.parent / row["file"]
        if clip.parent.resolve() != manifest_file.parent.resolve() or hashlib.sha256(clip.read_bytes()).hexdigest() != row["sha256"]:
            raise ValueError(f"Video hash/path mismatch: {row['id']}")
        result = {key: row[key] for key in ["id","src","group","label","sha256"]}
        for mode in ["original", "preview160"] if section == "evaluation" else ["original"]:
            wall = time.perf_counter()
            try:
                with tempfile.TemporaryDirectory(prefix="noslop-frames-", dir=output.parent) as temporary:
                    frames, start = read_frames(clip, row["src"], Path(temporary), mode != "original")
                    begin, cpu = time.perf_counter(), time.process_time()
                    with torch.inference_mode():
                        score = detector.forward_score(frames).item()
                    if not math.isfinite(score):
                        raise ValueError("Nonfinite model score")
                    result[mode] = {"score": score, "frames": frames.shape[1], "startSeconds": start,
                        "inferenceMs": (time.perf_counter()-begin)*1000, "inferenceCpuMs": (time.process_time()-cpu)*1000,
                        "wallMs": (time.perf_counter()-wall)*1000, "flagged": score >= threshold if threshold is not None else None}
            except (ValueError, subprocess.SubprocessError) as error:
                result[mode] = {"error": str(error), "wallMs": (time.perf_counter()-wall)*1000}
        results.append(result)
        memory = psutil.Process().memory_info()
        report["processPeakWorkingSetBytes"] = getattr(memory, "peak_wset", None)
        output.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(json.dumps({"section":section,"done":len(results),"total":len(rows),"group":row["group"]}), flush=True)


def run(args):
    import psutil
    import torch
    import timm
    import numpy as np
    import cv2

    torch.set_num_threads(1)
    if args.report.exists():
        raise ValueError("Refusing to overwrite an evaluation report; choose a new report path")
    args.report.parent.mkdir(parents=True, exist_ok=True)
    calibration = json.loads(args.calibration.read_text(encoding="utf-8"))
    evaluation = json.loads(args.evaluation.read_text(encoding="utf-8"))
    assert not {source_key(row["src"]) for row in calibration} & {source_key(row["src"]) for row in evaluation}
    assert not {row["sha256"] for row in calibration} & {row["sha256"] for row in evaluation}
    assert len({source_key(row["src"]) for row in evaluation}) == len(evaluation)
    report = {"model":"SPLIT-MobileNet-v3", "sourceRevision":SPLIT_REVISION, "sourceSha256":SPLIT_HASH,
        "encoderRevision":ENCODER_REVISION,"encoderSha256":ENCODER_HASH,"torch":torch.__version__,"timm":timm.__version__,
        "numpy":np.__version__,"opencv":cv2.__version__,
        "protocol":"Frozen threshold strictly above maximum of separate pilot human scores. Official BGR/crop/JPEG/8fps; deterministic source-hash window. preview160 is resolution stress on decoded frames, not an actual 8fps storyboard.",
        "scope":"Publisher labels. Source/byte disjoint from pilot, not proven unseen creators or model-training-disjoint. No audio or browser deployment. Working set includes Python/runtime; excludes child FFmpeg and browser.",
        "calibrationManifestSha256":hashlib.sha256(args.calibration.read_bytes()).hexdigest(),
        "evaluationManifestSha256":hashlib.sha256(args.evaluation.read_bytes()).hexdigest(),"complete":False}
    before = time.perf_counter()
    detector = load_detector(args.assets)
    report["loadMs"] = (time.perf_counter()-before)*1000
    report["loadedRssBytes"] = psutil.Process().memory_info().rss
    score_rows(detector, args.calibration, [row for row in calibration if row["label"] == "human"], report, "calibration", args.report)
    scores = [row["original"]["score"] for row in report["calibration"] if "score" in row["original"]]
    if len(scores) != sum(row["label"] == "human" for row in calibration):
        raise ValueError("Incomplete human calibration; threshold was not selected")
    threshold = report["threshold"] = math.nextafter(max(scores), math.inf)
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    score_rows(detector, args.calibration, [row for row in calibration if row["label"] == "ai"], report, "previousAi", args.report, threshold)
    score_rows(detector, args.evaluation, evaluation, report, "evaluation", args.report, threshold)
    report["counts"] = {mode:{label:{"total":sum(row["label"]==label for row in evaluation),
        "scored":sum(row["label"]==label and "score" in row[mode] for row in report["evaluation"]),
        "flagged":sum(row["label"]==label and row[mode].get("flagged",False) for row in report["evaluation"])}
        for label in ["ai","human"]} for mode in ["original","preview160"]}
    report["medianOriginalInferenceMs"] = statistics.median(row["original"]["inferenceMs"] for row in report["evaluation"] if "score" in row["original"])
    report["complete"] = True
    args.report.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({key:report[key] for key in ["threshold","counts","medianOriginalInferenceMs","processPeakWorkingSetBytes"]}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--calibration", type=Path, required=True)
    parser.add_argument("--evaluation", type=Path, required=True)
    parser.add_argument("--assets", type=Path, required=True)
    parser.add_argument("--report", type=Path, required=True)
    run(parser.parse_args())
