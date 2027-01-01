#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
root="$(cd -- "$script_dir/../../.." && pwd)"
background="$script_dir/assets/thumbnail-background.png"
logo="$root/assets/logo.png"
outro="$script_dir/assets/vitte-studio-outro.png"
intro="$script_dir/assets/vitte-studio-intro.png"
thumbnail="$script_dir/vitte-studio-demo-thumbnail.png"
font="${VITTE_DEMO_FONT:-/System/Library/Fonts/Supplemental/Arial.ttf}"
font_bold="${VITTE_DEMO_FONT_BOLD:-/System/Library/Fonts/Supplemental/Arial Bold.ttf}"

command -v magick >/dev/null || { printf '%s\n' 'Missing ImageMagick (magick).' >&2; exit 2; }
[[ -f "$background" && -f "$logo" ]] || { printf '%s\n' 'Missing generated background or official Vitte logo.' >&2; exit 2; }
[[ -f "$font" && -f "$font_bold" ]] || { printf 'Set VITTE_DEMO_FONT and VITTE_DEMO_FONT_BOLD; fonts not found: %s\n' "$font" >&2; exit 2; }

make_plate() {
  local destination="$1"
  local main="$2"
  local sub="$3"
  local url="$4"
  local logo_size="$5"
  local x="$6"
  local main_y="$7"
  local sub_y="$8"
  local badge_y="$9"
  local badge_label="${10}"

  magick "$background" -resize '1280x720^' -gravity center -extent 1280x720 \
    \( "$logo" -resize "${logo_size}x${logo_size}" \) -gravity northwest -geometry "+${x}+220" -compose over -composite \
    -fill '#F4F7FF' -font "$font_bold" -pointsize 72 -gravity northwest -annotate "+390+${main_y}" "$main" \
    -fill '#B8C5E5' -font "$font" -pointsize 30 -annotate "+390+${sub_y}" "$sub" \
    -fill '#73DBE8' -font "$font_bold" -pointsize 21 -annotate "+390+${badge_y}" "$badge_label" \
    -fill '#F4F7FF' -font "$font_bold" -pointsize 27 -gravity southeast -annotate '+70+58' "$url" \
    "$destination"
}

make_plate "$thumbnail" 'VITTE STUDIO' 'VITTE LANGUAGE SUPPORT FOR VS CODE' '' 240 72 260 360 438 'LANGUAGE TOOLS  ·  FORMAT  ·  BUILD  ·  RUN'
make_plate "$intro" 'VITTE STUDIO' 'A tour of Vitte in Visual Studio Code' '' 230 72 260 360 438 'REAL EDITOR  ·  REAL COMPILER  ·  VERIFIED FEATURES'
make_plate "$outro" 'Thanks for watching' 'Build something with Vitte.' 'vitte-lang.org' 230 72 260 360 438 'LANGUAGE  ·  TOOLS  ·  COMMUNITY'

magick identify "$thumbnail" "$intro" "$outro"
python3 "$script_dir/scripts/generate-subtitles.py"
