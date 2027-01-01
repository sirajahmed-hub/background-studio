"""Online background search across several free photo libraries.

* Openverse  - works without any key (Creative Commons: Wikimedia Commons, Flickr...)
               Best for real, named places (landmarks, cities, monuments).
* Pexels     - needs PEXELS_API_KEY      (free: https://www.pexels.com/api/)
* Unsplash   - needs UNSPLASH_ACCESS_KEY (free: https://unsplash.com/developers)
* Pixabay    - needs PIXABAY_API_KEY     (free: https://pixabay.com/api/docs/)
* "all"      - searches every enabled library at once and mixes the results.

Every provider is normalised to the same result shape for the frontend. Image files
are later loaded by the browser directly when the host allows it (Wikimedia, Flickr,
Pexels, Unsplash do), otherwise through /api/proxy-image.
"""

from __future__ import annotations

import asyncio
import re
import time
from typing import Any

import httpx

from .config import PEXELS_API_KEY, PIXABAY_API_KEY, UNSPLASH_ACCESS_KEY, USER_AGENT

PER_PAGE = 24
MIN_LONG_SIDE = 640  # smaller pictures are useless as backgrounds

ORIENTATIONS = {"any", "landscape", "portrait", "square"}
LICENSES = {"any", "reusable"}  # reusable = commercial use + modification allowed

CACHE_SECONDS = 15 * 60
_cache: dict[tuple, tuple[float, dict[str, Any]]] = {}


class SearchError(Exception):
    def __init__(self, message: str, status: int = 502):
        super().__init__(message)
        self.status = status


def providers() -> list[dict[str, Any]]:
    return [
        {"id": "all", "label": "All sources", "enabled": True},
        {"id": "openverse", "label": "Free photo libraries", "enabled": True},
        {"id": "pexels", "label": "Pexels", "enabled": bool(PEXELS_API_KEY)},
        {"id": "unsplash", "label": "Unsplash", "enabled": bool(UNSPLASH_ACCESS_KEY)},
        {"id": "pixabay", "label": "Pixabay", "enabled": bool(PIXABAY_API_KEY)},
    ]


def default_provider() -> str:
    return "all"


def _result(**kw: Any) -> dict[str, Any]:
    base = {
        "id": "",
        "provider": "",
        "source": "",
        "thumb": "",
        "full": "",
        "width": 0,
        "height": 0,
        "author": "",
        "author_url": "",
        "source_url": "",
        "license": "",
        "title": "",
        "track_url": None,
    }
    base.update(kw)
    return base


async def _get_json(client: httpx.AsyncClient, url: str, **kwargs: Any) -> Any:
    try:
        resp = await client.get(url, **kwargs)
    except httpx.HTTPError as exc:
        raise SearchError(f"Could not reach the photo service: {exc}") from exc
    is_json = "json" in resp.headers.get("content-type", "")
    if resp.status_code == 429 or (resp.status_code == 403 and not is_json):
        # 403 + HTML = a bot-protection page (Openverse sits behind Cloudflare).
        raise SearchError(
            "This photo service is rate-limiting anonymous requests right now. Wait a minute, "
            "or add a free Pexels / Unsplash / Pixabay key in backend/.env for reliable search.",
            429,
        )
    if resp.status_code in (401, 403):
        detail = ""
        try:
            detail = str(resp.json().get("detail") or "")
        except ValueError:
            pass
        raise SearchError(f"The photo service refused the request ({detail or 'check the API key in backend/.env'})", 502)
    if resp.status_code >= 400 or not is_json:
        raise SearchError(f"Photo service error {resp.status_code}")
    return resp.json()


# ---------------------------------------------------------------------------------
# Stock libraries (licences allow commercial use and editing)
# ---------------------------------------------------------------------------------

async def _pexels(client, q, page, orientation, license):
    params = {"query": q, "page": page, "per_page": PER_PAGE}
    if orientation != "any":
        params["orientation"] = orientation
    data = await _get_json(
        client, "https://api.pexels.com/v1/search", params=params,
        headers={"Authorization": PEXELS_API_KEY},
    )
    items = [
        _result(
            id=str(p["id"]), provider="pexels", source="Pexels",
            thumb=p["src"]["medium"], full=p["src"]["large2x"],
            width=p["width"], height=p["height"],
            author=p.get("photographer", ""), author_url=p.get("photographer_url", ""),
            source_url=p.get("url", ""), license="Pexels License", title=p.get("alt", ""),
        )
        for p in data.get("photos", [])
    ]
    return items, bool(data.get("next_page"))


