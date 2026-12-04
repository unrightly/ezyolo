#!/usr/bin/env python3
"""Compare a .pt and its exported .onnx on the same image.

Uses plain onnxruntime (no ultralytics ONNX loader, which tries to
auto-install onnxruntime-gpu and hangs on offline/slow networks).

Run:  python scripts/compare_pt_onnx.py --pt runs/smoke3/weights/best.pt \
                                     --onnx runs/smoke3/weights/best.onnx \
                                     --image datasets/smoke/images/val/smoke_val_0011.jpg
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass


def letterbox(im, new=416, color=(114, 114, 114)):
    h, w = im.shape[:2]
    r = min(new / h, new / w)
    nh, nw = int(round(h * r)), int(round(w * r))
    dw, dh = (new - nw) / 2, (new - nh) / 2
    top, bottom = int(round(dh - 0.1)), int(round(dh + 0.1))
    left, right = int(round(dw - 0.1)), int(round(dw + 0.1))
    return cv2.copyMakeBorder(cv2.resize(im, (nw, nh)), top, bottom, left, right,
                              cv2.BORDER_CONSTANT, value=color), r, (left, top)


def run_onnx(path, img_path, imgsz=416, conf=0.25, iou=0.45):
    import onnxruntime as ort
    im0 = cv2.imread(str(img_path))
    if im0 is None:
        raise SystemExit(f"cannot read {img_path}")
    im, ratio, (padx, pady) = letterbox(im0, imgsz)
    x = im[:, :, ::-1].transpose(2, 0, 1)[None].astype(np.float32) / 255.0

    sess = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0]     # (1, 4+nc, N)

    pred = out[0].T                                            # (N, 4+nc)
    boxes_xywh = pred[:, :4]
    scores_all = pred[:, 4:]
    cls_ids = scores_all.argmax(1)
    confs = scores_all.max(1)

    keep = confs > conf
    boxes_xywh, cls_ids, confs = boxes_xywh[keep], cls_ids[keep], confs[keep]

    # xywh(中心) -> xyxy, 再按 letterbox 还原到原图坐标
    x1 = boxes_xywh[:, 0] - boxes_xywh[:, 2] / 2
    y1 = boxes_xywh[:, 1] - boxes_xywh[:, 3] / 2
    xyxy = np.stack([x1, y1, x1 + boxes_xywh[:, 2], y1 + boxes_xywh[:, 3]], 1)
    xyxy[:, [0, 2]] = (xyxy[:, [0, 2]] - padx) / ratio
    xyxy[:, [1, 3]] = (xyxy[:, [1, 3]] - pady) / ratio

    nms_boxes = [[float(a), float(b), float(c - a), float(d - b)] for a, b, c, d in xyxy]
    idx = cv2.dnn.NMSBoxes(nms_boxes, confs.tolist(), conf, iou)
    idx = np.array(idx).flatten() if len(idx) else np.array([], dtype=int)
    return [(int(cls_ids[i]), round(float(confs[i]), 3)) for i in idx]


def run_pt(path, img_path, imgsz=416, conf=0.25):
    from ultralytics import YOLO
    r = YOLO(str(path)).predict(source=str(img_path), imgsz=imgsz,
                                conf=conf, verbose=False)[0]
    return [(int(b.cls[0]), round(float(b.conf[0]), 3)) for b in r.boxes]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--pt", required=True)
    ap.add_argument("--onnx", required=True)
    ap.add_argument("--image", required=True)
    ap.add_argument("--imgsz", type=int, default=416)
    ap.add_argument("--conf", type=float, default=0.25)
    ap.add_argument("--iou", type=float, default=0.45)
    args = ap.parse_args()

    a = sorted(run_pt(args.pt, args.image, args.imgsz, args.conf))
    b = sorted(run_onnx(args.onnx, args.image, args.imgsz, args.conf, args.iou))

    print(f"pytorch : {len(a)}  {a}")
    print(f"onnx    : {len(b)}  {b}")

    sa, sb = {x[0] for x in a}, {x[0] for x in b}
    same = len(a) == len(b) and sa == sb
    print("\nclasses match :", "YES" if sa == sb else "NO")
    print("count  match :", "YES" if len(a) == len(b) else "NO")
    return 0 if same else 1


if __name__ == "__main__":
    raise SystemExit(main())
