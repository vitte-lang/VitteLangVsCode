#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
capture="${1:-$script_dir/video/raw-capture.mp4}"
voice="${2:-$script_dir/video/narration.wav}"
output="${3:-$script_dir/vitte-studio-demo.mp4}"
intro="$script_dir/assets/vitte-studio-intro.png"
outro="$script_dir/assets/vitte-studio-outro.png"
subtitles="$script_dir/subtitles/vitte-studio-demo.en.srt"

for tool in ffmpeg ffprobe; do
  command -v "$tool" >/dev/null || { printf 'Missing %s.\n' "$tool" >&2; exit 2; }
done
for file in "$capture" "$voice" "$intro" "$outro" "$subtitles"; do
  [[ -f "$file" ]] || { printf 'Missing render input: %s\n' "$file" >&2; exit 2; }
done

voice_duration="$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$voice")"
middle_duration="$(awk -v d="$voice_duration" 'BEGIN { d=d-14; if (d<30) exit 1; printf "%.3f", d }')" || {
  printf 'Narration is too short for the 7-second title cards: %s seconds.\n' "$voice_duration" >&2
  exit 2
}
capture_duration="$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$capture")"
awk -v c="$capture_duration" -v d="$voice_duration" 'BEGIN { exit !(c >= d-7) }' || {
  printf 'Capture is too short (%s s); it must cover at least narration duration minus 7 s (%s s).\n' "$capture_duration" "$voice_duration" >&2
  exit 2
}

ffmpeg -hide_banner -y \
  -loop 1 -framerate 30 -t 7 -i "$intro" \
  -i "$capture" \
  -loop 1 -framerate 30 -t 7 -i "$outro" \
  -i "$voice" -i "$subtitles" \
  -filter_complex "[0:v]scale=1920:1080,setsar=1,format=yuv420p[intro];[1:v]trim=start=7:duration=$middle_duration,setpts=PTS-STARTPTS,setsar=1,format=yuv420p[demo];[2:v]scale=1920:1080,setsar=1,format=yuv420p[outro];[intro][demo][outro]concat=n=3:v=1:a=0[v];[3:a]loudnorm=I=-16:LRA=11:TP=-1.5,apad,atrim=duration=$voice_duration[a]" \
  -map '[v]' -map '[a]' -map 4:s:0 \
  -c:v libx264 -preset slow -crf 20 -profile:v high -level 4.1 -pix_fmt yuv420p -r 30 \
  -c:a aac -b:a 192k -ar 48000 -ac 2 -c:s mov_text -metadata:s:s:0 language=eng \
  -movflags +faststart -shortest "$output"

printf 'Rendered %s\n' "$output"
