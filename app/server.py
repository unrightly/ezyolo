#!/usr/bin/env python3
"""Local annotation workbench for YOLO datasets.

Design notes
------------
* All image bytes go through the HTTP layer, so non-ASCII paths (e.g. Chinese
  folder names) work even though cv2.imread would refuse them on Windows.
* Dataset operations are confined to <root>/datasets; the file browser is
  read-only and may look anywhere (the user asked to browse material folders).
* Labels are standard YOLO txt: "cls cx cy w h", all normalised to 0..1.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

import yaml
from flask import (Flask, abort, jsonify, render_template, request,
                   send_file, send_from_directory)

ROOT = Path(__file__).resolve().parent.parent

# Ultralytics will `pip install` missing/outdated deps on its own (e.g. it
# upgrades onnxslim during export, which drags sympy to 1.14 and breaks the
# torch==2.5.1 pin). On an offline box that just hangs. Disable it: our
# requirements.txt / wheels already contain everything.
os.environ.setdefault("YOLO_AUTOINSTALL", "false")
os.environ.setdefault("YOLO_VERBOSE", "false")
DATASETS = ROOT / "datasets"
CONFIGS = ROOT / "configs" / "datasets"
THUMB_CACHE = ROOT / "runs" / ".thumbcache"
TRASH = ROOT / ".trash"
IMG_EXTS = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".tif", ".tiff"}
RAW_OK = {".jpg", ".jpeg", ".png", ".bmp", ".webp", ".gif"}

app = Flask(__name__, static_folder="static", template_folder="templates")
app.config["MAX_CONTENT_LENGTH"] = 512 * 1024 * 1024
# Always pick up template/static edits without a restart - this is a local
# single-user tool, and stale templates are a confusing failure mode.
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
AUTH_TOKEN: str | None = None


# ---------------------------------------------------------------- auth
@app.before_request
def _auth():
    if not AUTH_TOKEN:
        return None
    if request.path.startswith("/static/"):
        return None
    tok = request.args.get("token") or request.headers.get("X-Token")
    if tok != AUTH_TOKEN:
        return jsonify({"error": "unauthorized"}), 401
    return None


# ---------------------------------------------------------------- helpers
def _safe_ds(name: str) -> Path:
    if not name or "/" in name or "\\" in name or name in (".", ".."):
        abort(400, "bad dataset name")
    d = (DATASETS / name).resolve()
    if DATASETS.resolve() not in d.parents and d != DATASETS.resolve():
        abort(400, "dataset escapes root")
    if not d.is_dir():
        abort(404, f"dataset not found: {name}")
    return d


def _splits(ds_dir: Path) -> list[str]:
    img = ds_dir / "images"
    if not img.is_dir():
        return []
    subs = sorted(p.name for p in img.iterdir() if p.is_dir())
    return subs if subs else [""]


def _split_dir(ds_dir: Path, split: str) -> Path:
    base = ds_dir / "images"
    return base / split if split else base


def _label_path(ds_dir: Path, split: str, stem: str) -> Path:
    base = ds_dir / "labels"
    d = base / split if split else base
    return d / f"{stem}.txt"


def _images(ds_dir: Path, split: str) -> list[Path]:
    d = _split_dir(ds_dir, split)
    if not d.is_dir():
        return []
    return sorted(p for p in d.iterdir() if p.suffix.lower() in IMG_EXTS)


def _read_labels(p: Path) -> list[dict]:
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
        parts = line.split()
        if len(parts) < 5:
            continue
        try:
            out.append({
                "cls": int(float(parts[0])),
                "x": float(parts[1]), "y": float(parts[2]),
                "w": float(parts[3]), "h": float(parts[4]),
            })
        except ValueError:
            continue
    return out


def _write_labels(p: Path, boxes: list[dict]) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    lines = [f"{int(b['cls'])} {b['x']:.6f} {b['y']:.6f} "
             f"{b['w']:.6f} {b['h']:.6f}" for b in boxes]
    p.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def _classes(ds_name: str, ds_dir: Path) -> list[str]:
    for cand in (CONFIGS / f"{ds_name}.yaml", ds_dir / "data.yaml"):
        if cand.exists():
            try:
                d = yaml.safe_load(cand.read_text(encoding="utf-8")) or {}
                names = d.get("names")
                if isinstance(names, dict):
                    return [names[k] for k in sorted(names, key=lambda v: int(v))]
                if isinstance(names, list):
                    return [str(n) for n in names]
            except Exception:
                pass
    # infer from labels
    mx = -1
    for split in _splits(ds_dir):
        for img in _images(ds_dir, split):
            for b in _read_labels(_label_path(ds_dir, split, img.stem)):
                mx = max(mx, b["cls"])
    return [f"class{i}" for i in range(mx + 1)] or ["class0"]


def _save_classes(ds_name: str, ds_dir: Path, names: list[str]) -> None:
    CONFIGS.mkdir(parents=True, exist_ok=True)
    p = CONFIGS / f"{ds_name}.yaml"
    body = (
        f"path: {ds_dir.as_posix()}\n"
        f"train: images/train\n"
        f"val: images/val\n"
        f"nc: {len(names)}\n"
        f"names:\n" + "".join(f"  {i}: {n}\n" for i, n in enumerate(names))
    )
    p.write_text(body, encoding="utf-8")


def _status(labels: list[dict], has_file: bool, nc: int) -> str:
    if not has_file:
        return "empty"
    if not labels:
        return "emptyfile"
    for b in labels:
        if (b["cls"] < 0 or b["cls"] >= nc or b["w"] <= 0 or b["h"] <= 0
                or b["x"] < 0 or b["x"] > 1 or b["y"] < 0 or b["y"] > 1
                or b["w"] > 1 or b["h"] > 1):
            return "invalid"
    return "labeled"


def _thumb(img: Path) -> bytes:
    import cv2
    import numpy as np
    THUMB_CACHE.mkdir(parents=True, exist_ok=True)
    st = img.stat()
    key = hashlib.sha1(f"{img.as_posix()}|{st.st_mtime_ns}|{st.st_size}"
                       .encode("utf-8")).hexdigest()[:20]
    out = THUMB_CACHE / f"{key}.jpg"
    if out.exists():
        return out.read_bytes()
    data = np.fromfile(str(img), dtype=np.uint8)
    im = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if im is None:
        raise RuntimeError(f"cannot decode {img.name}")
    h, w = im.shape[:2]
    scale = 160 / max(h, w)
    if scale < 1:
        im = cv2.resize(im, (max(1, int(w * scale)), max(1, int(h * scale))),
                        interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", im, [cv2.IMWRITE_JPEG_QUALITY, 82])
    if not ok:
        raise RuntimeError("jpeg encode failed")
    out.write_bytes(buf.tobytes())
    return buf.tobytes()


def _serve_image(img: Path):
    if img.suffix.lower() in RAW_OK:
        return send_file(img, mimetype=None, conditional=True)
    import cv2
    import numpy as np
    data = np.fromfile(str(img), dtype=np.uint8)
    im = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if im is None:
        abort(415, "cannot decode image")
    ok, buf = cv2.imencode(".jpg", im)
    return send_file(io.BytesIO(buf.tobytes()), mimetype="image/jpeg")


def _resolve_img(ds: str, split: str, name: str) -> Path:
    ds_dir = _safe_ds(ds)
    d = _split_dir(ds_dir, split)
    p = (d / name).resolve()
    if d.resolve() not in p.parents:
        abort(400, "path escapes split dir")
    if not p.exists() or p.suffix.lower() not in IMG_EXTS:
        abort(404, "image not found")
    return p


# ---------------------------------------------------------------- routes
@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/state")
def api_state():
    out = []
    if DATASETS.is_dir():
        for d in sorted(DATASETS.iterdir()):
            if not d.is_dir():
                continue
            splits = _splits(d)
            total = sum(len(_images(d, s)) for s in splits)
            names = _classes(d.name, d)
            out.append({
                "name": d.name,
                "splits": splits,
                "images": total,
                "nc": len(names),
                "names": names,
                "config": str(CONFIGS / f"{d.name}.yaml"),
            })
    machine = None
    mp = ROOT / "configs" / "machine.json"
    if mp.exists():
        try:
            machine = json.loads(mp.read_text(encoding="utf-8"))
        except Exception:
            machine = None
    return jsonify({"datasets": out, "root": ROOT.as_posix(), "machine": machine})


@app.get("/api/images")
def api_images():
    ds = request.args.get("ds", "")
    split = request.args.get("split", "train")
    flt = request.args.get("filter", "all")
    ds_dir = _safe_ds(ds)
    names = _classes(ds, ds_dir)
    nc = len(names)
    items = []
    for img in _images(ds_dir, split):
        lp = _label_path(ds_dir, split, img.stem)
        boxes = _read_labels(lp)
        st = _status(boxes, lp.exists(), nc)
        items.append({
            "name": img.name,
            "stem": img.stem,
            "split": split,
            "n": len(boxes),
            "status": st,
        })
    if flt == "unlabeled":
        items = [i for i in items if i["status"] in ("empty", "emptyfile")]
    elif flt == "labeled":
        items = [i for i in items if i["status"] == "labeled"]
    elif flt == "invalid":
        items = [i for i in items if i["status"] == "invalid"]
    return jsonify({"items": items, "classes": names, "nc": nc,
                    "splits": _splits(ds_dir)})


@app.get("/api/thumb")
def api_thumb():
    img = _resolve_img(request.args.get("ds", ""),
                       request.args.get("split", "train"),
                       request.args.get("name", ""))
    return send_file(io.BytesIO(_thumb(img)), mimetype="image/jpeg")


@app.get("/api/image")
def api_image():
    img = _resolve_img(request.args.get("ds", ""),
                       request.args.get("split", "train"),
                       request.args.get("name", ""))
    return _serve_image(img)


@app.get("/api/label")
def api_label_get():
    ds = request.args.get("ds", "")
    split = request.args.get("split", "train")
    name = request.args.get("name", "")
    ds_dir = _safe_ds(ds)
    _resolve_img(ds, split, name)
    lp = _label_path(ds_dir, split, Path(name).stem)
    boxes = _read_labels(lp)
    # sidecar holds per-box provenance (model vs hand-drawn + confidence);
    # it never touches the .txt so training data stays a clean YOLO file
    mp = lp.with_suffix(".json")
    if mp.exists():
        try:
            meta = json.loads(mp.read_text(encoding="utf-8"))
        except Exception:
            meta = []
        for i, b in enumerate(boxes):
            m = meta[i] if i < len(meta) and isinstance(meta[i], dict) else None
            if m:
                b["src"] = m.get("src") or "manual"
                if m.get("conf") is not None:
                    b["conf"] = m["conf"]
    return jsonify({
        "boxes": boxes,
        "exists": lp.exists(),
        "path": str(lp),
        "classes": _classes(ds, ds_dir),
    })


@app.post("/api/label")
def api_label_post():
    body = request.get_json(force=True) or {}
    ds = body.get("ds", "")
    split = body.get("split", "train")
    name = body.get("name", "")
    boxes = body.get("boxes") or []
    ds_dir = _safe_ds(ds)
    _resolve_img(ds, split, name)
    lp = _label_path(ds_dir, split, Path(name).stem)
    clean, meta = [], []
    for b in boxes:
        clean.append({
            "cls": int(b["cls"]),
            "x": min(max(float(b["x"]), 0.0), 1.0),
            "y": min(max(float(b["y"]), 0.0), 1.0),
            "w": min(max(float(b["w"]), 0.0), 1.0),
            "h": min(max(float(b["h"]), 0.0), 1.0),
        })
        entry = {"src": b.get("src") or "manual"}
        if b.get("conf") is not None:
            entry["conf"] = round(float(b["conf"]), 3)
        meta.append(entry)

    _write_labels(lp, clean)

    mp = lp.with_suffix(".json")
    if any(m["src"] == "model" for m in meta):
        mp.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    elif mp.exists():
        mp.unlink(missing_ok=True)

    return jsonify({"ok": True, "n": len(clean), "path": str(lp)})


@app.get("/api/label_all")
def api_label_all():
    """Used by 'copy previous image labels' helper."""
    ds = request.args.get("ds", "")
    split = request.args.get("split", "train")
    name = request.args.get("name", "")
    ds_dir = _safe_ds(ds)
    _resolve_img(ds, split, name)
    lp = _label_path(ds_dir, split, Path(name).stem)
    return jsonify({"boxes": _read_labels(lp)})


@app.post("/api/classes")
def api_classes():
    body = request.get_json(force=True) or {}
    ds = body.get("ds", "")
    names = [str(n).strip() or f"class{i}" for i, n in enumerate(body.get("names") or [])]
    if not names:
        abort(400, "names empty")
    ds_dir = _safe_ds(ds)
    _save_classes(ds, ds_dir, names)
    return jsonify({"ok": True, "nc": len(names), "names": names})


@app.get("/api/stats")
def api_stats():
    ds = request.args.get("ds", "")
    ds_dir = _safe_ds(ds)
    names = _classes(ds, ds_dir)
    nc = len(names)
    per_class = [0] * nc
    sizes = []
    split_counts = {}
    status_counts = {"labeled": 0, "empty": 0, "emptyfile": 0, "invalid": 0}
    for split in _splits(ds_dir):
        imgs = _images(ds_dir, split)
        split_counts[split or "flat"] = len(imgs)
        for img in imgs:
            lp = _label_path(ds_dir, split, img.stem)
            boxes = _read_labels(lp)
            status_counts[_status(boxes, lp.exists(), nc)] += 1
            for b in boxes:
                if 0 <= b["cls"] < nc:
                    per_class[b["cls"]] += 1
                    sizes.append([round(b["w"] * 1000), round(b["h"] * 1000)])
    return jsonify({
        "classes": names, "per_class": per_class, "splits": split_counts,
        "status": status_counts, "total_boxes": sum(per_class),
        "sizes_permille": sizes[:5000],
    })


# ------------------------------------------------------- material browser
@app.post("/api/prelabel")
def api_prelabel():
    """Run a model over images and turn predictions into draft YOLO labels."""
    body = request.get_json(force=True) or {}
    ds = body.get("ds", "")
    split = body.get("split", "train")
    ds_dir = _safe_ds(ds)
    model_arg = (body.get("model") or "").strip()
    if not model_arg:
        return jsonify({"ok": False, "error": "未选择模型"}), 400
    mp = Path(model_arg)
    mp = mp if mp.is_absolute() else ROOT / mp
    if not mp.exists():
        return jsonify({"ok": False, "error": f"权重不存在: {mp}"}), 400

    try:
        conf = max(0.01, min(0.99, float(body.get("conf", 0.25))))
        iou = max(0.01, min(0.99, float(body.get("iou", 0.45))))
        imgsz = max(64, min(2048, int(body.get("imgsz", 416))))
    except (TypeError, ValueError):
        return jsonify({"ok": False, "error": "参数不合法"}), 400

    ds_names = _classes(ds, ds_dir)
    nc = len(ds_names)
    overwrite = bool(body.get("overwrite", False))

    try:
        model = _get_model(str(mp))
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": f"模型加载失败: {str(exc)[:200]}"}), 500

    model_names = getattr(model, "names", {}) or {}
    model_nc = len(model_names)

    def to_boxes(res):
        h, w = res.orig_shape
        out, dropped = [], 0
        for b in res.boxes:
            cls = int(b.cls[0])
            if cls < 0 or cls >= nc:
                dropped += 1
                continue
            x1, y1, x2, y2 = [float(v) for v in b.xyxy[0].tolist()]
            out.append({
                "cls": cls,
                "x": round((x1 + x2) / 2 / w, 6),
                "y": round((y1 + y2) / 2 / h, 6),
                "w": round(max(0.0, (x2 - x1) / w), 6),
                "h": round(max(0.0, (y2 - y1) / h), 6),
                "src": "model",
                "conf": round(float(b.conf[0]), 3),
            })
        return out, dropped

    mode = body.get("mode", "single")
    warn = None
    if model_nc != nc:
        warn = (f"模型 {model_nc} 类，数据集 {nc} 类：按编号对齐，"
                f"越界的预测会被丢弃")

    if mode == "single":
        name = body.get("name", "")
        img = _resolve_img(ds, split, name)
        try:
            res = model.predict(source=str(img), conf=conf, iou=iou,
                                imgsz=imgsz, verbose=False)[0]
        except Exception as exc:  # noqa: BLE001
            return jsonify({"ok": False, "error": f"推理失败: {str(exc)[:200]}"}), 500
        boxes, dropped = to_boxes(res)
        return jsonify({"ok": True, "boxes": boxes, "dropped": dropped,
                        "model_nc": model_nc, "ds_nc": nc, "warn": warn})

    # ---- batch mode
    LIMIT = 3000
    targets = []
    for img in _images(ds_dir, split):
        lp = _label_path(ds_dir, split, img.stem)
        if lp.exists() and not overwrite:
            continue
        targets.append(img)
    capped = len(targets) > LIMIT
    targets = targets[:LIMIT]

    written = 0
    empty = 0
    dropped_total = 0
    errors = []
    CHUNK = 16
    for i in range(0, len(targets), CHUNK):
        chunk = targets[i:i + CHUNK]
        try:
            results = model.predict(source=[str(p) for p in chunk], conf=conf,
                                    iou=iou, imgsz=imgsz, verbose=False)
        except Exception as exc:  # noqa: BLE001
            errors.append(str(exc)[:120])
            continue
        for img, res in zip(chunk, results):
            boxes, dropped = to_boxes(res)
            dropped_total += dropped
            lp = _label_path(ds_dir, split, img.stem)
            _write_labels(lp, boxes)
            mp = lp.with_suffix(".json")
            if boxes:
                mp.write_text(json.dumps(
                    [{"src": "model", "conf": b["conf"]} for b in boxes],
                    ensure_ascii=False), encoding="utf-8")
            elif mp.exists():
                mp.unlink(missing_ok=True)
            written += 1
            if not boxes:
                empty += 1

    return jsonify({
        "ok": True, "mode": "batch",
        "candidates": len(targets), "written": written, "empty": empty,
        "dropped": dropped_total, "truncated": capped,
        "errors": errors[:3],
        "model_nc": model_nc, "ds_nc": nc, "warn": warn,
    })


@app.get("/api/browse")
def api_browse():
    raw = request.args.get("path") or str(Path.home())
    recursive = request.args.get("recursive") in ("1", "true", "yes")
    p = Path(raw)
    if not p.is_absolute():
        abort(400, "absolute path required")
    if not p.is_dir():
        abort(404, f"not a directory: {p}")

    dirs, files = [], []
    try:
        if recursive:
            # whole tree: the user points at a folder and gets every image under it
            count = 0
            for e in sorted(p.rglob("*"), key=lambda x: str(x).lower()):
                if count >= 5000:
                    break
                try:
                    if e.is_file() and e.suffix.lower() in IMG_EXTS:
                        files.append({
                            "name": e.relative_to(p).as_posix(),
                            "path": e.as_posix(),
                            "size": e.stat().st_size,
                        })
                        count += 1
                except (OSError, ValueError):
                    continue
        else:
            for e in sorted(p.iterdir(), key=lambda x: x.name.lower()):
                try:
                    if e.is_dir():
                        dirs.append({"name": e.name, "path": e.as_posix()})
                    elif e.suffix.lower() in IMG_EXTS:
                        files.append({
                            "name": e.name, "path": e.as_posix(),
                            "size": e.stat().st_size,
                        })
                except OSError:
                    continue
    except PermissionError:
        abort(403, f"permission denied: {p}")
    return jsonify({"path": p.as_posix(), "parent": p.parent.as_posix(),
                    "recursive": recursive,
                    "dirs": dirs[:500], "files": files[:5000],
                    "file_total": len(files)})


@app.post("/api/import")
def api_import():
    body = request.get_json(force=True) or {}
    ds = body.get("ds", "")
    split = body.get("split", "train")
    srcs = body.get("paths") or []
    ds_dir = _safe_ds(ds)
    dst = _split_dir(ds_dir, split)
    dst.mkdir(parents=True, exist_ok=True)
    copied, skipped = 0, 0
    for s in srcs:
        sp = Path(s)
        if not sp.is_file() or sp.suffix.lower() not in IMG_EXTS:
            skipped += 1
            continue
        target = dst / sp.name
        if target.exists():
            skipped += 1
            continue
        shutil.copy2(sp, target)
        copied += 1
    return jsonify({"ok": True, "copied": copied, "skipped": skipped})


@app.post("/api/upload")
def api_upload():
    ds = request.form.get("ds", "")
    split = request.form.get("split", "train")
    ds_dir = _safe_ds(ds)
    dst = _split_dir(ds_dir, split)
    dst.mkdir(parents=True, exist_ok=True)
    saved, skipped = 0, 0
    for f in request.files.getlist("files"):
        name = Path(f.filename or "").name
        if not name or Path(name).suffix.lower() not in IMG_EXTS:
            skipped += 1
            continue
        target = dst / name
        if target.exists():
            skipped += 1
            continue
        f.save(target)
        saved += 1
    return jsonify({"ok": True, "saved": saved, "skipped": skipped})


@app.post("/api/dataset")
def api_dataset_create():
    body = request.get_json(force=True) or {}
    name = (body.get("name") or "").strip()
    names = [str(n).strip() or f"class{i}" for i, n in enumerate(body.get("names") or [])]
    if not name:
        abort(400, "name required")
    d = DATASETS / name
    if d.exists():
        abort(409, "dataset already exists")
    for split in ("train", "val"):
        (d / "images" / split).mkdir(parents=True, exist_ok=True)
        (d / "labels" / split).mkdir(parents=True, exist_ok=True)
    _save_classes(name, d, names or ["class0"])
    return jsonify({"ok": True, "name": name})


@app.get("/api/datasets")
def api_datasets():
    """Full inventory used by the management dialog."""
    out = []
    if DATASETS.is_dir():
        for d in sorted(DATASETS.iterdir()):
            if not d.is_dir():
                continue
            splits = _splits(d)
            total = sum(len(_images(d, s)) for s in splits)
            names = _classes(d.name, d)
            out.append({
                "name": d.name,
                "images": total,
                "nc": len(names),
                "splits": splits,
                "bytes": sum(f.stat().st_size for f in d.rglob("*") if f.is_file()),
            })
    return jsonify({"datasets": out})


@app.post("/api/dataset/delete")
def api_dataset_delete():
    """Move a dataset (and its yaml) into <root>/.trash - never a hard delete."""
    import datetime
    body = request.get_json(force=True) or {}
    name = (body.get("name") or "").strip()
    confirm = (body.get("confirm") or "").strip()
    if not name:
        abort(400, "name required")
    if confirm != name:
        abort(400, "confirmation mismatch: type the dataset name exactly")
    ds_dir = _safe_ds(name)

    TRASH.mkdir(parents=True, exist_ok=True)
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")
    dest = TRASH / f"{name}_{ts}"
    shutil.move(str(ds_dir), str(dest))

    cfg = CONFIGS / f"{name}.yaml"
    if cfg.exists():
        shutil.move(str(cfg), str(TRASH / f"{name}_{ts}.yaml"))

    return jsonify({"ok": True, "trash": str(dest)})


# ================================================= models & training control
WEIGHTS = ROOT / "weights"
MODELS_CFG = ROOT / "configs" / "models.json"
YOLO_EXE = ROOT / ".venv" / "Scripts" / "yolo.exe"

_JOBS: dict[str, dict] = {}
_JOBS_LOCK = threading.Lock()
_TRAIN: dict = {"proc": None, "log": None, "run_dir": None, "cfg": None,
                "started": None, "cmd": None}


def _jset(job_id: str, **kw) -> None:
    with _JOBS_LOCK:
        _JOBS.setdefault(job_id, {}).update(kw)


def _source_tag(url: str) -> str:
    if "hf-mirror.com" in url:
        return "hf-mirror"
    if "ghproxy.net" in url:
        return "ghproxy"
    if "gh-proxy.com" in url:
        return "gh-proxy"
    return "direct"


def _load_models_cfg() -> dict:
    if not MODELS_CFG.exists():
        abort(500, "configs/models.json missing")
    return json.loads(MODELS_CFG.read_text(encoding="utf-8"))


def _weight_path(fam: dict, size: str) -> Path:
    return WEIGHTS / fam["file"].format(s=size)


@app.get("/models")
def page_models():
    return render_template("models.html")


@app.get("/train")
def page_train():
    return render_template("train.html")


@app.get("/api/models")
def api_models():
    cfg = _load_models_cfg()
    fams = []
    for key, fam in cfg["families"].items():
        sizes = []
        for s in fam["sizes"]:
            p = _weight_path(fam, s)
            sizes.append({
                "size": s,
                "params_m": (fam.get("params_m") or {}).get(s),
                "downloaded": p.exists(),
                "bytes": p.stat().st_size if p.exists() else 0,
                "file": p.name,
            })
        fams.append({
            "key": key,
            "label": fam["label"],
            "license": fam["license"],
            "note": fam.get("note", ""),
            "default_size": fam.get("default_size"),
            "sizes": sizes,
        })
    machine = None
    mp = ROOT / "configs" / "machine.json"
    if mp.exists():
        try:
            machine = json.loads(mp.read_text(encoding="utf-8"))
        except Exception:
            machine = None
    return jsonify({"families": fams, "machine": machine,
                    "weights_dir": str(WEIGHTS)})


def _verify_weight(p: Path) -> dict:
    """Load the file with ultralytics; this catches truncated / wrong-format files."""
    try:
        from ultralytics import YOLO
        m = YOLO(str(p))
        names = m.names
        return {
            "task": getattr(m, "task", None),
            "nc": len(names),
            "names": list(names.values()) if isinstance(names, dict) else list(names),
            "params_m": round(sum(x.numel() for x in m.model.parameters()) / 1e6, 2),
        }
    except Exception as exc:  # noqa: BLE001
        return {"warn": f"文件已下载但加载校验失败: {str(exc)[:160]}"}


def _download_worker(job_id: str, fam: dict, size: str) -> None:
    import requests
    dest = _weight_path(fam, size)
    tmp = dest.with_suffix(".part")
    errors = []
    for url in fam["sources"]:
        url = url.format(s=size)
        tag = _source_tag(url)
        try:
            _jset(job_id, state="downloading", source=tag,
                  bytes=0, total=0, pct=0, error=None)
            with requests.get(url, stream=True, timeout=(15, 120)) as r:
                r.raise_for_status()
                total = int(r.headers.get("Content-Length") or 0)
                _jset(job_id, total=total)
                got = 0
                with open(tmp, "wb") as f:
                    for chunk in r.iter_content(1 << 20):
                        if not chunk:
                            continue
                        f.write(chunk)
                        got += len(chunk)
                        _jset(job_id, bytes=got,
                              pct=int(got * 100 / total) if total else 0)
            head = tmp.open("rb").read(2)
            if tmp.stat().st_size < 1_000_000 or head != b"PK":
                raise RuntimeError(f"payload check failed (size={tmp.stat().st_size}, magic={head!r})")
            tmp.replace(dest)
            _jset(job_id, state="verifying", pct=100)
            info = _verify_weight(dest)
            _jset(job_id, state="done", finished=time.time(), **info)
            return
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{tag}: {str(exc)[:120]}")
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass
    _jset(job_id, state="error", finished=time.time(),
          error=" | ".join(errors)[-500:])


@app.post("/api/models/download")
def api_models_download():
    body = request.get_json(force=True) or {}
    family = body.get("family")
    size = body.get("size")
    cfg = _load_models_cfg()
    if family not in cfg["families"]:
        abort(400, "unknown family")
    fam = cfg["families"][family]
    if size not in fam["sizes"]:
        abort(400, "unknown size")
    job_id = f"{family}-{size}-{int(time.time() * 1000)}"
    _jset(job_id, id=job_id, family=family, size=size,
          file=_weight_path(fam, size).name, state="pending",
          pct=0, bytes=0, total=0, started=time.time())
    threading.Thread(target=_download_worker, args=(job_id, fam, size),
                     daemon=True).start()
    return jsonify({"ok": True, "job": job_id})


@app.post("/api/models/upload")
def api_models_upload():
    f = request.files.get("file")
    if not f or not f.filename:
        abort(400, "no file")
    name = Path(f.filename).name
    if not name.lower().endswith(".pt"):
        abort(400, "only .pt files are accepted")
    WEIGHTS.mkdir(parents=True, exist_ok=True)
    dest = WEIGHTS / name
    f.save(dest)
    if dest.stat().st_size < 1_000_000:
        dest.unlink(missing_ok=True)
        abort(400, "file too small to be a YOLO weight")
    info = _verify_weight(dest)
    return jsonify({"ok": True, "file": name,
                    "bytes": dest.stat().st_size, **info})


@app.get("/dataset")
def page_dataset():
    return render_template("dataset.html")


@app.get("/infer")
def page_infer():
    return render_template("infer.html")


@app.get("/api/nav")
def api_nav():
    """Small helper so every page can render the same nav consistently."""
    return jsonify({"ok": True})


def _fingerprint(p: Path) -> int | None:
    """Perceptual fingerprint that survives resize/recompress.

    Plain dHash is useless here: on images with a smooth background gradient
    the horizontal differences are dominated by the gradient, so unrelated
    photos collide. High-pass first (subtract a heavy blur), then dHash the
    residual, so only the *content* contributes bits.
    """
    import cv2
    import numpy as np
    data = np.fromfile(str(p), dtype=np.uint8)
    im = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
    if im is None:
        return None
    im = cv2.resize(im, (64, 64), interpolation=cv2.INTER_AREA).astype(np.float32)
    hp = im - cv2.GaussianBlur(im, (0, 0), 8)
    hp = cv2.resize(hp, (17, 16), interpolation=cv2.INTER_AREA)
    bits = 0
    for v in (hp[:, 1:] > hp[:, :-1]).flatten():
        bits = (bits << 1) | int(v)
    return bits


DUP_HAMMING = 6          # out of 256 bits (2.3%) - near-identical only


def _hamming(a: int, b: int) -> int:
    return bin(a ^ b).count("1")


@app.post("/api/scan")
def api_scan():
    """Dataset health check: what will silently ruin a training run."""
    body = request.get_json(force=True) or {}
    ds = body.get("ds", "")
    ds_dir = _safe_ds(ds)
    names = _classes(ds, ds_dir)
    nc = len(names)

    issues = {"missing_label": [], "empty_label": [], "bad_class": [],
              "bad_coord": [], "tiny_box": [], "extreme_aspect": [],
              "duplicate": [], "corrupt": []}
    widths, heights = [], []
    hashes = []
    total = 0
    LIMIT = 5000

    for split in _splits(ds_dir):
        for img in _images(ds_dir, split):
            if total >= LIMIT:
                break
            total += 1
            lp = _label_path(ds_dir, split, img.stem)
            boxes = _read_labels(lp)
            item = {"split": split, "name": img.name}

            if not lp.exists():
                issues["missing_label"].append(item)
            elif not boxes:
                issues["empty_label"].append(item)

            bad = set()
            for b in boxes:
                if not (0 <= b["cls"] < nc):
                    bad.add("bad_class")
                x1, y1 = b["x"] - b["w"] / 2, b["y"] - b["h"] / 2
                x2, y2 = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2
                if (b["w"] <= 0 or b["h"] <= 0 or x1 < -0.001 or y1 < -0.001
                        or x2 > 1.001 or y2 > 1.001):
                    bad.add("bad_coord")
                if 0 < b["w"] * b["h"] < 0.0002:
                    bad.add("tiny_box")
                if b["w"] > 0 and b["h"] > 0:
                    ratio = b["w"] / b["h"]
                    if ratio > 8 or ratio < 0.125:
                        bad.add("extreme_aspect")
            for k in bad:
                issues[k].append(dict(item))
            if boxes:
                widths.append(round(sum(b["w"] for b in boxes) / len(boxes), 4))
                heights.append(round(sum(b["h"] for b in boxes) / len(boxes), 4))

            h = _fingerprint(img)
            if h is None:
                issues["corrupt"].append(dict(item))
            else:
                hashes.append((h, img.name, split))

    # duplicate detection (hamming distance <= 4 on 64-bit dhash)
    seen = set()
    for i in range(len(hashes)):
        if i in seen:
            continue
        group = [hashes[i][1]]
        for j in range(i + 1, len(hashes)):
            if j in seen:
                continue
            if _hamming(hashes[i][0], hashes[j][0]) <= DUP_HAMMING:
                group.append(hashes[j][1])
                seen.add(j)
        if len(group) > 1:
            seen.add(i)
            issues["duplicate"].append({"split": hashes[i][2], "names": group[:20]})

    counts = {k: len(v) for k, v in issues.items()}
    return jsonify({
        "dataset": ds,
        "total": total,
        "truncated": total >= LIMIT,
        "classes": names,
        "counts": counts,
        "issues": {k: v[:50] for k, v in issues.items()},
    })


_INFER_CACHE: dict = {}


def _get_model(path: str):
    from ultralytics import YOLO
    p = Path(path)
    key = (str(p), p.stat().st_mtime_ns)
    cached = _INFER_CACHE.get("m")
    if cached and cached[0] == key:
        return cached[1]
    m = YOLO(str(p))
    _INFER_CACHE["m"] = (key, m)
    return m


@app.post("/api/infer")
def api_infer():
    f = request.files.get("image")
    if not f:
        abort(400, "no image")
    model_path = request.form.get("model", "")
    mp = Path(model_path)
    mp = mp if mp.is_absolute() else ROOT / mp
    if not mp.exists():
        abort(400, f"权重不存在: {mp}")
    try:
        conf = max(0.01, min(0.99, float(request.form.get("conf", 0.25))))
        iou = max(0.01, min(0.99, float(request.form.get("iou", 0.45))))
        imgsz = max(64, min(2048, int(request.form.get("imgsz", 416))))
    except ValueError:
        abort(400, "bad numeric parameter")

    tmpdir = ROOT / "runs" / ".infer"
    tmpdir.mkdir(parents=True, exist_ok=True)
    tmp = tmpdir / f"in_{int(time.time() * 1000)}.jpg"
    f.save(tmp)
    try:
        model = _get_model(str(mp))
        t0 = time.perf_counter()
        res = model.predict(source=str(tmp), conf=conf, iou=iou,
                            imgsz=imgsz, verbose=False)[0]
        dt = (time.perf_counter() - t0) * 1000
        h, w = res.orig_shape
        names = res.names
        dets = []
        for b in res.boxes:
            x1, y1, x2, y2 = [float(v) for v in b.xyxy[0].tolist()]
            dets.append({
                "cls": int(b.cls[0]),
                "name": str(names.get(int(b.cls[0]), b.cls[0])),
                "conf": round(float(b.conf[0]), 4),
                "x": round((x1 + x2) / 2 / w, 6),
                "y": round((y1 + y2) / 2 / h, 6),
                "w": round((x2 - x1) / w, 6),
                "h": round((y2 - y1) / h, 6),
            })
        dets.sort(key=lambda d: -d["conf"])
        per_class: dict[str, int] = {}
        for d in dets:
            per_class[d["name"]] = per_class.get(d["name"], 0) + 1
        return jsonify({"ok": True, "width": w, "height": h,
                        "ms": round(dt, 1), "count": len(dets),
                        "detections": dets, "per_class": per_class,
                        "model": mp.name})
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


_EXPORT_LOCK = threading.Lock()


def torch_cuda_ok() -> bool:
    try:
        import torch
        return bool(torch.cuda.is_available())
    except Exception:
        return False


@app.post("/api/export")
def api_export():
    """Export a .pt to ONNX and prove the graph actually runs."""
    body = request.get_json(force=True) or {}
    model = (body.get("model") or "").strip()
    if not model:
        return jsonify({"ok": False, "error": "model required"}), 400
    mp = Path(model)
    mp = mp if mp.is_absolute() else ROOT / mp
    if not mp.exists():
        return jsonify({"ok": False, "error": f"权重不存在: {mp}"}), 400

    def ival(name, default, lo, hi):
        try:
            return max(lo, min(hi, int(body.get(name, default))))
        except (TypeError, ValueError):
            return default

    imgsz = ival("imgsz", 416, 64, 2048)
    opset = ival("opset", 12, 11, 20)
    simplify = bool(body.get("simplify", True))
    dynamic = bool(body.get("dynamic", False))
    half = bool(body.get("half", False))
    if half and not torch_cuda_ok():
        half = False

    got = _EXPORT_LOCK.acquire(timeout=180)
    if not got:
        return jsonify({"ok": False, "error": "另一个导出正在进行"}), 409
    try:
        from ultralytics import YOLO
        m = YOLO(str(mp))
        t0 = time.perf_counter()
        out = m.export(format="onnx", imgsz=imgsz, opset=opset,
                       simplify=simplify, dynamic=dynamic, half=half)
        dt = (time.perf_counter() - t0) * 1000
    except Exception as exc:  # noqa: BLE001
        return jsonify({"ok": False, "error": str(exc)[:600]}), 500
    finally:
        _EXPORT_LOCK.release()

    p = Path(out if isinstance(out, str) else str(out))
    if not p.exists():
        return jsonify({"ok": False, "error": f"导出未生成文件: {out}"}), 500

    # runtime proof: load with onnxruntime and run one forward pass
    try:
        import numpy as np
        import onnxruntime as ort
        sess = ort.InferenceSession(str(p), providers=["CPUExecutionProvider"])
        inp = sess.get_inputs()[0]
        shape = [1 if (not isinstance(d, int) or d <= 0) else d for d in inp.shape]
        x = np.random.rand(*shape).astype(np.float32)
        t1 = time.perf_counter()
        outs = sess.run(None, {inp.name: x})
        ort_ms = (time.perf_counter() - t1) * 1000
        verify = {
            "input": {"name": inp.name, "shape": list(inp.shape), "type": inp.type},
            "outputs": [{"name": o.name, "shape": list(o.shape)}
                        for o in sess.get_outputs()],
            "output_count": len(outs),
            "ort_ms": round(ort_ms, 1),
            "providers": sess.get_providers(),
        }
    except Exception as exc:  # noqa: BLE001
        verify = {"warn": f"文件已生成但 onnxruntime 加载失败: {str(exc)[:300]}"}

    return jsonify({
        "ok": True,
        "path": p.as_posix(),
        "file": p.name,
        "bytes": p.stat().st_size,
        "export_ms": round(dt, 1),
        "imgsz": imgsz, "opset": opset,
        "simplify": simplify, "dynamic": dynamic, "half": half,
        "verify": verify,
    })


@app.post("/api/weights/delete")
def api_weights_delete():
    """Move one or many .pt files into .trash - never a hard delete.

    Accepts {"path": "..."} or {"paths": ["...", "..."]}. Each path is
    validated independently, so one bad entry does not block the batch.
    """
    import datetime
    body = request.get_json(force=True) or {}
    raw = body.get("paths")
    if not isinstance(raw, list) or not raw:
        single = (body.get("path") or "").strip()
        raw = [single] if single else []
    if not raw:
        abort(400, "path or paths required")

    roots = [WEIGHTS.resolve(), (ROOT / "runs").resolve()]
    TRASH.mkdir(parents=True, exist_ok=True)
    ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S")

    deleted, errors = [], []
    for item in raw[:200]:
        if not isinstance(item, str) or not item.strip():
            errors.append({"path": str(item), "error": "empty path"})
            continue
        p = Path(item.strip())
        if not p.is_absolute():
            p = ROOT / p
        try:
            p = p.resolve()
        except Exception:  # noqa: BLE001
            errors.append({"path": item, "error": "bad path"})
            continue
        if not any(r == p.parent or r in p.parents for r in roots):
            errors.append({"path": item, "error": "outside project weights/runs"})
            continue
        if not p.is_file() or p.suffix.lower() != ".pt":
            errors.append({"path": item, "error": "not a .pt file"})
            continue
        dest = TRASH / f"{p.stem}_{ts}{p.suffix}"
        n = 1
        while dest.exists():
            dest = TRASH / f"{p.stem}_{ts}_{n}{p.suffix}"
            n += 1
        try:
            shutil.move(str(p), str(dest))
            deleted.append({"name": p.name, "trash": str(dest)})
        except Exception as exc:  # noqa: BLE001
            errors.append({"path": item, "error": str(exc)[:120]})

    return jsonify({"ok": True, "deleted": deleted, "errors": errors,
                    "count": len(deleted)})


@app.get("/api/weights")
def api_weights():
    out = []
    if WEIGHTS.is_dir():
        for p in sorted(WEIGHTS.glob("*.pt")):
            out.append({
                "name": p.name,
                "bytes": p.stat().st_size,
                "path": p.as_posix(),
            })
    # trained checkpoints are equally valid starting points (fine-tune / infer).
    # newest first, so the UI default lands on the most recent run.
    runs = ROOT / "runs"
    if runs.is_dir():
        dirs = [d for d in runs.iterdir() if d.is_dir()]
        dirs.sort(key=lambda d: d.stat().st_mtime, reverse=True)
        for d in dirs:
            bp = d / "weights" / "best.pt"
            if bp.exists():
                out.append({
                    "name": f"{d.name}/best.pt",
                    "bytes": bp.stat().st_size,
                    "path": bp.as_posix(),
                })
    return jsonify({"weights": out})


@app.get("/api/models/job")
def api_models_job():
    jid = request.args.get("id", "")
    with _JOBS_LOCK:
        job = dict(_JOBS.get(jid) or {})
    if not job:
        abort(404, "unknown job")
    return jsonify(job)


# ------------------------------------------------------------------ training
def _read_series(run_dir: Path) -> list[dict]:
    p = run_dir / "results.csv"
    if not p.exists():
        return []
    import csv
    out = []
    with p.open(encoding="utf-8", errors="replace") as f:
        for r in csv.DictReader(f):
            def num(k):
                try:
                    return float(r.get(k) or 0)
                except ValueError:
                    return 0.0
            out.append({
                "epoch": int(num("epoch")),
                "mAP50": num("metrics/mAP50(B)"),
                "mAP50_95": num("metrics/mAP50-95(B)"),
                "box": num("train/box_loss"),
                "cls": num("train/cls_loss"),
                "dfl": num("train/dfl_loss"),
            })
    return out


def _tail(path: Path, lines: int = 120) -> str:
    if not path or not path.exists():
        return ""
    try:
        with path.open("rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 200_000))
            raw = f.read().decode("utf-8", errors="replace")
    except Exception:
        return ""
    raw = raw.replace("\r\n", "\n").replace("\r", "\n")
    # ultralytics writes ANSI colour/progress codes; they render as garbage in HTML
    raw = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", raw)
    keep = [ln.rstrip() for ln in raw.split("\n") if ln.strip()]
    return "\n".join(keep[-lines:])


@app.post("/api/train/start")
def api_train_start():
    body = request.get_json(force=True) or {}
    model = (body.get("model") or "").strip()
    data = (body.get("data") or "").strip()
    if not model or not data:
        abort(400, "model and data are required")
    mp = Path(model)
    mp = mp if mp.is_absolute() else ROOT / mp
    dp = Path(data)
    dp = dp if dp.is_absolute() else ROOT / dp
    if not mp.exists():
        abort(400, f"权重不存在: {mp}")
    if not dp.exists():
        abort(400, f"data.yaml 不存在: {dp}")
    if _TRAIN.get("proc") and _TRAIN["proc"].poll() is None:
        abort(409, "已有训练在跑")

    def ival(name, default, lo, hi):
        try:
            v = int(body.get(name, default))
        except (TypeError, ValueError):
            v = default
        return max(lo, min(hi, v))

    imgsz = ival("imgsz", 416, 64, 2048)
    epochs = ival("epochs", 100, 1, 5000)
    patience = ival("patience", 20, 0, 5000)
    workers = ival("workers", 2, 0, 32)
    device = str(body.get("device", "0"))
    try:
        batch = int(body.get("batch", 16))
    except (TypeError, ValueError):
        batch = 16
    if batch != -1:
        batch = max(1, min(512, batch))
    name = (body.get("name") or "").strip()
    if not name:
        name = "train_" + time.strftime("%m%d_%H%M%S")
    if "/" in name or "\\" in name or name in (".", ".."):
        abort(400, "bad run name")

    if not YOLO_EXE.exists():
        abort(500, ".venv\\Scripts\\yolo.exe missing")

    project = (ROOT / "runs").as_posix()
    cmd = [
        str(YOLO_EXE), "detect", "train",
        f"model={mp.as_posix()}",
        f"data={dp.as_posix()}",
        f"imgsz={imgsz}", f"batch={batch}", f"epochs={epochs}",
        f"patience={patience}", f"workers={workers}", f"device={device}",
        f"project={project}", f"name={name}", "exist_ok=True",
    ]
    log_path = ROOT / "runs" / f"{name}.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    lf = open(log_path, "w", encoding="utf-8", errors="replace")
    proc = subprocess.Popen(
        cmd, cwd=str(ROOT), stdout=lf, stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0),
    )
    _TRAIN.update({
        "proc": proc, "log": log_path, "run_dir": Path(project) / name,
        "started": time.time(), "cmd": cmd, "lf": lf,
        "cfg": {"model": str(mp), "data": str(dp), "imgsz": imgsz,
                "batch": batch, "epochs": epochs, "patience": patience,
                "workers": workers, "device": device, "name": name},
    })
    return jsonify({"ok": True, "name": name, "pid": proc.pid,
                    "log": str(log_path)})


@app.get("/api/train/status")
def api_train_status():
    proc = _TRAIN.get("proc")
    running = bool(proc) and proc.poll() is None
    rc = None if running else (proc.returncode if proc else None)
    run_dir = _TRAIN.get("run_dir")
    series = _read_series(run_dir) if run_dir else []
    return jsonify({
        "running": running,
        "exit_code": rc,
        "cfg": _TRAIN.get("cfg"),
        "log": str(_TRAIN.get("log") or ""),
        "tail": _tail(_TRAIN.get("log")),
        "series": series[-600:],
        "latest": series[-1] if series else None,
        "elapsed": round(time.time() - _TRAIN["started"], 1) if _TRAIN.get("started") else None,
    })


@app.post("/api/train/stop")
def api_train_stop():
    proc = _TRAIN.get("proc")
    if not proc or proc.poll() is not None:
        return jsonify({"ok": True, "note": "not running"})
    try:
        subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                       capture_output=True, timeout=20)
    except Exception as exc:  # noqa: BLE001
        abort(500, f"kill failed: {exc}")
    return jsonify({"ok": True, "killed": proc.pid})


@app.get("/api/train/curve")
def api_train_curve():
    name = request.args.get("name", "")
    if not name or "/" in name or "\\" in name or name in (".", ".."):
        abort(400, "bad run name")
    d = ROOT / "runs" / name
    if not d.is_dir():
        abort(404, "run not found")
    return jsonify({"name": name, "series": _read_series(d)})


@app.get("/api/train/runs")
def api_train_runs():
    runs = []
    base = ROOT / "runs"
    if base.is_dir():
        for d in sorted(base.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if not d.is_dir():
                continue
            series = _read_series(d)
            if not series:
                continue
            best = max(series, key=lambda s: s["mAP50"])
            runs.append({
                "name": d.name,
                "epochs": len(series),
                "best_mAP50": round(best["mAP50"], 4),
                "best_epoch": best["epoch"],
                "last_mAP50": round(series[-1]["mAP50"], 4),
                "has_weights": (d / "weights" / "best.pt").exists(),
                "mtime": d.stat().st_mtime,
            })
    return jsonify({"runs": runs[:30]})


def main() -> int:
    global AUTH_TOKEN
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=7860)
    ap.add_argument("--token", default=None,
                    help="required when --host is not 127.0.0.1")
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()

    if args.host not in ("127.0.0.1", "localhost") and not args.token:
        print("refusing to bind non-loopback without --token", file=sys.stderr)
        return 2
    AUTH_TOKEN = args.token

    # a fresh clone has none of these; create before serving
    for d in (DATASETS, WEIGHTS, CONFIGS, ROOT / "runs"):
        d.mkdir(parents=True, exist_ok=True)

    print(f"workbench: http://{args.host}:{args.port}")
    print(f"root     : {ROOT}")
    if args.token:
        print(f"token    : {args.token}")
    app.run(host=args.host, port=args.port, debug=args.debug, threaded=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