async def _unsplash(client, q, page, orientation, license):
    params = {"query": q, "page": page, "per_page": PER_PAGE, "content_filter": "high"}
    if orientation != "any":
        params["orientation"] = "squarish" if orientation == "square" else orientation
    data = await _get_json(
        client, "https://api.unsplash.com/search/photos", params=params,
        headers={"Authorization": f"Client-ID {UNSPLASH_ACCESS_KEY}", "Accept-Version": "v1"},
    )
    items = []
    for p in data.get("results", []):
        raw = p["urls"]["raw"]
        sep = "&" if "?" in raw else "?"
        items.append(_result(
            id=p["id"], provider="unsplash", source="Unsplash",
            thumb=p["urls"]["small"], full=f"{raw}{sep}w=2560&q=90&fm=jpg",
            width=p["width"], height=p["height"],
            author=p["user"]["name"],
            author_url=p["user"]["links"]["html"] + "?utm_source=background_studio&utm_medium=referral",
            source_url=p["links"]["html"], license="Unsplash License",
            title=p.get("alt_description") or "",
            track_url=p["links"].get("download_location"),
        ))
    return items, page < int(data.get("total_pages") or 0)


async def _pixabay(client, q, page, orientation, license):
    params = {
        "key": PIXABAY_API_KEY, "q": q, "page": page, "per_page": PER_PAGE,
        "image_type": "photo", "safesearch": "true",
    }
    if orientation == "landscape":
        params["orientation"] = "horizontal"
    elif orientation == "portrait":
        params["orientation"] = "vertical"
    data = await _get_json(client, "https://pixabay.com/api/", params=params)
    items = [
        _result(
            id=str(p["id"]), provider="pixabay", source="Pixabay",
            thumb=p["webformatURL"], full=p.get("largeImageURL") or p["webformatURL"],
            width=p["imageWidth"], height=p["imageHeight"],
            author=p.get("user", ""),
            author_url=f"https://pixabay.com/users/{p.get('user', '')}-{p.get('user_id', '')}/",
            source_url=p.get("pageURL", ""), license="Pixabay License", title=p.get("tags", ""),
        )
        for p in data.get("hits", [])
    ]
    return items, page * PER_PAGE < int(data.get("totalHits") or 0)


# ---------------------------------------------------------------------------------
# Openverse (no key). Thumbnails come straight from Wikimedia / Flickr instead of the
# Openverse thumbnail service (which Wikimedia blocks, and which is rate limited).
# ---------------------------------------------------------------------------------

_WIKIMEDIA = re.compile(r"^(https://upload\.wikimedia\.org/wikipedia/[^/]+)/([0-9a-f])/([0-9a-f]{2})/([^/?#]+)")
_FLICKR = re.compile(r"^(https://live\.staticflickr\.com/\d+/\d+_[0-9a-f]+)(?:_[bcmnqstzw])?\.(jpg|png)$")
_BROWSER_FORMATS = {"jpg", "jpeg", "png", "webp", "gif"}
_WM_STEPS = (3840, 1920, 1280, 960, 500, 330)  # Wikimedia's standard thumbnail widths


def _wikimedia_thumb(match: re.Match, width: int) -> str:
    base, a, ab, name = match.groups()
    ext = name.rsplit(".", 1)[-1].lower()
    suffix = "" if ext in _BROWSER_FORMATS else (".png" if ext == "svg" else ".jpg")
    return f"{base}/thumb/{a}/{ab}/{name}/{width}px-{name}{suffix}"


