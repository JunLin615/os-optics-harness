"""The OS Optics launcher's project Viewers (os-optics-agent ``ProjectViewers``), run for a test runtime's data folder.

Usage: python project-viewers.py AGENT_REPO KIT_VENV DATA_DIR PARENT_ORIGIN BUNDLE_ROOT [STARTUP_WORKSPACE]

Loads the real launcher from AGENT_REPO (packaging/launcher/oso_launcher.py) and lays out BUNDLE_ROOT as a bundle
whose runtime/python is the Kit virtual environment KIT_VENV (its base interpreter, pyvenv.cfg and site-packages; on
Windows KIT_VENV is a whole Python installation and becomes that folder), so the launcher starts the real Kit exactly
as a bundle's (``python -s -P -m os_optics_kit view ...``). Then it runs the launcher's 1 s loop (here every 0.25 s) on DATA_DIR for the workbench origin PARENT_ORIGIN until its stdin ends, and
stops every Viewer it started. STARTUP_WORKSPACE is the workspace the launcher serves with its own Viewer (skipped). Prints one JSON line when it is ready."""
from __future__ import annotations

import importlib.util
import json
import os
import shutil
import sys
import threading
from pathlib import Path


def bundle_root(root: Path, venv: Path) -> None:
    if sys.platform == "win32":  # the bundle's Python there is a whole installation: this one
        import _winapi
        (root / "runtime").mkdir(parents=True, exist_ok=True)
        _winapi.CreateJunction(str(venv), str(root / "runtime" / "python"))
        return
    cfg = venv / "pyvenv.cfg"
    home = next(line.split("=", 1)[1].strip() for line in cfg.read_text().splitlines()
                if line.split("=", 1)[0].strip() == "home")
    site = sorted((venv / "lib").glob("python3*/site-packages"))[-1]
    base = sorted(Path(home).glob("python3.*[0-9]"))[-1]
    py = root / "runtime" / "python"
    (py / "bin").mkdir(parents=True, exist_ok=True)
    if not (py / "bin" / "python3").exists():
        (py / "bin" / "python3").symlink_to(base)
    shutil.copy2(cfg, py / "pyvenv.cfg")
    (py / "lib" / site.parent.name).mkdir(parents=True, exist_ok=True)
    if not (py / "lib" / site.parent.name / "site-packages").exists():
        (py / "lib" / site.parent.name / "site-packages").symlink_to(site, target_is_directory=True)


def main() -> int:
    agent, venv, data, origin, root = sys.argv[1:6]
    startup = Path(sys.argv[6]) if len(sys.argv) > 6 else None
    spec = importlib.util.spec_from_file_location("oso_launcher", Path(agent) / "packaging" / "launcher" /
                                                  "oso_launcher.py")
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    bundle_root(Path(root), Path(venv))
    bundle = launcher.Bundle(Path(root), Path(data))
    env = {k: v for k, v in os.environ.items() if k != "OS_OPTICS_KIT_LIVE_CHANNEL"}
    viewers = launcher.ProjectViewers(bundle, origin, env, startup)
    ended = threading.Event()

    def watch() -> None:
        while sys.stdin.buffer.read1(1 << 16):
            pass
        ended.set()

    threading.Thread(target=watch, daemon=True).start()
    print(json.dumps({"ready": True, "pid": os.getpid()}), flush=True)
    try:
        while not ended.wait(0.25):
            viewers.tick()
    finally:
        viewers.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
