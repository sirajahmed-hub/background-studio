"""Runtime configuration, read from environment variables / backend/.env."""

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
# Settings (.env), downloaded models: the backend folder, or for the desktop app a writable
# folder of its own (BACKGROUND_STUDIO_DATA, set by packaging/launcher.py).
DATA_DIR = Path(os.environ.get("BACKGROUND_STUDIO_DATA") or BASE_DIR)
_SYSTEM_ENV = dict(os.environ)  # before backend/.env is applied
load_dotenv(DATA_DIR / ".env")


def _env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


# Optional stock-photo API keys. Without any key, search falls back to Openverse
# (free, no key, Creative Commons images).
PEXELS_API_KEY = _env("PEXELS_API_KEY")
UNSPLASH_ACCESS_KEY = _env("UNSPLASH_ACCESS_KEY")
PIXABAY_API_KEY = _env("PIXABAY_API_KEY")

# Optional PAID cloud AI (face -> full body, text -> scene). Leave empty to use the free AI.
# Get a token at https://replicate.com/account/api-tokens (pay per image).
REPLICATE_API_TOKEN = _env("REPLICATE_API_TOKEN")
# Identity-preserving image editing model (keeps the face from the reference photo).
REPLICATE_PERSON_MODEL = _env("REPLICATE_PERSON_MODEL", "google/nano-banana")
# Text-to-image model for generating backgrounds.
REPLICATE_SCENE_MODEL = _env("REPLICATE_SCENE_MODEL", "black-forest-labs/flux-schnell")

# Optional free Hugging Face token (huggingface.co/settings/tokens, "Read" is enough). Not required:
# the free AI works without it, but a token gives you a bigger daily allowance of free GPU time.
HF_TOKEN = _env("HF_TOKEN")

# Optional free Cloudflare Workers AI account (dash.cloudflare.com -> AI -> Workers AI -> Use REST API).
# Free plan: 10,000 "neurons" per day, about 50 full-body images with FLUX.2 [klein] 4B.
CF_ACCOUNT_ID = _env("CF_ACCOUNT_ID")
CF_API_TOKEN = _env("CF_API_TOKEN")
# @cf/black-forest-labs/flux-2-klein-4b (default, ~50 free images/day) or flux-2-klein-9b (~6/day, better)
CF_IMAGE_MODEL = _env("CF_IMAGE_MODEL", "@cf/black-forest-labs/flux-2-klein-4b")

# AI keys are re-read from backend/.env whenever the file changes (no restart needed).
_AI_KEYS = {
    "HF_TOKEN": "",
    "CF_ACCOUNT_ID": "",
    "CF_API_TOKEN": "",
    "CF_IMAGE_MODEL": "@cf/black-forest-labs/flux-2-klein-4b",
    "REPLICATE_API_TOKEN": "",
}
_env_mtime: float | None = None


def refresh_ai_keys() -> bool:
    """Reload the AI keys if backend/.env was edited. Returns True when something changed."""
    global _env_mtime
    from dotenv import dotenv_values

    env = DATA_DIR / ".env"
    try:
        mtime = env.stat().st_mtime
    except OSError:
        mtime = None
    if mtime == _env_mtime:
        return False
    _env_mtime = mtime
    values = dotenv_values(env) if mtime is not None else {}
    changed = False
    for name, default in _AI_KEYS.items():
        raw = values.get(name) if name in values else _SYSTEM_ENV.get(name)
        value = (raw or default or "").strip().strip('"').strip("'")
        if globals().get(name) != value:
            globals()[name] = value
            changed = True
    return changed

# Local object-removal (inpainting) model, downloaded on first use.
INPAINT_MODEL_URL = _env("INPAINT_MODEL_URL", "https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx")
MODELS_DIR = DATA_DIR / "models"

# Background-removal model used when the client does not ask for one.
DEFAULT_MODEL = _env("DEFAULT_MODEL", "isnet-general-use")

# Upload / download limits.
MAX_UPLOAD_MB = int(_env("MAX_UPLOAD_MB", "30"))
MAX_PROXY_MB = int(_env("MAX_PROXY_MB", "30"))

# Origins allowed to call the API from a browser (the Vite dev server).
CORS_ORIGINS = [
    o.strip()
    for o in _env("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",")
    if o.strip()
]

# When the frontend has been built (npm run build), the backend also serves it.
FRONTEND_DIST = Path(os.environ.get("BACKGROUND_STUDIO_FRONTEND") or BASE_DIR.parent / "frontend" / "dist")

USER_AGENT = "BackgroundStudio/1.0 (local image editor)"
