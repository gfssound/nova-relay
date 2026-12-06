#!/bin/bash
# Retake the manual's pictures from the current prototype (Dec 6, Ferris: "Make sure manual photos stay updated as
# versions change"). Run at every print, before rendering the PDF:
#   bash tools/manual/retake.sh
# Writes tools/manual/images/*.jpg (same names, so images.json still matches) and lists how much each picture changed.
# The Doc's own copies are replaced by uploading the changed files (see README).
set -euo pipefail
cd "$(dirname "$0")"
fc-list | grep -i "Saira Condensed" >/dev/null || { echo "The app's fonts aren't installed (tools/manual/fonts → ~/.fonts)"; exit 1; }
cd shots && rm -f ./*.png && node shoot.js > /tmp/manual-shots.log 2>&1 || { cat /tmp/manual-shots.log; exit 1; }
python3 - <<'PY'
from PIL import Image, ImageChops
import glob, os
for png in sorted(glob.glob('*.png')):
    name = png[:-4]; jpg = f'../images/{name}.jpg'
    im = Image.open(png).convert('RGB')
    if name == '10-phone': im = im.resize((780, round(im.height * 780 / im.width)), Image.LANCZOS)   # phone shots are kept at 780 px wide
    old = Image.open(jpg).convert('RGB') if os.path.exists(jpg) else None
    pct = None
    if old is not None and old.size == im.size:
        d = ImageChops.difference(im, old).convert('L').point(lambda v: 255 if v > 40 else 0)
        pct = 100 * d.histogram()[255] / (im.width * im.height)
    im.save(jpg, quality=88, optimize=True)
    print(f'{name}: {"new" if pct is None else f"{pct:.2f}% of pixels changed"}')
    os.remove(png)
PY
