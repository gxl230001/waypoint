"""Benchmark obstacle detection.

Run from backend/ with the virtual environment active.

1) Model only (no server), every downloaded model, CPU and any accelerator:
    python scripts/benchmark_vision.py models

2) Full API against a running server (start uvicorn first):
    python scripts/benchmark_vision.py api --url http://127.0.0.1:8000 --seconds 20

   Frames are re-encoded to phone-like JPEGs (640 px wide, quality 50) and
   sent the way the app sends them: WebSocket, one frame in flight. Reports
   round trip (what the phone waits), server time, model time and the rest
   (transport + JSON + base64), plus HTTP for comparison.

   Measured on the same machine, "network" is loopback only. Real Wi-Fi from
   an iPhone adds its own latency; read it in the app's dev view.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import io
import json
import os
import resource
import statistics as st
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

BACKEND = Path(__file__).resolve().parent.parent
MODELS_DIR = BACKEND / "models" / "vision"
SAMPLES_DIR = MODELS_DIR / "samples"


def phone_like_frames(width: int = 640, quality: int = 50) -> list[bytes]:
    from PIL import Image

    frames = []
    for path in sorted(SAMPLES_DIR.glob("*.jpg")):
        image = Image.open(path).convert("RGB")
        image.thumbnail((width, width))
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=quality)
        frames.append(buf.getvalue())
    if not frames:
        raise SystemExit("No sample images. Run: python scripts/download_vision_models.py --samples")
    return frames


def pct(values: list[float], q: float) -> float:
    values = sorted(values)
    return values[min(len(values) - 1, int(round(q * (len(values) - 1))))]


def summary(name: str, values: list[float]) -> str:
    return (f"{name:<22} mean {st.mean(values):7.1f}  p50 {pct(values, .5):7.1f}  "
            f"p95 {pct(values, .95):7.1f}  ms")


# ---- models ----------------------------------------------------------------


def bench_one_model(model_path: str, provider: str, runs: int) -> None:
    """Runs in a child process so memory numbers are per model."""
    import onnxruntime as ort

    from vision.detector import YoloxDetector
    from vision.image_io import decode_image

    if provider not in ort.get_available_providers():
        print(json.dumps({"skip": f"{provider} not available"}))
        return
    rss0 = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    detector = YoloxDetector(model_path, providers=[provider])
    detector.warmup(3)
    images = [decode_image(f, max_bytes=10**8, max_pixels=10**9, max_side=1280)
              for f in phone_like_frames()]
    inference, total, scores = [], [], []
    for _ in range(runs):
        for image in images:
            t = time.perf_counter()
            dets, timings = detector.detect(image)
            total.append((time.perf_counter() - t) * 1000)
            inference.append(timings["inference_ms"])
            scores += [d.score for d in dets]
    rss1 = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    scale = 1 if sys.platform == "darwin" else 1024  # bytes on macOS, KiB on Linux
    print(json.dumps({
        "provider": detector.providers[0],
        "input": detector.input_hw,
        "inference_p50": pct(inference, .5), "inference_mean": st.mean(inference),
        "pipeline_p50": pct(total, .5),
        "fps_single_worker": 1000 / st.mean(total),
        "mean_confidence": st.mean(scores) if scores else 0,
        "detections_per_frame": len(scores) / len(total),
        "peak_rss_mb": rss1 * scale / 1e6, "model_rss_mb": (rss1 - rss0) * scale / 1e6,
    }))


def bench_models(runs: int) -> None:
    models = sorted(MODELS_DIR.glob("*.onnx"))
    if not models:
        raise SystemExit("No models. Run: python scripts/download_vision_models.py yolox_s")
    print(f"{'model':<11} {'size MB':>7} {'provider':<24} {'input':>8} {'infer p50':>9} "
          f"{'pipeline':>8} {'fps':>6} {'peak RSS':>8} {'conf':>5}")
    for model in models:
        for provider in ("CPUExecutionProvider", "CoreMLExecutionProvider",
                         "CUDAExecutionProvider"):
            out = subprocess.run(
                [sys.executable, __file__, "_one", str(model), provider, str(runs)],
                capture_output=True, text=True, check=False,
            )
            lines = [l for l in out.stdout.splitlines() if l.startswith("{")]
            if not lines:
                if provider == "CPUExecutionProvider":
                    print(model.stem, "FAILED", out.stderr[-400:])
                continue
            r = json.loads(lines[-1])
            if "skip" in r:
                continue
            print(f"{model.stem:<11} {model.stat().st_size / 1e6:7.1f} {r['provider']:<24} "
                  f"{r['input'][1]:>4}x{r['input'][0]:<3} {r['inference_p50']:7.1f}ms "
                  f"{r['pipeline_p50']:6.1f}ms {r['fps_single_worker']:6.1f} "
                  f"{r['peak_rss_mb']:6.0f}MB {r['mean_confidence']:5.2f}")


# ---- api -------------------------------------------------------------------


async def bench_ws(url: str, frames: list[bytes], seconds: float) -> None:
    import websockets

    ws_url = url.replace("http", "ws", 1).rstrip("/") + "/api/v1/vision/stream"
    payloads = [base64.b64encode(f).decode() for f in frames]
    rtt, server, model, rest = [], [], [], []
    async with websockets.connect(ws_url, max_size=2**24) as ws:
        ready = json.loads(await ws.recv())
        print(f"connected: model {ready['model']}, session {ready['session_id'][:8]}")
        started = time.perf_counter()
        frame_id = 0
        while time.perf_counter() - started < seconds:
            frame_id += 1
            t = time.perf_counter()
            await ws.send(json.dumps({"type": "frame", "frame_id": frame_id,
                                      "timestamp_ms": time.time() * 1000,
                                      "image_b64": payloads[frame_id % len(payloads)]}))
            while True:
                msg = json.loads(await ws.recv())
                if msg.get("frame_id") == frame_id:
                    break
            r = (time.perf_counter() - t) * 1000
            if msg["type"] != "detections":
                print("error:", msg)
                continue
            rtt.append(r)
            server.append(msg["timings"]["server_total_ms"])
            model.append(msg["timings"]["inference_ms"])
            rest.append(r - msg["timings"]["server_total_ms"])
        elapsed = time.perf_counter() - started
    print(f"WebSocket, one frame in flight, {len(rtt)} frames in {elapsed:.1f} s "
          f"= {len(rtt) / elapsed:.1f} FPS")
    print(summary("round trip (client)", rtt))
    print(summary("server total", server))
    print(summary("model inference", model))
    print(summary("transport+encoding", rest))


def bench_http(url: str, frames: list[bytes], n: int) -> None:
    import httpx

    rtt, server = [], []
    with httpx.Client(base_url=url, timeout=10) as client:
        for i in range(n):
            t = time.perf_counter()
            r = client.post("/api/v1/vision/detect",
                            files={"image": ("f.jpg", frames[i % len(frames)], "image/jpeg")},
                            data={"frame_id": str(i)})
            rtt.append((time.perf_counter() - t) * 1000)
            r.raise_for_status()
            server.append(r.json()["timings"]["server_total_ms"])
    print(f"HTTP multipart, sequential, {n} requests")
    print(summary("round trip (client)", rtt))
    print(summary("server total", server))


def server_usage(pid: int | None) -> None:
    if not pid:
        return
    out = subprocess.run(["ps", "-o", "%cpu=,rss=", "-p", str(pid)],
                         capture_output=True, text=True, check=False).stdout.split()
    if len(out) == 2:
        print(f"server process: {out[0]}% CPU (instantaneous), RSS {int(out[1]) / 1024:.0f} MB")


def main() -> None:
    if len(sys.argv) > 1 and sys.argv[1] == "_one":
        bench_one_model(sys.argv[2], sys.argv[3], int(sys.argv[4]))
        return
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = parser.add_subparsers(dest="mode", required=True)
    m = sub.add_parser("models")
    m.add_argument("--runs", type=int, default=10)
    a = sub.add_parser("api")
    a.add_argument("--url", default="http://127.0.0.1:8000")
    a.add_argument("--seconds", type=float, default=20)
    a.add_argument("--http-requests", type=int, default=50)
    a.add_argument("--server-pid", type=int, default=None)
    args = parser.parse_args()

    if args.mode == "models":
        bench_models(args.runs)
    else:
        frames = phone_like_frames()
        print(f"frames: {len(frames)} phone-like JPEGs, mean {st.mean(map(len, frames)) / 1024:.0f} KB "
              f"(base64 adds 33%)")
        asyncio.run(bench_ws(args.url, frames, args.seconds))
        server_usage(args.server_pid)
        bench_http(args.url, frames, args.http_requests)


if __name__ == "__main__":
    main()
