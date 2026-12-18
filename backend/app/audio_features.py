"""Decode mp3/mp4 and extract Spotify-like audio features + readable tags.

Note: the original model was trained on platform audio features. Here the
features are estimated locally with librosa heuristics (and ffmpeg decoding),
so values are approximations with the same 0-1 / physical scales.
"""
from __future__ import annotations

import math
import os
import re
import subprocess

import imageio_ffmpeg
import librosa
import numpy as np
from mutagen import File as MutagenFile

SR = 22050
N_FFT = 2048
HOP = 512
MAX_ANALYSIS_SECONDS = 900

KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def _clamp(v: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return float(max(lo, min(hi, v)))


# ---------------------------------------------------------------------------
# metadata & decoding
# ---------------------------------------------------------------------------
def read_metadata(path: str, filename: str) -> dict:
    meta = {"title": "", "artist": "", "album": "", "date_raw": "", "genre": "", "format": "", "duration_sec": None}
    try:
        audio = MutagenFile(path, easy=True)
        if audio is not None:
            tags = audio.tags or {}

            def first(key):
                try:
                    v = tags.get(key)
                    if isinstance(v, (list, tuple)) and v:
                        return str(v[0]).strip()
                    return str(v).strip() if v else ""
                except Exception:
                    return ""

            meta["title"] = first("title")
            meta["artist"] = first("artist")
            meta["album"] = first("album")
            meta["date_raw"] = first("date") or first("year")
            meta["genre"] = first("genre")
            length = getattr(getattr(audio, "info", None), "length", None)
            if isinstance(length, (int, float)) and length > 0:
                meta["duration_sec"] = float(length)
    except Exception:
        pass

    ext = os.path.splitext(filename)[1].lower().lstrip(".")
    meta["format"] = ext.upper()

    stem = os.path.splitext(filename)[0]
    stem_clean = re.sub(r"^\s*\d{1,3}[\s._\-、]+", "", stem).strip()
    if not meta["title"] or not meta["artist"]:
        if " - " in stem_clean:
            left, right = stem_clean.split(" - ", 1)
            if not meta["artist"]:
                meta["artist"] = left.strip()
            if not meta["title"]:
                meta["title"] = right.strip()
        elif not meta["title"]:
            meta["title"] = stem_clean or stem

    # parse date hints
    raw = meta.get("date_raw") or ""
    meta["release_year"] = None
    meta["release_month"] = None
    m = re.search(r"(19\d{2}|20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", raw)
    if m:
        meta["release_year"] = int(m.group(1))
        meta["release_month"] = int(m.group(2))
        meta["release_date"] = f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    else:
        m2 = re.search(r"(19\d{2}|20\d{2})", raw)
        if m2:
            meta["release_year"] = int(m2.group(1))
            meta["release_date"] = f"{int(m2.group(1)):04d}-01-01"
        else:
            meta["release_date"] = ""
    return meta


def decode_audio(path: str, sr: int = SR) -> np.ndarray:
    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    cmd = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        path,
        "-vn",
        "-ac",
        "1",
        "-ar",
        str(sr),
        "-t",
        str(MAX_ANALYSIS_SECONDS),
        "-f",
        "f32le",
        "-",
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, timeout=180)
    except subprocess.TimeoutExpired:
        raise ValueError("音频解码超时，请尝试更短的文件")
    if proc.returncode != 0 or len(proc.stdout) < sr * 0.5 * 4:
        err = proc.stderr.decode("utf-8", errors="ignore").strip().splitlines()
        msg = err[-1] if err else "无音频轨或格式不受支持"
        raise ValueError(f"无法读取音频：{msg}")
    y = np.frombuffer(proc.stdout, dtype=np.float32).astype(np.float32).copy()
    return y


# ---------------------------------------------------------------------------
# feature estimation
# ---------------------------------------------------------------------------
def _estimate_key_mode(chroma_mean: np.ndarray):
    best = (-2.0, 0, 1)
    c = chroma_mean - np.mean(chroma_mean)
    denom_c = np.sqrt(np.sum(c * c)) + 1e-9
    for tonic in range(12):
        for mode, profile in ((1, MAJOR_PROFILE), (0, MINOR_PROFILE)):
            p = np.roll(profile, tonic)
            p = p - np.mean(p)
            denom_p = np.sqrt(np.sum(p * p)) + 1e-9
            corr = float(np.sum(c * p) / (denom_c * denom_p))
            if corr > best[0]:
                best = (corr, tonic, mode)
    return best[1], best[2], best[0]


