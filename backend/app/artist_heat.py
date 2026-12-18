"""歌手热度计算程序。

数据来源优先级（prefer="auto"）：
1. 手动填写的歌手指标 → 透明加权公式计算；
2. 外部音乐平台公开接口（网易云音乐优先，酷狗音乐兜底）→ 按平台信号折算 0-100；
3. 内置歌手库（来源于项目训练数据中的 1 万多位歌手档案）；
4. 全部缺失 → 返回缺失标记，由模型按训练集中位数填补。
"""
from __future__ import annotations

import json
import math
import os
import threading
import time
from difflib import SequenceMatcher

import requests
import urllib3

from .config import CACHE_FILE, MODEL_DIR

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36"
SESSION = requests.Session()
SESSION.headers.update({"User-Agent": UA})

_CACHE_LOCK = threading.Lock()
_LOCAL_LOCK = threading.Lock()
_LOCAL_DB = None
_META = None
_NETEASE_BLOCK_UNTIL = 0.0

SUCCESS_TTL = 7 * 24 * 3600
FAIL_TTL = 15 * 60

SOURCE_LABELS = {
    "netease": "网易云音乐公开接口",
    "kugou": "酷狗音乐公开接口",
    "local_db": "内置歌手库（训练数据）",
    "manual_formula": "手动指标公式计算",
    "default": "未匹配（按缺失处理）",
}


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def normalize_name(name: str) -> str:
    text = (name or "").lower().strip()
    for ch in ["’", "'", "`"]:
        text = text.replace(ch, "")
    for ch in [".", ",", "，", "。", "-", "_", "(", ")", "（", "）", "·", "•", "　"]:
        text = text.replace(ch, " ")
    text = " ".join(text.split())
    return text


