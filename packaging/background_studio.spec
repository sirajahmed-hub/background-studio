# PyInstaller recipe for BackgroundStudio.exe (one folder: BackgroundStudio\BackgroundStudio.exe + _internal).
# Built by packaging\build_exe.ps1, which passes the two model files in BS_ISNET and BS_LAMA.
import os

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

ROOT = os.path.abspath(os.path.join(SPECPATH, ".."))
BACKEND = os.path.join(ROOT, "backend")

datas = [
    (os.path.join(ROOT, "frontend", "dist"), "frontend"),
    (os.path.join(BACKEND, ".env.example"), "config"),
]
# the models are bundled from where they already are (no second copy on disk)
for var in ("BS_ISNET", "BS_LAMA"):
    path = os.environ.get(var, "")
    if not os.path.isfile(path):
        raise SystemExit(f"{var} must name the model file: build with packaging/build_exe.ps1")
    datas.append((path, "models"))
datas += collect_data_files("gradio_client")
datas += collect_data_files("rembg")
datas += collect_data_files("pymatting")

hiddenimports = (
    collect_submodules("app")
    + collect_submodules("rembg")
    + collect_submodules("uvicorn")
    + ["multipart", "python_multipart"]
)

a = Analysis(
    [os.path.join(SPECPATH, "launcher.py")],
    pathex=[BACKEND],
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["matplotlib", "IPython", "pytest", "notebook", "jupyter"],
    # numba (used by pymatting) needs the Python source of its compiled functions
    module_collection_mode={"pymatting": "pyz+py"},
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="BackgroundStudio",
    console=False,
    icon=os.path.join(SPECPATH, "icon.ico"),
)
coll = COLLECT(exe, a.binaries, a.datas, name="BackgroundStudio")
