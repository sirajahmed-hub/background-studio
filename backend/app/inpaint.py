"""Remove unwanted things from a photo (inpainting) with LaMa.

LaMa (Apache-2.0, https://github.com/advimman/lama) runs locally on the CPU through
ONNX Runtime; nothing is uploaded anywhere. The model (~200 MB) downloads on first use.

The browser sends a crop around the painted area plus its mask; the crop is processed
at LaMa's native 512 px and only the painted area is replaced in the full-resolution
crop, so the rest of the photo keeps its original quality.
"""

from __future__ import annotations

import io
import threading
import time

import httpx
import numpy as np
from PIL import Image, ImageChops, ImageFilter, ImageOps

from .config import INPAINT_MODEL_URL, MODELS_DIR, USER_AGENT

SIZE = 512  # the exported model has a fixed 512x512 input
GROW = 8  # grow the mask (px at 512) so object edges do not "regrow" the object
MODEL_PATH = MODELS_DIR / "lama_fp32.onnx"

_session = None
_lock = threading.Lock()


def is_ready() -> bool:
    return MODEL_PATH.exists()


def download_model() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    tmp = MODEL_PATH.with_suffix(".part")
    with httpx.stream(
        "GET", INPAINT_MODEL_URL, follow_redirects=True,
        timeout=httpx.Timeout(60.0, read=600.0), headers={"User-Agent": USER_AGENT},
    ) as resp:
        resp.raise_for_status()
        with open(tmp, "wb") as fh:
            for chunk in resp.iter_bytes(1 << 20):
                fh.write(chunk)
    tmp.replace(MODEL_PATH)


def _get_session():
    global _session
    with _lock:
        if _session is None:
            if not MODEL_PATH.exists():
                download_model()
            import onnxruntime as ort

            _session = ort.InferenceSession(str(MODEL_PATH), providers=["CPUExecutionProvider"])
        return _session


def inpaint(image_bytes: bytes, mask_bytes: bytes) -> tuple[bytes, float]:
    """Return (PNG of the repaired image, seconds). Mask: white / opaque = remove."""
    started = time.perf_counter()
    img = ImageOps.exif_transpose(Image.open(io.BytesIO(image_bytes))).convert("RGB")
    raw_mask = Image.open(io.BytesIO(mask_bytes))
    if raw_mask.mode in ("RGBA", "LA"):
        raw_mask = raw_mask.getchannel("A")
    mask = raw_mask.convert("L").resize(img.size, Image.NEAREST).point(lambda v: 255 if v > 32 else 0)
    if mask.getbbox() is None:
        raise ValueError("Paint over what you want to remove first.")

    w, h = img.size
    k = SIZE / max(w, h)
    sw, sh = max(1, round(w * k)), max(1, round(h * k))
    small = img.resize((sw, sh), Image.LANCZOS if k < 1 else Image.BICUBIC)
    small_mask = mask.resize((sw, sh), Image.BILINEAR).point(lambda v: 255 if v > 0 else 0)
    small_mask = small_mask.filter(ImageFilter.MaxFilter(GROW * 2 + 1))

    arr = np.asarray(small, np.float32) / 255.0
    arr = np.pad(arr, ((0, SIZE - sh), (0, SIZE - sw), (0, 0)), mode="edge")
    m = (np.asarray(small_mask) > 127).astype(np.float32)
    m = np.pad(m, ((0, SIZE - sh), (0, SIZE - sw)), mode="constant")

    out = _get_session().run(None, {"image": arr.transpose(2, 0, 1)[None], "mask": m[None, None]})[0]
    out = np.clip(out[0].transpose(1, 2, 0), 0, 255).astype(np.uint8)[:sh, :sw]
    filled = Image.fromarray(out).resize((w, h), Image.LANCZOS)

    # Replace only the (grown, softly edged) painted area at full resolution.
    blend = small_mask.resize((w, h), Image.BILINEAR)
    blend = blend.filter(ImageFilter.GaussianBlur(max(1.0, 1.5 / k)))
    blend = ImageChops.lighter(blend, mask)
    result = Image.composite(filled, img, blend)

    buf = io.BytesIO()
    result.save(buf, "PNG")
    return buf.getvalue(), time.perf_counter() - started