def _openverse_urls(p: dict) -> tuple[str, str]:
    """(thumbnail, full-size) URLs for an Openverse result."""
    url = p["url"]
    width = int(p.get("width") or 0)
    m = _WIKIMEDIA.match(url)
    if m:
        ext = m.group(4).rsplit(".", 1)[-1].lower()
        thumb = _wikimedia_thumb(m, 330) if width > 330 or not width else url
        if width > 3840:
            full = _wikimedia_thumb(m, 3840)
        elif ext in _BROWSER_FORMATS:
            full = url.split("?", 1)[0]
        else:
            step = next((s for s in _WM_STEPS if s < width), 1920)
            full = _wikimedia_thumb(m, step)
        return thumb, full
    f = _FLICKR.match(url)
    if f:
        return f"{f.group(1)}_n.jpg", url
    return p.get("thumbnail") or url, url


# Openverse libraries that keep full-resolution photos. Flickr (most of Openverse) is only
# available at 1024 px through Openverse, which makes a blurry background.
OPENVERSE_HD_SOURCES = "wikimedia,stocksnap,wordpress,rawpixel,nappy"
# Not photos of places: icons, flags, maps, logos... (mostly Wikimedia)
_NOT_A_SCENE = re.compile(
    r"\b(icon|logo|flag|coat of arms|emblem|symbol|map|diagram|chart|graph|svg|clipart|"
    r"illustration|drawing|stamp|banknote|coin|poster|screenshot|sticker)\b",
    re.I,
)


def _hd_rank(r: dict) -> int:
    side = max(r.get("width") or 0, r.get("height") or 0)
    return 0 if side >= 1920 else 1 if side >= 1200 else 2


async def _openverse(client, q, page, orientation, license):
    """Two searches at once: the full-resolution libraries (JPEG photos only) and everything,
    merged with the sharpest pictures first."""
    # Anonymous Openverse requests allow at most 20 results per page.
    params = {"q": q, "page": page, "page_size": 20, "mature": "false"}
    if license == "reusable":
        params["license_type"] = "commercial,modification"
    if orientation == "landscape":
        params["aspect_ratio"] = "wide"
    elif orientation == "portrait":
        params["aspect_ratio"] = "tall"
    elif orientation == "square":
        params["aspect_ratio"] = "square"
    url = "https://api.openverse.org/v1/images/"
    hd_params = {**params, "source": OPENVERSE_HD_SOURCES, "extension": "jpg"}
    outs = await asyncio.gather(
        _get_json(client, url, params=hd_params), _get_json(client, url, params=params), return_exceptions=True
    )
    if all(isinstance(o, Exception) for o in outs):
        raise outs[0]
    items: list[dict] = []
    seen: set[str] = set()
    has_more = False
    for data in outs:
        if isinstance(data, Exception):
            continue
        has_more = has_more or page < int(data.get("page_count") or 0)
        items.extend(r for r in _openverse_items(data) if r["id"] not in seen and not seen.add(r["id"]))
    items = [r for r in items if not _NOT_A_SCENE.search(r["title"] or "")]
    items.sort(key=_hd_rank)  # stable: keeps relevance order inside each size group
    return items, has_more


def _openverse_items(data: dict) -> list[dict]:
    items = []
    for p in data.get("results", []):
        lic = (p.get("license") or "").upper()
        if lic not in ("CC0", "PDM"):
            lic = f"CC {lic} {p.get('license_version') or ''}".strip()
        thumb, full = _openverse_urls(p)
        source = (p.get("source") or p.get("provider") or "openverse").replace("_", " ").title()
        items.append(_result(
            id=p["id"], provider="openverse", source=source,
            thumb=thumb, full=full,
            width=p.get("width") or 0, height=p.get("height") or 0,
            author=p.get("creator") or "", author_url=p.get("creator_url") or "",
            source_url=p.get("foreign_landing_url") or "", license=lic, title=p.get("title") or "",
        ))
    return items


_PROVIDERS = {
    "openverse": (_openverse, lambda: True),
    "pexels": (_pexels, lambda: bool(PEXELS_API_KEY)),
    "unsplash": (_unsplash, lambda: bool(UNSPLASH_ACCESS_KEY)),
    "pixabay": (_pixabay, lambda: bool(PIXABAY_API_KEY)),
}


_STOPWORDS = set("""
a an the i me my we our us you your he him his she her they them their it its this that these those
want wants wanted would like love need please put place placed make create show give get let
with without of in on at to into onto from for by near nearby next front behind beside under over
and or but so as is are was were be been being am do does
standing stand stands sitting sit walking posing pose person people man woman boy girl guy lady
background backgrounds scene scenery picture pictures photo photos image images wallpaper view
beautiful nice good great amazing some any very really real realistic high quality hd 4k
""".split())