def compute_audio_features(y: np.ndarray, sr: int, duration_min: float) -> dict:
    if len(y) < sr * 0.3:
        raise ValueError("音频太短，无法分析（至少需要 0.5 秒）")
    y = np.asarray(y, dtype=np.float32)
    peak = float(np.max(np.abs(y))) if len(y) else 0.0
    if peak < 1e-4:
        raise ValueError("音频几乎静音，无法提取特征")

    S = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP))
    rms = librosa.feature.rms(S=S, frame_length=N_FFT, hop_length=HOP)[0]
    rms_mean = float(np.mean(rms)) + 1e-9
    loudness_dbfs = 20.0 * math.log10(rms_mean)
    # Align RMS dBFS with the platform loudness distribution of the training data.
    loudness = _clamp(loudness_dbfs + 6.0, -45.0, 0.0)
    loud_norm = _clamp((loudness + 25.0) / 25.0, 0.0, 1.0)

    onset_env = librosa.onset.onset_strength(y=y, sr=sr, hop_length=HOP)
    onset_p95 = float(np.percentile(onset_env, 95)) + 1e-9
    flux_norm = _clamp(float(np.mean(onset_env)) / onset_p95, 0.0, 1.0)
    flux_cv = _clamp(float(np.std(onset_env)) / (float(np.mean(onset_env)) + 1e-9), 0.0, 3.0) / 3.0

    try:
        tempo_raw, beat_frames = librosa.beat.beat_track(onset_envelope=onset_env, sr=sr, hop_length=HOP)
        tempo = float(np.atleast_1d(tempo_raw)[0])
        beat_frames = np.asarray(beat_frames)
    except Exception:
        tempo, beat_frames = 110.0, np.array([], dtype=int)
    if not math.isfinite(tempo) or tempo <= 0:
        tempo = 110.0
    while tempo < 60:
        tempo *= 2.0
    while tempo > 190:
        tempo /= 2.0
    tempo = _clamp(tempo, 40.0, 220.0)

    beat_strength = 0.0
    rhythm_regularity = 0.6
    if len(beat_frames) >= 3:
        frames = np.clip(beat_frames.astype(int), 0, len(onset_env) - 1)
        beat_strength = _clamp(float(np.mean(onset_env[frames])) / onset_p95, 0.0, 1.0)
        intervals = np.diff(beat_frames).astype(float)
        intervals = intervals[intervals > 0]
        if len(intervals) >= 3:
            cv = float(np.std(intervals)) / (float(np.mean(intervals)) + 1e-9)
            rhythm_regularity = _clamp(1.0 - cv / 0.35, 0.0, 1.0)

    flatness = float(np.mean(librosa.feature.spectral_flatness(S=S)))
    zcr = float(np.mean(librosa.feature.zero_crossing_rate(y, frame_length=N_FFT, hop_length=HOP)))
    centroid = float(np.mean(librosa.feature.spectral_centroid(S=S, sr=sr)))
    rolloff = float(np.mean(librosa.feature.spectral_rolloff(S=S, sr=sr, roll_percent=0.85)))

    try:
        chroma = librosa.feature.chroma_cqt(y=y, sr=sr, hop_length=HOP)
        chroma_mean = np.mean(chroma, axis=1)
    except Exception:
        chroma_mean = np.ones(12) / 12.0
    key, mode, key_corr = _estimate_key_mode(chroma_mean)

    try:
        y_harm, y_perc = librosa.effects.hpss(y)
        harm_e = float(np.sum(y_harm.astype(np.float64) ** 2))
        perc_e = float(np.sum(y_perc.astype(np.float64) ** 2))
        perc_ratio = perc_e / (harm_e + perc_e + 1e-9)
    except Exception:
        perc_ratio = 0.2
    perc_ratio = _clamp(perc_ratio, 0.0, 1.0)

    # Energy: loudness + onset activity
    energy = _clamp(0.68 * loud_norm + 0.32 * flux_norm, 0.0, 1.0)

    # Danceability: beat strength (discounted without percussive content) + tempo sweet spot + regularity
    tempo_sweet = math.exp(-(((tempo - 115.0) / 55.0) ** 2))
    perc_gate = _clamp(perc_ratio * 3.0, 0.1, 1.0)
    danceability = _clamp(
        0.06
        + 0.35 * beat_strength * perc_gate
        + 0.22 * tempo_sweet
        + 0.13 * rhythm_regularity
        + 0.12 * loud_norm
        + 0.18 * _clamp(perc_ratio * 2.5, 0.0, 1.0)
        - 0.10 * flatness,
        0.03,
        0.98,
    )

    # Speechiness: noisy/flat spectrum + high zero-crossing + mid-band focus
    mid_band_ratio = _clamp((centroid - 700.0) / 2600.0, 0.0, 1.0)
    speechiness = _clamp(0.035 + 1.15 * flatness + 0.45 * max(0.0, zcr - 0.06) + 0.30 * mid_band_ratio, 0.01, 0.95)

    # Acousticness: soft, high harmonic ratio, not loud
    acousticness = _clamp(0.90 - 0.75 * energy - 0.85 * perc_ratio + 0.20 * (1.0 - loud_norm) - 0.15 * flux_norm, 0.02, 0.98)

    # Instrumentalness: heuristic vocal-presence proxy (editable slider in the UI compensates for its uncertainty)
    vocal_likelihood = _clamp(
        0.42 + 2.4 * speechiness + 1.3 * perc_ratio + 0.5 * flux_norm - 0.45 * (1.0 - loud_norm),
        0.0,
        1.0,
    )
    instrumentalness = _clamp(1.05 - 1.25 * vocal_likelihood, 0.0, 0.90)

    # Liveness: reverberant/flat + variation proxy
    liveness = _clamp(0.07 + 0.55 * flatness + 0.25 * flux_cv + 0.10 * (1.0 - loud_norm), 0.03, 0.9)

    # Valence: major mode, tempo, brightness, energy
    mode_score = 0.64 if mode == 1 else 0.36
    tempo_norm = _clamp((tempo - 70.0) / 100.0, 0.0, 1.0)
    brightness = _clamp((centroid - 900.0) / 3200.0, 0.0, 1.0)
    valence = _clamp(0.48 * mode_score + 0.20 * tempo_norm + 0.14 * brightness + 0.18 * energy, 0.02, 0.98)

    time_signature = 4

    features = {
        "danceability": round(danceability, 3),
        "energy": round(energy, 3),
        "key": int(key),
        "loudness": round(loudness, 2),
        "mode": int(mode),
        "speechiness": round(speechiness, 3),
        "acousticness": round(acousticness, 3),
        "instrumentalness": round(instrumentalness, 3),
        "liveness": round(liveness, 3),
        "valence": round(valence, 3),
        "tempo": round(tempo, 1),
        "time_signature": int(time_signature),
        "duration_min": round(max(0.01, duration_min), 3),
    }
    debug = {
        "rms_dbfs": round(loudness_dbfs, 2),
        "beat_strength": round(beat_strength, 3),
        "rhythm_regularity": round(rhythm_regularity, 3),
        "spectral_flatness": round(flatness, 4),
        "zcr": round(zcr, 4),
        "centroid_hz": round(centroid, 1),
        "rolloff_hz": round(rolloff, 1),
        "percussive_ratio": round(perc_ratio, 3),
        "key_corr": round(key_corr, 3),
        "mid_band_ratio": round(mid_band_ratio, 3),
    }
    return features, debug


