#!/usr/bin/env python3
"""
Verification script for ClipVault Studio Phase 2 Video Engine.
Generates realistic 9:16 vertical videos simulating Gemini Notebook exports
(with solid-white outro + blue icon + text + AAC audio, fade transition, and no-outro edge case),
and verifies:
  1. Outro start detection error <= 0.3 seconds.
  2. Exact resolution (width x height), FPS, and audio preservation after trimming.
  3. Zero residual white outro frames at the end of the trimmed video.
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import Settings
from app.models import TrimMode
from app.services.video_processor import analyze_outro, check_ffmpeg_tools, probe_video, trim_video


def create_synthetic_vertical_video(
    output_mp4: Path,
    content_seconds: float,
    outro_seconds: float,
    width: int = 720,
    height: int = 1280,
    fps: int = 30,
    fade_frames: int = 0,
) -> None:
    """Generate a vertical 9:16 H.264 + AAC MP4 simulating a Gemini Notebook video."""
    tmp_raw = output_mp4.with_suffix(".raw.mp4")
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    writer = cv2.VideoWriter(str(tmp_raw), fourcc, float(fps), (width, height))
    if not writer.isOpened():
        raise RuntimeError("No se pudo abrir cv2.VideoWriter para generar el video sintético.")

    content_frames = int(round(content_seconds * fps))
    outro_frames = int(round(outro_seconds * fps))
    total_frames = content_frames + outro_frames

    # Pre-build a rich vertical content background texture
    y_grad = np.linspace(25, 115, height, dtype=np.uint8)[:, None]
    x_grad = np.linspace(20, 95, width, dtype=np.uint8)[None, :]

    for idx in range(total_frames):
        if idx < content_frames:
            frame = np.zeros((height, width, 3), dtype=np.uint8)
            shift = int((idx * 3) % 120)
            frame[:, :, 0] = np.clip(y_grad + shift // 2, 0, 220)
            frame[:, :, 1] = np.clip(x_grad + 35, 0, 200)
            frame[:, :, 2] = np.clip((y_grad // 2) + (x_grad // 2) + 20, 0, 210)

            # Moving visual elements + simulated subtitle box
            cx = int(width * 0.5 + np.sin(idx * 0.12) * 160)
            cy = int(height * 0.42 + np.cos(idx * 0.08) * 120)
            cv2.circle(frame, (cx, cy), 95, (230, 145, 50), -1)
            cv2.rectangle(frame, (60, height - 290), (width - 60, height - 150), (18, 18, 22), -1)
            cv2.putText(
                frame,
                f"ClipVault Test Frame {idx}",
                (90, height - 205),
                cv2.FONT_HERSHEY_SIMPLEX,
                1.05,
                (240, 240, 240),
                2,
                cv2.LINE_AA,
            )

            # Optional short white fade-in ramp right before outro
            if fade_frames > 0 and idx >= content_frames - fade_frames:
                alpha = (idx - (content_frames - fade_frames) + 1) / float(fade_frames + 1)
                white = np.full_like(frame, 252)
                frame = cv2.addWeighted(frame, 1.0 - alpha, white, alpha, 0)
        else:
            # Solid white Gemini Notebook outro (RGB > 245) + centered blue icon + label
            frame = np.full((height, width, 3), 252, dtype=np.uint8)
            outro_idx = idx - content_frames
            radius = min(56, 20 + outro_idx * 3)
            cv2.circle(frame, (width // 2, height // 2 - 45), radius, (232, 115, 26), -1)
            cv2.putText(
                frame,
                "Gemini Notebook",
                (width // 2 - 175, height // 2 + 75),
                cv2.FONT_HERSHEY_SIMPLEX,
                1.25,
                (55, 58, 64),
                3,
                cv2.LINE_AA,
            )
        writer.write(frame)

    writer.release()

    # Mux to clean H.264 (yuv420p) + synthetic 440Hz AAC audio track using FFmpeg
    total_dur = content_seconds + outro_seconds
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(tmp_raw),
        "-f",
        "lavfi",
        "-i",
        f"sine=frequency=440:duration={total_dur:.3f}",
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "veryfast",
        "-pix_fmt",
        "yuv420p",
        "-r",
        str(fps),
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-shortest",
        "-movflags",
        "+faststart",
        str(output_mp4),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    tmp_raw.unlink(missing_ok=True)
    if proc.returncode != 0:
        raise RuntimeError(f"FFmpeg mux error: {proc.stderr[-500:]}")


def main() -> int:
    settings = Settings(ffmpeg_x264_preset="medium")
    ff_ok, fp_ok, ff_ver = check_ffmpeg_tools(settings)
    print(f"[CHECK] FFmpeg={ff_ok} | FFprobe={fp_ok} | Version={ff_ver}")
    if not (ff_ok and fp_ok):
        print("[ERROR] FFmpeg/FFprobe no disponibles.")
        return 1

    work_dir = Path(tempfile.mkdtemp(prefix="clipvault_verify_"))
    try:
        # Case A: Abrupt Gemini Notebook white outro at 12.0s (total 15.0s)
        vid_a = work_dir / "gemini_abrupt.mp4"
        create_synthetic_vertical_video(vid_a, content_seconds=12.0, outro_seconds=3.0, width=720, height=1280, fps=30)
        res_a = analyze_outro(vid_a, "test_a", settings)
        err_a = abs(res_a.suggested_cut_time - 12.0)
        print(
            f"[CASE A - Abrupt Outro @ 12.00s] detected={res_a.detected}, "
            f"suggested={res_a.suggested_cut_time:.3f}s, error={err_a:.3f}s, conf={res_a.confidence}"
        )
        assert res_a.detected, "Case A should detect white outro"
        assert err_a <= 0.3, f"Case A detection error {err_a:.3f}s exceeded 0.3s limit"

        trimmed_a = work_dir / "gemini_abrupt_trimmed.mp4"
        orig_info, trim_info, mode, report = trim_video(
            vid_a, trimmed_a, res_a.suggested_cut_time, TrimMode.AUTO, settings
        )
        print(
            f"[TRIM A] mode={mode}, orig={orig_info.duration:.2f}s ({orig_info.width}x{orig_info.height}@{orig_info.fps}fps) -> "
            f"trimmed={trim_info.duration:.2f}s ({trim_info.width}x{trim_info.height}@{trim_info.fps}fps), "
            f"audio_copied={report.audio_copied}"
        )
        assert report.same_resolution, "Resolution must be preserved identically"
        assert report.same_fps, "FPS must be preserved identically"
        assert report.audio_copied, "Original audio track must be copied"
        assert abs(trim_info.duration - res_a.suggested_cut_time) <= 0.12

        # Verify trimmed video no longer has white outro
        recheck = analyze_outro(trimmed_a, "test_a_trimmed", settings)
        print(f"[RECHECK TRIM A] detected_outro_after_trim={recheck.detected}")
        assert not recheck.detected, "Trimmed video must not retain white outro"

        # Case B: Fade-to-white ramp (4 frames) starting ~11.3s + 3.0s white outro
        vid_b = work_dir / "gemini_fade.mp4"
        create_synthetic_vertical_video(
            vid_b, content_seconds=11.4, outro_seconds=3.0, width=720, height=1280, fps=30, fade_frames=4
        )
        res_b = analyze_outro(vid_b, "test_b", settings)
        err_b = abs(res_b.suggested_cut_time - 11.4)
        print(
            f"[CASE B - Fade Ramp Outro @ 11.40s] detected={res_b.detected}, "
            f"suggested={res_b.suggested_cut_time:.3f}s, error={err_b:.3f}s, conf={res_b.confidence}"
        )
        assert res_b.detected, "Case B should detect white outro"
        assert err_b <= 0.3, f"Case B detection error {err_b:.3f}s exceeded 0.3s limit"

        # Case C: Edge case - No outro at all
        vid_c = work_dir / "no_outro.mp4"
        create_synthetic_vertical_video(vid_c, content_seconds=12.0, outro_seconds=0.0, width=720, height=1280, fps=30)
        res_c = analyze_outro(vid_c, "test_c", settings)
        print(
            f"[CASE C - No Outro] detected={res_c.detected}, "
            f"suggested={res_c.suggested_cut_time:.3f}s, conf={res_c.confidence}"
        )
        assert not res_c.detected, "Case C must NOT falsely detect an outro"

        print("\n[SUCCESS] Todas las verificaciones de Fase 2 pasaron correctamente.")
        return 0
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
