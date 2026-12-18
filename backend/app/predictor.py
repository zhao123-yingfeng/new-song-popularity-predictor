"""Dual-model popularity prediction + SHAP explanation."""
from __future__ import annotations

import json
import math
import os
import re

import numpy as np
import shap
import xgboost as xgb

from .config import MODEL_DIR

KEY_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
FEAT_RE = re.compile(r"(?i)\b(feat\.?|ft\.?|featuring)\b")
HIGH_THRESHOLD = 0.5
MEDIUM_THRESHOLD = 0.3


def _clamp(v, lo, hi):
    return max(lo, min(hi, v))


def _float(v, default=None):
    try:
        f = float(v)
        if math.isnan(f) or math.isinf(f):
            return default
        return f
    except (TypeError, ValueError):
        return default


class Predictor:
    def __init__(self, model_dir: str = MODEL_DIR):
        self.model_dir = model_dir
        with open(os.path.join(model_dir, "meta.json"), "r", encoding="utf-8") as f:
            self.meta = json.load(f)
        self.full_features = self.meta["full_features"]
        self.song_features = self.meta["song_features"]
        self.labels = self.meta["feature_labels"]
        self.categories = self.meta["feature_categories"]
        self.medians_full = self.meta["medians_full"]
        self.medians_song = self.meta["medians_song"]

        self.full_model = xgb.XGBClassifier()
        self.full_model.load_model(os.path.join(model_dir, "full_model.json"))
        self.song_model = xgb.XGBClassifier()
        self.song_model.load_model(os.path.join(model_dir, "song_model.json"))
        self.reg_model = xgb.XGBRegressor()
        self.reg_model.load_model(os.path.join(model_dir, "reg_model.json"))

        self.full_explainer = shap.TreeExplainer(self.full_model)
        self.song_explainer = shap.TreeExplainer(self.song_model)

    # ------------------------------------------------------------------
    def build_feature_dict(self, audio: dict, info: dict, artist: dict) -> dict:
        key_raw = _float(audio.get("key"), 0.0)
        key = int(round(_clamp(key_raw, 0, 11))) % 12
        mode = 1 if int(round(_clamp(_float(audio.get("mode"), 0.0), 0, 1))) >= 1 else 0
        time_signature = int(round(_clamp(_float(audio.get("time_signature"), 4.0), 0, 7)))
        if time_signature <= 0 or time_signature > 7:
            time_signature = 4

        release_year = int(_clamp(_float(info.get("release_year"), 2026), 1900, 2100))
        release_month = int(_clamp(_float(info.get("release_month"), 1), 1, 12))
        track_name = str(info.get("track_name") or "")
        artist_count = max(1, int(_float(info.get("artist_count"), 1)))
        explicit = 1 if info.get("explicit") in (True, 1, "1", "true", "True") else 0
        has_feat = 1 if (info.get("has_feat") is True or FEAT_RE.search(track_name)) else 0
        genres = artist.get("genres") or []
        artist_genre_count = len(genres)

        artist_pop = _float(artist.get("artist_popularity"))
        followers = artist.get("followers")
        followers_log1p = _float(artist.get("followers_log1p"))
        if followers_log1p is None and followers is not None:
            followers_log1p = math.log1p(max(0.0, _float(followers, 0.0)))

        values = {
            "artist_followers_log1p": followers_log1p,
            "artist_followers_missing": 0 if followers_log1p is not None else 1,
            "artist_popularity": artist_pop,
            "artist_popularity_missing": 0 if artist_pop is not None else 1,
            "artist_count": float(artist_count),
            "is_collab": 1.0 if artist_count > 1 else 0.0,
            "has_feat": float(has_feat),
            "artist_genres_missing": 0 if artist_genre_count > 0 else 1,
            "danceability": _clamp(_float(audio.get("danceability"), 0.5), 0.0, 1.0),
            "energy": _clamp(_float(audio.get("energy"), 0.5), 0.0, 1.0),
            "key_sin": math.sin(2 * math.pi * key / 12.0),
            "key_cos": math.cos(2 * math.pi * key / 12.0),
            "loudness": _clamp(_float(audio.get("loudness"), -10.0), -60.0, 0.0),
            "mode": float(mode),
            "speechiness": _clamp(_float(audio.get("speechiness"), 0.08), 0.0, 1.0),
            "acousticness": _clamp(_float(audio.get("acousticness"), 0.3), 0.0, 1.0),
            "instrumentalness": _clamp(_float(audio.get("instrumentalness"), 0.05), 0.0, 1.0),
            "liveness": _clamp(_float(audio.get("liveness"), 0.15), 0.0, 1.0),
            "valence": _clamp(_float(audio.get("valence"), 0.5), 0.0, 1.0),
            "tempo": _clamp(_float(audio.get("tempo"), 110.0), 0.0, 300.0),
            "time_signature": float(time_signature),
            "duration_min": max(0.05, _float(audio.get("duration_min"), 3.0)),
            "release_year": float(release_year),
            "release_month_sin": math.sin(2 * math.pi * release_month / 12.0),
            "release_month_cos": math.cos(2 * math.pi * release_month / 12.0),
            "track_name_len": float(len(track_name.strip()) if track_name.strip() else 8),
            "explicit": float(explicit),
            "time_signature_irregular": 1.0 if time_signature in (0, 1, 5, 6, 7) else 0.0,
            "artist_genre_count": float(artist_genre_count),
        }

        context = {
            "key": key,
            "mode": mode,
            "time_signature": time_signature,
            "release_year": release_year,
            "release_month": release_month,
            "followers": followers,
            "followers_log1p": followers_log1p,
            "artist_popularity_raw": artist_pop,
            "track_name": track_name,
        }
        return values, context

    def _display_value(self, feature: str, value: float, imputed: bool, ctx: dict) -> str:
        if feature == "artist_popularity":
            if ctx["artist_popularity_raw"] is None:
                return "缺失（中位数填补）"
            return f"{ctx['artist_popularity_raw']:.0f} / 100"
        if feature == "artist_followers_log1p":
            if ctx["followers"] is None and ctx["followers_log1p"] is None:
                return "缺失（中位数填补）"
            try:
                followers = ctx["followers"] if ctx["followers"] is not None else math.expm1(value)
                return f"{int(round(followers)):,} 粉丝"
            except Exception:
                return f"{value:.2f}"
        if feature == "artist_popularity_missing":
            return "是（未匹配）" if value >= 0.5 else "否"
        if feature == "artist_followers_missing":
            return "是（未匹配）" if value >= 0.5 else "否"
        if feature == "artist_genres_missing":
            return "是" if value >= 0.5 else "否"
        if feature == "is_collab":
            return "是" if value >= 0.5 else "否"
        if feature == "has_feat":
            return "是" if value >= 0.5 else "否"
        if feature == "explicit":
            return "是" if value >= 0.5 else "否"
        if feature == "time_signature_irregular":
            return "是" if value >= 0.5 else "否"
        if feature == "mode":
            return "大调" if value >= 0.5 else "小调"
        if feature in ("key_sin", "key_cos"):
            return f"{KEY_NAMES[ctx['key']]} {'大调' if ctx['mode'] == 1 else '小调'}"
        if feature in ("release_month_sin", "release_month_cos"):
            return f"{ctx['release_month']} 月"
        if feature == "release_year":
            return f"{int(round(value))} 年"
        if feature == "artist_count":
            return f"{int(round(value))} 人"
        if feature == "time_signature":
            return f"{int(round(value))} 拍"
        if feature == "loudness":
            return f"{value:.1f} dB"
        if feature == "tempo":
            return f"{value:.1f} BPM"
        if feature == "duration_min":
            return f"{value:.2f} 分钟"
        if feature == "track_name_len":
            return f"{int(round(value))} 字符"
        if feature == "artist_genre_count":
            return f"{int(round(value))} 个"
        suffix = "（已填补）" if imputed else ""
        return f"{value:.2f}{suffix}"

    def _shap_explanation(self, explainer, values_arr, features, ctx, imputed_set):
        raw = explainer.shap_values(values_arr)
        if isinstance(raw, list):
            raw = raw[-1]
        if hasattr(raw, "values"):
            raw = raw.values
        vals = np.asarray(raw, dtype=float).reshape(-1, len(features))[0]
        base = explainer.expected_value
        if isinstance(base, (list, tuple, np.ndarray)):
            base_arr = np.asarray(base, dtype=float).ravel()
            base = float(base_arr[-1]) if base_arr.size else 0.0
        else:
            base = float(base)
        max_abs = max(1e-9, float(np.max(np.abs(vals))))
        entries = []
        for i, feat in enumerate(features):
            sv = float(vals[i])
            val = float(values_arr[0, i])
            entries.append(
                {
                    "feature": feat,
                    "label": self.labels.get(feat, feat),
                    "category": self.categories.get(feat, "其他"),
                    "value": round(val, 4),
                    "display_value": self._display_value(feat, val, feat in imputed_set, ctx),
                    "imputed": feat in imputed_set,
                    "shap": round(sv, 4),
                    "abs_shap": round(abs(sv), 4),
                    "direction": "positive" if sv >= 0 else "negative",
                    "bar_ratio": round(min(1.0, abs(sv) / max_abs), 4),
                }
            )
        entries.sort(key=lambda e: e["abs_shap"], reverse=True)
        cat_map: dict[str, float] = {}
        for e in entries:
            cat_map[e["category"]] = cat_map.get(e["category"], 0.0) + e["abs_shap"]
        total = sum(cat_map.values()) or 1.0
        categories = [
            {"category": k, "abs_shap": round(v, 4), "share": round(v / total * 100.0, 1)}
            for k, v in sorted(cat_map.items(), key=lambda kv: kv[1], reverse=True)
        ]
        positives = [e for e in entries if e["shap"] > 0][:3]
        negatives = [e for e in entries if e["shap"] < 0][:3]
        return {
            "base_value": round(base, 4),
            "features": entries[:12],
            "all_feature_count": len(entries),
            "categories": categories,
            "top_positive": [
                {"label": e["label"], "shap": e["shap"], "display_value": e["display_value"]} for e in positives
            ],
            "top_negative": [
                {"label": e["label"], "shap": e["shap"], "display_value": e["display_value"]} for e in negatives
            ],
        }

    @staticmethod
    def _level(prob: float) -> dict:
        if prob >= HIGH_THRESHOLD:
            return {"code": "high", "label": "高热度潜力", "threshold": HIGH_THRESHOLD}
        if prob >= MEDIUM_THRESHOLD:
            return {"code": "medium", "label": "中等潜力", "threshold": HIGH_THRESHOLD}
        return {"code": "low", "label": "热度偏低", "threshold": HIGH_THRESHOLD}

    def predict(self, audio: dict, info: dict, artist: dict) -> dict:
        values, ctx = self.build_feature_dict(audio, info, artist)

        full_arr = np.zeros((1, len(self.full_features)), dtype=float)
        imputed_full = set()
        for j, feat in enumerate(self.full_features):
            v = values.get(feat)
            if v is None or (isinstance(v, float) and math.isnan(v)):
                full_arr[0, j] = self.medians_full[feat]
                imputed_full.add(feat)
            else:
                full_arr[0, j] = float(v)

        song_arr = np.zeros((1, len(self.song_features)), dtype=float)
        imputed_song = set()
        for j, feat in enumerate(self.song_features):
            v = values.get(feat)
            if v is None or (isinstance(v, float) and math.isnan(v)):
                song_arr[0, j] = self.medians_song[feat]
                imputed_song.add(feat)
            else:
                song_arr[0, j] = float(v)

        p_full = float(self.full_model.predict_proba(full_arr)[0, 1])
        p_song = float(self.song_model.predict_proba(song_arr)[0, 1])
        pred_pop = float(np.clip(self.reg_model.predict(full_arr)[0], 0.0, 100.0))

        shap_full = self._shap_explanation(self.full_explainer, full_arr, self.full_features, ctx, imputed_full)
        shap_song = self._shap_explanation(self.song_explainer, song_arr, self.song_features, ctx, imputed_song)

        artist_complete = bool(artist.get("artist_popularity") is not None)
        full_level = self._level(p_full)
        song_level = self._level(p_song)

        full_result = {
            "high_probability": round(p_full, 4),
            "probability_pct": round(p_full * 100.0, 1),
            "threshold": HIGH_THRESHOLD,
            "level": full_level,
            "predicted_popularity": round(pred_pop, 1),
            "artist_data_complete": artist_complete,
            "artist_data_source": artist.get("source_label") or artist.get("source"),
            "reliability": (
                "较高：歌手热度与粉丝数据完整，使用 29 项特征完整模型"
                if artist_complete
                else "受限：缺少歌手热度/粉丝数据，已按训练集中位数填补并标注缺失"
            ),
            "note": "综合歌手的受众基础与歌曲自身特征，是默认主模型（测试集 ROC-AUC ≈ 0.83）。",
        }
        song_result = {
            "high_probability": round(p_song, 4),
            "probability_pct": round(p_song * 100.0, 1),
            "threshold": HIGH_THRESHOLD,
            "level": song_level,
            "reliability": "中等：仅使用歌曲音频与发行情境特征，不依赖歌手数据（测试集 ROC-AUC ≈ 0.75）",
            "note": "适合作为歌曲本身潜力的对照；缺少歌手信息时更值得参考。",
        }

        return {
            "full_model": full_result,
            "song_model": song_result,
            "difference_pp": round((p_full - p_song) * 100.0, 1),
            "shap_full": shap_full,
            "shap_song": shap_song,
            "model_info": {
                "holdout_metrics": self.meta.get("holdout_metrics"),
                "label_threshold": self.meta.get("label_threshold", 60),
                "n_samples": self.meta.get("n_samples"),
                "train_range": self.meta.get("train_range"),
            },
            "imputed_features": sorted(imputed_full),
            "feature_values": {k: v for k, v in values.items()},
        }