def _similarity(a: str, b: str) -> float:
    na, nb = normalize_name(a), normalize_name(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    return SequenceMatcher(None, na, nb).ratio()


# ---------------------------------------------------------------------------
# local artist database / metadata
# ---------------------------------------------------------------------------
def _load_meta() -> dict:
    global _META
    if _META is None:
        with open(os.path.join(MODEL_DIR, "meta.json"), "r", encoding="utf-8") as f:
            _META = json.load(f)
    return _META


def _load_local_db() -> dict:
    global _LOCAL_DB
    if _LOCAL_DB is None:
        with _LOCAL_LOCK:
            if _LOCAL_DB is None:
                with open(os.path.join(MODEL_DIR, "artist_db.json"), "r", encoding="utf-8") as f:
                    _LOCAL_DB = json.load(f)
    return _LOCAL_DB


def local_lookup(name: str):
    key = normalize_name(name)
    if not key:
        return None
    db = _load_local_db()
    candidates = [key]
    if key.startswith("the "):
        candidates.append(key[4:])
    else:
        candidates.append("the " + key)
    for k in candidates:
        item = db.get(k)
        if item:
            return {
                "source": "local_db",
                "source_label": SOURCE_LABELS["local_db"],
                "artist_name": item.get("name"),
                "artist_popularity": item.get("popularity"),
                "followers": item.get("followers"),
                "followers_estimated": False,
                "genres": item.get("genres") or [],
                "track_count": item.get("track_count", 0),
                "match_score": 1.0 if k == key else 0.95,
            }
    return None


# ---------------------------------------------------------------------------
# cache
# ---------------------------------------------------------------------------
def _read_cache() -> dict:
    if not os.path.exists(CACHE_FILE):
        return {}
    try:
        with open(CACHE_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _write_cache(entries: dict):
    tmp = CACHE_FILE + ".tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(entries, f, ensure_ascii=False, separators=(",", ":"))
        os.replace(tmp, CACHE_FILE)
    except Exception:
        pass


def cache_get(key: str):
    with _CACHE_LOCK:
        entries = _read_cache()
        item = entries.get(key)
        if not item:
            return None
        age = time.time() - float(item.get("ts", 0))
        ttl = SUCCESS_TTL if item.get("ok") else FAIL_TTL
        if age > ttl:
            return None
        return item.get("value")


def cache_set(key: str, value, ok: bool):
    with _CACHE_LOCK:
        entries = _read_cache()
        entries[key] = {"ts": time.time(), "ok": bool(ok), "value": value}
        _write_cache(entries)


# ---------------------------------------------------------------------------
# external platform lookups
# ---------------------------------------------------------------------------
def _pick_artist(artists: list, query: str):
    best = None
    best_score = 0.0
    for a in artists:
        names = [a.get("name") or ""] + list(a.get("alias") or [])
        score = max((_similarity(query, n) for n in names if n), default=0.0)
        if score > best_score:
            best_score = score
            best = a
    if best is not None and best_score >= 0.72:
        return best, best_score
    return None, 0.0


def _netease_lookup(name: str):
    global _NETEASE_BLOCK_UNTIL
    if time.time() < _NETEASE_BLOCK_UNTIL:
        return None
    headers = {"Referer": "https://music.163.com/", "Origin": "https://music.163.com"}
    try:
        r = SESSION.get(
            "https://music.163.com/api/search/get/web",
            params={"csrf_token": "", "s": name, "type": 100, "offset": 0, "total": "true", "limit": 10},
            headers=headers,
            timeout=(2.5, 4.5),
        )
        js = r.json()
    except Exception:
        return None
    code = js.get("code")
    if code != 200:
        msg = str(js.get("msg") or js.get("message") or "")
        if code == 406 or "频繁" in msg:
            _NETEASE_BLOCK_UNTIL = time.time() + 60
        return None
    artists = ((js.get("result") or {}).get("artists")) or []
    if not artists:
        return {"found": False}
    best, match_score = _pick_artist(artists, name)
    if best is None:
        return {"found": False}
    aid = best.get("id")
    rank = None
    music_size = best.get("musicSize") or 0
    album_size = best.get("albumSize") or 0
    mv_size = best.get("mvSize") or 0
    try:
        r2 = SESSION.get(
            "https://music.163.com/api/artist/head/info/get",
            params={"id": aid},
            headers=headers,
            timeout=(2.5, 4.5),
        )
        j2 = r2.json()
        art = ((j2.get("data") or {}).get("artist")) or {}
        rank = ((art.get("rank") or {}).get("rank"))
        music_size = art.get("musicSize", music_size) or music_size
        album_size = art.get("albumSize", album_size) or album_size
        mv_size = art.get("mvSize", mv_size) or mv_size
    except Exception:
        pass
    pops = []
    try:
        r3 = SESSION.get(
            "https://music.163.com/api/artist/top/song",
            params={"id": aid, "limit": 20},
            headers=headers,
            timeout=(2.5, 4.5),
        )
        songs = (r3.json().get("songs")) or []
        pops = [float(s.get("pop")) for s in songs if isinstance(s.get("pop"), (int, float))]
    except Exception:
        pass
    if not pops and not music_size and not album_size:
        return {"found": False}
    pops_sorted = sorted(pops, reverse=True)
    song_pop_mean = sum(pops) / len(pops) if pops else None
    song_pop_top5 = sum(pops_sorted[:5]) / len(pops_sorted[:5]) if pops_sorted else None
    song_pop_max = pops_sorted[0] if pops_sorted else None

    if len(pops_sorted) >= 2:
        hit = song_pop_top5
        depth = song_pop_mean
    elif pops_sorted:
        hit = depth = song_pop_max
    else:
        hit = depth = None
    rank_score = None
    if isinstance(rank, (int, float)) and rank > 0:
        rank_score = clamp(100.0 - 15.0 * math.log10(max(rank, 1)), 40.0, 100.0)
    catalog_score = clamp(30.0 + 12.0 * math.log10(1.0 + max(music_size, 0) + 0.3 * max(album_size, 0)), 0.0, 100.0)
    if rank_score is not None:
        support = max(rank_score, catalog_score)
        support_basis = "歌手榜排名与曲库规模取优"
    else:
        support = catalog_score
        support_basis = "曲库规模"

    if hit is not None and depth is not None:
        pop = 0.62 * hit + 0.18 * depth + 0.20 * support
        confidence = "较高" if match_score >= 0.99 else "中等"
    else:
        pop = support
        confidence = "较低（缺少热门歌曲数据）"
    pop = round(clamp(pop, 0.0, 100.0), 1)

    return {
        "found": True,
        "source": "netease",
        "source_label": SOURCE_LABELS["netease"],
        "artist_name": best.get("name"),
        "artist_id": aid,
        "artist_popularity": pop,
        "match_score": round(match_score, 3),
        "confidence": confidence,
        "genres": [],
        "signals": {
            "song_pop_top5": round(song_pop_top5, 2) if song_pop_top5 is not None else None,
            "song_pop_mean": round(song_pop_mean, 2) if song_pop_mean is not None else None,
            "song_pop_max": round(song_pop_max, 2) if song_pop_max is not None else None,
            "top_song_count": len(pops),
            "music_size": int(music_size or 0),
            "album_size": int(album_size or 0),
            "mv_size": int(mv_size or 0),
            "rank": rank,
        },
        "formula": {
            "hit_score": round(hit, 1) if hit is not None else None,
            "depth_score": round(depth, 1) if depth is not None else None,
            "support_score": round(support, 1),
            "support_basis": support_basis,
            "rank_score": round(rank_score, 1) if rank_score is not None else None,
            "catalog_score": round(catalog_score, 1),
            "weights": {"hit": 0.62, "depth": 0.18, "support": 0.20},
        },
    }


def _kugou_lookup(name: str):
    verify = False
    try:
        r = SESSION.get(
            "https://mobilecdn.kugou.com/api/v3/search/singer",
            params={"format": "json", "keyword": name, "page": 1, "pagesize": 10},
            timeout=(2.5, 4.5),
            verify=verify,
        )
        data = (r.json().get("data")) or []
    except Exception:
        return None
    if not data:
        return {"found": False}
    best, match_score = None, 0.0
    for item in data:
        sname = item.get("singername") or ""
        sc = _similarity(name, sname)
        if sc > match_score:
            best, match_score = item, sc
    if best is None or match_score < 0.78:
        return {"found": False}
    singer_id = best.get("singerid")
    song_count, album_count, mv_count = 0, 0, 0
    try:
        r2 = SESSION.get(
            "https://mobilecdn.kugou.com/api/v3/singer/info",
            params={"singerid": singer_id},
            timeout=(2.5, 4.5),
            verify=verify,
        )
        d2 = r2.json().get("data") or {}
        song_count = int(d2.get("songcount") or 0)
        album_count = int(d2.get("albumcount") or 0)
        mv_count = int(d2.get("mvcount") or 0)
    except Exception:
        pass
    owner_counts = []
    try:
        r3 = SESSION.get(
            "https://mobilecdn.kugou.com/api/v3/search/song",
            params={"keyword": name, "page": 1, "pagesize": 20, "format": "json"},
            timeout=(2.5, 4.5),
            verify=verify,
        )
        infos = ((r3.json().get("data") or {}).get("info")) or []
        q = normalize_name(name)
        for it in infos:
            sname = normalize_name(it.get("singername") or "")
            if q and (q in sname or sname in q or _similarity(q, sname) >= 0.85):
                oc = it.get("ownercount")
                if isinstance(oc, (int, float)) and oc > 0:
                    owner_counts.append(float(oc))
    except Exception:
        pass
    if not owner_counts and not song_count:
        return {"found": False}
    owner_counts.sort(reverse=True)
    top5 = sum(owner_counts[:5]) / len(owner_counts[:5]) if owner_counts else None
    mean_oc = sum(owner_counts) / len(owner_counts) if owner_counts else None
    plays_score = None
    if top5 is not None:
        plays_score = clamp(100.0 * (math.log10(top5 + 1.0) - 3.0) / 3.5, 0.0, 100.0)
    catalog_score = clamp(30.0 + 12.0 * math.log10(1.0 + song_count), 0.0, 100.0)
    if plays_score is not None:
        pop = 0.65 * plays_score + 0.35 * catalog_score
        confidence = "中等" if match_score >= 0.95 else "较低（名称近似匹配）"
    else:
        pop = 0.8 * catalog_score
        confidence = "较低（缺少歌曲播放热度数据）"
    pop = round(clamp(pop, 0.0, 100.0), 1)
    return {
        "found": True,
        "source": "kugou",
        "source_label": SOURCE_LABELS["kugou"],
        "artist_name": best.get("singername"),
        "artist_id": singer_id,
        "artist_popularity": pop,
        "match_score": round(match_score, 3),
        "confidence": confidence,
        "genres": [],
        "signals": {
            "song_count": song_count,
            "album_count": album_count,
            "mv_count": mv_count,
            "top5_ownercount": round(top5, 1) if top5 is not None else None,
            "mean_ownercount": round(mean_oc, 1) if mean_oc is not None else None,
            "sampled_songs": len(owner_counts),
        },
        "formula": {
            "plays_score": round(plays_score, 1) if plays_score is not None else None,
            "catalog_score": round(catalog_score, 1),
            "weights": {"plays": 0.65, "catalog": 0.35},
        },
    }


def external_lookup(name: str, allow_kugou: bool = True):
    key = "ext:" + normalize_name(name)
    cached = cache_get(key)
    if cached is not None:
        return None if cached.get("found") is False else cached
    result = None
    try:
        result = _netease_lookup(name)
        if (result is None or result.get("found") is False) and allow_kugou:
            kg = _kugou_lookup(name)
            if kg and kg.get("found"):
                result = kg
    except Exception:
        result = None
    if result and result.get("found"):
        cache_set(key, result, ok=True)
        return result
    if allow_kugou:
        cache_set(key, {"found": False}, ok=False)
    return None


# ---------------------------------------------------------------------------
# manual metric formula
# ---------------------------------------------------------------------------
MANUAL_SPECS = [
    ("followers", "粉丝数", 0.35, lambda v: clamp(100.0 * math.log10(v + 1.0) / 8.0, 0, 100)),
    ("monthly_listeners", "月听众数", 0.25, lambda v: clamp(100.0 * math.log10(v + 1.0) / 8.0, 0, 100)),
    ("platform_score", "平台歌手热度分", 0.20, lambda v: clamp(v, 0, 100)),
    ("top_song_pop", "代表作热度分", 0.10, lambda v: clamp(v, 0, 100)),
    ("monthly_plays", "近30天播放量", 0.10, lambda v: clamp(100.0 * math.log10(v + 1.0) / 9.0, 0, 100)),
]


def _to_number(value):
    if value is None or value == "":
        return None
    try:
        v = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(v) or math.isinf(v) or v < 0:
        return None
    return v


def clean_manual(manual: dict | None) -> dict:
    out = {}
    if not manual:
        return out
    for key, _, _, _ in MANUAL_SPECS:
        v = _to_number(manual.get(key))
        if v is not None:
            out[key] = v
    return out


def calculate_formula(manual: dict | None):
    m = clean_manual(manual)
    if not m:
        return None
    total_w = 0.0
    acc = 0.0
    components = []
    for key, label, weight, fn in MANUAL_SPECS:
        if key not in m:
            continue
        raw = m[key]
        score = fn(raw)
        total_w += weight
        acc += weight * score
        components.append(
            {
                "key": key,
                "label": label,
                "raw": raw,
                "score": round(score, 1),
                "weight": weight,
            }
        )
    if total_w == 0:
        return None
    score = acc / total_w
    for c in components:
        c["weight_used"] = round(c["weight"] / total_w, 3)
        c["contribution"] = round(c["score"] * c["weight_used"], 2)
    return {
        "score": round(clamp(score, 0.0, 100.0), 1),
        "components": components,
        "note": "未填写的指标不参与计算，权重在已填写指标间按比例归一化。",
    }


def estimate_followers(popularity: float | None) -> int | None:
    if popularity is None:
        return None
    meta = _load_meta()
    bins = meta.get("followers_by_popularity") or []
    if not bins:
        return 50000
    xs = [b["popularity"] for b in bins]
    ys = [b["median_log1p_followers"] for b in bins]
    if popularity <= xs[0]:
        val = ys[0]
    elif popularity >= xs[-1]:
        val = ys[-1]
    else:
        val = ys[-1]
        for i in range(len(xs) - 1):
            if xs[i] <= popularity <= xs[i + 1]:
                t = (popularity - xs[i]) / (xs[i + 1] - xs[i])
                val = ys[i] + t * (ys[i + 1] - ys[i])
                break
    return int(round(math.expm1(val)))


def _make_offer_from_external(ext: dict, local: dict | None):
    pop = ext.get("artist_popularity")
    if local and local.get("followers") is not None:
        followers = local["followers"]
        followers_estimated = False
    else:
        followers = estimate_followers(pop)
        followers_estimated = True
    genres = list(local.get("genres")) if local and local.get("genres") else list(ext.get("genres") or [])
    return {
        "source": ext["source"],
        "source_label": ext["source_label"],
        "artist_name": ext.get("artist_name"),
        "artist_popularity": pop,
        "followers": followers,
        "followers_estimated": followers_estimated,
        "genres": genres,
        "genre_count": len(genres),
        "match_score": ext.get("match_score"),
        "confidence": ext.get("confidence"),
        "signals": ext.get("signals") or {},
        "formula": ext.get("formula"),
    }


def _make_offer_from_local(local: dict):
    return {
        "source": "local_db",
        "source_label": SOURCE_LABELS["local_db"],
        "artist_name": local.get("artist_name"),
        "artist_popularity": local.get("artist_popularity"),
        "followers": local.get("followers"),
        "followers_estimated": False,
        "genres": list(local.get("genres") or []),
        "genre_count": len(local.get("genres") or []),
        "match_score": local.get("match_score", 1.0),
        "confidence": "较高（训练数据原始档案）",
        "signals": {"track_count": local.get("track_count", 0)},
        "formula": None,
    }


def lookup_artist(name: str, manual: dict | None = None, prefer: str = "auto") -> dict:
    """Compute artist popularity and follower features used by the model."""
    name = (name or "").strip()
    norm = normalize_name(name)
    manual_clean = clean_manual(manual)
    manual_formula = calculate_formula(manual_clean)
    prefer = prefer if prefer in {"auto", "local", "external"} else "auto"

    local = local_lookup(name) if norm else None
    ext = None
    if norm and manual_formula is None:
        if prefer == "local":
            if local is None:
                ext = external_lookup(name, allow_kugou=True)
        else:
            # NetEase is the primary external source; only fall back to the rougher
            # Kugou signal when no exact training-database archive exists.
            ext = external_lookup(name, allow_kugou=(local is None))

    external_offer = _make_offer_from_external(ext, local) if ext else None
    local_offer = _make_offer_from_local(local) if local else None

    chosen = None
    if manual_formula is not None:
        pop = manual_formula["score"]
        raw_followers = manual_clean.get("followers")
        if raw_followers is not None:
            followers = int(round(raw_followers))
            followers_estimated = False
        else:
            followers = estimate_followers(pop)
            followers_estimated = True
        genres = list(local.get("genres") or []) if local else []
        chosen = {
            "source": "manual_formula",
            "source_label": SOURCE_LABELS["manual_formula"],
            "artist_name": name,
            "artist_popularity": pop,
            "followers": followers,
            "followers_estimated": followers_estimated,
            "genres": genres,
            "genre_count": len(genres),
            "confidence": "按填写指标计算",
            "signals": {k: manual_clean[k] for k in manual_clean},
            "formula": manual_formula,
        }
        note = "已按你填写的歌手指标计算综合热度；未填指标不参与计算。"
    elif prefer == "local" and local_offer is not None:
        chosen = local_offer
        note = "使用内置歌手库中的原始歌手档案（热度/粉丝数来自训练数据）。"
    elif (
        external_offer is not None
        and external_offer.get("artist_popularity") is not None
        and not (prefer == "local" and local_offer is not None)
    ):
        chosen = external_offer
        if external_offer.get("followers_estimated"):
            note = "已通过外部音乐平台公开接口估算歌手热度；粉丝数为按热度映射的估算值。"
        else:
            note = "已通过外部音乐平台公开接口估算歌手热度；粉丝数与曲风取自内置歌手库中的精确匹配档案。"
        if external_offer.get("confidence"):
            note += f" 匹配置信度：{external_offer['confidence']}。"
    elif local_offer is not None:
        chosen = local_offer
        note = "外部平台未命中，已回退到内置歌手库档案。"
    else:
        chosen = None

    if chosen is None:
        # Unknown artist: missing flags signal the model to use training medians.
        result = {
            "query": name,
            "matched": False,
            "source": "default",
            "source_label": SOURCE_LABELS["default"],
            "artist_name": name or None,
            "artist_popularity": None,
            "artist_popularity_missing": 1,
            "followers": None,
            "followers_estimated": False,
            "followers_log1p": None,
            "followers_missing": 1,
            "genres": [],
            "genre_count": 0,
            "genres_missing": 1,
            "confidence": None,
            "signals": {},
            "formula": None,
            "local_offer": local_offer,
            "external_offer": external_offer,
            "note": "未找到该歌手的平台档案或内置档案，将按缺失值处理并用训练集中位数填补；可在手动指标模式填写歌手数据后重新计算。",
        }
        return result

    pop = chosen.get("artist_popularity")
    followers = chosen.get("followers")
    genres = chosen.get("genres") or []
    result = {
        "query": name,
        "matched": True,
        "source": chosen["source"],
        "source_label": chosen["source_label"],
        "artist_name": chosen.get("artist_name") or name,
        "artist_popularity": round(float(pop), 1) if pop is not None else None,
        "artist_popularity_missing": 0 if pop is not None else 1,
        "followers": int(followers) if followers is not None else None,
        "followers_estimated": bool(chosen.get("followers_estimated")),
        "followers_log1p": round(math.log1p(followers), 6) if followers is not None and followers >= 0 else None,
        "followers_missing": 0 if followers is not None else 1,
        "genres": genres,
        "genre_count": len(genres),
        "genres_missing": 0 if genres else 1,
        "confidence": chosen.get("confidence"),
        "signals": chosen.get("signals") or {},
        "formula": chosen.get("formula"),
        "local_offer": local_offer,
        "external_offer": external_offer,
        "note": note,
    }
    return result