def _keywords(q: str) -> str:
    """Reduce a sentence ("put me in front of Minar e Pakistan at sunset") to search words."""
    words = re.findall(r"[\w'-]+", q.lower())
    kept = [w for w in words if w not in _STOPWORDS and len(w) > 1]
    # keep short words that are part of names like "Minar e Pakistan"
    if not kept:
        return q
    return " ".join(kept[:6])


def _big_enough(r: dict) -> bool:
    w, h = r.get("width") or 0, r.get("height") or 0
    if not (w and h):
        return True
    # too small, or a thin banner / panorama strip that cannot fill a picture
    return max(w, h) >= MIN_LONG_SIDE and max(w, h) / min(w, h) <= 3.2


def _interleave(lists: list[list[dict]]) -> list[dict]:
    out: list[dict] = []
    for i in range(max((len(x) for x in lists), default=0)):
        for x in lists:
            if i < len(x):
                out.append(x[i])
    return out


async def search(q: str, provider: str, page: int, orientation: str, license: str = "any") -> dict[str, Any]:
    q = q.strip()
    if not q:
        raise SearchError("Type something to search for", 400)
    if provider != "all" and provider not in _PROVIDERS:
        raise SearchError(f"Unknown provider '{provider}'", 400)
    if provider != "all" and not _PROVIDERS[provider][1]():
        raise SearchError(f"{provider} needs an API key in backend/.env", 400)
    if orientation not in ORIENTATIONS:
        orientation = "any"
    if license not in LICENSES:
        license = "any"
    page = max(1, page)

    # Small in-memory cache: repeated searches do not hit the (rate-limited) APIs again.
    key = (provider, q.lower(), page, orientation, license)
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < CACHE_SECONDS:
        return hit[1]

    names = [n for n, (_, enabled) in _PROVIDERS.items() if enabled()] if provider == "all" else [provider]

    async def run(query: str):
        async with httpx.AsyncClient(timeout=20.0, headers={"User-Agent": USER_AGENT}) as client:
            return await asyncio.gather(
                *(_PROVIDERS[n][0](client, query, page, orientation, license) for n in names),
                return_exceptions=True,
            )

    def count(outs) -> int:
        return sum(len(o[0]) for o in outs if not isinstance(o, Exception))

    # A described scene ("me in front of X at sunset") often matches nothing word for
    # word, so fall back to its key words, then to the first two of them.
    query_used = q
    outcomes = await run(q)
    if page == 1 and count(outcomes) < 6:
        for alt in dict.fromkeys([_keywords(q), " ".join(_keywords(q).split()[:2])]):
            if alt and alt != query_used and alt != q:
                alt_out = await run(alt)
                if count(alt_out) > count(outcomes):
                    outcomes, query_used = alt_out, alt
                if count(outcomes) >= 6:
                    break

    lists: list[list[dict]] = []
    has_more = False
    errors: list[Exception] = []
    for outcome in outcomes:
        if isinstance(outcome, Exception):
            errors.append(outcome)
            continue
        items, more = outcome
        lists.append([r for r in items if _big_enough(r)])
        has_more = has_more or more
    if not lists and errors:
        err = errors[0]
        raise err if isinstance(err, SearchError) else SearchError(str(err))

    result = {
        "provider": provider,
        "page": page,
        "has_more": has_more,
        "results": _interleave(lists),
        "warnings": [str(e) for e in errors],
        "query_used": query_used,
    }
    if len(_cache) > 200:
        _cache.clear()
    _cache[key] = (time.monotonic(), result)
    return result


async def track_unsplash_download(url: str) -> None:
    """Unsplash API terms ask apps to ping download_location when a photo is used."""
    if not UNSPLASH_ACCESS_KEY or not url.startswith("https://api.unsplash.com/"):
        return
    async with httpx.AsyncClient(timeout=10.0) as client:
        try:
            await client.get(url, headers={"Authorization": f"Client-ID {UNSPLASH_ACCESS_KEY}"})
        except httpx.HTTPError:
            pass
