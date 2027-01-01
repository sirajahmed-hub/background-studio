"""Background Studio API.

Run from the backend folder:
    .venv\\Scripts\\python -m uvicorn app.main:app --reload --port 8000
"""

from __future__ import annotations

import io

from fastapi import FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError

from . import backgrounds, config, free_ai, generate, inpaint, segmentation
from .config import CORS_ORIGINS, DEFAULT_MODEL, FRONTEND_DIST, MAX_UPLOAD_MB
from .proxy import ProxyError, _sniff_image_type, fetch_image

app = FastAPI(title="Background Studio API", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
    expose_headers=["X-Processing-Time", "X-Generated-By"],
)


@app.get("/api/health")
def health():
    free = free_ai.status()  # also re-reads backend/.env if the owner edited it
    return {
        "ok": True,
        "models": segmentation.available_models(),
        "default_model": DEFAULT_MODEL,
        "providers": backgrounds.providers(),
        "default_provider": backgrounds.default_provider(),
        "inpaint": {"ready": inpaint.is_ready()},
        "ai": generate.status(),
        "free_ai": free,
    }


def _read_upload(upload: UploadFile) -> bytes:
    limit = MAX_UPLOAD_MB * 1024 * 1024
    data = upload.file.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(413, f"Image is larger than {MAX_UPLOAD_MB} MB")
    if not data:
        raise HTTPException(400, "Empty upload")
    try:
        Image.open(io.BytesIO(data))  # reads only the header: is this a picture at all?
    except (UnidentifiedImageError, OSError) as exc:
        raise HTTPException(400, "This file is not a picture the app can read. Use JPG, PNG, WebP or AVIF.") from exc
    return data


def _image_response(data: bytes, seconds: float | None = None) -> Response:
    headers = {"Cache-Control": "no-store"}
    if seconds is not None:
        headers["X-Processing-Time"] = f"{seconds:.2f}"
    return Response(data, media_type=_sniff_image_type(data[:16]) or "image/png", headers=headers)


@app.post("/api/inpaint")
def inpaint_image(image: UploadFile = File(...), mask: UploadFile = File(...)):
    """Remove the painted area (white in `mask`) from `image` and fill it naturally."""
    img_data, mask_data = _read_upload(image), _read_upload(mask)
    try:
        png, seconds = inpaint.inpaint(img_data, mask_data)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(500, f"Object removal failed: {exc}") from exc
    return _image_response(png, seconds)


@app.post("/api/generate/person")
async def generate_person(
    face: UploadFile = File(...),
    description: str = Form("", max_length=600),
    lighting: str = Form("", max_length=300),
    consent: bool = Form(False),
    provider: str = Form("auto"),
):
    """Face photo + description -> full-body photo of the same person (cloud AI).
    provider: "free" (Hugging Face), "replicate" or "auto" (Replicate only when the site owner put
    REPLICATE_API_TOKEN in backend/.env; otherwise free)."""
    if not consent:
        raise HTTPException(400, "Please confirm this is your face or that you have the person's permission.")
    data = _read_upload(face)
    description = description or "wearing smart casual clothes"
    free_ai.refresh()
    try:
        if _use_free(provider):
            out, by = await free_ai.generate_person(data, description, lighting)
        else:
            out, by = await generate.generate_person(data, description, lighting), config.REPLICATE_PERSON_MODEL
    except (generate.GenerateError, free_ai.FreeAIError) as exc:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)
    return _generated(out, by)


def _use_free(provider: str) -> bool:
    if provider == "free":
        return True
    if provider == "replicate":
        return False
    return not config.REPLICATE_API_TOKEN


def _generated(data: bytes, by: str) -> Response:
    resp = _image_response(data)
    resp.headers["X-Generated-By"] = by
    return resp


@app.post("/api/generate/scene")
async def generate_scene(
    description: str = Form(..., max_length=600), aspect: str = Form("3:2"), provider: str = Form("auto")
):
    """Description of a place -> background photo (cloud AI, free or Replicate)."""
    free_ai.refresh()
    try:
        if _use_free(provider):
            out, by = await free_ai.generate_scene(description, aspect)
        else:
            out, by = await generate.generate_scene(description, aspect), config.REPLICATE_SCENE_MODEL
    except (generate.GenerateError, free_ai.FreeAIError) as exc:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)
    return _generated(out, by)


@app.post("/api/remove-background")
def remove_background(
    file: UploadFile = File(...),
    model: str = Form(DEFAULT_MODEL),
    alpha_matting: bool = Form(False),
    post_process: bool = Form(False),
):
    # A plain `def` endpoint runs in FastAPI's thread pool, so the heavy model call
    # does not block other requests.
    data = _read_upload(file)
    try:
        mask_png, seconds = segmentation.compute_mask(data, model, alpha_matting, post_process)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # model download / inference problems
        raise HTTPException(500, f"Background removal failed: {exc}") from exc
    return Response(
        mask_png,
        media_type="image/png",
        headers={"X-Processing-Time": f"{seconds:.2f}", "Cache-Control": "no-store"},
    )


@app.get("/api/backgrounds/search")
async def search_backgrounds(
    q: str = Query(..., max_length=120),
    provider: str = Query(""),
    page: int = Query(1, ge=1, le=100),
    orientation: str = Query("any"),
    license: str = Query("any"),
):
    try:
        return await backgrounds.search(q, provider or backgrounds.default_provider(), page, orientation, license)
    except backgrounds.SearchError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)


@app.post("/api/backgrounds/track")
async def track_download(url: str = Form(...)):
    await backgrounds.track_unsplash_download(url)
    return {"ok": True}


@app.get("/api/proxy-image")
async def proxy_image(url: str = Query(..., max_length=4000)):
    try:
        data, content_type = await fetch_image(url)
    except ProxyError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)
    except Exception as exc:
        return JSONResponse({"detail": f"Could not download image: {exc}"}, status_code=502)
    return Response(
        data,
        media_type=content_type,
        headers={
            "Cache-Control": "private, max-age=3600",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'",
        },
    )


# Serve the built frontend (frontend/dist) from the same server when it exists.
if FRONTEND_DIST.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND_DIST, html=True), name="frontend")
