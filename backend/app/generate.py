"""Optional cloud image generation through Replicate (https://replicate.com).

* person: a face photo + a description  -> full-body photo of the same person
* scene:  a description of a place     -> background photo

Replicate models do not all name their inputs the same way, so the model's own input
schema is read once (with your token) and the right fields are filled automatically.
Optional, for the site owner only: put REPLICATE_API_TOKEN=r8_... in backend/.env. Each image is
billed by Replicate (typically a few cents). Without it the free providers (free_ai.py) are used.
"""

from __future__ import annotations

import asyncio
import base64
import io
import time
from typing import Any

import httpx
from PIL import Image, ImageOps

from . import config
from .prompts import person_prompt
from .config import REPLICATE_PERSON_MODEL, REPLICATE_SCENE_MODEL

API = "https://api.replicate.com/v1"
_schemas: dict[str, dict[str, Any]] = {}


class GenerateError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def status() -> dict[str, Any]:
    return {
        "enabled": bool(config.REPLICATE_API_TOKEN),
        "provider": "replicate",
        "person_model": REPLICATE_PERSON_MODEL,
        "scene_model": REPLICATE_SCENE_MODEL,
    }


def _headers() -> dict[str, str]:
    if not config.REPLICATE_API_TOKEN:
        raise GenerateError("Replicate is not set up (no REPLICATE_API_TOKEN in backend/.env).", 400)
    return {"Authorization": f"Bearer {config.REPLICATE_API_TOKEN}", "Content-Type": "application/json"}


async def _input_schema(client: httpx.AsyncClient, model: str) -> dict[str, Any]:
    """Properties of the model's input (name -> JSON schema)."""
    if model in _schemas:
        return _schemas[model]
    resp = await client.get(f"{API}/models/{model}", headers=_headers())
    if resp.status_code == 401:
        raise GenerateError("Replicate rejected REPLICATE_API_TOKEN in backend/.env.", 401)
    if resp.status_code == 404:
        raise GenerateError(f"Replicate model '{model}' was not found. Check the model name in backend/.env.", 404)
    resp.raise_for_status()
    data = resp.json()
    try:
        props = data["latest_version"]["openapi_schema"]["components"]["schemas"]["Input"]["properties"]
    except (KeyError, TypeError):
        props = {}
    _schemas[model] = props
    return props


def _is_uri(prop: dict) -> bool:
    return prop.get("format") == "uri" or (prop.get("type") == "array" and (prop.get("items") or {}).get("format") == "uri")


def _image_field(props: dict[str, Any]) -> tuple[str, bool] | None:
    """Name of the reference-image input and whether it expects a list."""
    preferred = ("image_input", "input_image", "image", "input_images", "images", "reference_images", "image_prompt")
    candidates = [n for n in preferred if n in props] + [n for n in props if "image" in n.lower() and n not in preferred]
    for name in candidates:
        prop = props[name]
        if _is_uri(prop) or "image" in name.lower():
            return name, prop.get("type") == "array"
    return None


def _enum(props: dict[str, Any], name: str) -> list[Any]:
    prop = props.get(name) or {}
    values = prop.get("enum")
    if values:
        return list(values)
    for ref in prop.get("allOf", []) + prop.get("anyOf", []):
        if isinstance(ref, dict) and ref.get("enum"):
            return list(ref["enum"])
    return []


def _set_common(props: dict[str, Any], inp: dict[str, Any], aspect: str | None) -> None:
    if aspect and "aspect_ratio" in props:
        options = _enum(props, "aspect_ratio")
        if not options or aspect in options:
            inp["aspect_ratio"] = aspect
    if "output_format" in props:
        options = _enum(props, "output_format")
        for fmt in ("png", "jpg", "webp"):
            if not options or fmt in options:
                inp["output_format"] = fmt
                break
    if "num_outputs" in props:
        inp["num_outputs"] = 1


def _data_url(img: Image.Image) -> str:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, "JPEG", quality=90)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


