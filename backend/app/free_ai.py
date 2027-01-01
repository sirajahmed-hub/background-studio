"""Free cloud image generation: no payment.

* person (face -> full body), tried in this order:
  1. FLUX.1 Kontext [dev] on a public Hugging Face Space (free "ZeroGPU" time)
  2. FLUX.2 [klein] on Cloudflare Workers AI (only when the owner added a free Cloudflare account)
  3. Qwen-Image-Edit on a public Hugging Face Space
* scene (text -> background): FLUX.1 [schnell] (Hugging Face) -> FLUX.2 [klein] (Cloudflare)
  -> Pollinations (free tier adds a small logo)

Limits: Hugging Face gives each computer about 2 GPU-minutes a day without an account (only a
few images), more with a free account token (HF_TOKEN in backend/.env). A free Cloudflare
account (CF_ACCOUNT_ID + CF_API_TOKEN in backend/.env) adds 10,000 "neurons" a day, about 50
full-body images with FLUX.2 [klein] 4B, refilled every day at 00:00 UTC. End users never see
any of this; backend/.env is re-read automatically when it changes.
"""

from __future__ import annotations

import asyncio
import base64
import io
import os
import re
import shutil
import tempfile
import threading
import time
import urllib.parse
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

import httpx
from PIL import Image, ImageOps

from . import config
from .prompts import person_prompt

PERSON_SPACES = ("black-forest-labs/FLUX.1-Kontext-Dev", "Qwen/Qwen-Image-Edit")
SCENE_SPACE = "black-forest-labs/FLUX.1-schnell"
POLLINATIONS = "https://image.pollinations.ai/prompt/"
CF_URL = "https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{model}"
DOWNLOAD_DIR = Path(tempfile.gettempdir()) / "background-studio-free-ai"

_clients: dict[tuple[str, str], Any] = {}
# After Hugging Face says its free time is used up, skip it for a while (when Cloudflare can take
# over) instead of losing ~8 s per request asking again.
HF_PAUSE_S = 30 * 60
_hf_blocked_until = 0.0
_lock = threading.Lock()


class FreeAIError(Exception):
    def __init__(self, message: str, status: int = 502, quota: bool = False):
        super().__init__(message)
        self.status = status
        self.quota = quota


def refresh() -> None:
    """Pick up keys the owner added to backend/.env (no restart needed)."""
    global _hf_blocked_until
    if config.refresh_ai_keys():
        _hf_blocked_until = 0.0  # a new token may come with fresh free time
        with _lock:
            _clients.clear()


def _hf_usable() -> bool:
    return not cloudflare_ready() or time.monotonic() >= _hf_blocked_until


def _note_hf(exc: FreeAIError) -> None:
    global _hf_blocked_until
    if exc.quota:
        _hf_blocked_until = time.monotonic() + HF_PAUSE_S


def cloudflare_ready() -> bool:
    return bool(config.CF_ACCOUNT_ID and config.CF_API_TOKEN)


def status() -> dict[str, Any]:
    refresh()
    try:
        import gradio_client  # noqa: F401

        hf_ready = True
    except ImportError:
        hf_ready = False
    return {
        "available": hf_ready or cloudflare_ready(),
        "hf_token": bool(config.HF_TOKEN),
        "cloudflare": cloudflare_ready(),
        "person_models": ["FLUX.1 Kontext (Hugging Face)", "FLUX.2 klein (Cloudflare)", "Qwen-Image-Edit (Hugging Face)"],
        "scene_models": ["FLUX.1 schnell (Hugging Face)", "FLUX.2 klein (Cloudflare)", "Pollinations"],
    }


# ------------------------------------------------------------------ Hugging Face Spaces


def _client(space: str):
    try:
        from gradio_client import Client
    except ImportError as exc:  # pragma: no cover - requirements.txt installs it
        raise FreeAIError("The free AI needs the 'gradio_client' package: run setup again (pip install gradio_client).", 500) from exc
    key = (space, config.HF_TOKEN)
    with _lock:
        if key not in _clients:
            DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
            _clients[key] = Client(space, token=config.HF_TOKEN or None, verbose=False, download_files=str(DOWNLOAD_DIR))
        return _clients[key]


