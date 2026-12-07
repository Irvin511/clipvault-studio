from __future__ import annotations

import json
import math
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

import cv2
import numpy as np

from app.config import Settings
from app.models import (
    AnalyzeOutroResponse,
    OutroDetectionMetrics,
    QualityPreservationReport,
    TrimMode,
    VideoTechnicalInfo,
)


class VideoProcessingError(RuntimeError):
    """Raised when FFmpeg, FFprobe, or OpenCV processing fails."""


@dataclass
class FrameSample:
    timestamp: float
    white_ratio: float
    entropy: float


def check_ffmpeg_tools(settings: Settings) -> Tuple[bool, bool, Optional[str]]:
    """Verify real availability of ffmpeg and ffprobe binaries."""
    ffmpeg_path = shutil.which(settings.ffmpeg_bin)
    ffprobe_path = shutil.which(settings.ffprobe_bin)
    version: Optional[str] = None

    if ffmpeg_path:
        try:
            proc = subprocess.run(
                [ffmpeg_path, "-version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout:
                version = proc.stdout.splitlines()[0].strip()
        except Exception:
            version = None

    return bool(ffmpeg_path), bool(ffprobe_path), version


def _parse_fps(rate_str: str) -> float:
    if not rate_str or rate_str == "0/0":
        return 0.0
    if "/" in rate_str:
        num_s, den_s = rate_str.split("/", 1)
        num, den = float(num_s), float(den_s)
        return round(num / den, 4) if den != 0 else 0.0
    return round(float(rate_str), 4)


def _compute_aspect_ratio(width: int, height: int) -> str:
    if width <= 0 or height <= 0:
        return "unknown"
    divisor = math.gcd(width, height)
    return f"{width // divisor}:{height // divisor}"


def _extract_rotation(video_stream: dict) -> int:
    tags = video_stream.get("tags") or {}
    if "rotate" in tags:
        try:
            return abs(int(float(tags["rotate"]))) % 360
        except ValueError:
            pass
    for side in video_stream.get("side_data_list") or []:
        if "rotation" in side:
            try:
                return abs(int(float(side["rotation"]))) % 360
            except ValueError:
                pass
    return 0


def probe_video(video_path: Path, settings: Settings) -> VideoTechnicalInfo:
    """Inspect video technical metadata using ffprobe."""
    if not video_path.exists():
        raise VideoProcessingError(f"Archivo de video no encontrado: {video_path}")

    ffprobe_bin = shutil.which(settings.ffprobe_bin)
    if not ffprobe_bin:
        raise VideoProcessingError(
            "ffprobe no está instalado o no se encuentra en PATH. Instala FFmpeg antes de procesar videos."
        )

    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    if proc.returncode != 0:
        raise VideoProcessingError(f"Error al inspeccionar video con ffprobe: {proc.stderr.strip()}")

    data = json.loads(proc.stdout)
    streams = data.get("streams") or []
    fmt = data.get("format") or {}

    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)
    if not video_stream:
        raise VideoProcessingError("El archivo no contiene una pista de video válida.")

    width = int(video_stream.get("width") or 0)
    height = int(video_stream.get("height") or 0)
    rotation = _extract_rotation(video_stream)
    if rotation in (90, 270):
        width, height = height, width

    fps_fraction = video_stream.get("avg_frame_rate") or video_stream.get("r_frame_rate") or "0/0"
    if fps_fraction == "0/0":
        fps_fraction = video_stream.get("r_frame_rate") or "30/1"
    fps = _parse_fps(fps_fraction)

    duration_str = fmt.get("duration") or video_stream.get("duration") or "0"
    duration = round(float(duration_str), 4)

    bit_rate_raw = fmt.get("bit_rate") or video_stream.get("bit_rate")
    bitrate_kbps = round(float(bit_rate_raw) / 1000.0, 1) if bit_rate_raw else None

    file_size = int(fmt.get("size") or video_path.stat().st_size)

    return VideoTechnicalInfo(
        duration=duration,
        width=width,
        height=height,
        fps=fps,
        fps_fraction=fps_fraction,
        aspect_ratio=_compute_aspect_ratio(width, height),
        bitrate_kbps=bitrate_kbps,
        video_codec=video_stream.get("codec_name"),
        audio_codec=audio_stream.get("codec_name") if audio_stream else None,
        has_audio=audio_stream is not None,
        file_size_bytes=file_size,
    )


def generate_thumbnail(
    video_path: Path,
    output_path: Path,
    settings: Settings,
    timestamp: Optional[float] = None,
) -> Optional[Path]:
    """Generate a JPEG thumbnail from the video via FFmpeg."""
    ffmpeg_bin = shutil.which(settings.ffmpeg_bin)
    if not ffmpeg_bin or not video_path.exists():
        return None

    info = probe_video(video_path, settings)
    seek_t = timestamp if timestamp is not None else min(max(info.duration * 0.2, 0.2), max(info.duration - 0.5, 0.0))

    output_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-ss",
        f"{seek_t:.3f}",
        "-i",
        str(video_path),
        "-frames:v",
        "1",
        "-vf",
        "scale=360:-2",
        "-q:v",
        "3",
        str(output_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30, check=False)
    if proc.returncode == 0 and output_path.exists():
        return output_path
    return None


def _analyze_frame(frame: np.ndarray, lum_threshold: int) -> Tuple[float, float]:
    """Compute white background ratio and grayscale Shannon entropy on a downscaled frame."""
    h, w = frame.shape[:2]
    max_dim = 240
    if max(h, w) > max_dim:
        scale = max_dim / float(max(h, w))
        frame = cv2.resize(frame, (max(1, int(w * scale)), max(1, int(h * scale))), interpolation=cv2.INTER_AREA)

    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    saturation = hsv[:, :, 1]

    # Solid white pixels: high luminance AND low saturation (prevents false positives on bright colored frames)
    white_mask = (gray >= lum_threshold) & (saturation <= 35)
    white_ratio = float(np.mean(white_mask))

    # Shannon entropy on 64-bin luminance histogram (range: 0.0 to 6.0 bits)
    hist = cv2.calcHist([gray], [0], None, [64], [0, 256]).ravel()
    total = float(hist.sum())
    if total > 0:
        probs = hist / total
        nonzero = probs[probs > 0]
        entropy = float(-np.sum(nonzero * np.log2(nonzero)))
    else:
        entropy = 0.0

    return white_ratio, entropy


def _collect_samples_sequential(
    video_path: Path,
    start_time: float,
    end_time: float,
    target_fps: Optional[float],
    lum_threshold: int,
    native_fps: float,
) -> List[FrameSample]:
    """Read frames from [start_time, end_time] using sequential decode for reliable timestamps."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise VideoProcessingError(f"OpenCV no pudo abrir el video: {video_path}")

    try:
        fps = native_fps if native_fps > 0 else (cap.get(cv2.CAP_PROP_FPS) or 30.0)
        step = 1 if target_fps is None else max(1, int(round(fps / target_fps)))

        # Seek slightly before start_time so keyframe decoding stabilizes cleanly
        seek_ms = max(0.0, (start_time - 0.25) * 1000.0)
        if seek_ms > 0:
            cap.set(cv2.CAP_PROP_POS_MSEC, seek_ms)

        samples: List[FrameSample] = []
        frame_counter = 0

        while True:
            grabbed = cap.grab()
            if not grabbed:
                break

            pos_msec = cap.get(cv2.CAP_PROP_POS_MSEC)
            pos_sec = pos_msec / 1000.0 if pos_msec >= 0 else 0.0

            if pos_sec < start_time - 0.02:
                continue
            if pos_sec > end_time + 0.05:
                break

            if frame_counter % step == 0:
                ok, frame = cap.retrieve()
                if ok and frame is not None:
                    wr, ent = _analyze_frame(frame, lum_threshold)
                    samples.append(FrameSample(timestamp=round(pos_sec, 4), white_ratio=wr, entropy=ent))
            frame_counter += 1

        return samples
    finally:
        cap.release()


def analyze_outro(video_path: Path, video_id: str, settings: Settings) -> AnalyzeOutroResponse:
    """
    Detect Gemini Notebook solid-white outro in the last N seconds of a vertical video.
    Uses a two-stage strategy:
      1. Coarse scan (~5 fps) across the last 10 seconds to find a persistent white tail.
      2. Frame-accurate fine scan around the transition (+/- 0.6s) to pinpoint exact cut frame.
    """
    info = probe_video(video_path, settings)
    duration = info.duration

    scan_window = min(settings.outro_scan_window_seconds, duration)
    scan_start = round(max(0.0, duration - scan_window), 4)
    scan_end = duration
    lum_threshold = settings.outro_white_luminance_threshold
    ratio_threshold = settings.outro_white_ratio_threshold

    coarse_samples = _collect_samples_sequential(
        video_path=video_path,
        start_time=scan_start,
        end_time=scan_end,
        target_fps=settings.outro_coarse_fps,
        lum_threshold=lum_threshold,
        native_fps=info.fps,
    )

    if len(coarse_samples) < 4:
        return AnalyzeOutroResponse(
            video_id=video_id,
            detected=False,
            suggested_cut_time=duration,
            confidence=0.0,
            outro_duration=0.0,
            preview_start_time=round(max(0.0, duration - 2.0), 3),
            scan_window_start=scan_start,
            scan_window_end=scan_end,
            coarse_fps=settings.outro_coarse_fps,
            metrics=OutroDetectionMetrics(
                pre_white_ratio=0.0,
                outro_white_ratio=0.0,
                pre_entropy=0.0,
                outro_entropy=0.0,
                persistence_ratio=0.0,
                frames_analyzed=len(coarse_samples),
            ),
            message="No se pudieron extraer suficientes fotogramas para analizar el cierre. Usa el selector manual.",
            video_info=info,
        )

    # Allow skipping up to 1 trailing dark/fade frame at the very end (<= 0.25s)
    tail_end_idx = len(coarse_samples) - 1
    if (
        tail_end_idx >= 2
        and coarse_samples[tail_end_idx].white_ratio < ratio_threshold
        and coarse_samples[tail_end_idx - 1].white_ratio >= ratio_threshold
    ):
        tail_end_idx -= 1

    # Walk backwards from tail_end_idx to find contiguous white outro block
    tail_start_idx: Optional[int] = None
    if coarse_samples[tail_end_idx].white_ratio >= ratio_threshold:
        idx = tail_end_idx
        non_white_streak = 0
        last_valid_white = tail_end_idx
        while idx >= 0:
            if coarse_samples[idx].white_ratio >= (ratio_threshold - 0.03):
                last_valid_white = idx
                non_white_streak = 0
            else:
                non_white_streak += 1
                if non_white_streak >= 2:
                    break
            idx -= 1
        tail_start_idx = last_valid_white

    if tail_start_idx is None:
        avg_wr = float(np.mean([s.white_ratio for s in coarse_samples]))
        avg_ent = float(np.mean([s.entropy for s in coarse_samples]))
        return AnalyzeOutroResponse(
            video_id=video_id,
            detected=False,
            suggested_cut_time=duration,
            confidence=0.0,
            outro_duration=0.0,
            preview_start_time=round(max(0.0, duration - 2.0), 3),
            scan_window_start=scan_start,
            scan_window_end=scan_end,
            coarse_fps=settings.outro_coarse_fps,
            metrics=OutroDetectionMetrics(
                pre_white_ratio=round(avg_wr, 4),
                outro_white_ratio=round(coarse_samples[-1].white_ratio, 4),
                pre_entropy=round(avg_ent, 4),
                outro_entropy=round(coarse_samples[-1].entropy, 4),
                persistence_ratio=0.0,
                frames_analyzed=len(coarse_samples),
            ),
            message="No se detectó una cortinilla blanca final de Gemini Notebook. Puedes definir el punto de corte manualmente.",
            video_info=info,
        )

    tail_samples = coarse_samples[tail_start_idx : tail_end_idx + 1]
    pre_samples = coarse_samples[:tail_start_idx]

    outro_white_ratio = float(np.mean([s.white_ratio for s in tail_samples]))
    outro_entropy = float(np.mean([s.entropy for s in tail_samples]))
    persistence_ratio = float(np.mean([1.0 if s.white_ratio >= ratio_threshold else 0.0 for s in tail_samples]))
    coarse_cut_time = coarse_samples[tail_start_idx].timestamp
    outro_duration = max(0.0, duration - coarse_cut_time)

    pre_white_ratio = float(np.median([s.white_ratio for s in pre_samples])) if pre_samples else outro_white_ratio
    pre_entropy = float(np.median([s.entropy for s in pre_samples])) if pre_samples else outro_entropy

    # Stage 2: Frame-accurate refinement around coarse_cut_time
    fine_start = max(0.0, coarse_cut_time - 0.6)
    fine_end = min(duration, coarse_cut_time + 0.6)
    fine_samples = _collect_samples_sequential(
        video_path=video_path,
        start_time=fine_start,
        end_time=fine_end,
        target_fps=None,  # Full native FPS
        lum_threshold=lum_threshold,
        native_fps=info.fps,
    )

    refined_cut_time = coarse_cut_time
    if fine_samples:
        # Find first frame in fine pass where white ratio crosses >= ratio_threshold
        # and stays white for the next few frames
        first_white_idx: Optional[int] = None
        for i, sample in enumerate(fine_samples):
            if sample.white_ratio >= ratio_threshold:
                lookahead = fine_samples[i : min(len(fine_samples), i + 4)]
                if np.mean([x.white_ratio for x in lookahead]) >= ratio_threshold:
                    first_white_idx = i
                    break

        if first_white_idx is not None:
            # Walk backwards past any subtle fade-to-white ramp frames back to clean content
            cut_idx = first_white_idx
            ramp_threshold = min(0.45, max(0.18, pre_white_ratio + 0.08))
            for back in range(1, min(15, first_white_idx + 1)):
                prev = fine_samples[first_white_idx - back]
                if prev.white_ratio > ramp_threshold:
                    cut_idx = first_white_idx - back
                else:
                    break
            # Step back a 0.12s safety margin so zero white flash remains at the cut boundary
            refined_cut_time = max(0.2, fine_samples[cut_idx].timestamp - 0.12)

    outro_duration = round(max(0.0, duration - refined_cut_time), 3)

    # Confidence scoring
    white_jump = max(0.0, outro_white_ratio - pre_white_ratio)
    entropy_drop = max(0.0, pre_entropy - outro_entropy)

    has_pre_contrast = len(pre_samples) >= 2 and pre_white_ratio < 0.65
    duration_ok = 0.7 <= outro_duration <= 9.0

    score = 0.0
    if outro_white_ratio >= ratio_threshold:
        score += 0.30 + min(0.10, (outro_white_ratio - ratio_threshold) * 0.5)
    if persistence_ratio >= 0.80:
        score += 0.20
    if has_pre_contrast:
        score += min(0.25, white_jump * 0.45)
    if entropy_drop >= 0.6:
        score += min(0.15, entropy_drop * 0.08)
    if not duration_ok:
        score *= 0.45
    if not has_pre_contrast:
        score *= 0.4

    confidence = round(min(1.0, max(0.0, score)), 3)
    detected = confidence >= 0.55 and duration_ok and has_pre_contrast

    total_frames = len(coarse_samples) + len(fine_samples)

    if detected:
        suggested = round(refined_cut_time, 3)
        msg = (
            f"Cortinilla blanca detectada y retrocedida automáticamente (-0.12s anti-destello) a {suggested:.2f}s "
            f"(confianza {int(confidence * 100)}%)."
        )
    else:
        suggested = round(duration, 3)
        if not has_pre_contrast and outro_white_ratio >= ratio_threshold:
            msg = (
                "Los últimos segundos del video son mayormente blancos sin una transición clara. "
                "Ajusta el punto de corte manualmente."
            )
        else:
            msg = (
                "No se detectó una cortinilla blanca con confianza suficiente. "
                "Puedes elegir el punto de corte final manualmente."
            )

    return AnalyzeOutroResponse(
        video_id=video_id,
        detected=detected,
        suggested_cut_time=suggested,
        confidence=confidence,
        outro_duration=outro_duration if detected else 0.0,
        preview_start_time=round(max(0.0, suggested - 2.0), 3),
        scan_window_start=scan_start,
        scan_window_end=scan_end,
        coarse_fps=settings.outro_coarse_fps,
        metrics=OutroDetectionMetrics(
            pre_white_ratio=round(pre_white_ratio, 4),
            outro_white_ratio=round(outro_white_ratio, 4),
            pre_entropy=round(pre_entropy, 4),
            outro_entropy=round(outro_entropy, 4),
            persistence_ratio=round(persistence_ratio, 4),
            frames_analyzed=total_frames,
        ),
        message=msg,
        video_info=info,
    )


def _find_nearest_keyframe_delta(video_path: Path, target_time: float, settings: Settings) -> Optional[float]:
    """Return distance in seconds to the nearest keyframe around target_time using ffprobe."""
    ffprobe_bin = shutil.which(settings.ffprobe_bin)
    if not ffprobe_bin:
        return None

    interval_start = max(0.0, target_time - 0.5)
    cmd = [
        ffprobe_bin,
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-skip_frame",
        "nokey",
        "-show_entries",
        "frame=best_effort_timestamp_time,pkt_pts_time",
        "-read_intervals",
        f"{interval_start:.3f}%+1.0",
        "-print_format",
        "json",
        str(video_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=20, check=False)
    if proc.returncode != 0:
        return None

    try:
        data = json.loads(proc.stdout)
        deltas: List[float] = []
        for frame in data.get("frames") or []:
            ts_raw = frame.get("best_effort_timestamp_time") or frame.get("pkt_pts_time")
            if ts_raw is not None:
                deltas.append(abs(float(ts_raw) - target_time))
        return min(deltas) if deltas else None
    except Exception:
        return None


def _run_ffmpeg(cmd: List[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False)


def trim_video(
    input_path: Path,
    output_path: Path,
    cut_time: float,
    mode: TrimMode,
    settings: Settings,
) -> Tuple[VideoTechnicalInfo, VideoTechnicalInfo, str, QualityPreservationReport]:
    """
    Trim video from 0 to cut_time while preserving original resolution, aspect ratio, FPS, and audio.
    Uses `-c copy` when cleanly aligned on a keyframe boundary without overshoot, or falls back to
    high-fidelity x264 (`-c:v libx264 -crf 16 -preset slow -pix_fmt yuv420p -c:a copy`).
    """
    ffmpeg_bin = shutil.which(settings.ffmpeg_bin)
    if not ffmpeg_bin:
        raise VideoProcessingError(
            "FFmpeg no está instalado o no se encuentra en PATH. Instala FFmpeg para recortar videos."
        )

    original_info = probe_video(input_path, settings)
    if cut_time <= 0.1 or cut_time > original_info.duration + 0.05:
        raise VideoProcessingError(
            f"Punto de corte inválido ({cut_time:.2f}s). Debe estar entre 0.1s y {original_info.duration:.2f}s."
        )

    safe_cut = min(cut_time, original_info.duration)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    use_stream_copy = False
    if mode == TrimMode.COPY:
        use_stream_copy = True
    elif mode == TrimMode.AUTO:
        keyframe_delta = _find_nearest_keyframe_delta(input_path, safe_cut, settings)
        if keyframe_delta is not None and keyframe_delta <= 0.05:
            use_stream_copy = True

    encoding_mode = "high_fidelity_reencode"
    audio_copied = original_info.has_audio

    if use_stream_copy:
        cmd_copy = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(input_path),
            "-t",
            f"{safe_cut:.4f}",
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c",
            "copy",
            "-avoid_negative_ts",
            "make_zero",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        proc = _run_ffmpeg(cmd_copy)
        if proc.returncode == 0 and output_path.exists():
            candidate_info = probe_video(output_path, settings)
            # In AUTO mode, never let stream copy overshoot past safe_cut into white outro frames
            if mode == TrimMode.COPY or (
                candidate_info.duration <= safe_cut + 0.04
                and candidate_info.duration >= safe_cut - 0.15
            ):
                encoding_mode = "stream_copy"
                report = QualityPreservationReport(
                    same_resolution=(
                        candidate_info.width == original_info.width
                        and candidate_info.height == original_info.height
                    ),
                    same_fps=abs(candidate_info.fps - original_info.fps) <= 0.15,
                    audio_copied=original_info.has_audio and candidate_info.has_audio,
                    target_cut_delta_seconds=round(abs(candidate_info.duration - safe_cut), 4),
                )
                return original_info, candidate_info, encoding_mode, report

    # High-fidelity frame-exact re-encode preserving exact resolution, FPS, and copying original audio
    cmd_hq = [
        ffmpeg_bin,
        "-y",
        "-i",
        str(input_path),
        "-t",
        f"{safe_cut:.4f}",
        "-map",
        "0:v:0",
        "-map",
        "0:a?",
        "-c:v",
        "libx264",
        "-crf",
        str(settings.ffmpeg_x264_crf),
        "-preset",
        settings.ffmpeg_x264_preset,
        "-pix_fmt",
        "yuv420p",
        "-fps_mode",
        "passthrough",
        "-c:a",
        "copy",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    proc = _run_ffmpeg(cmd_hq)

    # Fallback ONLY for audio codec if source .mov audio (e.g. PCM) is incompatible with MP4 container
    if proc.returncode != 0 and original_info.has_audio:
        audio_copied = False
        cmd_hq_aac = [
            ffmpeg_bin,
            "-y",
            "-i",
            str(input_path),
            "-t",
            f"{safe_cut:.4f}",
            "-map",
            "0:v:0",
            "-map",
            "0:a?",
            "-c:v",
            "libx264",
            "-crf",
            str(settings.ffmpeg_x264_crf),
            "-preset",
            settings.ffmpeg_x264_preset,
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "passthrough",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        proc = _run_ffmpeg(cmd_hq_aac)

    if proc.returncode != 0 or not output_path.exists():
        raise VideoProcessingError(f"Error al recortar el video con FFmpeg: {proc.stderr[-600:]}")

    trimmed_info = probe_video(output_path, settings)
    report = QualityPreservationReport(
        same_resolution=(
            trimmed_info.width == original_info.width and trimmed_info.height == original_info.height
        ),
        same_fps=abs(trimmed_info.fps - original_info.fps) <= 0.15,
        audio_copied=audio_copied and trimmed_info.has_audio,
        target_cut_delta_seconds=round(abs(trimmed_info.duration - safe_cut), 4),
    )
    return original_info, trimmed_info, encoding_mode, report
