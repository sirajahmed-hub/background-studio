"""Pre-download background-removal models so the first request is fast.

Usage (from the backend folder):
    .venv\\Scripts\\python download_models.py                     # default model only
    .venv\\Scripts\\python download_models.py birefnet-portrait   # specific models
    .venv\\Scripts\\python download_models.py all                 # every model in the UI
"""

import sys

from rembg import new_session

from app import inpaint
from app.config import DEFAULT_MODEL
from app.segmentation import MODELS


def main() -> None:
    names = sys.argv[1:] or [DEFAULT_MODEL]
    if names == ["all"]:
        names = list(MODELS) + ["lama"]  # "lama" = the object-removal model
    if "lama" in names:
        names.remove("lama")
        print("Downloading the object-removal model LaMa (~200 MB)...", flush=True)
        if not inpaint.is_ready():
            inpaint.download_model()
        print("  ok: lama")
    for name in names:
        size = MODELS.get(name, {}).get("size_mb", "?")
        print(f"Downloading / loading {name} (~{size} MB)...", flush=True)
        new_session(name)
        print(f"  ok: {name}")


if __name__ == "__main__":
    main()