# ---------------------------------------------------------------------------
# readable tags & meters
# ---------------------------------------------------------------------------
def build_tags(f: dict) -> list[dict]:
    tags = []
    d, e, ac, ins, sp, lv, va = (
        f["danceability"],
        f["energy"],
        f["acousticness"],
        f["instrumentalness"],
        f["speechiness"],
        f["liveness"],
        f["valence"],
    )
    tempo, loud, dur = f["tempo"], f["loudness"], f["duration_min"]
    key_name = KEY_NAMES[f["key"] % 12]
    mode_name = "大调" if f["mode"] == 1 else "小调"

    if d >= 0.72:
        tags.append({"label": "高可舞性", "group": "节奏", "tone": "good"})
    elif d <= 0.44:
        tags.append({"label": "节奏沉稳", "group": "节奏", "tone": "neutral"})
    if e >= 0.75:
        tags.append({"label": "高能量", "group": "能量", "tone": "hot"})
    elif e <= 0.35:
        tags.append({"label": "柔和安静", "group": "能量", "tone": "cool"})
    if ac >= 0.55:
        tags.append({"label": "原声倾向", "group": "音色", "tone": "warm"})
    elif ac <= 0.08:
        tags.append({"label": "电子制作感", "group": "音色", "tone": "cool"})
    if ins >= 0.5:
        tags.append({"label": "器乐/纯音乐倾向", "group": "音色", "tone": "warm"})
    if sp >= 0.33:
        tags.append({"label": "说唱/语音感强", "group": "人声", "tone": "hot"})
    elif sp >= 0.16:
        tags.append({"label": "半说唱/念白感", "group": "人声", "tone": "neutral"})
    if lv >= 0.5:
        tags.append({"label": "现场感强", "group": "场景", "tone": "warm"})
    if va >= 0.66:
        tags.append({"label": "情绪明快", "group": "情绪", "tone": "good"})
    elif va <= 0.33:
        tags.append({"label": "情绪忧郁/内省", "group": "情绪", "tone": "cool"})
    if tempo >= 140:
        tags.append({"label": "快节奏", "group": "节奏", "tone": "hot"})
    elif tempo >= 95:
        tags.append({"label": "中速律动", "group": "节奏", "tone": "neutral"})
    else:
        tags.append({"label": "慢速抒情", "group": "节奏", "tone": "cool"})
    tags.append({"label": f"{key_name} {mode_name}", "group": "调性", "tone": "neutral"})
    if loud >= -5.0:
        tags.append({"label": "响度饱满", "group": "制作", "tone": "hot"})
    elif loud <= -13.0:
        tags.append({"label": "响度偏轻", "group": "制作", "tone": "cool"})
    if dur >= 5.0:
        tags.append({"label": "长时长作品", "group": "时长", "tone": "neutral"})
    elif dur <= 2.3:
        tags.append({"label": "短平快时长", "group": "时长", "tone": "neutral"})
    return tags


