#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
text_file="$script_dir/narration.en.txt"
voice_file="$script_dir/video/narration.aiff"
wav_file="$script_dir/video/narration.wav"
voice="${VITTE_DEMO_VOICE:-Samantha}"
rate="${VITTE_DEMO_SPEECH_RATE:-165}"

if [[ "$(uname -s)" != "Darwin" ]]; then
  printf '%s\n' 'Narration generation currently requires macOS /usr/bin/say.' >&2
  exit 2
fi
command -v say >/dev/null || { printf '%s\n' 'Missing macOS say.' >&2; exit 2; }
command -v ffmpeg >/dev/null || { printf '%s\n' 'Missing ffmpeg.' >&2; exit 2; }
[[ -f "$text_file" ]] || { printf 'Missing narration text: %s\n' "$text_file" >&2; exit 2; }
mkdir -p "$script_dir/video"

say -v "$voice" -r "$rate" -f "$text_file" -o "$voice_file"
ffmpeg -hide_banner -loglevel error -y -i "$voice_file" -ar 48000 -ac 2 -c:a pcm_s16le "$wav_file"
printf 'Generated local narration: %s\n' "$wav_file"
ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$wav_file"
