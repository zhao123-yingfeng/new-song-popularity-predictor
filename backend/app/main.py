"""FastAPI backend for the new-song popularity prediction site."""
from __future__ import annotations

import datetime as dt
import math
import os
import re
import threading
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .artist_heat import lookup_artist
from .audio_features import analyze_audio_file, compute_audio_features
from .config import ALLOWED_AUDIO_EXT, FRONTEND_DIR, MAX_UPLOAD_MB, UPLOAD_DIR
from .predictor import Predictor

import numpy as np

FEAT_PATTERN = re.compile(r"(?i)\b(feat\.?|ft\.?|featuring)\b")
CO_SPLIT = re.compile(r"[,，、;；/|&]+")

predictor: Predictor | None = None
_predictor_lock = threading.Lock()


def get_predictor() -> Predictor:
    global predictor
    if predictor is None:
        with _predictor_lock:
            if predictor is None:
                predictor = Predictor()
    return predictor


def _warmup_audio_pipeline():
    # JIT-compile numba kernels in the background so the first upload is fast.
    try:
        sr = 22050
        t = np.arange(sr * 2, dtype=np.float32) / sr
        y = (0.2 * np.sin(2 * np.pi * 220 * t) + 0.1 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
        compute_audio_features(y, sr, duration_min=2 / 60)
        print("[startup] audio feature pipeline warmed up")
    except Exception as exc:  # pragma: no cover
        print("[startup] audio warmup skipped:", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    get_predictor()
    threading.Thread(target=_warmup_audio_pipeline, daemon=True).start()
    print("[startup] models loaded, serving on http://127.0.0.1:8000")
    yield


app = FastAPI(title="新歌热度预测 API", version="1.0.0", lifespan=lifespan)

if os.path.isdir(FRONTEND_DIR):
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIR), name="assets")


class ArtistLookupRequest(BaseModel):
    name: str = ""
    manual: dict | None = None
    prefer_source: str = "auto"


class PredictRequest(BaseModel):
    audio_features: dict = Field(default_factory=dict)
    track_name: str = ""
    artist: str = ""
    co_artists: str | list[str] | None = None
    release_date: str = ""
    explicit: bool = False
    manual: dict | None = None
    prefer_source: str = "auto"


def _parse_release_date(value: str | None):
    today = dt.date.today()
    raw = (value or "").strip()
    if not raw:
        return today.year, today.month, today.isoformat()
    m = re.search(r"(19\d{2}|20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})", raw)
    if m:
        y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    else:
        m2 = re.search(r"(19\d{2}|20\d{2})[-/.年]?(\d{1,2})?", raw)
        if not m2:
            return today.year, today.month, today.isoformat()
        y = int(m2.group(1))
        mo = int(m2.group(2)) if m2.group(2) else today.month
        d = 1
    mo = max(1, min(12, mo))
    d = max(1, min(28, d))
    return y, mo, f"{y:04d}-{mo:02d}-{d:02d}"


def _split_artists(artist: str, co_artists):
    primary = (artist or "").strip()
    co_list: list[str] = []
    if isinstance(co_artists, str):
        for part in CO_SPLIT.split(co_artists):
            p = part.strip()
            if p:
                co_list.append(p)
    elif isinstance(co_artists, (list, tuple)):
        for item in co_artists:
            p = str(item).strip()
            if p:
                co_list.append(p)
    if primary and FEAT_PATTERN.search(primary):
        parts = FEAT_PATTERN.split(primary, maxsplit=1)
        before = parts[0].strip(" -")
        after = parts[2].strip() if len(parts) > 2 else ""
        if before:
            primary = before
        if after:
            for part in CO_SPLIT.split(after):
                p = part.strip()
                if p:
                    co_list.append(p)
    # drop duplicate co-artists equal to primary
    co_list = [c for c in co_list if c.lower() != primary.lower()]
    artist_count = max(1, (1 if primary else 0) + len(co_list))
    return primary, co_list, artist_count


def _build_info(track_name, artist, co_artists, release_date, explicit) -> tuple[dict, dict]:
    primary, co_list, artist_count = _split_artists(artist, co_artists)
    release_year, release_month, normalized_date = _parse_release_date(release_date)
    title = (track_name or "").strip()
    info = {
        "track_name": title,
        "release_year": release_year,
        "release_month": release_month,
        "explicit": bool(explicit),
        "artist_count": artist_count,
        "has_feat": bool(FEAT_PATTERN.search(title)),
    }
    context = {
        "primary_artist": primary,
        "co_artists": co_list,
        "artist_count": artist_count,
        "release_date": normalized_date,
        "release_year": release_year,
        "release_month": release_month,
    }
    return info, context


