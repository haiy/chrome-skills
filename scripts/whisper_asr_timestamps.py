#!/usr/bin/env python3
"""
Local Whisper ASR with timestamps.

Dependencies:
  pip install -U openai-whisper
  ffmpeg must be available in PATH
"""

from __future__ import annotations

import argparse
import json
import shutil
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, List


def parse_formats(raw: str) -> list[str]:
    items = [part.strip().lower() for part in raw.split(",") if part.strip()]
    allowed = {"json", "txt", "srt", "vtt", "md"}
    unknown = [item for item in items if item not in allowed]
    if unknown:
        raise ValueError(f"unsupported formats: {', '.join(unknown)}")
    return items or ["json", "txt", "srt"]


def format_ts(seconds: float, for_srt: bool) -> str:
    total_ms = int(round(max(0.0, seconds) * 1000))
    hrs = total_ms // 3_600_000
    mins = (total_ms % 3_600_000) // 60_000
    secs = (total_ms % 60_000) // 1000
    ms = total_ms % 1000
    if for_srt:
        return f"{hrs:02}:{mins:02}:{secs:02},{ms:03}"
    return f"{hrs:02}:{mins:02}:{secs:02}.{ms:03}"


@dataclass
class Segment:
    index: int
    start: float
    end: float
    text: str


def to_segments(raw_segments: Iterable[dict]) -> List[Segment]:
    segments: List[Segment] = []
    for idx, item in enumerate(raw_segments):
        segments.append(
            Segment(
                index=idx + 1,
                start=float(item.get("start", 0.0)),
                end=float(item.get("end", 0.0)),
                text=str(item.get("text", "")).strip(),
            )
        )
    return segments


def render_txt(segments: list[Segment]) -> str:
    lines: list[str] = []
    for seg in segments:
        lines.append(
            f"[{format_ts(seg.start, for_srt=False)} --> {format_ts(seg.end, for_srt=False)}] {seg.text}"
        )
    return "\n".join(lines).strip() + "\n"


def render_srt(segments: list[Segment]) -> str:
    parts: list[str] = []
    for seg in segments:
        parts.append(str(seg.index))
        parts.append(f"{format_ts(seg.start, for_srt=True)} --> {format_ts(seg.end, for_srt=True)}")
        parts.append(seg.text)
        parts.append("")
    return "\n".join(parts).strip() + "\n"


def render_vtt(segments: list[Segment]) -> str:
    parts: list[str] = ["WEBVTT", ""]
    for seg in segments:
        parts.append(f"{format_ts(seg.start, for_srt=False)} --> {format_ts(seg.end, for_srt=False)}")
        parts.append(seg.text)
        parts.append("")
    return "\n".join(parts).strip() + "\n"


def render_md(segments: list[Segment], source: Path, model_name: str, language: str) -> str:
    lines = [
        "# Whisper ASR Result",
        "",
        f"- source: {source}",
        f"- model: {model_name}",
        f"- language: {language or 'unknown'}",
        f"- generated_at: {datetime.now(timezone.utc).isoformat()}",
        "",
        "## Segments",
        "",
    ]
    for seg in segments:
        lines.append(
            f"- `{format_ts(seg.start, for_srt=False)} --> {format_ts(seg.end, for_srt=False)}` {seg.text}"
        )
    return "\n".join(lines).strip() + "\n"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Whisper ASR with timestamps.")
    parser.add_argument("--input", "-i", required=True, help="Input audio/video file path.")
    parser.add_argument(
        "--output-dir",
        "-o",
        default="./xueqiu-data/asr",
        help="Output directory (default: ./xueqiu-data/asr).",
    )
    parser.add_argument(
        "--model",
        default="base",
        help="Whisper model name (tiny/base/small/medium/large).",
    )
    parser.add_argument(
        "--language",
        default="",
        help="Language hint (e.g. zh, en). Empty means auto detect.",
    )
    parser.add_argument(
        "--task",
        default="transcribe",
        choices=["transcribe", "translate"],
        help="Whisper task (default: transcribe).",
    )
    parser.add_argument(
        "--device",
        default="",
        help="Execution device (cpu/cuda). Empty means whisper default.",
    )
    parser.add_argument(
        "--formats",
        default="json,txt,srt,vtt",
        help="Comma-separated output formats: json,txt,srt,vtt,md.",
    )
    parser.add_argument(
        "--word-timestamps",
        action="store_true",
        help="Enable word-level timestamps (slower).",
    )
    parser.add_argument(
        "--beam-size",
        type=int,
        default=5,
        help="Beam size for decoding (default: 5).",
    )
    parser.add_argument(
        "--temperature",
        type=float,
        default=0.0,
        help="Decoding temperature (default: 0.0).",
    )
    parser.add_argument(
        "--initial-prompt",
        default="",
        help="Optional initial prompt to improve domain vocabulary.",
    )
    parser.add_argument(
        "--verbose",
        action="store_true",
        help="Show whisper decoding logs.",
    )
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()

    input_path = Path(args.input).expanduser().resolve()
    if not input_path.exists() or not input_path.is_file():
        raise SystemExit(f"input file not found: {input_path}")

    if shutil.which("ffmpeg") is None:
        raise SystemExit("ffmpeg not found in PATH. Please install ffmpeg first.")

    try:
        output_formats = parse_formats(args.formats)
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc

    out_dir = Path(args.output_dir).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    try:
        import whisper  # type: ignore
    except Exception as exc:  # pragma: no cover
        raise SystemExit(
            "failed to import whisper. Install it with: pip install -U openai-whisper"
        ) from exc

    print(f"[1/3] loading model: {args.model}")
    model = whisper.load_model(args.model, device=args.device or None)

    transcribe_kwargs = {
        "task": args.task,
        "language": args.language or None,
        "word_timestamps": args.word_timestamps,
        "beam_size": args.beam_size,
        "temperature": args.temperature,
        "initial_prompt": args.initial_prompt or None,
        "verbose": args.verbose,
    }

    print(f"[2/3] transcribing: {input_path}")
    result = model.transcribe(str(input_path), **transcribe_kwargs)

    segments = to_segments(result.get("segments", []))
    text = str(result.get("text", "")).strip()
    language = str(result.get("language", "")).strip()

    stamp = datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    base = f"{input_path.stem}_{args.model}_{stamp}"

    payload = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": str(input_path),
        "model": args.model,
        "task": args.task,
        "language": language,
        "text": text,
        "segments": [asdict(seg) for seg in segments],
        "options": {
            "word_timestamps": args.word_timestamps,
            "beam_size": args.beam_size,
            "temperature": args.temperature,
            "initial_prompt": args.initial_prompt,
            "device": args.device,
        },
    }

    print(f"[3/3] writing outputs to: {out_dir}")
    for fmt in output_formats:
        target = out_dir / f"{base}.{fmt}"
        if fmt == "json":
            target.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        elif fmt == "txt":
            target.write_text(render_txt(segments), encoding="utf-8")
        elif fmt == "srt":
            target.write_text(render_srt(segments), encoding="utf-8")
        elif fmt == "vtt":
            target.write_text(render_vtt(segments), encoding="utf-8")
        elif fmt == "md":
            target.write_text(render_md(segments, input_path, args.model, language), encoding="utf-8")
        print(f"  - {target}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
