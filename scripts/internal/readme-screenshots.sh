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
rm -f "$OUT"/*.png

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

total=0
for shot in "${shots[@]}"; do
  bytes=$(wc -c <"$shot" | tr -d ' ')
  total=$((total + bytes))
  printf '%8d KB  %s\n' "$((bytes / 1024))" "$OUT_REL/$(basename "$shot")"
done
printf '%8d KB  total\n' "$((total / 1024))"