def _explain(space: str, exc: Exception) -> FreeAIError:
    """Turn a Space error into a message a user can act on."""
    text = str(exc)
    low = text.lower()
    name = space.split("/")[-1]
    if "zerogpu" in low or "quota" in low or "gpu duration" in low or "maximum allowed" in low:
        when = "Please try again later (it refills during the day)."
        wait = re.search(r"try again in (\d+):(\d+):(\d+)", text, re.I)
        if wait:
            h, m, _s = (int(g) for g in wait.groups())
            if h or m:
                when = f"Please try again in about {h} h {m} min." if h else f"Please try again in about {m} min."
        return FreeAIError(f"The free AI has reached its limit for now. {when}", 429, quota=True)
    if "401" in low or ("invalid" in low and "token" in low):
        return FreeAIError("Hugging Face did not accept HF_TOKEN in backend/.env. Fix or remove it, then restart.", 401)
    if "timed out" in low or isinstance(exc, TimeoutError):
        return FreeAIError(f"The free {name} service is very busy right now (long queue). Try again in a few minutes.", 504)
    if "nsfw" in low or "safety" in low:
        return FreeAIError("The AI's safety filter refused this request. Try a different description.", 422)
    if any(s in low for s in ("could not fetch config", "is not running", "sleeping", "paused", "building", "503", "runtime error")):
        return FreeAIError(f"The free {name} service is offline or restarting. Try again later.", 503)
    return FreeAIError(f"The free {name} service failed: {text[:200]}", 502)


def _run_space(space: str, call: Callable[[Any], Any], timeout: float) -> bytes:
    """Run one prediction on a Space (blocking) and return the image bytes."""
    try:
        client = _client(space)
        job = call(client)
        result = job.result(timeout=timeout)
    except Exception as exc:  # gradio_client raises plain Exceptions / AppError / TimeoutError
        with _lock:
            _clients.pop((space, config.HF_TOKEN), None)  # reconnect next time (Space may have restarted)
        if "job" in locals():
            try:
                job.cancel()
            except Exception:
                pass
        raise _explain(space, exc) from exc
    first = result[0] if isinstance(result, (tuple, list)) else result
    path = first.get("path") if isinstance(first, dict) else first
    if not path or not os.path.exists(path):
        raise FreeAIError(f"The free {space.split('/')[-1]} service returned no image.")
    try:
        img = Image.open(path)
        buf = io.BytesIO()
        img.convert("RGB").save(buf, "PNG")  # results come as WebP; PNG is lossless and universal
        return buf.getvalue()
    finally:
        shutil.rmtree(os.path.dirname(path), ignore_errors=True)


# ------------------------------------------------------------------ Cloudflare Workers AI


def _next_refill() -> str:
    """Local clock time of the next 00:00 UTC (when Cloudflare's free allowance refills)."""
    now = datetime.now(timezone.utc)
    midnight = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight.astimezone().strftime("%H:%M")


def _cf_explain(status: int, text: str) -> FreeAIError:
    low = text.lower()
    if status in (401, 403) or "authentication" in low or "unauthorized" in low:
        return FreeAIError("Cloudflare did not accept CF_API_TOKEN in backend/.env (copy the token again).", 401)
    if "could not route" in low or "object identifier" in low:
        return FreeAIError("Cloudflare did not find CF_ACCOUNT_ID in backend/.env (copy the Account ID again).", 401)
    if status == 429 or any(w in low for w in ("neuron", "daily", "quota", "limit", "capacity")):
        return FreeAIError(
            f"The free AI has reached its limit for today. Please try again after {_next_refill()} (it refills every day).",
            429,
            quota=True,
        )
    if any(w in low for w in ("nsfw", "safety", "flagged")):
        return FreeAIError("The AI's safety filter refused this request. Try a different description.", 422)
    return FreeAIError(f"The free Cloudflare AI failed ({status}): {text[:200]}", 502)


