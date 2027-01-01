#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "$0")/.." && pwd)"
video="$script_dir/vitte-studio-demo.mp4"
thumbnail="$script_dir/vitte-studio-demo-thumbnail.png"
gif="$script_dir/vitte-studio-preview.gif"
vtt="$script_dir/subtitles/vitte-studio-demo.en.vtt"
srt="$script_dir/subtitles/vitte-studio-demo.en.srt"

for tool in ffprobe magick python3; do
  command -v "$tool" >/dev/null || { printf 'Missing %s.\n' "$tool" >&2; exit 2; }
done
for file in "$video" "$thumbnail" "$vtt" "$srt"; do
  [[ -s "$file" ]] || { printf 'Missing or empty deliverable: %s\n' "$file" >&2; exit 2; }
done

probe="$(ffprobe -v error -show_entries stream=codec_type,codec_name,width,height,avg_frame_rate -show_entries format=duration,size -of json "$video")"
printf '%s\n' "$probe" | python3 -c '
import json,sys
d=json.load(sys.stdin); streams=d["streams"]; v=next(s for s in streams if s["codec_type"]=="video"); a=next((s for s in streams if s["codec_type"]=="audio"),None); subs=next((s for s in streams if s["codec_type"]=="subtitle"),None); duration=float(d["format"]["duration"])
assert v["codec_name"]=="h264", v
assert (v["width"],v["height"])==(1920,1080), v
assert v["avg_frame_rate"]=="30/1", v
assert a and a["codec_name"]=="aac", a
assert subs and subs["codec_name"]=="mov_text", subs
assert 120 <= duration <= 240, duration
print(f"MP4 verified: {duration:.2f}s, {v[\"width\"]}x{v[\"height\"]} at 30 fps, H.264/AAC, embedded English subtitles")
'

magick identify -format 'Thumbnail: %wx%h\n' "$thumbnail" | grep -Fx 'Thumbnail: 1280x720'
if [[ -f "$gif" ]]; then magick identify -format 'Preview: %wx%h, %n frames\n' "$gif"; fi
python3 - "$vtt" "$srt" "$video" <<'PY'
import re, subprocess, sys
vtt_path,srt_path,video=sys.argv[1:]
duration=float(subprocess.check_output(["ffprobe","-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",video],text=True).strip())
def parse(path, is_vtt):
    data=open(path,encoding="utf-8").read().replace("\r\n","\n").strip()
    if is_vtt:
        assert data.startswith("WEBVTT\n"), path
        data=data[len("WEBVTT\n"):].strip()
    blocks=[b for b in re.split(r"\n\s*\n",data) if b.strip()]
    cues=[]
    for block in blocks:
        lines=block.splitlines(); line=lines[0] if is_vtt else lines[1]
        m=re.fullmatch(r"(\d{2}):(\d{2}):(\d{2})[,.](\d{3}) --> (\d{2}):(\d{2}):(\d{2})[,.](\d{3})",line)
        assert m, (path,line)
        nums=list(map(int,m.groups()))
        start=nums[0]*3600+nums[1]*60+nums[2]+nums[3]/1000
        end=nums[4]*3600+nums[5]*60+nums[6]+nums[7]/1000
        assert end>start and end<=duration+0.1,(path,start,end,duration)
        cues.append((start,end,lines[2:] if not is_vtt else lines[1:]))
    for prior,current in zip(cues,cues[1:]): assert current[0]>=prior[1],(path,prior,current)
    assert cues
    return cues
vtt=parse(vtt_path,True); srt=parse(srt_path,False)
assert len(vtt)==len(srt),(len(vtt),len(srt))
print(f"Captions verified: {len(srt)} non-overlapping cues; final cue ends at {srt[-1][1]:.3f}s of {duration:.3f}s")
PY

printf 'Final video size: '
du -h "$video" | awk '{print $1}'
printf 'README media paths: '
for rel in docs/media/extension/vitte-studio-demo.mp4 docs/media/extension/vitte-studio-demo-thumbnail.png docs/media/extension/subtitles/vitte-studio-demo.en.vtt; do
  [[ -s "$script_dir/../../../$rel" ]] || { printf 'missing %s\n' "$rel" >&2; exit 1; }
done
printf '%s\n' 'all linked assets exist'
