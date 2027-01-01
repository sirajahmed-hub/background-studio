"""AI background removal (subject segmentation) using rembg.

The endpoint returns only the *alpha mask* (a grayscale PNG). The browser keeps the
original full-quality pixels and applies the mask itself, so the cut-out never loses
colour fidelity and the user can repaint the mask afterwards.
"""

from __future__ import annotations

import io
import threading
import time

from PIL import Image, ImageOps

# Models offered in the UI. They are downloaded automatically (to ~/.u2net) the first
# time they are used.
# Labels carry speeds measured on an 8 GB, CPU-only Windows PC (2048 px photos).
MODELS: dict[str, dict] = {
    "isnet-general-use": {
        "label": "ISNet - recommended (~2 s, sharp edges)",
        "size_mb": 170,
    },
    "u2net": {
        "label": "U2-Net - fastest (~1 s, softer edges)",
        "size_mb": 170,
    },
    "u2net_human_seg": {
        "label": "U2-Net Human - people only (~1 s)",
        "size_mb": 170,
    },
    "birefnet-general-lite": {
        "label": "BiRefNet Lite - finest hair, very slow on CPU (~3 min, needs 4 GB RAM)",
        "size_mb": 215,
    },
    "birefnet-portrait": {
        "label": "BiRefNet Portrait - people, very slow on CPU (needs a GPU or 16 GB RAM)",
        "size_mb": 930,
    },
    "birefnet-general": {
        "label": "BiRefNet General - best, very slow on CPU (needs a GPU or 16 GB RAM)",
        "size_mb": 930,
    },
}

_sessions: dict = {}
_lock = threading.Lock()
_rembg_lock = threading.Lock()


def _load_rembg() -> None:
    """Import rembg without pymatting.

    rembg imports pymatting at once, and pymatting compiles its maths code while it is being
    imported: about a minute of CPU, on every start of the desktop app. It is only needed for
    "Fine hair & fur" (alpha matting), so rembg gets stand-ins that load the real pymatting the
    first time that option is used.
    """
    import sys

    with _rembg_lock:
        if "rembg.bg" in sys.modules or "pymatting" in sys.modules:
            return
        import importlib
        import types

        wanted = {
            "pymatting.alpha.estimate_alpha_cf": "estimate_alpha_cf",
            "pymatting.foreground.estimate_foreground_ml": "estimate_foreground_ml",
            "pymatting.util.util": "stack_images",
        }

        def later(module: str, name: str):
            def call(*args, **kwargs):
                return getattr(importlib.import_module(module), name)(*args, **kwargs)

            return call

        stand_ins: dict[str, types.ModuleType] = {}
        for module, name in wanted.items():
            parts = module.split(".")
            for i in range(1, len(parts) + 1):
                key = ".".join(parts[:i])
                if key not in stand_ins:
                    stand_ins[key] = types.ModuleType(key)
                    stand_ins[key].__path__ = []  # type: ignore[attr-defined]
            setattr(stand_ins[module], name, later(module, name))
        sys.modules.update(stand_ins)
        try:
            import rembg  # noqa: F401  (rembg.bg keeps the stand-ins)
        finally:
            for key, mod in stand_ins.items():
                if sys.modules.get(key) is mod:
                    del sys.modules[key]


def available_models() -> list[dict]:
    try:
        _load_rembg()
        from rembg.sessions import sessions_names  # type: ignore
        supported = set(sessions_names)
    except Exception:  # pragma: no cover - older rembg
        supported = set(MODELS)
    return [
        {"id": key, **meta}
        for key, meta in MODELS.items()
        if key in supported
    ]


def _get_session(model: str):
    _load_rembg()
    from rembg import new_session

    with _lock:
        session = _sessions.get(model)
        if session is None:
            session = new_session(model)
            _sessions[model] = session
        return session


def compute_mask(
    data: bytes,
    model: str,
    alpha_matting: bool = False,
    post_process: bool = False,
) -> tuple[bytes, float]:
    """Return (PNG bytes of an 8-bit alpha mask, seconds spent)."""
    _load_rembg()
    from rembg import remove

    if model not in MODELS:
        raise ValueError(f"Unknown model '{model}'")

    started = time.perf_counter()
    img = Image.open(io.BytesIO(data))
    img = ImageOps.exif_transpose(img).convert("RGB")
    session = _get_session(model)

    if alpha_matting:
        # Alpha matting refines semi-transparent edges (hair, fur). It is slow on
        # big images, so it runs on a copy capped at 2048 px and is scaled back.
        work = img
        if max(img.size) > 2048:
            work = img.copy()
            work.thumbnail((2048, 2048), Image.LANCZOS)
        cut = remove(
            work,
            session=session,
            alpha_matting=True,
            alpha_matting_foreground_threshold=240,
            alpha_matting_background_threshold=10,
            alpha_matting_erode_size=10,
            post_process_mask=post_process,
        )
        mask = cut.getchannel("A")
    else:
        mask = remove(img, session=session, only_mask=True, post_process_mask=post_process)

    mask = mask.convert("L")
    if mask.size != img.size:
        mask = mask.resize(img.size, Image.LANCZOS)
    # Models output ~250-254 for "solid" subject and 1-3 for "surely background".
    # Stretch the levels so the subject is truly opaque and the background truly
    # transparent, keeping the soft transition (hair) in between.
    lo, hi = 3, 247
    mask = mask.point(lambda v: 0 if v <= lo else 255 if v >= hi else round((v - lo) * 255 / (hi - lo)))

    buf = io.BytesIO()
    mask.save(buf, "PNG")
    return buf.getvalue(), time.perf_counter() - started
