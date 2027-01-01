#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
output="${1:-$script_dir/video/raw-capture.mov}"
duration="${2:-190}"
window_title="${VITTE_WINDOW_TITLE:-Vitte Studio Demo — main.vit}"
force="${VITTE_CAPTURE_FORCE:-0}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  printf '%s\n' 'Window recording currently requires macOS ScreenCaptureKit.' >&2
  exit 2
fi
command -v swift >/dev/null || { printf '%s\n' 'Missing Swift toolchain (Xcode Command Line Tools).'; exit 2; }
[[ "$duration" =~ ^[0-9]+$ ]] && (( duration >= 60 && duration <= 600 )) || {
  printf 'Duration must be between 60 and 600 seconds; received %s.\n' "$duration" >&2
  exit 2
}
if [[ -e "$output" && "$force" != 1 ]]; then
  printf 'Refusing to overwrite existing capture: %s\nSet VITTE_CAPTURE_FORCE=1 to replace it.\n' "$output" >&2
  exit 2
fi
mkdir -p "$(dirname -- "$output")"

printf 'Recording only the VS Code window titled “%s” for %s seconds at 30 fps.\n' "$window_title" "$duration"
printf 'Move the demo through its verified editor actions; other windows and desktop contents are excluded.\n'
swift "$script_dir/record-window.swift" "$window_title" "$duration" "$output"
