#!/usr/bin/env bash
# Regenerate the README screenshots (#7215) in docs/images/readme/.
#
# Runs tests/visual/readmeScreenshots.spec.ts in the visual harness: the real
# frontend against the in-browser IPC mock, with fixture data only, at
# 1280x800 in the dark and the light theme. Then shrinks each PNG to a
# 256-colour palette with Pillow and prints the sizes: a fast-octree palette
# keeps the few accent colours (status dots, icon colours) that a median cut
# merges into grey, and Floyd-Steinberg dithering keeps a dialog's blurred
# backdrop from banding. About 100-160 KB a shot.
#
# The spec also writes the frames of a few short loops to
# docs/images/readme/frames/: the command palette demo, an automation recorded
# and run on two terminals, and a tab split off and torn out into its own
# window. Each is joined into one GIF per theme with Pillow (no other tool is
# needed), with one shared 256-colour palette so the colours do not flicker
# between frames, and the frames are deleted. Each GIF must stay under 2 MB;
# the script fails when one does not.
#
# Usage: scripts/internal/readme-screenshots.sh
# Needs: pnpm install done, Playwright's Chromium, and python3 with Pillow.

set -euo pipefail

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  sed -n '2,/^$/s/^# \{0,1\}//p' "$0"
  exit 0
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
OUT_REL="docs/images/readme"
OUT="$REPO_ROOT/$OUT_REL"

cd "$REPO_ROOT"
mkdir -p "$OUT"
# Start empty, so a shot the spec no longer takes does not linger.
rm -f "$OUT"/*.png "$OUT"/*.gif
rm -rf "$OUT/frames"

README_SCREENSHOTS_DIR="$OUT_REL" pnpm exec playwright test \
  -c tests/visual/playwright.config.ts --workers=1 readmeScreenshots

shopt -s nullglob
shots=("$OUT"/*.png)
if [ "${#shots[@]}" -eq 0 ]; then
  echo "no screenshots were written to $OUT_REL" >&2
  exit 1
fi

python3 -I - "${shots[@]}" <<'PY'
import sys

try:
    from PIL import Image
except ImportError:
    sys.exit("install Pillow (python3 -m pip install pillow) to shrink the screenshots")

for path in sys.argv[1:]:
    image = Image.open(path).convert("RGB")
    # Pillow dithers only when mapping onto a given palette, so build it first.
    palette = image.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
    image.quantize(palette=palette, dither=Image.Dither.FLOYDSTEINBERG).save(path, optimize=True)
PY

python3 -I - "$OUT" <<'PY'
import collections
import pathlib
import re
import shutil
import sys

from PIL import Image

out = pathlib.Path(sys.argv[1])
frames_dir = out / "frames"
loops = collections.defaultdict(list)
for path in sorted(frames_dir.glob("*.png")):
    loops[re.sub(r"-\d+$", "", path.stem)].append(path)
if not loops:
    sys.exit(f"no loop frames were written to {frames_dir}")

# How long each frame shows, in ms. The palette demo types one key a frame:
# the first and the last two frames rest, typing is quick. The other loops
# show one step a frame, long enough to read, and rest on the last.
REST, KEY, END = 1100, 170, 2600
STEP, STEP_END = 1900, 3400
LIMIT = 2 * 1024 * 1024


def durations_for(name, count):
    if name.startswith("command-palette-demo"):
        durations = [KEY] * count
        durations[0] = durations[1] = durations[-2] = REST
        durations[-1] = END
        return durations
    return [STEP] * (count - 1) + [STEP_END]


too_big = []
for name, paths in loops.items():
    frames = [Image.open(p).convert("RGB") for p in paths]
    # One palette for the whole loop, taken from the frames side by side.
    strip = Image.new("RGB", (frames[0].width * len(frames), frames[0].height))
    for i, image in enumerate(frames):
        strip.paste(image, (i * image.width, 0))
    palette = strip.quantize(colors=256, method=Image.Quantize.FASTOCTREE)
    # The step loops show dialogs over a blurred backdrop, which bands into
    # blobs without dithering; the same pixels dither the same way in every
    # frame, so nothing flickers. The palette demo's frames stay undithered.
    dither = (
        Image.Dither.NONE
        if name.startswith("command-palette-demo")
        else Image.Dither.FLOYDSTEINBERG
    )
    indexed = [f.quantize(palette=palette, dither=dither) for f in frames]
    gif = out / f"{name}.gif"
    indexed[0].save(
        gif,
        save_all=True,
        append_images=indexed[1:],
        duration=durations_for(name, len(indexed)),
        loop=0,
        optimize=False,
    )
    if gif.stat().st_size > LIMIT:
        too_big.append(f"{gif.name}: {gif.stat().st_size // 1024} KB")
shutil.rmtree(frames_dir)
if too_big:
    sys.exit("GIFs over 2 MB: " + ", ".join(too_big))
PY

shots=("$OUT"/*.png "$OUT"/*.gif)
total=0
for shot in "${shots[@]}"; do
  bytes=$(wc -c <"$shot" | tr -d ' ')
  total=$((total + bytes))
  printf '%8d KB  %s\n' "$((bytes / 1024))" "$OUT_REL/$(basename "$shot")"
done
printf '%8d KB  total\n' "$((total / 1024))"