async def _cloudflare(prompt: str, width: int, height: int, images: list[bytes] | None = None) -> bytes:
    """FLUX.2 on Workers AI. The model takes multipart form data (even for a prompt alone) with
    up to 4 reference images input_image_0..3 (each under 512x512); it answers JSON with the
    image as base64."""
    if not cloudflare_ready():
        raise FreeAIError("Cloudflare is not set up.", 503)
    url = CF_URL.format(account=config.CF_ACCOUNT_ID, model=config.CF_IMAGE_MODEL)
    fields: dict[str, Any] = {"prompt": (None, prompt), "width": (None, str(width)), "height": (None, str(height))}
    for i, data in enumerate((images or [])[:4]):
        fields[f"input_image_{i}"] = (f"image_{i}.jpg", data, "image/jpeg")
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(150.0, connect=15.0)) as client:
            resp = await client.post(url, headers={"Authorization": f"Bearer {config.CF_API_TOKEN}"}, files=fields)
    except httpx.HTTPError as exc:
        raise FreeAIError(f"Could not reach Cloudflare ({exc.__class__.__name__}).", 502) from exc
    if resp.status_code == 200 and resp.headers.get("content-type", "").startswith("image/"):
        return resp.content
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code != 200 or not isinstance(body, dict) or body.get("success") is False:
        msg = ""
        if isinstance(body, dict):
            errs = body.get("errors") or []
            msg = "; ".join(str(e.get("message", e)) if isinstance(e, dict) else str(e) for e in errs)
        raise _cf_explain(resp.status_code, msg or resp.text[:300])
    result = body.get("result", body)
    b64 = result.get("image") if isinstance(result, dict) else None
    if not b64:
        raise FreeAIError("Cloudflare returned no image.")
    return base64.b64decode(b64)


def _jpeg(img: Image.Image, max_side: int) -> bytes:
    img = img.copy()
    img.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG", quality=92)
    return buf.getvalue()