def build_meters(f: dict) -> list[dict]:
    specs = [
        ("danceability", "可舞性", "节奏与律动适合跟着摇摆的程度"),
        ("energy", "能量感", "响度、节奏密度与整体强度"),
        ("valence", "情绪正向度", "明快积极 vs 忧郁内省"),
        ("acousticness", "原声度", "原声乐器比例，越低越偏电子制作"),
        ("instrumentalness", "器乐度", "不含人声、偏纯器乐的程度"),
        ("speechiness", "语音/说唱感", "说唱、念白或口语化程度"),
        ("liveness", "现场感", "现场录音、观众氛围的倾向"),
    ]
    meters = []
    for key, label, desc in specs:
        v = float(f[key])
        meters.append({"key": key, "label": label, "value": round(v, 3), "percent": round(_clamp(v) * 100, 1), "desc": desc})
    return meters


def build_waveform(y: np.ndarray, bars: int = 88) -> list[float]:
    if len(y) == 0:
        return []
    chunk = max(1, len(y) // bars)
    n = len(y) // chunk
    trimmed = y[: n * chunk].reshape(n, chunk)
    peaks = np.max(np.abs(trimmed), axis=1)
    m = float(np.max(peaks)) or 1.0
    return [round(float(p / m), 3) for p in peaks]


def analyze_audio_file(path: str, filename: str) -> dict:
    meta = read_metadata(path, filename)
    y = decode_audio(path)
    decoded_sec = len(y) / float(SR)
    total_sec = meta.get("duration_sec") or decoded_sec
    features, debug = compute_audio_features(y, SR, duration_min=total_sec / 60.0)
    return {
        "metadata": meta,
        "audio_features": features,
        "debug_features": debug,
        "tags": build_tags(features),
        "meters": build_meters(features),
        "waveform": build_waveform(y),
        "duration_sec": round(float(total_sec), 2),
        "analyzed_seconds": round(float(decoded_sec), 2),
    }
