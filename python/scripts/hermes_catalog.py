"""Writes the repository's `hermes/` folder, which Hermes's plugin catalog installs, from the package. Run it after
changing a file the Hermes plugin holds: `uv run python scripts/hermes_catalog.py`. tests/test_hermes.py checks it."""

from pathlib import Path

from drexpactor.cli import hermes_plugin

folder = Path(__file__).resolve().parents[2] / "hermes"
folder.mkdir(exist_ok=True)
for name, data in hermes_plugin().items():
    (folder / name).write_bytes(data)
