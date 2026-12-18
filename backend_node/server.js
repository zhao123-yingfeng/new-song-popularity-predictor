/* ============================================================
 * 新歌热度预测 · Node.js 20 单文件后端（零第三方依赖）
 * 前端在浏览器本地提取音频特征，本服务负责：
 *   - 歌手热度计算（网易云公开接口 / 内置歌手库 / 手动公式）
 *   - XGBoost 模型推理（JS 直接读取 model.json）
 *   - 特征贡献解释、静态页面托管
 * ============================================================ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const FRONTEND_DIR = path.join(ROOT, 'frontend');
const MODEL_DIR = path.join(ROOT, 'models');
const PORT = Number(process.env.PORT || 8000);
const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const HIGH_THRESHOLD = 0.5;
const MEDIUM_THRESHOLD = 0.3;
const FEAT_RE = /\b(feat\.?|ft\.?|featuring)\b/i;
const CO_SPLIT = /[,，、;；/|&]+/;
const MAX_UPLOAD_MB = 100;
const ALLOWED_EXTS = ['.mp3', '.mp4', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.webm', '.mov'];

const SOURCE_LABELS = {
  netease: '网易云音乐公开接口',
  kugou: '酷狗音乐公开接口',
  local_db: '内置歌手库（训练数据）',
  manual_formula: '手动指标公式计算',
  default: '未匹配（按缺失处理）',
};

/* ---------------- 基础工具 ---------------- */
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function round(v, d) { const p = Math.pow(10, d); return Math.round(v * p) / p; }
function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function toNum(v, fallback = null) {
  if (v === null || v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return n;
}
function sigmoid(x) {
  if (x >= 0) { const z = Math.exp(-x); return 1 / (1 + z); }
  const z = Math.exp(x);
  return z / (1 + z);
}
function logistic(x) { return 1 / (1 + Math.exp(-x)); }

/* ---------------- 模型加载与推理 ---------------- */
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
const meta = readJson(path.join(MODEL_DIR, 'meta.json'));
const artistDb = readJson(path.join(MODEL_DIR, 'artist_db.json'));

function loadTreeModel(filename, isClassifier) {
  const raw = readJson(path.join(MODEL_DIR, filename));
  const learner = raw.learner;
  const base = parseFloat(String(learner.learner_model_param.base_score).replace(/[\[\]]/g, ''));
  const trees = learner.gradient_booster.model.trees;
  const nf = Number(learner.learner_model_param.num_feature);
  const baseMargin = isClassifier ? Math.log(base / (1 - base)) : base;
  return { trees, base, baseMargin, nf, isClassifier };
}
const fullModel = loadTreeModel('full_model.json', true);
const songModel = loadTreeModel('song_model.json', true);
const regModel = loadTreeModel('reg_model.json', false);

const fullFeatures = meta.full_features;
const songFeatures = meta.song_features;
const labels = meta.feature_labels;
const categories = meta.feature_categories;
const mediansFull = meta.medians_full;
const mediansSong = meta.medians_song;

function xgbMargin(model, values) {
  let sum = model.baseMargin;
  for (let ti = 0; ti < model.trees.length; ti++) {
    const t = model.trees[ti];
    let node = 0;
    const left = t.left_children;
    for (;;) {
      const lc = left[node];
      if (lc === -1) break;
      const f = t.split_indices[node];
      const v = Math.fround(values[f]);
      const cond = Math.fround(t.split_conditions[node]);
      if (v < cond) node = lc;
      else node = t.right_children[node];
    }
    sum += t.split_conditions[node];
  }
  return sum;
}

function buildFeatureDict(audio, info, artist) {
  const keyRaw = toNum(audio.key, 0.0);
  const key = ((Math.round(clamp(keyRaw, 0, 11)) % 12) + 12) % 12;
  const mode = Math.round(clamp(toNum(audio.mode, 0.0), 0, 1)) >= 1 ? 1 : 0;
  let timeSig = Math.round(clamp(toNum(audio.time_signature, 4.0), 0, 7));
  if (timeSig <= 0 || timeSig > 7) timeSig = 4;
  const releaseYear = Math.round(clamp(toNum(info.release_year, 2026), 1900, 2100));
  const releaseMonth = Math.round(clamp(toNum(info.release_month, 1), 1, 12));
  const trackName = String(info.track_name || '');
  const artistCount = Math.max(1, Math.round(toNum(info.artist_count, 1)));
  const explicit = (info.explicit === true || info.explicit === 1 || info.explicit === '1' || info.explicit === 'true' || info.explicit === 'True') ? 1 : 0;
  const hasFeat = (info.has_feat === true || FEAT_RE.test(trackName)) ? 1 : 0;
  const genres = artist.genres || [];
  const artistGenreCount = genres.length;

  const artistPop = toNum(artist.artist_popularity, null);
  const followers = (artist.followers === null || artist.followers === undefined) ? null : toNum(artist.followers, null);
  let followersLog = toNum(artist.followers_log1p, null);
  if (followersLog === null && followers !== null) followersLog = Math.log1p(Math.max(0, toNum(followers, 0)));

  const values = {
    artist_followers_log1p: followersLog,
    artist_followers_missing: followersLog === null ? 1 : 0,
    artist_popularity: artistPop,
    artist_popularity_missing: artistPop === null ? 1 : 0,
    artist_count: artistCount,
    is_collab: artistCount > 1 ? 1 : 0,
    has_feat: hasFeat,
    artist_genres_missing: artistGenreCount > 0 ? 0 : 1,
    danceability: clamp(toNum(audio.danceability, 0.5), 0, 1),
    energy: clamp(toNum(audio.energy, 0.5), 0, 1),
    key_sin: Math.sin(2 * Math.PI * key / 12.0),
    key_cos: Math.cos(2 * Math.PI * key / 12.0),
    loudness: clamp(toNum(audio.loudness, -10.0), -60, 0),
    mode: mode,
    speechiness: clamp(toNum(audio.speechiness, 0.08), 0, 1),
    acousticness: clamp(toNum(audio.acousticness, 0.3), 0, 1),
    instrumentalness: clamp(toNum(audio.instrumentalness, 0.05), 0, 1),
    liveness: clamp(toNum(audio.liveness, 0.15), 0, 1),
    valence: clamp(toNum(audio.valence, 0.5), 0, 1),
    tempo: clamp(toNum(audio.tempo, 110.0), 0, 300),
    time_signature: timeSig,
    duration_min: Math.max(0.05, toNum(audio.duration_min, 3.0)),
    release_year: releaseYear,
    release_month_sin: Math.sin(2 * Math.PI * releaseMonth / 12.0),
    release_month_cos: Math.cos(2 * Math.PI * releaseMonth / 12.0),
    track_name_len: trackName.trim() ? Array.from(trackName.trim()).length : 8,
    explicit: explicit,
    time_signature_irregular: [0, 1, 5, 6, 7].includes(timeSig) ? 1 : 0,
    artist_genre_count: artistGenreCount,
  };
  const ctx = {
    key, mode, time_signature: timeSig, release_year: releaseYear, release_month: releaseMonth,
    followers, followers_log1p: followersLog, artist_popularity_raw: artistPop, track_name: trackName,
  };
  return { values, ctx };
}

function displayValue(feature, value, imputed, ctx) {
  if (feature === 'artist_popularity') {
    if (ctx.artist_popularity_raw === null) return '缺失（中位数填补）';
    return `${Math.round(ctx.artist_popularity_raw * 1) === 0 ? 0 : Math.round(ctx.artist_popularity_raw)} / 100`;
  }
  if (feature === 'artist_followers_log1p') {
    if (ctx.followers === null && ctx.followers_log1p === null) return '缺失（中位数填补）';
    const f = ctx.followers !== null ? ctx.followers : Math.expm1(value);
    return `${Math.round(f).toLocaleString('en-US')} 粉丝`;
  }
  if (['artist_popularity_missing', 'artist_followers_missing'].includes(feature)) return value >= 0.5 ? '是（未匹配）' : '否';
  if (['artist_genres_missing', 'is_collab', 'has_feat', 'explicit', 'time_signature_irregular'].includes(feature)) return value >= 0.5 ? '是' : '否';
  if (feature === 'mode') return value >= 0.5 ? '大调' : '小调';
  if (feature === 'key_sin' || feature === 'key_cos') return `${KEY_NAMES[ctx.key]} ${ctx.mode === 1 ? '大调' : '小调'}`;
  if (feature === 'release_month_sin' || feature === 'release_month_cos') return `${ctx.release_month} 月`;
  if (feature === 'release_year') return `${Math.round(value)} 年`;
  if (feature === 'artist_count') return `${Math.round(value)} 人`;
  if (feature === 'time_signature') return `${Math.round(value)} 拍`;
  if (feature === 'loudness') return `${value.toFixed(1)} dB`;
  if (feature === 'tempo') return `${value.toFixed(1)} BPM`;
  if (feature === 'duration_min') return `${value.toFixed(2)} 分钟`;
  if (feature === 'track_name_len') return `${Math.round(value)} 字符`;
  if (feature === 'artist_genre_count') return `${Math.round(value)} 个`;
  return `${value.toFixed(2)}${imputed ? '（已填补）' : ''}`;
}

/* 基于中位数基准的特征贡献近似（对数几率空间） */
function featureContributions(model, vals, medians, features) {
  const n = features.length;
  const fullMargin = xgbMargin(model, vals);
  const contrib = new Array(n).fill(0);
  const mod = vals.slice();
  for (let i = 0; i < n; i++) {
    const baseVal = medians[features[i]];
    const old = mod[i];
    if (Math.abs(old - baseVal) < 1e-12) { contrib[i] = 0; continue; }
    mod[i] = baseVal;
    const m = xgbMargin(model, mod);
    mod[i] = old;
    contrib[i] = fullMargin - m;
  }
  return { contrib, fullMargin };
}

function shapExplanation(model, vals, features, medians, ctx, imputedSet) {
  const { contrib, fullMargin } = featureContributions(model, vals, medians, features);
  let maxAbs = 1e-9;
  for (const v of contrib) if (Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
  const entries = features.map((feat, i) => {
    const sv = contrib[i];
    const val = vals[i];
    return {
      feature: feat,
      label: labels[feat] || feat,
      category: categories[feat] || '其他',
      value: round(val, 4),
      display_value: displayValue(feat, val, imputedSet.has(feat), ctx),
      imputed: imputedSet.has(feat),
      shap: round(sv, 4),
      abs_shap: round(Math.abs(sv), 4),
      direction: sv >= 0 ? 'positive' : 'negative',
      bar_ratio: round(Math.min(1.0, Math.abs(sv) / maxAbs), 4),
    };
  });
  entries.sort((a, b) => b.abs_shap - a.abs_shap);
  const catMap = {};
  for (const e of entries) catMap[e.category] = (catMap[e.category] || 0) + e.abs_shap;
  const total = Object.values(catMap).reduce((a, b) => a + b, 0) || 1;
  const catList = Object.entries(catMap).sort((a, b) => b[1] - a[1]).map(([c, v]) => ({
    category: c, abs_shap: round(v, 4), share: round(v / total * 100, 1),
  }));
  const positives = entries.filter((e) => e.shap > 0).slice(0, 3);
  const negatives = entries.filter((e) => e.shap < 0).slice(0, 3);
  return {
    base_value: round(model.baseMargin, 4),
    features: entries.slice(0, 12),
    all_feature_count: entries.length,
    categories: catList,
    top_positive: positives.map((e) => ({ label: e.label, shap: e.shap, display_value: e.display_value })),
    top_negative: negatives.map((e) => ({ label: e.label, shap: e.shap, display_value: e.display_value })),
  };
}

function levelOf(prob) {
  if (prob >= HIGH_THRESHOLD) return { code: 'high', label: '高热度潜力', threshold: HIGH_THRESHOLD };
  if (prob >= MEDIUM_THRESHOLD) return { code: 'medium', label: '中等潜力', threshold: HIGH_THRESHOLD };
  return { code: 'low', label: '热度偏低', threshold: HIGH_THRESHOLD };
}

function predict(audio, info, artist) {
  const { values, ctx } = buildFeatureDict(audio, info, artist);
  function prep(features, medians) {
    const arr = new Array(features.length);
    const imputed = new Set();
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      const v = values[f];
      if (v === null || v === undefined || Number.isNaN(v)) {
        arr[i] = toNum(medians[f], 0);
        imputed.add(f);
      } else {
        arr[i] = Number(v);
      }
    }
    return { arr, imputed };
  }
  const fullPrep = prep(fullFeatures, mediansFull);
  const songPrep = prep(songFeatures, mediansSong);
  const marginFull = xgbMargin(fullModel, fullPrep.arr);
  const pFull = sigmoid(marginFull);
  const marginSong = xgbMargin(songModel, songPrep.arr);
  const pSong = sigmoid(marginSong);
  const marginReg = xgbMargin(regModel, fullPrep.arr);
  const predPop = clamp(marginReg, 0, 100);

  const shapFull = shapExplanation(fullModel, fullPrep.arr, fullFeatures, mediansFull, ctx, fullPrep.imputed);
  const shapSong = shapExplanation(songModel, songPrep.arr, songFeatures, mediansSong, ctx, songPrep.imputed);
  const artistComplete = artist.artist_popularity !== null && artist.artist_popularity !== undefined;

  const fullResult = {
    high_probability: round(pFull, 4),
    probability_pct: round(pFull * 100, 1),
    threshold: HIGH_THRESHOLD,
    level: levelOf(pFull),
    predicted_popularity: round(predPop, 1),
    artist_data_complete: artistComplete,
    artist_data_source: artist.source_label || artist.source,
    reliability: artistComplete
      ? '较高：歌手热度与粉丝数据完整，使用 29 项特征完整模型'
      : '受限：缺少歌手热度/粉丝数据，已按训练集中位数填补并标注缺失',
    note: '综合歌手的受众基础与歌曲自身特征，是默认主模型（测试集 ROC-AUC ≈ 0.83）。',
  };
  const songResult = {
    high_probability: round(pSong, 4),
    probability_pct: round(pSong * 100, 1),
    threshold: HIGH_THRESHOLD,
    level: levelOf(pSong),
    reliability: '中等：仅使用歌曲音频与发行情境特征，不依赖歌手数据（测试集 ROC-AUC ≈ 0.75）',
    note: '适合作为歌曲本身潜力的对照；缺少歌手信息时更值得参考。',
  };
  return {
    full_model: fullResult,
    song_model: songResult,
    difference_pp: round((pFull - pSong) * 100, 1),
    shap_full: shapFull,
    shap_song: shapSong,
    model_info: {
      holdout_metrics: meta.holdout_metrics,
      label_threshold: meta.label_threshold || 60,
      n_samples: meta.n_samples,
      train_range: meta.train_range,
    },
    imputed_features: Array.from(fullPrep.imputed).sort(),
    feature_values: values,
  };
}

/* ---------------- 歌手热度计算 ---------------- */
function normalizeName(name) {
  let text = String(name || '').toLowerCase().trim();
  for (const ch of ['’', "'", '`']) text = text.split(ch).join('');
  for (const ch of ['.', ',', '，', '。', '-', '_', '(', ')', '（', '）', '·', '•', '　']) text = text.split(ch).join(' ');
  return text.split(/\s+/).filter(Boolean).join(' ');
}
function levenshtein(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}
function similarity(a, b) {
  const na = normalizeName(a), nb = normalizeName(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const d = levenshtein(na, nb);
  return 1 - d / Math.max(na.length, nb.length);
}

const MANUAL_SPECS = [
  ['followers', '粉丝数', 0.35, (v) => clamp(100.0 * Math.log10(v + 1.0) / 8.0, 0, 100)],
  ['monthly_listeners', '月听众数', 0.25, (v) => clamp(100.0 * Math.log10(v + 1.0) / 8.0, 0, 100)],
  ['platform_score', '平台歌手热度分', 0.20, (v) => clamp(v, 0, 100)],
  ['top_song_pop', '代表作热度分', 0.10, (v) => clamp(v, 0, 100)],
  ['monthly_plays', '近30天播放量', 0.10, (v) => clamp(100.0 * Math.log10(v + 1.0) / 9.0, 0, 100)],
];
function cleanManual(manual) {
  const out = {};
  if (!manual || typeof manual !== 'object') return out;
  for (const [key] of MANUAL_SPECS) {
    const raw = manual[key];
    if (raw === null || raw === undefined || raw === '') continue;
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}
function calculateFormula(manual) {
  const m = cleanManual(manual);
  if (!Object.keys(m).length) return null;
  let totalW = 0, acc = 0;
  const components = [];
  for (const [key, label, weight, fn] of MANUAL_SPECS) {
    if (!(key in m)) continue;
    const raw = m[key];
    const score = fn(raw);
    totalW += weight;
    acc += weight * score;
    components.push({ key, label, raw, score: round(score, 1), weight });
  }
  if (totalW === 0) return null;
  const score = acc / totalW;
  for (const c of components) {
    c.weight_used = round(c.weight / totalW, 3);
    c.contribution = round(c.score * c.weight_used, 2);
  }
  return {
    score: round(clamp(score, 0, 100), 1),
    components,
    note: '未填写的指标不参与计算，权重在已填写指标间按比例归一化。',
  };
}
function estimateFollowers(popularity) {
  if (popularity === null || popularity === undefined) return null;
  const bins = meta.followers_by_popularity || [];
  if (!bins.length) return 50000;
  const xs = bins.map((b) => b.popularity);
  const ys = bins.map((b) => b.median_log1p_followers);
  let val;
  if (popularity <= xs[0]) val = ys[0];
  else if (popularity >= xs[xs.length - 1]) val = ys[ys.length - 1];
  else {
    val = ys[ys.length - 1];
    for (let i = 0; i < xs.length - 1; i++) {
      if (xs[i] <= popularity && popularity <= xs[i + 1]) {
        const t = (popularity - xs[i]) / (xs[i + 1] - xs[i]);
        val = ys[i] + t * (ys[i + 1] - ys[i]);
        break;
      }
    }
  }
  return Math.round(Math.expm1(val));
}
function localLookup(name) {
  const key = normalizeName(name);
  if (!key) return null;
  const candidates = [key];
  if (key.startsWith('the ')) candidates.push(key.slice(4));
  else candidates.push('the ' + key);
  for (const k of candidates) {
    const item = artistDb[k];
    if (item) {
      return {
        source: 'local_db',
        source_label: SOURCE_LABELS.local_db,
        artist_name: item.name,
        artist_popularity: item.popularity,
        followers: item.followers,
        followers_estimated: false,
        genres: item.genres || [],
        track_count: item.track_count || 0,
        match_score: k === key ? 1.0 : 0.95,
      };
    }
  }
  return null;
}
function makeOfferFromExternal(ext, local) {
  const pop = ext.artist_popularity;
  let followers, followersEstimated;
  if (local && local.followers !== null && local.followers !== undefined) {
    followers = local.followers;
    followersEstimated = false;
  } else {
    followers = estimateFollowers(pop);
    followersEstimated = true;
  }
  const genres = (local && local.genres && local.genres.length) ? local.genres.slice() : (ext.genres || []).slice();
  return {
    source: ext.source,
    source_label: ext.source_label,
    artist_name: ext.artist_name,
    artist_popularity: pop,
    followers,
    followers_estimated: followersEstimated,
    genres,
    genre_count: genres.length,
    match_score: ext.match_score,
    confidence: ext.confidence,
    signals: ext.signals || {},
    formula: ext.formula || null,
  };
}
function makeOfferFromLocal(local) {
  return {
    source: 'local_db',
    source_label: SOURCE_LABELS.local_db,
    artist_name: local.artist_name,
    artist_popularity: local.artist_popularity,
    followers: local.followers,
    followers_estimated: false,
    genres: (local.genres || []).slice(),
    genre_count: (local.genres || []).length,
    match_score: local.match_score !== undefined ? local.match_score : 1.0,
    confidence: '较高（训练数据原始档案）',
    signals: { track_count: local.track_count || 0 },
    formula: null,
  };
}

/* 外部平台接口（网易云优先；失败时回退内置歌手库） */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const extCache = new Map();
let neteaseBlockUntil = 0;

async function fetchJson(url, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      headers: { 'User-Agent': UA, 'Referer': 'https://music.163.com/', 'Origin': 'https://music.163.com' },
      signal: ctrl.signal,
    });
    const text = await resp.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    return { status: resp.status, data };
  } catch (e) {
    return { status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}
function pickArtist(artists, query) {
  let best = null, bestScore = 0;
  for (const a of artists) {
    const names = [a.name || ''].concat(Array.isArray(a.alias) ? a.alias : []);
    let score = 0;
    for (const n of names) {
      if (!n) continue;
      const s = similarity(query, n);
      if (s > score) score = s;
    }
    if (score > bestScore) { bestScore = score; best = a; }
  }
  if (best && bestScore >= 0.72) return { best, score: bestScore };
  return { best: null, score: 0 };
}
async function neteaseLookup(name) {
  if (Date.now() < neteaseBlockUntil) return null;
  const searchUrl = `https://music.163.com/api/search/get/web?csrf_token=&s=${encodeURIComponent(name)}&type=100&offset=0&total=true&limit=10`;
  const r = await fetchJson(searchUrl);
  if (!r.data) return null;
  const code = r.data.code;
  if (code !== 200) {
    const msg = String(r.data.msg || r.data.message || '');
    if (code === 406 || msg.includes('频繁')) neteaseBlockUntil = Date.now() + 60 * 1000;
    return null;
  }
  const artists = (r.data.result && r.data.result.artists) || [];
  if (!artists.length) return { found: false };
  const picked = pickArtist(artists, name);
  const best = picked.best;
  if (!best) return { found: false };
  const aid = best.id;
  let rank = null;
  let musicSize = best.musicSize || 0;
  let albumSize = best.albumSize || 0;
  let mvSize = best.mvSize || 0;
  const r2 = await fetchJson(`https://music.163.com/api/artist/head/info/get?id=${aid}`);
  if (r2.data && r2.data.data && r2.data.data.artist) {
    const art = r2.data.data.artist;
    rank = art.rank && art.rank.rank !== undefined ? art.rank.rank : null;
    if (art.musicSize !== undefined) musicSize = art.musicSize || musicSize;
    if (art.albumSize !== undefined) albumSize = art.albumSize || albumSize;
    if (art.mvSize !== undefined) mvSize = art.mvSize || mvSize;
  }
  let pops = [];
  const r3 = await fetchJson(`https://music.163.com/api/artist/top/song?id=${aid}&limit=20`);
  if (r3.data && Array.isArray(r3.data.songs)) {
    pops = r3.data.songs.map((s) => s.pop).filter((v) => typeof v === 'number' && Number.isFinite(v));
  }
  if (!pops.length && !musicSize && !albumSize) return { found: false };
  const sorted = pops.slice().sort((a, b) => b - a);
  const meanPop = pops.length ? pops.reduce((a, b) => a + b, 0) / pops.length : null;
  const top5 = sorted.length ? sorted.slice(0, 5).reduce((a, b) => a + b, 0) / sorted.slice(0, 5).length : null;
  const maxPop = sorted.length ? sorted[0] : null;
  let hit = null, depth = null;
  if (sorted.length >= 2) { hit = top5; depth = meanPop; }
  else if (sorted.length === 1) { hit = depth = maxPop; }
  let rankScore = null;
  if (typeof rank === 'number' && rank > 0) {
    rankScore = clamp(100.0 - 15.0 * Math.log10(Math.max(rank, 1)), 40, 100);
  }
  const catalogScore = clamp(30.0 + 12.0 * Math.log10(1.0 + Math.max(musicSize, 0) + 0.3 * Math.max(albumSize, 0)), 0, 100);
  let support, supportBasis;
  if (rankScore !== null) { support = Math.max(rankScore, catalogScore); supportBasis = '歌手榜排名与曲库规模取优'; }
  else { support = catalogScore; supportBasis = '曲库规模'; }
  let pop, confidence;
  if (hit !== null && depth !== null) {
    pop = 0.62 * hit + 0.18 * depth + 0.20 * support;
    confidence = picked.score >= 0.99 ? '较高' : '中等';
  } else {
    pop = support;
    confidence = '较低（缺少热门歌曲数据）';
  }
  pop = round(clamp(pop, 0, 100), 1);
  return {
    found: true,
    source: 'netease',
    source_label: SOURCE_LABELS.netease,
    artist_name: best.name,
    artist_id: aid,
    artist_popularity: pop,
    match_score: round(picked.score, 3),
    confidence,
    genres: [],
    signals: {
      song_pop_top5: top5 !== null ? round(top5, 2) : null,
      song_pop_mean: meanPop !== null ? round(meanPop, 2) : null,
      song_pop_max: maxPop !== null ? round(maxPop, 2) : null,
      top_song_count: pops.length,
      music_size: Math.trunc(musicSize || 0),
      album_size: Math.trunc(albumSize || 0),
      mv_size: Math.trunc(mvSize || 0),
      rank,
    },
    formula: {
      hit_score: hit !== null ? round(hit, 1) : null,
      depth_score: depth !== null ? round(depth, 1) : null,
      support_score: round(support, 1),
      support_basis: supportBasis,
      rank_score: rankScore !== null ? round(rankScore, 1) : null,
      catalog_score: round(catalogScore, 1),
      weights: { hit: 0.62, depth: 0.18, support: 0.20 },
    },
  };
}
async function externalLookup(name) {
  const norm = normalizeName(name);
  if (!norm) return null;
  const now = Date.now();
  const cached = extCache.get(norm);
  if (cached && now - cached.ts < (cached.ok ? 7 * 24 * 3600 * 1000 : 15 * 60 * 1000)) {
    return cached.value;
  }
  const res = await neteaseLookup(name);
  let value = (res && res.found) ? res : null;
  extCache.set(norm, { ts: now, ok: Boolean(value), value });
  return value;
}

async function lookupArtist(nameIn, manual, preferIn) {
  const name = String(nameIn || '').trim();
  const norm = normalizeName(name);
  const manualClean = cleanManual(manual);
  const manualFormula = calculateFormula(manualClean);
  const prefer = ['auto', 'local', 'external'].includes(preferIn) ? preferIn : 'auto';
  const local = norm ? localLookup(name) : null;
  let ext = null;
  if (norm && manualFormula === null) {
    if (prefer === 'local') {
      if (local === null) ext = await externalLookup(name);
    } else {
      ext = await externalLookup(name);
    }
  }
  const externalOffer = ext ? makeOfferFromExternal(ext, local) : null;
  const localOffer = local ? makeOfferFromLocal(local) : null;
  let chosen = null;
  let note = '';
  if (manualFormula !== null) {
    const pop = manualFormula.score;
    const rawFollowers = manualClean.followers;
    let followers, followersEstimated;
    if (rawFollowers !== undefined) {
      followers = Math.round(rawFollowers);
      followersEstimated = false;
    } else {
      followers = estimateFollowers(pop);
      followersEstimated = true;
    }
    const genres = local ? (local.genres || []).slice() : [];
    chosen = {
      source: 'manual_formula',
      source_label: SOURCE_LABELS.manual_formula,
      artist_name: name,
      artist_popularity: pop,
      followers,
      followers_estimated: followersEstimated,
      genres,
      genre_count: genres.length,
      confidence: '按填写指标计算',
      signals: { ...manualClean },
      formula: manualFormula,
    };
    note = '已按你填写的歌手指标计算综合热度；未填指标不参与计算。';
  } else if (prefer === 'local' && localOffer !== null) {
    chosen = localOffer;
    note = '使用内置歌手库中的原始歌手档案（热度/粉丝数来自训练数据）。';
  } else if (externalOffer !== null && externalOffer.artist_popularity !== null && externalOffer.artist_popularity !== undefined && !(prefer === 'local' && localOffer !== null)) {
    chosen = externalOffer;
    if (externalOffer.followers_estimated) note = '已通过外部音乐平台公开接口估算歌手热度；粉丝数为按热度映射的估算值。';
    else note = '已通过外部音乐平台公开接口估算歌手热度；粉丝数与曲风取自内置歌手库中的精确匹配档案。';
    if (externalOffer.confidence) note += ` 匹配置信度：${externalOffer.confidence}。`;
  } else if (localOffer !== null) {
    chosen = localOffer;
    note = '外部平台未命中，已回退到内置歌手库档案。';
  }
  if (chosen === null) {
    return {
      query: name, matched: false, source: 'default', source_label: SOURCE_LABELS.default,
      artist_name: name || null, artist_popularity: null, artist_popularity_missing: 1,
      followers: null, followers_estimated: false, followers_log1p: null, followers_missing: 1,
      genres: [], genre_count: 0, genres_missing: 1, confidence: null, signals: {}, formula: null,
      local_offer: localOffer, external_offer: externalOffer,
      note: '未找到该歌手的平台档案或内置档案，将按缺失值处理并用训练集中位数填补；可在手动指标模式填写歌手数据后重新计算。',
    };
  }
  const pop = chosen.artist_popularity;
  const followers = chosen.followers;
  const genres = chosen.genres || [];
  return {
    query: name, matched: true,
    source: chosen.source, source_label: chosen.source_label,
    artist_name: chosen.artist_name || name,
    artist_popularity: pop !== null && pop !== undefined ? round(Number(pop), 1) : null,
    artist_popularity_missing: pop !== null && pop !== undefined ? 0 : 1,
    followers: followers !== null && followers !== undefined ? Math.trunc(followers) : null,
    followers_estimated: Boolean(chosen.followers_estimated),
    followers_log1p: followers !== null && followers !== undefined && followers >= 0 ? round(Math.log1p(followers), 6) : null,
    followers_missing: followers !== null && followers !== undefined ? 0 : 1,
    genres,
    genre_count: genres.length,
    genres_missing: genres.length ? 0 : 1,
    confidence: chosen.confidence || null,
    signals: chosen.signals || {},
    formula: chosen.formula || null,
    local_offer: localOffer, external_offer: externalOffer,
    note,
  };
}

/* ---------------- 信息构建（与 Python 版一致） ---------------- */
function pad2(n) { return String(n).padStart(2, '0'); }
function parseReleaseDate(value) {
  const today = new Date();
  const raw = String(value || '').trim();
  if (!raw) return { year: today.getFullYear(), month: today.getMonth() + 1, date: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}` };
  let m = raw.match(/(19\d{2}|20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  let y, mo, d;
  if (m) { y = parseInt(m[1], 10); mo = parseInt(m[2], 10); d = parseInt(m[3], 10); }
  else {
    const m2 = raw.match(/(19\d{2}|20\d{2})[-/.年]?(\d{1,2})?/);
    if (!m2) return { year: today.getFullYear(), month: today.getMonth() + 1, date: `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}` };
    y = parseInt(m2[1], 10);
    mo = m2[2] ? parseInt(m2[2], 10) : today.getMonth() + 1;
    d = 1;
  }
  mo = clamp(mo, 1, 12);
  d = clamp(d, 1, 28);
  return { year: y, month: mo, date: `${y}-${pad2(mo)}-${pad2(d)}` };
}
function splitArtists(artist, coArtists) {
  let primary = String(artist || '').trim();
  let coList = [];
  if (typeof coArtists === 'string') {
    coList = coArtists.split(CO_SPLIT).map((s) => s.trim()).filter(Boolean);
  } else if (Array.isArray(coArtists)) {
    coList = coArtists.map((s) => String(s).trim()).filter(Boolean);
  }
  if (primary && FEAT_RE.test(primary)) {
    const parts = primary.split(new RegExp(FEAT_RE.source, 'i'));
    const before = parts[0].replace(/^[\s-]+|[\s-]+$/g, '');
    const after = parts.length > 2 ? parts[2].trim() : '';
    if (before) primary = before;
    if (after) {
      for (const p of after.split(CO_SPLIT)) { const q = p.trim(); if (q) coList.push(q); }
    }
  }
  coList = coList.filter((c) => c.toLowerCase() !== primary.toLowerCase());
  const artistCount = Math.max(1, (primary ? 1 : 0) + coList.length);
  return { primary, coList, artistCount };
}
function buildInfo(trackName, artist, coArtists, releaseDate, explicit) {
  const { primary, coList, artistCount } = splitArtists(artist, coArtists);
  const parsed = parseReleaseDate(releaseDate);
  const title = String(trackName || '').trim();
  const info = {
    track_name: title,
    release_year: parsed.year,
    release_month: parsed.month,
    explicit: Boolean(explicit),
    artist_count: artistCount,
    has_feat: FEAT_RE.test(title),
  };
  const ctx = {
    primary_artist: primary,
    co_artists: coList,
    artist_count: artistCount,
    release_date: parsed.date,
    release_year: parsed.year,
    release_month: parsed.month,
  };
  return { info, ctx };
}
async function runAnalysis(audioFeatures, req) {
  const { info, ctx } = buildInfo(req.track_name || '', req.artist || '', req.co_artists, req.release_date || '', req.explicit);
  const artistResult = await lookupArtist(ctx.primary_artist, req.manual || null, req.prefer_source || 'auto');
  const prediction = predict(audioFeatures || {}, info, artistResult);
  return { artist: artistResult, prediction, ctx };
}

/* ---------------- HTTP 服务 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function sendError(res, status, detail) {
  sendJson(res, status, { detail });
}
function readBody(req, limitBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function serveStatic(res, urlPath) {
  let rel = urlPath;
  if (rel === '/') rel = '/index.html';
  else if (rel.startsWith('/assets/')) rel = rel.slice('/assets'.length);
  const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(FRONTEND_DIR, safe);
  if (!filePath.startsWith(FRONTEND_DIR)) { sendError(res, 403, '禁止访问'); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { sendError(res, 404, '未找到资源'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
    res.end(data);
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  if (req.method === 'GET' && pathname === '/api/health') {
    return sendJson(res, 200, {
      status: 'ok',
      models_loaded: true,
      artist_db_size: meta.artist_db_size || Object.keys(artistDb).length,
      holdout_metrics: meta.holdout_metrics,
      max_upload_mb: MAX_UPLOAD_MB,
    });
  }
  if (req.method === 'POST' && pathname === '/api/artist/lookup') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendError(res, 400, '请求 JSON 无法解析'); }
    const artist = await lookupArtist(body.name || '', body.manual || null, body.prefer_source || 'auto');
    return sendJson(res, 200, { artist });
  }
  if (req.method === 'POST' && pathname === '/api/analyze') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendError(res, 400, '请求 JSON 无法解析'); }
    const filename = String(body.filename || 'audio.mp3');
    const ext = path.extname(filename).toLowerCase() || '.mp3';
    if (!ALLOWED_EXTS.includes(ext)) {
      return sendError(res, 400, `不支持的文件类型 ${ext || '(未知)'}，请上传 mp3 或 mp4（也支持 m4a/wav/flac 等）`);
    }
    const audioFeatures = body.audio_features;
    if (!audioFeatures || typeof audioFeatures !== 'object' || !Object.keys(audioFeatures).length) {
      return sendError(res, 400, '缺少音频特征');
    }
    const clientMeta = body.metadata || {};
    const durationSec = toNum(body.duration_sec, toNum(clientMeta.duration_sec, 0));
    const format = clientMeta.format || ext.slice(1).toUpperCase();
    const dateInfo = parseReleaseDate(clientMeta.date_raw || '');
    const metadata = {
      title: clientMeta.title || '',
      artist: clientMeta.artist || '',
      album: clientMeta.album || '',
      date_raw: clientMeta.date_raw || '',
      genre: clientMeta.genre || '',
      format,
      duration_sec: durationSec ? round(durationSec, 2) : null,
      release_year: dateInfo.year,
      release_month: dateInfo.month,
      release_date: dateInfo.date,
    };
    const title = metadata.title || path.basename(filename, path.extname(filename));
    const artist = metadata.artist || '';
    const releaseDate = metadata.release_date || new Date().toISOString().slice(0, 10);
    const result = await runAnalysis(audioFeatures, {
      track_name: title, artist, co_artists: '', release_date: releaseDate,
      explicit: false, manual: null, prefer_source: 'auto',
    });
    const tags = body.tags || [];
    const meters = body.meters || [];
    const waveform = body.waveform || [];
    const debug = body.debug_features || {};
    const analyzedSeconds = toNum(body.analyzed_seconds, durationSec);
    return sendJson(res, 200, {
      file: {
        name: filename,
        size_bytes: toNum(body.size_bytes, 0),
        format,
        duration_sec: round(durationSec, 2),
        analyzed_seconds: round(analyzedSeconds, 2),
      },
      metadata,
      defaults: {
        title,
        artist: result.ctx.primary_artist || '',
        co_artists: result.ctx.co_artists.join(', '),
        release_date: result.ctx.release_date,
        explicit: false,
      },
      audio_features: audioFeatures,
      debug_features: debug,
      tags,
      meters,
      waveform,
      artist: result.artist,
      prediction: result.prediction,
      model_info: result.prediction.model_info,
    });
  }
  if (req.method === 'POST' && pathname === '/api/predict') {
    let body;
    try { body = JSON.parse(await readBody(req)); } catch (e) { return sendError(res, 400, '请求 JSON 无法解析'); }
    if (!body.audio_features || typeof body.audio_features !== 'object' || !Object.keys(body.audio_features).length) {
      return sendError(res, 400, '缺少音频特征，请先上传并分析歌曲');
    }
    const result = await runAnalysis(body.audio_features, {
      track_name: body.track_name || '',
      artist: body.artist || '',
      co_artists: body.co_artists,
      release_date: body.release_date || '',
      explicit: body.explicit,
      manual: body.manual || null,
      prefer_source: body.prefer_source || 'auto',
    });
    return sendJson(res, 200, { artist: result.artist, prediction: result.prediction, context: result.ctx });
  }
  return sendError(res, 404, '接口不存在');
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      await handleApi(req, res, urlObj);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendError(res, 405, 'Method Not Allowed');
      return;
    }
    serveStatic(res, decodeURIComponent(urlObj.pathname));
  } catch (err) {
    console.error('[server error]', err && err.stack ? err.stack : err);
    if (!res.headersSent) sendError(res, 500, '服务器内部错误');
    else res.end();
  }
});
server.listen(PORT, '0.0.0.0', () => {
  console.log(`[server] listening on http://0.0.0.0:${PORT}`);
});