async def _run(client: httpx.AsyncClient, model: str, inp: dict[str, Any]) -> bytes:
    resp = await client.post(
        f"{API}/models/{model}/predictions",
        headers={**_headers(), "Prefer": "wait=60"},
        json={"input": inp},
    )
    if resp.status_code == 401:
        raise GenerateError("Replicate rejected REPLICATE_API_TOKEN in backend/.env.", 401)
    if resp.status_code == 402:
        raise GenerateError("Replicate says billing is required: add a payment method / credit to your account.", 402)
    if resp.status_code == 422:
        raise GenerateError(f"Replicate did not accept the request: {resp.text[:300]}", 422)
    if resp.status_code >= 400:
        raise GenerateError(f"Replicate error {resp.status_code}: {resp.text[:300]}")
    pred = resp.json()

    deadline = time.monotonic() + 240
    while pred.get("status") not in ("succeeded", "failed", "canceled"):
        if time.monotonic() > deadline:
            raise GenerateError("The AI took too long. Please try again.", 504)
        await asyncio.sleep(2)
        poll = await client.get(pred["urls"]["get"], headers=_headers())
        poll.raise_for_status()
        pred = poll.json()

    if pred["status"] != "succeeded":
        err = str(pred.get("error") or pred["status"])
        if "nsfw" in err.lower() or "safety" in err.lower() or "flagged" in err.lower():
            raise GenerateError("The AI's safety filter refused this request. Try a different description.", 422)
        raise GenerateError(f"Generation failed: {err[:300]}")

    output = pred.get("output")
    url = output[0] if isinstance(output, list) and output else output
    if not isinstance(url, str) or not url.startswith("http"):
        raise GenerateError("The AI returned no image.")
    img = await client.get(url, headers={"Authorization": f"Bearer {config.REPLICATE_API_TOKEN}"}, follow_redirects=True)
    img.raise_for_status()
    return img.content


def _portrait_canvas(face: Image.Image) -> Image.Image:
    """Put the reference photo at the top of a tall neutral canvas (for models that
    keep the input's aspect ratio), leaving room for the body below."""
    face = face.copy()
    face.thumbnail((768, 768))
    w = max(face.width, int(face.height * 0.75), 512)
    h = int(w * 1.5)
    canvas = Image.new("RGB", (w, h), (205, 207, 210))
    canvas.paste(face, ((w - face.width) // 2, int(h * 0.04)))
    return canvas


async def generate_person(face_bytes: bytes, description: str, lighting: str) -> bytes:
    face = ImageOps.exif_transpose(Image.open(io.BytesIO(face_bytes))).convert("RGB")
    prompt = person_prompt(description, lighting, "the reference image")
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
        props = await _input_schema(client, REPLICATE_PERSON_MODEL)
        field = _image_field(props) if props else ("image_input", True)
        if not field:
            raise GenerateError(f"Model '{REPLICATE_PERSON_MODEL}' does not take a reference image.", 400)
        name, is_list = field
        has_aspect = "aspect_ratio" in props
        ref = face if has_aspect else _portrait_canvas(face)
        ref.thumbnail((1024, 1024))
        url = _data_url(ref)
        inp: dict[str, Any] = {"prompt": prompt, name: [url] if is_list else url}
        _set_common(props, inp, "2:3" if "2:3" in _enum(props, "aspect_ratio") else "3:4")
        return await _run(client, REPLICATE_PERSON_MODEL, inp)


async def generate_scene(description: str, aspect: str) -> bytes:
    prompt = (
        f"{description.strip().rstrip('.')}. Empty, deserted scene. Realistic photograph taken at eye level, "
        "natural light, high detail, wide view with open empty ground in the foreground."
    )
    async with httpx.AsyncClient(timeout=httpx.Timeout(90.0, connect=15.0)) as client:
        props = await _input_schema(client, REPLICATE_SCENE_MODEL)
        inp: dict[str, Any] = {"prompt": prompt}
        _set_common(props, inp, aspect)
        if "megapixels" in props:
            options = _enum(props, "megapixels")
            if not options or "1" in options:
                inp["megapixels"] = "1"
        return await _run(client, REPLICATE_SCENE_MODEL, inp)
