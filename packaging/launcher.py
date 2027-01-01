"""Background Studio desktop app (BackgroundStudio.exe).

Opens the editor at once in a window of its own (Microsoft Edge in app mode, which every
Windows 10/11 PC has; Chrome works too) and loads the AI part (cut-outs, object removal,
search) in the background meanwhile: until it is ready the API answers 503 "starting" and the
editor says so. Closing the window stops the app. Nothing needs to be installed on the PC.

Everything the app writes lives in %LOCALAPPDATA%\\BackgroundStudio (or the folder named by the
BACKGROUND_STUDIO_DATA environment variable), so the program folder can sit anywhere (Desktop,
USB stick, Program Files):
    .env              settings and optional free AI keys (copied from a blank template)
    rembg\\models\\     background-removal models (the default one is linked in on first start)
    models\\           object-removal model (LaMa, linked in on first start)
    logs\\             backend.log of this run, backend.log.previous of the run before
    window\\           the app window's profile: autosaved work, camera permission
    compiled\\         maths code compiled for "Fine hair & fur"
"""

from __future__ import annotations

import json
import logging
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from pathlib import Path

APP_NAME = "Background Studio"
PORTS = range(8765, 8776)  # not 8000/5173, so it never collides with a development copy
FROZEN = getattr(sys, "frozen", False)
BUNDLE = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent))
DATA = Path(os.environ.get("BACKGROUND_STUDIO_DATA") or Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "BackgroundStudio")


def resource(frozen_path: str, source_path: str) -> Path:
    """A bundled file: inside the .exe's folder, or in the project when run from source."""
    return BUNDLE / (frozen_path if FROZEN else source_path)


FRONTEND = resource("frontend", "frontend/dist")
ENV_TEMPLATE = resource("config/.env.example", "backend/.env.example")
BUNDLED_ISNET = resource("models/isnet-general-use.onnx", "packaging/models/isnet-general-use.onnx")
BUNDLED_LAMA = resource("models/lama_fp32.onnx", "packaging/models/lama_fp32.onnx")


# ---------------------------------------------------------------------- first start


def link_or_copy(src: Path, dst: Path) -> None:
    """Put a bundled model where the app looks for it. A hard link takes no extra disk space
    (program and data on the same drive); from another drive (a USB stick) the file is copied."""
    if not src.exists():
        return
    if dst.exists():
        if dst.stat().st_size == src.stat().st_size:
            return
        dst.unlink()
    dst.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(src, dst)
    except OSError:
        tmp = dst.with_suffix(dst.suffix + ".part")
        shutil.copyfile(src, tmp)
        os.replace(tmp, dst)


def prepare_data() -> None:
    (DATA / "logs").mkdir(parents=True, exist_ok=True)
    env = DATA / ".env"
    if not env.exists() and ENV_TEMPLATE.exists():
        text = ENV_TEMPLATE.read_text(encoding="utf-8")
        text = text.replace('# Copy this file to ".env" (same folder) and fill in any keys you have.\n', "# Background Studio settings. Every key is optional.\n", 1)
        env.write_text(text, encoding="utf-8")
    os.environ["BACKGROUND_STUDIO_DATA"] = str(DATA)
    os.environ["BACKGROUND_STUDIO_FRONTEND"] = str(FRONTEND)
    os.environ["REMBG_HOME"] = str(DATA / "rembg")
    # "Fine hair & fur" (pymatting) compiles some maths code the first time it is used (about a
    # minute; the backend loads it only then) and keeps the result here when it can.
    os.environ["NUMBA_CACHE_DIR"] = str(DATA / "compiled")


def start_logging() -> None:
    log = DATA / "logs" / "backend.log"
    try:
        if log.exists():
            os.replace(log, log.with_suffix(".log.previous"))
        stream = open(log, "a", buffering=1, encoding="utf-8")
    except OSError:  # another copy, started at the same moment, has the log open
        stream = open(log.with_name(f"backend-{os.getpid()}.log"), "a", buffering=1, encoding="utf-8")
    # a windowed .exe has no console: everything printed goes to the log instead
    sys.stdout = sys.stderr = stream
    logging.basicConfig(level=logging.INFO, stream=stream, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


# ---------------------------------------------------------------------- backend


def is_ours(port: int) -> bool:
    """Is Background Studio already running on this port (ready, or still starting its AI)?"""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.5) as r:
            data = json.loads(r.read().decode("utf-8"))
        return bool(data.get("ok")) and "models" in data
    except urllib.error.HTTPError as err:
        try:
            return json.loads(err.read().decode("utf-8")).get("app") == "background-studio"
        except Exception:
            return False
    except Exception:
        return False


