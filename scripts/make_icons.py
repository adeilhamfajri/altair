#!/usr/bin/env python3
"""Regenerate overlay/ from assets/*.svg. Needs: pip install cairosvg pillow
Run only when the logo changes; the results are committed so CI needs neither."""
import io, re, shutil
from pathlib import Path
import cairosvg
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
O = ROOT / "overlay"
shutil.rmtree(O, ignore_errors=True)
BG = "#0A0F1F"
full = (ROOT / "assets/altair-mark.svg").read_text()
small = (ROOT / "assets/altair-small.svg").read_text()
D = re.search(r' d="([^"]+)"', full).group(1)
DEFS = re.search(r"<defs>.*?</defs>", full, re.S).group(0)
SP = re.search(r'<path[^>]*?/>', small).group(0)            # simplified bird
SDEFS = re.search(r"<defs>.*?</defs>", small, re.S).group(0)

def svg(body, defs=""):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">{defs}{body}</svg>'

def bird(scale, fill="url(#g)"):
    return f'<path fill="{fill}" fill-rule="evenodd" transform="translate(500 500) scale({scale}) translate(-500 -508)" d="{D}"/>'

def png(s, size):
    return Image.open(io.BytesIO(cairosvg.svg2png(bytestring=s.encode(), output_width=size, output_height=size))).convert("RGBA")

def tile(size, rx=225, scale=.80):
    """Dark rounded tile. Below 64px the simplified bird stays readable."""
    r = f'<rect width="1000" height="1000" rx="{rx}" fill="{BG}"/>'
    if size < 64:
        return png(svg(r + SP, SDEFS), size)
    return png(svg(r + bird(scale), DEFS), size)

def save(im, rel, mode=None):
    p = O / rel; p.parent.mkdir(parents=True, exist_ok=True)
    (im.convert(mode) if mode else im).save(p)

def ico(rel, sizes):
    p = O / rel; p.parent.mkdir(parents=True, exist_ok=True)
    ims = [tile(s) for s in sizes]
    ims[-1].save(p, format="ICO", sizes=[(s, s) for s in sizes], append_images=ims[:-1])

SZ = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
ico("res/icon.ico", SZ); ico("flutter/windows/runner/resources/app_icon.ico", SZ); ico("res/tray-icon.ico", [32])
save(tile(1024), "res/icon.png")
for n, s in (("32x32", 32), ("64x64", 64), ("128x128", 128), ("128x128@2x", 256)):
    save(tile(s), f"res/{n}.png")
vec = svg(f'<rect width="1000" height="1000" rx="225" fill="{BG}"/>' + bird(.80), DEFS)
for rel in ("flutter/assets/icon.svg", "res/scalable.svg", "res/logo.svg"):
    p = O / rel; p.parent.mkdir(parents=True, exist_ok=True); p.write_text(vec)

# macOS: Apple's grid leaves a margin around the tile
def mac(size):
    im = Image.new("RGBA", (1024, 1024)); im.paste(tile(824), (100, 100)); return im.resize((size, size), Image.LANCZOS)
save(mac(1024), "res/mac-icon.png")
p = O / "flutter/macos/Runner/AppIcon.icns"; p.parent.mkdir(parents=True, exist_ok=True); mac(1024).save(p, format="ICNS")
for n, s in (("res/mac-tray-dark-x2.png", 60), ("res/mac-tray-light-x2.png", 48)):
    save(png(svg(bird(.98, "#000" if "dark" in n else "#fff")), s), n)

# Android
A = "flutter/android/app/src/main/res/mipmap-"
for d, k in (("mdpi", 1), ("hdpi", 1.5), ("xhdpi", 2), ("xxhdpi", 3), ("xxxhdpi", 4)):
    s = int(48 * k)
    save(tile(s), f"{A}{d}/ic_launcher.png")
    m = Image.new("L", (s * 4, s * 4)); ImageDraw.Draw(m).ellipse((0, 0, s * 4 - 1, s * 4 - 1), fill=255)
    r = png(svg(f'<rect width="1000" height="1000" fill="{BG}"/>' + bird(.66), DEFS), s); r.putalpha(m.resize((s, s), Image.LANCZOS))
    save(r, f"{A}{d}/ic_launcher_round.png")
    save(png(svg(bird(.50), DEFS), int(108 * k)), f"{A}{d}/ic_launcher_foreground.png")   # inside the 66/108 safe zone
    save(png(svg(bird(.98, "#fff")), int(24 * k)), f"{A}{d}/ic_stat_logo.png")

# iOS: square, opaque
I = "flutter/ios/Runner/Assets.xcassets/AppIcon.appiconset/Icon-App-"
for pt, xs in ((20, (1, 2, 3)), (29, (1, 2, 3)), (40, (1, 2, 3)), (60, (2, 3)), (76, (1, 2)), (83.5, (2,)), (1024, (1,))):
    for x in xs:
        save(tile(int(pt * x), rx=0), f"{I}{pt:g}x{pt:g}@{x}x.png", "RGB")

# Logo above the ID on the home screen, 300x60 at 2x
for name, ink in (("logo_light", "#0A0F1F"), ("logo_dark", "#FFFFFF"), ("logo", "#3B82F6")):
    s = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4200 1000">{DEFS}' + bird(1.0) +
         f'<text x="1180" y="690" font-family="Inter" font-weight="700" font-size="620" letter-spacing="-12" fill="{ink}">Altair</text></svg>')
    im = Image.open(io.BytesIO(cairosvg.svg2png(bytestring=s.encode(), output_width=504, output_height=120)))
    save(im.convert("RGBA").crop((0, 0, 388, 120)), f"flutter/assets/{name}.png")
print(sum(1 for f in O.rglob("*") if f.is_file()), "files in overlay/")
