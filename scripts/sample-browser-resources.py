"""Sample only a task-owned browser process tree; raw NDJSON stays outside the extension."""
import argparse
import json
from pathlib import Path
import time

import psutil


def sample_tree(browser, previous_cpu):
    totals = {"rssBytes": 0, "privateBytes": 0, "processCount": 0, "byType": {}}
    processes = [browser]
    try:
        processes += browser.children(recursive=True)
    except psutil.NoSuchProcess:
        pass
    seen = set()
    for process in processes:
        try:
            with process.oneshot():
                key = f"{process.pid}:{process.create_time()}"
                if key in seen:
                    continue
                seen.add(key)
                memory = process.memory_info()
                cpu = process.cpu_times()
                command = process.cmdline()
                kind = next((arg.split("=", 1)[1] for arg in command if arg.startswith("--type=")), "browser")
                previous_cpu[key] = max(previous_cpu.get(key, 0), cpu.user + cpu.system)
                totals["rssBytes"] += memory.rss
                totals["privateBytes"] += getattr(memory, "private", 0)
                totals["processCount"] += 1
                group = totals["byType"].setdefault(kind, {"rssBytes": 0, "privateBytes": 0, "count": 0})
                group["rssBytes"] += memory.rss
                group["privateBytes"] += getattr(memory, "private", 0)
                group["count"] += 1
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    totals["trackedCpuSeconds"] = sum(previous_cpu.values())
    return totals


def run(args):
    browser = psutil.Process(args.pid)
    history = {}
    psutil.cpu_percent()
    with args.output.open("x", encoding="utf-8") as output:
        deadline = time.monotonic() + 360
        while time.monotonic() < deadline:
            marker = json.loads(args.marker.read_text(encoding="utf-8"))
            sample = sample_tree(browser, history)
            sample.update({"timeMs": time.time() * 1000, "phase": marker["phase"],
                "hostCpuPercent": psutil.cpu_percent(), "availableHostMemoryBytes": psutil.virtual_memory().available})
            output.write(json.dumps(sample) + "\n")
            output.flush()
            if marker.get("stop") or sample["processCount"] == 0:
                return
            time.sleep(0.2)
    raise TimeoutError("Resource sampler exceeded its six-minute task budget")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pid", type=int, required=True)
    parser.add_argument("--marker", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    run(parser.parse_args())
