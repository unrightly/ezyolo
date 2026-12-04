#!/usr/bin/env python3
"""Generate a small synthetic detection dataset to validate the training pipeline.

Classes: 0=rect, 1=circle, 2=triangle
Output layout (standard YOLO):
    datasets/smoke/images/{train,val}/*.jpg
    datasets/smoke/labels/{train,val}/*.txt
    configs/datasets/smoke.yaml   (absolute path, machine independent at runtime)

Deterministic: same seed -> identical images and labels.
"""
from __future__ import annotations

import argparse
import random
import sys
from pathlib import Path

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
CLASSES = ["rect", "circle", "triangle"]
COLORS = [
    (60, 76, 231),    # BGR red-ish
    (219, 152, 52),   # blue
    (75, 175, 76),    # green
    (42, 168, 226),   # amber
    (200, 90, 180),   # purple
]


def make_background(h: int, w: int, rng: np.random.Generator) -> np.ndarray:
    """Gradient + noise so the net cannot key on a flat colour."""
    top = rng.integers(90, 150, size=3, dtype=np.uint8)
    bottom = rng.integers(120, 200, size=3, dtype=np.uint8)
    ramp = np.linspace(0, 1, h, dtype=np.float32)[:, None, None]
    img = top[None, None, :] * (1 - ramp) + bottom[None, None, :] * ramp
    img = np.repeat(img, w, axis=1)
    noise = rng.normal(0, 6, size=(h, w, 3))
    img = np.clip(img + noise, 0, 255).astype(np.uint8)
    return img


def draw_shape(img, kind: int, cx: int, cy: int, w: int, h: int, color) -> None:
    if kind == 0:  # rect
        cv2.rectangle(img, (cx - w // 2, cy - h // 2), (cx + w // 2, cy + h // 2),
                      color, -1)
        cv2.rectangle(img, (cx - w // 2, cy - h // 2), (cx + w // 2, cy + h // 2),
                      (20, 20, 20), 2)
    elif kind == 1:  # circle
        r = min(w, h) // 2
        cv2.circle(img, (cx, cy), r, color, -1)
        cv2.circle(img, (cx, cy), r, (20, 20, 20), 2)
    else:  # triangle
        pts = np.array([
            [cx, cy - h // 2],
            [cx - w // 2, cy + h // 2],
            [cx + w // 2, cy + h // 2],
        ], dtype=np.int32)
        cv2.fillPoly(img, [pts], color)
        cv2.polylines(img, [pts], True, (20, 20, 20), 2)


def gen_one(rng: random.Random, np_rng: np.random.Generator, size: int):
    img = make_background(size, size, np_rng)
    n = rng.randint(1, 6)
    boxes = []
    for _ in range(n):
        kind = rng.randrange(len(CLASSES))
        bw = rng.randint(40, 200)
        bh = rng.randint(40, 200)
        # keep the shape fully inside the frame
        cx = rng.randint(bw // 2 + 2, size - bw // 2 - 2)
        cy = rng.randint(bh // 2 + 2, size - bh // 2 - 2)
        color = COLORS[rng.randrange(len(COLORS))]
        draw_shape(img, kind, cx, cy, bw, bh, color)
        boxes.append((kind, cx / size, cy / size, bw / size, bh / size))
    return img, boxes


def write_split(split_dir: Path, idxs, rng, np_rng, size, out_root):
    img_dir = out_root / "images" / split_dir
    lbl_dir = out_root / "labels" / split_dir
    img_dir.mkdir(parents=True, exist_ok=True)
    lbl_dir.mkdir(parents=True, exist_ok=True)

    counts = {c: 0 for c in range(len(CLASSES))}
    for i in idxs:
        img, boxes = gen_one(rng, np_rng, size)
        stem = f"smoke_{split_dir}_{i:04d}"
        cv2.imwrite(str(img_dir / f"{stem}.jpg"), img,
                    [cv2.IMWRITE_JPEG_QUALITY, 92])
        lines = []
        for kind, x, y, w, h in boxes:
            lines.append(f"{kind} {x:.6f} {y:.6f} {w:.6f} {h:.6f}")
            counts[kind] += 1
        (lbl_dir / f"{stem}.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return counts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", default="smoke")
    ap.add_argument("--total", type=int, default=60)
    ap.add_argument("--val", type=int, default=12)
    ap.add_argument("--size", type=int, default=640)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--force", action="store_true", help="overwrite existing dataset")
    args = ap.parse_args()

    out_root = ROOT / "datasets" / args.name
    if out_root.exists() and not args.force:
        print(f"[skip] {out_root} already exists (use --force to regenerate)")
    else:
        if out_root.exists():
            import shutil
            shutil.rmtree(out_root)
        rng = random.Random(args.seed)
        np_rng = np.random.default_rng(args.seed)
        all_idx = list(range(args.total))
        rng.shuffle(all_idx)
        val_idx = sorted(all_idx[:args.val])
        train_idx = sorted(all_idx[args.val:])

        c_train = write_split("train", train_idx, rng, np_rng, args.size, out_root)
        c_val = write_split("val", val_idx, rng, np_rng, args.size, out_root)

        print(f"[ok] images: {len(train_idx)} train / {len(val_idx)} val @ {args.size}x{args.size}")
        for k, name in enumerate(CLASSES):
            print(f"     {k} {name:<9} train={c_train[k]:<4} val={c_val[k]}")

    # data.yaml always (re)generated with an absolute path so training works
    # from any cwd; the relative form is kept for reference.
    cfg_dir = ROOT / "configs" / "datasets"
    cfg_dir.mkdir(parents=True, exist_ok=True)
    yaml_path = cfg_dir / f"{args.name}.yaml"
    body = (
        f"# generated by gen_smoke_dataset.py\n"
        f"path: {out_root.as_posix()}\n"
        f"train: images/train\n"
        f"val: images/val\n"
        f"nc: {len(CLASSES)}\n"
        f"names:\n" + "".join(f"  {i}: {n}\n" for i, n in enumerate(CLASSES))
    )
    yaml_path.write_text(body, encoding="utf-8")
    print(f"[ok] config: {yaml_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