def _portrait_canvas(face: Image.Image) -> Image.Image:
    """The editing models keep the input's shape, so put the face at the top of a tall
    2:3 neutral canvas: the model then draws the body into the empty space below."""
    face = face.copy()
    face.thumbnail((420, 420))
    w, h = 576, 864
    canvas = Image.new("RGB", (w, h), (205, 207, 210))
    canvas.paste(face, ((w - face.width) // 2, 20))
    return canvas


async def generate_person(face_bytes: bytes, description: str, lighting: str) -> tuple[bytes, str]:
    refresh()
    face = ImageOps.exif_transpose(Image.open(io.BytesIO(face_bytes))).convert("RGB")
    ref = _portrait_canvas(face)
    tmp = DOWNLOAD_DIR / f"ref-{os.getpid()}-{time.time_ns()}.jpg"
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    ref.save(tmp, quality=92)
    prompt = person_prompt(description, lighting, "this photo")

    from gradio_client import handle_file

    calls = {
        PERSON_SPACES[0]: lambda c: c.submit(
            input_image=handle_file(str(tmp)), prompt=prompt, seed=0, randomize_seed=True,
            guidance_scale=2.5, steps=28, api_name="/infer",
        ),
        PERSON_SPACES[1]: lambda c: c.submit(
            image=handle_file(str(tmp)), prompt=prompt, seed=0, randomize_seed=True,
            true_guidance_scale=4.0, num_inference_steps=30, rewrite_prompt=False, api_name="/infer",
        ),
    }
    cf_prompt = person_prompt(description, lighting, "the reference image")

    async def kontext() -> bytes:
        return await asyncio.to_thread(_run_space, PERSON_SPACES[0], calls[PERSON_SPACES[0]], 300)

    async def cloudflare() -> bytes:
        return await _cloudflare(cf_prompt, 832, 1248, [_jpeg(face, 500)])

    async def qwen() -> bytes:
        return await asyncio.to_thread(_run_space, PERSON_SPACES[1], calls[PERSON_SPACES[1]], 300)

    steps = [(kontext, "FLUX.1 Kontext (Hugging Face)", True)]
    if cloudflare_ready():
        steps.append((cloudflare, "FLUX.2 klein (Cloudflare)", False))
    steps.append((qwen, "Qwen-Image-Edit (Hugging Face)", True))

    errors: list[FreeAIError] = []
    try:
        for run, label, on_hf in steps:
            if on_hf and not _hf_usable():
                continue
            try:
                return await run(), label
            except FreeAIError as exc:
                errors.append(exc)
                if on_hf:
                    _note_hf(exc)
                if exc.status == 422:  # safety filter: another model will not help
                    raise
    finally:
        tmp.unlink(missing_ok=True)
    raise _combine(errors)


def _combine(errors: list[FreeAIError]) -> FreeAIError:
    if errors and all(e.quota for e in errors):
        return errors[-1]  # the last service tried says when it refills
    real = [e for e in errors if not e.quota] or errors
    return real[0] if real else FreeAIError("The free AI is not available right now. Please try again later.")


# ------------------------------------------------------------------ scenes

_SIZES = {"3:2": (1344, 896), "2:3": (896, 1344), "1:1": (1024, 1024), "16:9": (1344, 768), "9:16": (768, 1344)}


def _scene_prompt(description: str) -> str:
    return (
        f"{description.strip().rstrip('.')}. Empty, deserted scene. Realistic photograph taken at eye level, "
        "natural light, high detail, wide view with open empty ground in the foreground."
    )


async def _pollinations(prompt: str, w: int, h: int) -> bytes:
    """Free text-to-image API. Anonymous use is rate limited (one image about every 45 s per
    computer); it answers 402/429/503 with 'Retry after Ns' while busy, so wait and retry."""
    url = POLLINATIONS + urllib.parse.quote(prompt, safe="")
    params = {"width": w, "height": h, "model": "sana", "seed": int(time.time()) % 100000, "private": "true"}
    deadline = time.monotonic() + 150
    async with httpx.AsyncClient(timeout=httpx.Timeout(120.0, connect=15.0), headers={"User-Agent": config.USER_AGENT}) as client:
        while True:
            try:
                resp = await client.get(url, params=params, follow_redirects=True)
            except httpx.HTTPError as exc:
                raise FreeAIError(f"Could not reach Pollinations ({exc.__class__.__name__}).", 502) from exc
            if resp.status_code == 200 and resp.headers.get("content-type", "").startswith("image/"):
                return resp.content
            if resp.status_code in (402, 429, 500, 502, 503) and time.monotonic() < deadline:
                wait = re.search(r"retry after (\d+)", resp.text, re.I)
                await asyncio.sleep(min(int(wait.group(1)) + 1 if wait else 10, 50))
                continue
            raise FreeAIError(f"Pollinations is busy (error {resp.status_code}). Try again in a minute.", 503)


async def generate_scene(description: str, aspect: str) -> tuple[bytes, str]:
    refresh()
    prompt = _scene_prompt(description)
    w, h = _SIZES.get(aspect, _SIZES["3:2"])
    errors: list[FreeAIError] = []
    call = lambda c: c.submit(  # noqa: E731
        prompt=prompt, seed=0, randomize_seed=True, width=w, height=h, num_inference_steps=4, api_name="/infer"
    )
    if _hf_usable():
        try:
            return await asyncio.to_thread(_run_space, SCENE_SPACE, call, 180), "FLUX.1 schnell (Hugging Face)"
        except FreeAIError as exc:
            if exc.status == 422:
                raise
            _note_hf(exc)
            errors.append(exc)
    if cloudflare_ready():
        try:
            return await _cloudflare(prompt, w, h), "FLUX.2 klein (Cloudflare)"
        except FreeAIError as exc:
            if exc.status == 422:
                raise
            errors.append(exc)
    try:
        return await _pollinations(prompt, w, h), "Pollinations"
    except FreeAIError as exc:
        errors.append(exc)
    raise _combine(errors)
