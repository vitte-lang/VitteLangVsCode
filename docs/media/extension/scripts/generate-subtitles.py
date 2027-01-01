#!/usr/bin/env python3
"""Write stable English SRT and WebVTT tracks from the reviewed cue source."""

import json
import re
from pathlib import Path

base = Path(__file__).resolve().parents[1]
source = base / "subtitles" / "cues.en.json"
cues = json.loads(source.read_text(encoding="utf-8"))
timestamp = re.compile(r"^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$")


def milliseconds(value: str) -> int:
    match = timestamp.fullmatch(value)
    if not match:
        raise ValueError(f"Invalid timestamp: {value}")
    hours, minutes, seconds, millis = map(int, match.groups())
    return (((hours * 60) + minutes) * 60 + seconds) * 1000 + millis


def srt_stamp(value: str) -> str:
    return value.replace(".", ",")


def vtt_stamp(value: str) -> str:
    return value


prior_end = -1
srt_blocks = []
vtt_blocks = []
for number, cue in enumerate(cues, 1):
    start = milliseconds(cue["start"])
    end = milliseconds(cue["end"])
    lines = cue["text"]
    if start < prior_end or end <= start:
        raise ValueError(f"Overlapping or empty cue {number}: {cue}")
    if not 1 <= len(lines) <= 2 or any(not line.strip() or len(line) > 64 for line in lines):
        raise ValueError(f"Cue {number} must contain one or two lines of at most 64 characters: {cue}")
    prior_end = end
    body = "\n".join(lines)
    srt_blocks.append(f"{number}\n{srt_stamp(cue['start'])} --> {srt_stamp(cue['end'])}\n{body}")
    vtt_blocks.append(f"{vtt_stamp(cue['start'])} --> {vtt_stamp(cue['end'])}\n{body}")

(base / "subtitles" / "vitte-studio-demo.en.srt").write_text("\n\n".join(srt_blocks) + "\n", encoding="utf-8")
(base / "subtitles" / "vitte-studio-demo.en.vtt").write_text("WEBVTT\n\n" + "\n\n".join(vtt_blocks) + "\n", encoding="utf-8")
print(f"Generated {len(cues)} English subtitle cues (SRT + WebVTT).")
