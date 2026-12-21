"""`drexpactor install hermes`: copy the Hermes plugin into a Hermes home, enable it, and select it as the context
engine."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

from .drex import VERSION

SOURCE = Path(__file__).resolve().parent

# The Hermes plugin: its engine and the core it runs. Not the other hosts' adapters, the environment reader they
# share (`env.py`) or this installer: in Hermes every setting comes from the active profile. The repository's
# `hermes/` folder, which Hermes's plugin catalog installs, holds the same files.
HERMES_FILES = (
    "chat.py",
    "compact.py",
    "drex.py",
    "hermes.py",
    "messages.py",
    "plugin.yaml",
    "prune.py",
    "recall.py",
    "session.py",
)
HERMES_INIT = '''"""Drexpactor, Hermes Agent's context engine by Drex: see `hermes.py`."""

from .hermes import register

__all__ = ["register"]
'''


def hermes_plugin() -> dict[str, bytes]:
    """The Hermes plugin's files, by name."""
    return {"__init__.py": HERMES_INIT.encode(), **{name: (SOURCE / name).read_bytes() for name in HERMES_FILES}}


def _tree(root: Path) -> dict[str, bytes]:
    """An installed plugin's files, as `hermes_plugin` names them."""
    return {p.name: p.read_bytes() for p in sorted([*root.glob("*.py"), *root.glob("plugin.yaml")])}


def install_hermes(home: Path, force: bool, select: bool) -> int:
    if not home.is_dir():
        print(
            f"{home} is not a Hermes home (no such directory). Run Hermes once first, or pass --hermes-home PATH.",
            file=sys.stderr,
        )
        return 1
    files = hermes_plugin()
    dest = home / "plugins" / "drexpactor"
    if dest.is_symlink() or (dest.exists() and not dest.is_dir()):
        print(f"{dest} exists and is not a plain directory; remove it by hand and run again.", file=sys.stderr)
        return 1
    if dest.is_dir():
        if _tree(dest) == files:
            print(f"{dest} is already up to date.", flush=True)
        elif not force:
            print(
                f"{dest} already exists and differs from this version. Run again with --force to replace it.",
                file=sys.stderr,
            )
            return 1
        else:
            shutil.rmtree(dest)
    if not dest.exists():
        dest.mkdir(parents=True)
        for name, data in files.items():
            (dest / name).write_bytes(data)
        print(f"Installed Drexpactor {VERSION} as a Hermes context engine in {dest}", flush=True)

    prefix = (
        f"HERMES_HOME={home} " if os.environ.get("HERMES_HOME") != str(home) and home != Path.home() / ".hermes" else ""
    )
    # Hermes loads only the plugins listed in plugins.enabled, and falls back to its own compressor without a word.
    steps = [["plugins", "enable", "drexpactor"], ["config", "set", "context.engine", "drexpactor"]]
    commands = [f"{prefix}hermes {' '.join(step)}" for step in steps]
    hermes = shutil.which("hermes")
    if select and hermes:
        for step, command in zip(steps, commands, strict=True):
            print(f"Running: {command}", flush=True)
            done = subprocess.run(
                [hermes, *step], env={**os.environ, "HERMES_HOME": str(home)}, stdin=subprocess.DEVNULL
            )
            if done.returncode:
                print(
                    f"Hermes could not run it (exit {done.returncode}). Run it yourself: {' && '.join(commands)}",
                    file=sys.stderr,
                )
                return done.returncode
    else:
        print(f"Enable and select it with: {' && '.join(commands)}")
    print(f"To go back to Hermes's own compressor: {prefix}hermes config set context.engine compressor")
    print()
    print("Set your Drex key (get one at https://console.nace.ai/dashboard, under API Keys). Either export it:")
    print("  export DREX_API_KEY=<your key>")
    print(f"or add the line DREX_API_KEY=<your key> to {home / '.env'}. Restart Hermes afterwards.")
    print("Without a key Hermes compacts as it always did.")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="drexpactor", description="Install Drexpactor into a coding agent.")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("install", help="install Drexpactor into an agent")
    p.add_argument("agent", choices=["hermes"])
    p.add_argument("--hermes-home", metavar="PATH", help="Hermes home directory (default: $HERMES_HOME or ~/.hermes)")
    p.add_argument("--force", action="store_true", help="replace an existing, different copy")
    p.add_argument(
        "--no-select", action="store_true", help="only copy the files; print the commands that enable and select it"
    )
    args = parser.parse_args(argv)
    home = Path(args.hermes_home or os.environ.get("HERMES_HOME") or Path.home() / ".hermes").expanduser()
    return install_hermes(home, args.force, not args.no_select)


if __name__ == "__main__":
    sys.exit(main())
