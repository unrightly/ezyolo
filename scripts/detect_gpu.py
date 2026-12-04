#!/usr/bin/env python3
"""Detect the local GPU and decide which torch wheel + batch size to use.

Works in two modes:
  * with torch installed  -> reads capability/vram straight from CUDA
  * without torch          -> falls back to `nvidia-smi` query

Output: JSON on stdout (and optionally written to configs/machine.json).
Console text goes to stderr so stdout stays machine-readable.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def nvidia_smi() -> list[dict]:
    """Query every GPU via nvidia-smi. Returns [] when unavailable."""
    exe = shutil_which("nvidia-smi")
    if not exe:
        return []
    fields = "index,name,memory.total,compute_cap,driver_version"
    try:
        out = subprocess.run(
            [exe, f"--query-gpu={fields}", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=20,
            encoding="utf-8", errors="replace",
        )
    except Exception as exc:  # noqa: BLE001
        log(f"nvidia-smi failed: {exc}")
        return []
    if out.returncode != 0:
        log(f"nvidia-smi rc={out.returncode}: {out.stderr.strip()[:200]}")
        return []

    gpus = []
    for line in out.stdout.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 5:
            continue
        idx, name, mem, cc, drv = parts[:5]
        try:
            cc_val = float(cc) if cc and cc not in ("N/A", "[N/A]") else None
        except ValueError:
            cc_val = None
        gpus.append({
            "index": int(idx),
            "name": name,
            "vram_gb": round(float(mem) / 1024, 1) if mem.replace(".", "").isdigit() else None,
            "compute_cap": cc_val,
            "driver": drv,
        })
    return gpus


def shutil_which(name: str) -> str | None:
    import shutil
    return shutil.which(name)


def torch_probe() -> dict | None:
    """Probe torch when importable. Returns None if torch is missing."""
    try:
        import torch  # noqa: F401
    except Exception:
        return None

    info = {
        "torch": torch.__version__,
        "cuda_build": torch.version.cuda,
        "cuda_available": bool(torch.cuda.is_available()),
        "device_count": torch.cuda.device_count(),
        "matmul_ok": False,
        "matmul_seconds": None,
    }
    if info["cuda_available"] and info["device_count"]:
        try:
            dev = torch.device("cuda:0")
            a = torch.randn(2048, 2048, device=dev)
            torch.cuda.synchronize()
            import time
            t0 = time.perf_counter()
            for _ in range(3):
                a @ a
            torch.cuda.synchronize()
            info["matmul_seconds"] = round((time.perf_counter() - t0) / 3, 4)
            info["matmul_ok"] = True
            info["device_name"] = torch.cuda.get_device_name(0)
            major, minor = torch.cuda.get_device_capability(0)
            info["compute_cap"] = float(f"{major}.{minor}")
            info["vram_gb"] = round(
                torch.cuda.get_device_properties(0).total_memory / 1024 ** 3, 1
            )
        except Exception as exc:  # noqa: BLE001
            info["error"] = str(exc)[:300]
    return info


def pick_wheel(cc: float | None) -> dict:
    """Map compute capability to the torch wheel set that actually ships its kernels."""
    if cc is None:
        return {
            "flavor": "unknown",
            "index_url": "https://download.pytorch.org/whl/cu121",
            "torch": "2.5.1+cu121",
            "torchvision": "0.20.1+cu121",
            "note": "compute capability unknown; defaulting to cu121 (covers sm_50..sm_90)",
        }
    if cc >= 12.0:  # Blackwell / RTX 50 series
        return {
            "flavor": "blackwell",
            "index_url": "https://download.pytorch.org/whl/cu128",
            "torch": "2.7.1+cu128",
            "torchvision": "0.22.1+cu128",
            "note": "sm_120 needs cu128; cu121 wheels have no kernel for it",
        }
    if cc >= 10.0:  # Blackwell datacenter
        return {
            "flavor": "blackwell-dc",
            "index_url": "https://download.pytorch.org/whl/cu128",
            "torch": "2.7.1+cu128",
            "torchvision": "0.22.1+cu128",
            "note": "sm_100 needs cu128",
        }
    if cc >= 7.5:  # Turing / Ampere / Ada / Hopper
        return {
            "flavor": "ampere+",
            "index_url": "https://download.pytorch.org/whl/cu121",
            "torch": "2.5.1+cu121",
            "torchvision": "0.20.1+cu121",
            "note": "cu121 covers sm_75..sm_90",
        }
    # Pascal / Maxwell / Kepler
    return {
        "flavor": "legacy",
        "index_url": "https://download.pytorch.org/whl/cu121",
        "torch": "2.5.1+cu121",
        "torchvision": "0.20.1+cu121",
        "note": "cu121 still ships sm_50..sm_61 kernels",
    }


# Memory model for YOLO11s, calibrated against a measured run:
#   416 / batch 16 / yolo11s on GTX 1060 6GB  ->  1.94 GB (torch internal)
#   => base 0.65 GB + 0.08 GB per image at 416; other sizes scale by area.
MEM_MODEL = {
    416: {"base": 0.65, "per_image": 0.080},
    512: {"base": 0.65, "per_image": 0.121},
    640: {"base": 0.70, "per_image": 0.190},
    768: {"base": 0.75, "per_image": 0.273},
}
BATCH_STEPS = [4, 8, 12, 16, 24, 32, 48, 64, 96, 128]

# Desktop compositor + CUDA context + allocator fragmentation. Measured at
# ~1.1 GB on this box; round up so a recommended batch never OOMs.
GPU_OVERHEAD_GB = 2.0


def suggest_batch(vram_gb: float | None) -> dict:
    if not vram_gb:
        return {"note": "vram unknown; use batch=-1 (AutoBatch)"}
    usable = max(vram_gb - GPU_OVERHEAD_GB, 1.0)
    out = {}
    for size, m in MEM_MODEL.items():
        raw = (usable - m["base"]) / m["per_image"]
        pick = max([b for b in BATCH_STEPS if b <= raw], default=4)
        out[str(size)] = pick
    return out


def main() -> int:
    smi = nvidia_smi()
    tinfo = torch_probe()

    primary = smi[0] if smi else {}
    cc = tinfo.get("compute_cap") if tinfo else primary.get("compute_cap")
    vram = (tinfo.get("vram_gb") if tinfo else None) or primary.get("vram_gb")
    name = (tinfo.get("device_name") if tinfo else None) or primary.get("name")

    result = {
        "gpu_name": name,
        "compute_cap": cc,
        "vram_gb": vram,
        "driver": primary.get("driver"),
        "gpu_count": len(smi),
        "wheel": pick_wheel(cc),
        "suggested_batch_yolo11s": suggest_batch(vram),
        "torch": tinfo,
        "all_gpus": smi,
    }

    # ---- human summary ----
    log("=" * 62)
    log(f"GPU      : {name or 'not detected'}")
    log(f"Compute  : {cc if cc is not None else 'unknown'}")
    log(f"VRAM     : {vram if vram else 'unknown'} GB")
    log(f"Driver   : {primary.get('driver', 'unknown')}")
    if tinfo:
        log(f"torch    : {tinfo['torch']}  cuda_build={tinfo['cuda_build']}  "
            f"available={tinfo['cuda_available']}")
        if tinfo.get("matmul_ok"):
            log(f"matmul   : 2048^3 avg {tinfo['matmul_seconds']}s  (GPU path confirmed)")
        elif tinfo.get("error"):
            log(f"torch ERR: {tinfo['error']}")
    else:
        log("torch    : not installed")
    log(f"wheel    : {result['wheel']['torch']}  ({result['wheel']['note']})")
    if isinstance(result["suggested_batch_yolo11s"], dict):
        b = result["suggested_batch_yolo11s"]
        log(f"batch    : 416->{b.get('416')}  512->{b.get('512')}  "
            f"640->{b.get('640')}  768->{b.get('768')}")
    log("=" * 62)

    cfg = ROOT / "configs" / "machine.json"
    cfg.parent.mkdir(parents=True, exist_ok=True)
    cfg.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    log(f"written  : {cfg}")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