def port_taken(port: int) -> bool:
    """Instant check. (Asking a closed port over HTTP takes about 2 seconds on Windows, which
    over all 11 ports added some 20 seconds to every start.)"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind(("127.0.0.1", port))
            return False
        except OSError:
            return True


def free_port() -> int:
    for port in PORTS:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError(f"Ports {PORTS.start}-{PORTS.stop - 1} are all in use.")


class Gate:
    """The web app the window talks to. It answers at once: the editor's own files straight
    away, the API with 503 "starting" until the AI part has loaded, then everything goes to it."""

    def __init__(self) -> None:
        from starlette.staticfiles import StaticFiles

        self.static = StaticFiles(directory=str(FRONTEND), html=True)
        self.app = None  # the full backend, once loaded
        self.error: str | None = None

    def load(self) -> None:
        """Runs in the background while the window is already open."""
        started = time.monotonic()
        try:
            link_or_copy(BUNDLED_ISNET, DATA / "rembg" / "models" / "isnet-general-use" / "isnet-general-use.onnx")
            link_or_copy(BUNDLED_LAMA, DATA / "models" / "lama_fp32.onnx")
            from app import main as backend  # the heavy part: AI libraries

            backend.health()  # load what the first request would load, now
            self.app = backend.app
            logging.info("AI ready after %.1f s", time.monotonic() - started)
        except Exception as exc:
            logging.exception("The AI part could not start")
            self.error = f"The AI part could not start ({exc}). Details: {DATA / 'logs' / 'backend.log'}"

    async def __call__(self, scope, receive, send):
        if self.app is not None:
            return await self.app(scope, receive, send)
        if scope["type"] == "http" and scope.get("path", "").startswith("/api/"):
            body = {"app": "background-studio", "starting": self.error is None, "detail": self.error or "Starting the AI..."}
            data = json.dumps(body).encode("utf-8")
            await send({"type": "http.response.start", "status": 503, "headers": [
                (b"content-type", b"application/json"), (b"cache-control", b"no-store"), (b"content-length", str(len(data)).encode())]})
            await send({"type": "http.response.body", "body": data})
            return
        await self.static(scope, receive, send)


def start_server(gate: Gate):
    """Serve the editor at once (the window can open within a second or two)."""
    import uvicorn

    port = free_port()
    server = uvicorn.Server(uvicorn.Config(
        gate, host="127.0.0.1", port=port, loop="asyncio", http="h11", ws="none", lifespan="off",
        log_config=None, log_level="info"))
    thread = threading.Thread(target=server.run, name="server", daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive() or time.monotonic() > deadline:
            raise RuntimeError("The app could not start. Details are in " + str(DATA / "logs" / "backend.log"))
        time.sleep(0.05)
    return server, thread, port


# ---------------------------------------------------------------------- window


def find_browser() -> str | None:
    roots = [os.environ.get(k) for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for rel in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
        for root in roots:
            if root and (Path(root) / rel).exists():
                return str(Path(root) / rel)
    return shutil.which("msedge") or shutil.which("chrome")


def open_window(port: int) -> subprocess.Popen | None:
    url = f"http://127.0.0.1:{port}/"
    browser = find_browser()
    if not browser:
        webbrowser.open(url)
        return None
    return subprocess.Popen([
        browser,
        f"--app={url}",
        f"--user-data-dir={DATA / 'window'}",  # its own profile: own window, own saved work
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-features=msEdgeStartupBoost",
        "--hide-crash-restore-bubble",  # after a reopen the editor restores its own work
        "--window-size=1440,900",
    ])


def window_running() -> bool:
    """Is the app window still open? While it runs, the browser keeps a "lockfile" in its profile
    folder open for itself; Windows deletes the file when the browser closes."""
    lock = DATA / "window" / "lockfile"
    if not lock.exists():
        return False
    try:
        with open(lock, "a"):
            return False  # left over from a crash: nobody holds it
    except OSError:
        return True


def browser_alive() -> bool:
    """Is a browser (main) process of the window's profile running? Asked only when the lock is
    free: Edge restarts itself at times (for example the first time a profile is used), and for a
    moment nobody holds the lock while the window stays open."""
    profile = str(DATA / "window").lower()
    query = ("Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' or Name='chrome.exe'\" | "
             "ForEach-Object { $_.CommandLine }")
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", query],
            capture_output=True, text=True, timeout=20, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except Exception as exc:
        logging.warning("Could not list the browser processes (%s)", exc)
        return False
    return any(profile in line.lower() and "--type=" not in line for line in out.stdout.splitlines())


def window_gone() -> bool:
    """No window of the app's profile is left. The browser started here may hand the window over
    to another browser process and exit at once (Edge does this on some PCs) or restart itself,
    so its own exit is not enough: the profile's lock, and failing that the list of running
    browser processes, tells."""
    if window_running() or browser_alive():
        return False
    time.sleep(2)  # a browser that is just starting may not be listed yet
    return not window_running() and not browser_alive()


def wait_for_window(browser: subprocess.Popen, port: int) -> None:
    """Wait until the user has closed the app window. If the browser ends by itself instead (a
    crash, or Windows stopping it when memory runs out), the window opens again: the editor gets
    its autosaved work back and the AI part, still running here, needs no new start."""
    reopened: list[float] = []
    while True:
        started = time.monotonic()
        code = browser.wait()
        ran = time.monotonic() - started
        logging.info("Window process %d ended after %.0f s, exit code %s", browser.pid, ran, hex(code) if code > 255 else code)
        while not window_gone():
            time.sleep(0.5)
        # A normal close ends with 0. A hand-over to another browser process happens within seconds.
        unexpected = code != 0 and ran > 15
        reopened = [t for t in reopened if time.monotonic() - t < 600]
        if not unexpected or len(reopened) >= 2:
            logging.info("App window closed")
            return
        logging.warning("The window ended unexpectedly: opening it again")
        reopened.append(time.monotonic())
        browser = open_window(port)
        if browser is None:
            return


# ---------------------------------------------------------------------- small native windows


def message(text: str, error: bool = False) -> None:
    try:
        import tkinter as tk
        from tkinter import messagebox

        root = tk.Tk()
        root.withdraw()
        (messagebox.showerror if error else messagebox.showinfo)(APP_NAME, text)
        root.destroy()
    except Exception:
        pass


def keep_running_window(port: int) -> None:
    """Without Edge or Chrome the editor opens in the default browser; this window keeps the
    app running and quits it."""
    import tkinter as tk

    root = tk.Tk()
    root.title(APP_NAME)
    root.geometry("420x150")
    tk.Label(root, text=f"{APP_NAME} is running in your browser.\nKeep this window open while you use it.", font=("Segoe UI", 10)).pack(pady=16)
    row = tk.Frame(root)
    row.pack()
    tk.Button(row, text="Open the editor", command=lambda: webbrowser.open(f"http://127.0.0.1:{port}/")).pack(side="left", padx=6)
    tk.Button(row, text="Quit", command=root.destroy).pack(side="left", padx=6)
    root.mainloop()


# ---------------------------------------------------------------------- main


def main() -> None:
    # Already running? Just open another window of it.
    for port in PORTS:
        if port_taken(port) and is_ours(port):
            open_window(port)
            return

    try:
        prepare_data()
        start_logging()
        gate = Gate()
        server, thread, port = start_server(gate)
    except Exception as exc:
        log = DATA / "logs" / "backend.log"
        message(f"{APP_NAME} could not start:\n\n{exc}\n\nLog: {log}", error=True)
        return

    # the window opens now; the AI part loads meanwhile (the editor shows "Starting the AI...")
    threading.Thread(target=gate.load, name="ai", daemon=True).start()
    window = open_window(port)
    if window is not None:
        logging.info("Window opened (process %d)", window.pid)
        wait_for_window(window, port)
    else:
        keep_running_window(port)
    server.should_exit = True
    thread.join(timeout=10)


if __name__ == "__main__":
    main()
