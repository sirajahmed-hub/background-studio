"""Server-side image fetcher.

Browsers refuse to read pixels of images from other sites unless that site sends CORS
headers, and most photo hosts do not. The editor therefore downloads online
backgrounds through this proxy. It only fetches public http(s) addresses (no
localhost / private network) and only returns real image data.
"""

from __future__ import annotations

import asyncio
import ipaddress
from urllib.parse import urljoin, urlparse

import httpx

from .config import MAX_PROXY_MB, USER_AGENT

MAX_BYTES = MAX_PROXY_MB * 1024 * 1024
MAX_REDIRECTS = 5


class ProxyError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


async def _ensure_public_host(host: str) -> None:
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, None)
    except OSError as exc:
        raise ProxyError(f"Cannot resolve host '{host}'") from exc
    if not infos:
        raise ProxyError(f"Cannot resolve host '{host}'")
    for info in infos:
        address = str(info[4][0]).split("%", 1)[0]
        ip = ipaddress.ip_address(address)
        if not ip.is_global:
            raise ProxyError("Refusing to fetch from a private or local network address", 403)


def _sniff_image_type(head: bytes) -> str | None:
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[4:12] in (b"ftypavif", b"ftypavis"):
        return "image/avif"
    if head[:2] == b"BM":
        return "image/bmp"
    return None


async def fetch_image(url: str) -> tuple[bytes, str]:
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(25.0, connect=10.0),
        follow_redirects=False,
        headers={"User-Agent": USER_AGENT, "Accept": "image/*,*/*;q=0.5"},
    ) as client:
        for _ in range(MAX_REDIRECTS + 1):
            parsed = urlparse(url)
            if parsed.scheme not in ("http", "https") or not parsed.hostname:
                raise ProxyError("Only http(s) image URLs are supported")
            await _ensure_public_host(parsed.hostname)

            async with client.stream("GET", url) as resp:
                if resp.is_redirect:
                    location = resp.headers.get("location")
                    if not location:
                        raise ProxyError("Redirect without location", 502)
                    url = urljoin(url, location)
                    continue
                if resp.status_code >= 400:
                    raise ProxyError(f"Image host answered {resp.status_code}", 502)

                declared = int(resp.headers.get("content-length") or 0)
                if declared > MAX_BYTES:
                    raise ProxyError(f"Image is larger than {MAX_PROXY_MB} MB", 413)

                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > MAX_BYTES:
                        raise ProxyError(f"Image is larger than {MAX_PROXY_MB} MB", 413)

            sniffed = _sniff_image_type(bytes(buf[:16]))
            if sniffed is None:
                raise ProxyError("The URL did not return a supported image (JPEG/PNG/WebP/GIF/AVIF)", 415)
            return bytes(buf), sniffed

    raise ProxyError("Too many redirects", 502)
