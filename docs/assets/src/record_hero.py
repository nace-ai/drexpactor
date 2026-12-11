"""Render hero.html to the README's animated hero, docs/assets/drexpactor-hero-{dark,light}.gif.

    uv run --with playwright --with pillow python docs/assets/src/record_hero.py

It drives hero.html's render(t) in Google Chrome ($CHROME, else macOS's path) one frame at a time, merges frames that
don't change, and writes each GIF with ImageMagick's `magick`. Not a test.
"""

from __future__ import annotations

import io
import os
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent
CHROME = os.environ.get("CHROME", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
WIDTH, HEIGHT = 1200, 780
SCALE = 4 / 3  # the GIF is 1600 px wide, sharp at the README's width on a dense screen
FPS = 20


def frames(page, end: float, poster: float) -> list[tuple[Image.Image, int]]:
    """Each distinct frame with how long it shows, in hundredths of a second.

    The GIF starts `poster` seconds before the loop's end, on the compacted session: the frame shown when motion is
    reduced.
    """
    out: list[tuple[Image.Image, int]] = []
    step = 100 // FPS
    for i in range(int(end * FPS)):
        page.evaluate(f"render({(end - poster + i / FPS) % end})")
        image = Image.open(io.BytesIO(page.screenshot())).convert("RGB")
        if out and ImageChops.difference(image, out[-1][0]).getbbox() is None:
            out[-1] = (out[-1][0], out[-1][1] + step)
        else:
            out.append((image, step))
    return out


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME)
        for theme in ("dark", "light"):
            page = browser.new_page(viewport={"width": WIDTH, "height": HEIGHT}, device_scale_factor=SCALE)
            page.goto(f"{(HERE / 'hero.html').as_uri()}?theme={theme}&t=0")
            page.wait_for_timeout(300)
            shots = frames(page, page.evaluate("window.END"), page.evaluate("window.POSTER"))
            page.close()
            out = ASSETS / f"drexpactor-hero-{theme}.gif"
            with tempfile.TemporaryDirectory() as tmp:
                args = ["magick", "-loop", "0"]
                for i, (image, delay) in enumerate(shots):
                    path = Path(tmp) / f"{i:04d}.png"
                    image.save(path)
                    args += ["-delay", str(delay), str(path)]
                args += ["+dither", "-colors", "160", "+remap", "-layers", "Optimize", str(out)]
                subprocess.run(args, check=True)
            print(f"{out.name}: {len(shots)} frames, {out.stat().st_size // 1024} KiB")
        browser.close()


if __name__ == "__main__":
    main()
