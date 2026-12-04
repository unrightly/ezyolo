#!/usr/bin/env python3
"""Export a .pt checkpoint to ONNX and verify the graph with onnxruntime.

Usage:
    python scripts/export_onnx.py --model runs/smoke3/weights/best.pt --imgsz 416
    python scripts/export_onnx.py --model weights/yolo11s.pt --imgsz 640 --dynamic
    python scripts/export_onnx.py --model weights/yolo11s.pt --opset 17 --no-simplify

Prints the output path, byte size, input/output shapes and a timed forward pass.
Exit code is 0 only if onnxruntime could load and run the exported file.
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# Ultralytics otherwise pip-installs/upgrades export deps on its own, which
# drags sympy to 1.14 and breaks torch==2.5.1. On offline boxes it just hangs.
os.environ.setdefault("YOLO_AUTOINSTALL", "false")

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model", required=True, help="path to .pt")
    ap.add_argument("--imgsz", type=int, default=416)
    ap.add_argument("--opset", type=int, default=12)
    ap.add_argument("--dynamic", action="store_true",
                    help="symbolic batch/height/width (needed for variable input)")
    ap.add_argument("--half", action="store_true", help="fp16 (GPU only)")
    ap.add_argument("--no-simplify", action="store_true",
                    help="skip onnxslim graph simplification")
    args = ap.parse_args()

    mp = Path(args.model)
    mp = mp if mp.is_absolute() else ROOT / mp
    if not mp.exists():
        print(f"[X] not found: {mp}", file=sys.stderr)
        return 1

    from ultralytics import YOLO
    print(f"exporting {mp.name} -> onnx  imgsz={args.imgsz} opset={args.opset} "
          f"dynamic={args.dynamic} half={args.half} simplify={not args.no_simplify}")
    t0 = time.perf_counter()
    out = YOLO(str(mp)).export(
        format="onnx", imgsz=args.imgsz, opset=args.opset,
        dynamic=args.dynamic, half=args.half,
        simplify=not args.no_simplify,
    )
    dt = (time.perf_counter() - t0) * 1000

    p = Path(out if isinstance(out, str) else str(out))
    print(f"\n[ok] {p.as_posix()}")
    print(f"     size     : {p.stat().st_size / 1e6:.2f} MB")
    print(f"     export   : {dt:.0f} ms")

    try:
        import numpy as np
        import onnxruntime as ort
        sess = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"])
        inp = sess.get_inputs()[0]
        outs = sess.get_outputs()
        print(f"     input    : {inp.name} {inp.shape} {inp.type}")
        for o in outs:
            print(f"     output   : {o.name} {o.shape}")
        shape = [1 if (not isinstance(d, int) or d <= 0) else d for d in inp.shape]
        x = np.random.rand(*shape).astype(np.float32)
        t1 = time.perf_counter()
        sess.run(None, {inp.name: x})
        print(f"     ort run  : {(time.perf_counter() - t1) * 1000:.1f} ms")
    except Exception as exc:  # noqa: BLE001
        print(f"[!] onnxruntime verification failed: {exc}", file=sys.stderr)
        return 2

    print("\n[verified] graph loads and runs.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
