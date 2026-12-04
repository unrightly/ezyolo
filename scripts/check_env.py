#!/usr/bin/env python3
"""Environment acceptance check.

Exit code 0 only when every hard requirement passes.
Soft checks (dataset / weights present) are reported but do not fail the run
unless --strict is given.
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

OK, FAIL, WARN = "[ OK ]", "[FAIL]", "[WARN]"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--strict", action="store_true")
    args = ap.parse_args()

    hard_fail = 0
    soft_fail = 0

    def hard(name, fn):
        nonlocal hard_fail
        try:
            msg = fn()
            print(f"{OK} {name}: {msg}")
        except Exception as exc:  # noqa: BLE001
            hard_fail += 1
            print(f"{FAIL} {name}: {exc}")

    def soft(name, fn):
        nonlocal soft_fail
        try:
            msg = fn()
            print(f"{OK} {name}: {msg}")
        except Exception as exc:  # noqa: BLE001
            soft_fail += 1
            print(f"{WARN} {name}: {exc}")

    print("=" * 66)

    def _python():
        return f"{sys.version.split()[0]} @ {sys.executable}"

    def _torch():
        import torch
        return f"{torch.__version__} (cuda build {torch.version.cuda})"

    def _cuda():
        import torch
        if not torch.cuda.is_available():
            raise RuntimeError("torch.cuda.is_available() == False")
        cap = torch.cuda.get_device_capability(0)
        vram = torch.cuda.get_device_properties(0).total_memory / 1024 ** 3
        return (f"{torch.cuda.get_device_name(0)}  sm_{cap[0]}{cap[1]}  "
                f"{vram:.1f} GB")

    def _gpu_math():
        import time
        import torch
        a = torch.randn(2048, 2048, device="cuda")
        torch.cuda.synchronize()
        t0 = time.perf_counter()
        for _ in range(3):
            a @ a
        torch.cuda.synchronize()
        dt = (time.perf_counter() - t0) / 3
        if dt > 0.5:
            raise RuntimeError(f"suspiciously slow ({dt:.2f}s) - CPU fallback?")
        return f"2048^3 matmul {dt * 1000:.0f} ms"

    def _ultralytics():
        import ultralytics
        from ultralytics import YOLO  # noqa: F401
        return ultralytics.__version__

    def _flask():
        import flask
        return flask.__version__

    def _opencv():
        import cv2
        return cv2.__version__

    def _weights():
        ws = sorted((ROOT / "weights").glob("*.pt"))
        if not ws:
            raise RuntimeError("no .pt under weights/")
        return ", ".join(f"{p.name}({p.stat().st_size / 1e6:.1f}MB)" for p in ws)

    def _dataset():
        d = ROOT / "datasets" / "smoke"
        if not d.exists():
            raise RuntimeError("datasets/smoke missing")
        n_tr = len(list((d / "images" / "train").glob("*.jpg")))
        n_va = len(list((d / "images" / "val").glob("*.jpg")))
        if n_tr == 0:
            raise RuntimeError("train split empty")
        return f"{n_tr} train / {n_va} val"

    def _yaml():
        p = ROOT / "configs" / "datasets" / "smoke.yaml"
        if not p.exists():
            raise RuntimeError("configs/datasets/smoke.yaml missing")
        import yaml
        d = yaml.safe_load(p.read_text(encoding="utf-8"))
        return f"nc={d.get('nc')} names={list((d.get('names') or {}).values())}"

    hard("python      ", _python)
    hard("torch       ", _torch)
    hard("cuda device ", _cuda)
    hard("gpu compute ", _gpu_math)
    hard("ultralytics ", _ultralytics)
    hard("flask       ", _flask)
    hard("opencv      ", _opencv)
    soft("weights     ", _weights)
    soft("dataset     ", _dataset)
    soft("data.yaml   ", _yaml)

    print("=" * 66)
    print(f"hard failures: {hard_fail}   soft warnings: {soft_fail}")
    if hard_fail or (args.strict and soft_fail):
        print("RESULT: NOT READY")
        return 1
    print("RESULT: READY")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