def _run_analysis(audio_features, predictor_obj, artist_req):
    info, ctx = _build_info(
        artist_req.get("track_name", ""),
        artist_req.get("artist", ""),
        artist_req.get("co_artists"),
        artist_req.get("release_date", ""),
        artist_req.get("explicit", False),
    )
    artist_result = lookup_artist(
        ctx["primary_artist"],
        manual=artist_req.get("manual"),
        prefer=artist_req.get("prefer_source", "auto"),
    )
    prediction = predictor_obj.predict(audio_features, info, artist_result)
    return artist_result, prediction, ctx


@app.get("/")
def index():
    path = os.path.join(FRONTEND_DIR, "index.html")
    if not os.path.exists(path):
        raise HTTPException(status_code=404, detail="frontend not found")
    return FileResponse(path)


@app.get("/api/health")
def health():
    p = get_predictor()
    return {
        "status": "ok",
        "models_loaded": True,
        "artist_db_size": p.meta.get("artist_db_size"),
        "holdout_metrics": p.meta.get("holdout_metrics"),
        "max_upload_mb": MAX_UPLOAD_MB,
    }


@app.post("/api/artist/lookup")
def artist_lookup(req: ArtistLookupRequest):
    result = lookup_artist(req.name, manual=req.manual, prefer=req.prefer_source)
    return {"artist": result}


@app.post("/api/analyze")
async def analyze(file: UploadFile = File(...)):
    filename = file.filename or "audio.mp3"
    suffix = os.path.splitext(filename)[1].lower()
    if suffix not in ALLOWED_AUDIO_EXT:
        raise HTTPException(status_code=400, detail=f"不支持的文件类型 {suffix or '(未知)'}，请上传 mp3 或 mp4（也支持 m4a/wav/flac 等）")
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    tmp_path = os.path.join(UPLOAD_DIR, f"{uuid.uuid4().hex}{suffix}")
    size = 0
    limit = MAX_UPLOAD_MB * 1024 * 1024
    try:
        with open(tmp_path, "wb") as out:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status_code=413, detail=f"文件超过 {MAX_UPLOAD_MB} MB 限制")
                out.write(chunk)
        if size == 0:
            raise HTTPException(status_code=400, detail="上传的文件为空")
        try:
            audio_res = analyze_audio_file(tmp_path, filename)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"音频分析失败：{exc}")
    finally:
        try:
            if os.path.exists(tmp_path):
                os.remove(tmp_path)
        except OSError:
            pass

    meta = audio_res["metadata"]
    title = meta.get("title") or os.path.splitext(filename)[0]
    artist = meta.get("artist") or ""
    today = dt.date.today().isoformat()
    release_date = meta.get("release_date") or today

    p = get_predictor()
    artist_result, prediction, ctx = _run_analysis(
        audio_res["audio_features"],
        p,
        {
            "track_name": title,
            "artist": artist,
            "co_artists": "",
            "release_date": release_date,
            "explicit": False,
            "manual": None,
            "prefer_source": "auto",
        },
    )

    return {
        "file": {
            "name": filename,
            "size_bytes": size,
            "format": meta.get("format") or suffix.lstrip(".").upper(),
            "duration_sec": audio_res["duration_sec"],
            "analyzed_seconds": audio_res["analyzed_seconds"],
        },
        "metadata": meta,
        "defaults": {
            "title": title,
            "artist": ctx["primary_artist"] or "",
            "co_artists": ", ".join(ctx["co_artists"]),
            "release_date": ctx["release_date"],
            "explicit": False,
        },
        "audio_features": audio_res["audio_features"],
        "debug_features": audio_res["debug_features"],
        "tags": audio_res["tags"],
        "meters": audio_res["meters"],
        "waveform": audio_res["waveform"],
        "artist": artist_result,
        "prediction": prediction,
        "model_info": prediction.get("model_info"),
    }


@app.post("/api/predict")
def predict(req: PredictRequest):
    p = get_predictor()
    if not isinstance(req.audio_features, dict) or not req.audio_features:
        raise HTTPException(status_code=400, detail="缺少音频特征，请先上传并分析歌曲")
    artist_result, prediction, ctx = _run_analysis(
        req.audio_features,
        p,
        {
            "track_name": req.track_name,
            "artist": req.artist,
            "co_artists": req.co_artists,
            "release_date": req.release_date,
            "explicit": req.explicit,
            "manual": req.manual,
            "prefer_source": req.prefer_source,
        },
    )
    return {
        "artist": artist_result,
        "prediction": prediction,
        "context": ctx,
    }
