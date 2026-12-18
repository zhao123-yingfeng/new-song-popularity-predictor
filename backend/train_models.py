"""Train production models and export model/artist artifacts.

Usage:
    python backend/train_models.py --data-dir "C:/Users/HP/Desktop"
"""
from __future__ import annotations

import argparse
import ast
import json
import math
import os
from datetime import datetime

import numpy as np
import openpyxl
import pandas as pd
import xgboost as xgb
from sklearn.metrics import (
    accuracy_score,
    average_precision_score,
    balanced_accuracy_score,
    f1_score,
    mean_absolute_error,
    mean_squared_error,
    precision_score,
    r2_score,
    recall_score,
    roc_auc_score,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL_DIR = os.path.join(ROOT, "models")

# 29-feature optimized scheme (36 minus 7 duplicated log copies), matches the SHAP report.
FULL_FEATURES = [
    "artist_followers_log1p",
    "artist_followers_missing",
    "artist_popularity",
    "artist_popularity_missing",
    "artist_count",
    "is_collab",
    "has_feat",
    "artist_genres_missing",
    "danceability",
    "energy",
    "key_sin",
    "key_cos",
    "loudness",
    "mode",
    "speechiness",
    "acousticness",
    "instrumentalness",
    "liveness",
    "valence",
    "tempo",
    "time_signature",
    "duration_min",
    "release_year",
    "release_month_sin",
    "release_month_cos",
    "track_name_len",
    "explicit",
    "time_signature_irregular",
    "artist_genre_count",
]

ARTIST_FEATURES = [
    "artist_followers_log1p",
    "artist_followers_missing",
    "artist_popularity",
    "artist_popularity_missing",
    "artist_count",
    "is_collab",
    "has_feat",
    "artist_genres_missing",
]

SONG_FEATURES = [f for f in FULL_FEATURES if f not in ARTIST_FEATURES]

FEATURE_LABELS = {
    "artist_followers_log1p": "歌手粉丝规模 (log1p)",
    "artist_followers_missing": "缺少歌手粉丝数据",
    "artist_popularity": "歌手热度 (0-100)",
    "artist_popularity_missing": "缺少歌手热度数据",
    "artist_count": "参与艺人数",
    "is_collab": "是否为合作歌曲",
    "has_feat": "标题含合作标记 (feat./ft.)",
    "artist_genres_missing": "缺少歌手曲风数据",
    "danceability": "可舞性",
    "energy": "能量感",
    "key_sin": "调性编码 (sin)",
    "key_cos": "调性编码 (cos)",
    "loudness": "响度 (dB)",
    "mode": "大调/小调",
    "speechiness": "语音/说唱感",
    "acousticness": "原声度",
    "instrumentalness": "器乐度",
    "liveness": "现场感",
    "valence": "情绪正向度",
    "tempo": "速度 (BPM)",
    "time_signature": "拍号",
    "duration_min": "歌曲时长 (分钟)",
    "release_year": "发行年份",
    "release_month_sin": "发行月份编码 (sin)",
    "release_month_cos": "发行月份编码 (cos)",
    "track_name_len": "歌名长度",
    "explicit": "露骨内容标记",
    "time_signature_irregular": "非典型拍号",
    "artist_genre_count": "歌手曲风标签数量",
}

FEATURE_CATEGORIES = {
    **{f: "艺人/合作" for f in ARTIST_FEATURES},
    **{
        f: "音频"
        for f in [
            "danceability",
            "energy",
            "key_sin",
            "key_cos",
            "loudness",
            "mode",
            "speechiness",
            "acousticness",
            "instrumentalness",
            "liveness",
            "valence",
            "tempo",
            "time_signature",
        ]
    },
    **{
        f: "歌曲/发行情境"
        for f in [
            "duration_min",
            "release_year",
            "release_month_sin",
            "release_month_cos",
            "track_name_len",
            "explicit",
            "time_signature_irregular",
            "artist_genre_count",
        ]
    },
}

PARAMS_CLS = dict(
    n_estimators=350,
    max_depth=5,
    learning_rate=0.06,
    subsample=0.9,
    colsample_bytree=0.9,
    min_child_weight=3,
    reg_lambda=1.0,
    objective="binary:logistic",
    eval_metric="logloss",
    tree_method="hist",
    random_state=42,
    n_jobs=-1,
)

PARAMS_REG = dict(
    n_estimators=350,
    max_depth=5,
    learning_rate=0.06,
    subsample=0.9,
    colsample_bytree=0.9,
    min_child_weight=3,
    reg_lambda=1.0,
    objective="reg:squarederror",
    tree_method="hist",
    random_state=42,
    n_jobs=-1,
)


def parse_list(value):
    if value is None:
        return []
    if isinstance(value, list):
        return [str(v) for v in value]
    text = str(value).strip()
    if not text or text.lower() == "nan":
        return []
    try:
        parsed = ast.literal_eval(text)
        if isinstance(parsed, (list, tuple)):
            return [str(v) for v in parsed]
    except Exception:
        pass
    return [s.strip() for s in text.split(",") if s.strip()]


def normalize_artist_name(name: str) -> str:
    text = (name or "").lower().strip()
    for ch in ["’", "'", "`"]:
        text = text.replace(ch, "")
    for ch in [".", ",", "，", "。", "-", "_", "(", ")", "（", "）", "·", "•"]:
        text = text.replace(ch, " ")
    text = " ".join(text.split())
    return text


def build_artist_db(cleaned_path: str):
    wb = openpyxl.load_workbook(cleaned_path, read_only=True, data_only=True)
    ws = wb["清洗后底表"]
    rows = ws.iter_rows(values_only=True)
    header = list(next(rows))
    idx = {h: i for i, h in enumerate(header)}
    artists = {}
    for r in rows:
        name = r[idx["artist"]]
        if not name:
            continue
        name = str(name).strip()
        d = artists.setdefault(
            name,
            {"name": name, "popularity": None, "followers": None, "genres": [], "track_count": 0},
        )
        d["track_count"] += 1
        pop = r[idx["artist_popularity"]]
        fol = r[idx["artist_followers"]]
        gen = parse_list(r[idx["artist_genres"]])
        if d["popularity"] is None and isinstance(pop, (int, float)):
            d["popularity"] = float(pop)
        if d["followers"] is None and isinstance(fol, (int, float)):
            d["followers"] = int(fol)
        if not d["genres"] and gen:
            d["genres"] = gen
    wb.close()

    lookup = {}
    for name, d in artists.items():
        key = normalize_artist_name(name)
        if not key:
            continue
        existing = lookup.get(key)
        if existing is None or (d["popularity"] or -1) > (existing.get("popularity") or -1):
            lookup[key] = d

    # Followers-by-popularity calibration from artists with complete data.
    bins = {}
    for d in artists.values():
        if d["popularity"] is None or d["followers"] is None or d["followers"] <= 0:
            continue
        b = int(min(100, max(0, round(d["popularity"] / 5.0) * 5)))
        bins.setdefault(b, []).append(math.log1p(d["followers"]))
    followers_by_pop = []
    for b in sorted(bins):
        vals = bins[b]
        if len(vals) >= 5:
            followers_by_pop.append({"popularity": b, "median_log1p_followers": float(np.median(vals)), "n": len(vals)})
    return lookup, artists, followers_by_pop


def print_metrics(tag, y_true, prob):
    pred = (prob >= 0.5).astype(int)
    m = {
        "roc_auc": float(roc_auc_score(y_true, prob)),
        "pr_auc": float(average_precision_score(y_true, prob)),
        "accuracy": float(accuracy_score(y_true, pred)),
        "precision": float(precision_score(y_true, pred)),
        "recall": float(recall_score(y_true, pred)),
        "f1": float(f1_score(y_true, pred)),
        "balanced_accuracy": float(balanced_accuracy_score(y_true, pred)),
        "threshold": 0.5,
    }
    print(f"[{tag}]", json.dumps({k: round(v, 4) for k, v in m.items()}, ensure_ascii=False))
    return m


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-dir", default=r"C:\Users\HP\Desktop")
    parser.add_argument("--alpha", type=float, default=1.0, help="unused placeholder")
    args = parser.parse_args()
    data_dir = args.data_dir
    os.makedirs(MODEL_DIR, exist_ok=True)

    feat_path = os.path.join(data_dir, "新歌热度预测_特征工程.xlsx")
    cleaned_path = os.path.join(data_dir, "新歌热度预测_清洗结果.xlsx")

    print("Reading feature matrix ...")
    df = pd.read_excel(feat_path, sheet_name="特征矩阵")
    print("shape:", df.shape)
    missing_cols = [c for c in FULL_FEATURES if c not in df.columns]
    if missing_cols:
        raise SystemExit(f"missing features: {missing_cols}")
    for c in FULL_FEATURES:
        df[c] = pd.to_numeric(df[c], errors="coerce")
    y_cls = df["label_ge_60"].astype(int).values
    y_reg = df["popularity"].astype(float).values
    year = df["release_year"].astype(int).values
    train_mask = year <= 2020
    test_mask = year == 2021
    print("train/test:", int(train_mask.sum()), int(test_mask.sum()))

    X_full = df[FULL_FEATURES].copy()
    X_song = df[SONG_FEATURES].copy()
    X_full_arr = X_full.to_numpy(dtype=float)
    X_song_arr = X_song.to_numpy(dtype=float)
    medians_full = np.nanmedian(X_full_arr[train_mask], axis=0)
    medians_song = np.nanmedian(X_song_arr[train_mask], axis=0)
    # safety: if a column is all-NaN, median is nan -> use 0
    medians_full = np.where(np.isnan(medians_full), 0.0, medians_full)
    medians_song = np.where(np.isnan(medians_song), 0.0, medians_song)

    def fill(arr, medians):
        out = arr.copy()
        inds = np.where(np.isnan(out))
        if len(inds[0]):
            out[inds] = np.take(medians, inds[1])
        return out

    Xf_train = fill(X_full_arr[train_mask], medians_full)
    Xf_test = fill(X_full_arr[test_mask], medians_full)
    Xs_train = fill(X_song_arr[train_mask], medians_song)
    Xs_test = fill(X_song_arr[test_mask], medians_song)

    # ---------- holdout evaluation (2019-2020 train -> 2021 test) ----------
    full_eval = xgb.XGBClassifier(**PARAMS_CLS)
    full_eval.fit(Xf_train, y_cls[train_mask])
    prob_full = full_eval.predict_proba(Xf_test)[:, 1]
    m_full = print_metrics("full-29 features", y_cls[test_mask], prob_full)

    song_eval = xgb.XGBClassifier(**PARAMS_CLS)
    song_eval.fit(Xs_train, y_cls[train_mask])
    prob_song = song_eval.predict_proba(Xs_test)[:, 1]
    m_song = print_metrics("song-only-21 features", y_cls[test_mask], prob_song)

    reg_eval = xgb.XGBRegressor(**PARAMS_REG)
    reg_eval.fit(Xf_train, y_reg[train_mask])
    reg_pred = reg_eval.predict(Xf_test)
    m_reg = {
        "mae": float(mean_absolute_error(y_reg[test_mask], reg_pred)),
        "rmse": float(mean_squared_error(y_reg[test_mask], reg_pred) ** 0.5),
        "r2": float(r2_score(y_reg[test_mask], reg_pred)),
    }
    print("[regression-full]", json.dumps({k: round(v, 4) for k, v in m_reg.items()}))

    # ---------- production models fit on all 2019-2021 data ----------
    medians_full_all = np.nanmedian(X_full_arr, axis=0)
    medians_song_all = np.nanmedian(X_song_arr, axis=0)
    medians_full_all = np.where(np.isnan(medians_full_all), 0.0, medians_full_all)
    medians_song_all = np.where(np.isnan(medians_song_all), 0.0, medians_song_all)
    Xf_all = fill(X_full_arr, medians_full_all)
    Xs_all = fill(X_song_arr, medians_song_all)

    full_model = xgb.XGBClassifier(**PARAMS_CLS)
    full_model.fit(Xf_all, y_cls)
    song_model = xgb.XGBClassifier(**PARAMS_CLS)
    song_model.fit(Xs_all, y_cls)
    reg_model = xgb.XGBRegressor(**PARAMS_REG)
    reg_model.fit(Xf_all, y_reg)

    full_model.save_model(os.path.join(MODEL_DIR, "full_model.json"))
    song_model.save_model(os.path.join(MODEL_DIR, "song_model.json"))
    reg_model.save_model(os.path.join(MODEL_DIR, "reg_model.json"))

    # Extra sanity: in-sample metrics are not reported as performance; only saved for debugging.
    meta = {
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "label_threshold": 60,
        "n_samples": int(len(df)),
        "full_features": FULL_FEATURES,
        "song_features": SONG_FEATURES,
        "artist_features": ARTIST_FEATURES,
        "feature_labels": FEATURE_LABELS,
        "feature_categories": FEATURE_CATEGORIES,
        "medians_full": {f: float(v) for f, v in zip(FULL_FEATURES, medians_full_all)},
        "medians_song": {f: float(v) for f, v in zip(SONG_FEATURES, medians_song_all)},
        "holdout_metrics": {
            "split": "train 2019-2020, test 2021",
            "train_n": int(train_mask.sum()),
            "test_n": int(test_mask.sum()),
            "full": m_full,
            "song_only": m_song,
            "regression_full": m_reg,
        },
        "train_range": {
            "year_min": int(year.min()),
            "year_max": int(year.max()),
            "popularity_mean": float(np.mean(y_reg)),
            "positive_rate": float(np.mean(y_cls)),
        },
    }
    print("Building artist database ...")
    lookup, artists_raw, followers_by_pop = build_artist_db(cleaned_path)
    meta["followers_by_popularity"] = followers_by_pop
    meta["artist_db_size"] = len(lookup)

    with open(os.path.join(MODEL_DIR, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    with open(os.path.join(MODEL_DIR, "artist_db.json"), "w", encoding="utf-8") as f:
        json.dump(lookup, f, ensure_ascii=False, separators=(",", ":"))
    print("Saved models ->", MODEL_DIR)
    print("artist db:", len(lookup), "| followers bins:", len(followers_by_pop))


if __name__ == "__main__":
    main()
