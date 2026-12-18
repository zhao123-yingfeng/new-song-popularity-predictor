/* ============================================================
 * 新歌热度预测 · 前端交互
 * ============================================================ */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const ALLOWED_EXT = ['.mp3', '.mp4', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.webm', '.mov'];
const MAX_SIZE = 100 * 1024 * 1024;
const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

const SLIDER_SPECS = [
  { key: 'danceability', label: '可舞性', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'energy', label: '能量感', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'valence', label: '情绪正向度', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'acousticness', label: '原声度', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'instrumentalness', label: '器乐度', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'speechiness', label: '语音/说唱感', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'liveness', label: '现场感', min: 0, max: 1, step: 0.01, decimals: 2 },
  { key: 'tempo', label: '速度 (BPM)', min: 40, max: 220, step: 1, decimals: 0 },
  { key: 'loudness', label: '响度 (dB)', min: -30, max: 0, step: 0.5, decimals: 1 },
];

const SOURCE_HINTS = {
  auto: '先用外部音乐平台公开接口估算（网易云优先、酷狗兜底）；接口未命中时自动回退到内置歌手库。',
  local: '直接使用训练数据中的歌手档案（热度 / 粉丝数为 2019–2021 数据口径），响应更快。',
  manual: '用你填写的粉丝数、月听众等指标，按透明权重公式计算歌手热度；至少填写一项。',
};

const SIGNAL_LABELS = {
  song_pop_top5: '热门歌曲 pop 前 5 均值',
  song_pop_mean: '热歌 pop 均值',
  song_pop_max: '最高 pop',
  top_song_count: '采样歌曲数',
  music_size: '曲库歌曲数',
  album_size: '专辑数',
  mv_size: 'MV 数',
  rank: '歌手榜排名',
  song_count: '曲库歌曲数',
  album_count: '专辑数',
  mv_count: 'MV 数',
  top5_ownercount: '头部歌曲拥有量 top5 均值',
  mean_ownercount: '歌曲拥有量均值',
  sampled_songs: '采样歌曲数',
  followers: '粉丝数',
  monthly_listeners: '月听众数',
  platform_score: '平台热度分',
  top_song_pop: '代表作热度分',
  monthly_plays: '近 30 天播放量',
  track_count: '训练集曲目数',
};

const FORMULA_LABELS = {
  hit_score: '热门歌曲分',
  depth_score: '热歌深度分',
  support_score: '综合支撑分',
  rank_score: '歌手榜分',
  catalog_score: '曲库规模分',
  plays_score: '播放热度分',
};

const state = {
  file: null,
  objectUrl: null,
  analysis: null,
  prediction: null,
  artist: null,
  audioFeatures: {},
  preferSource: 'auto',
  activeShap: 'full',
  busy: false,
  requestSeq: 0,
  loadingTimer: null,
  health: null,
  waveform: [],
  durationSec: 0,
  progress: 0,
};

/* ---------------- 基础工具 ---------------- */
function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

function fmtInt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return new Intl.NumberFormat('zh-CN').format(Math.round(Number(n)));
}

function fmtNum(n, digits = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return Number(n).toFixed(digits);
}

function formatCount(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  const v = Number(n);
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`;
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)} 万`;
  return fmtInt(v);
}

function fmtDuration(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtBytes(bytes) {
  if (!Number.isFinite(bytes)) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

let toastTimer = null;
function showToast(message, isError = false) {
  const el = $('#toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 4200);
}

async function parseError(resp) {
  try {
    const data = await resp.json();
    if (typeof data.detail === 'string') return data.detail;
    if (Array.isArray(data.detail)) return data.detail.map((d) => d.msg || JSON.stringify(d)).join('；');
    return JSON.stringify(data.detail || data);
  } catch (e) {
    return `请求失败（HTTP ${resp.status}）`;
  }
}

/* ---------------- 上传与加载 ---------------- */
function showUploadError(message) {
  const el = $('#uploadError');
  if (!message) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden');
}

function startLoadingUI(file) {
  $('#heroArea').classList.add('hidden');
  $('#loadingPanel').classList.remove('hidden');
  $('#loadingFile').textContent = `${file.name} · ${fmtBytes(file.size)}`;
  const steps = $$('#loadingSteps li');
  steps.forEach((li) => li.classList.remove('active', 'done'));
  steps[0].classList.add('active');
  let current = 0;
  clearInterval(state.loadingTimer);
  state.loadingTimer = setInterval(() => {
    if (current < steps.length - 1) {
      steps[current].classList.remove('active');
      steps[current].classList.add('done');
      current += 1;
      steps[current].classList.add('active');
    }
  }, 1500);
}

function finishLoadingUI(allDone) {
  clearInterval(state.loadingTimer);
  state.loadingTimer = null;
  const steps = $$('#loadingSteps li');
  if (allDone) {
    steps.forEach((li) => { li.classList.remove('active'); li.classList.add('done'); });
  } else {
    steps.forEach((li) => li.classList.remove('active', 'done'));
  }
}

async function handleFile(file) {
  if (!file) return;
  showUploadError('');
  const ext = (file.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
  if (!ALLOWED_EXT.includes(ext)) {
    showUploadError(`不支持的文件类型「${ext || '未知'}」，请上传 MP3 或 MP4 文件（也支持 m4a / wav / flac 等）。`);
    return;
  }
  if (file.size > MAX_SIZE) {
    showUploadError('文件超过 100 MB 限制，请选择更小的文件。');
    return;
  }
  if (file.size === 0) {
    showUploadError('文件为空，请重新选择。');
    return;
  }

  state.file = file;
  if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
  state.objectUrl = URL.createObjectURL(file);
  const audio = $('#audioPlayer');
  audio.src = state.objectUrl;
  audio.load();
  resetPlayerUI();

  startLoadingUI(file);

  try {
    if (!window.SongAnalyzer) throw new Error('音频分析模块未加载，请刷新页面重试');
    // 在浏览器本地完成音频解码与特征提取，只把轻量特征 JSON 发送给后端
    const analyzed = await window.SongAnalyzer.analyzeFile(file);
    const resp = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: file.name,
        size_bytes: file.size,
        metadata: analyzed.metadata,
        audio_features: analyzed.audio_features,
        debug_features: analyzed.debug_features,
        tags: analyzed.tags,
        meters: analyzed.meters,
        waveform: analyzed.waveform,
        duration_sec: analyzed.duration_sec,
        analyzed_seconds: analyzed.analyzed_seconds,
      }),
    });
    if (!resp.ok) {
      const msg = await parseError(resp);
      throw new Error(msg);
    }
    const data = await resp.json();
    finishLoadingUI(true);
    await new Promise((r) => setTimeout(r, 260));
    enterDashboard(data, file);
  } catch (err) {
    finishLoadingUI(false);
    $('#loadingPanel').classList.add('hidden');
    $('#heroArea').classList.remove('hidden');
    showUploadError(`分析失败：${err.message || '未知错误'}`);
    showToast(err.message || '分析失败', true);
  } finally {
    $('#fileInput').value = '';
  }
}

function resetPlayerUI() {
  $('#playBtn .icon-play').classList.remove('hidden');
  $('#playBtn .icon-pause').classList.add('hidden');
  $('#curTime').textContent = '0:00';
  $('#totTime').textContent = '0:00';
  state.progress = 0;
  drawWave(0);
}

function enterDashboard(data, file) {
  state.analysis = data;
  state.prediction = data.prediction;
  state.artist = data.artist;
  state.audioFeatures = { ...data.audio_features };
  state.waveform = data.waveform || [];
  state.durationSec = data.file.duration_sec || data.file.analyzed_seconds || 0;
  state.preferSource = 'auto';
  state.activeShap = 'full';
  state.progress = 0;

  // 文件信息
  $('#fileName').textContent = data.file.name;
  $('#fileName').title = data.file.name;
  $('#fileBadges').innerHTML = [
    `<span class="badge cyan">${esc(data.file.format || 'AUDIO')}</span>`,
    `<span class="badge">${esc(fmtDuration(state.durationSec))}</span>`,
    `<span class="badge">${esc(fmtBytes(data.file.size_bytes))}</span>`,
    `<span class="badge violet">已解析</span>`,
  ].join('');
  $('#totTime').textContent = fmtDuration(state.durationSec);

  // 表单默认值
  const d = data.defaults || {};
  $('#inputTitle').value = d.title || '';
  $('#inputArtist').value = d.artist || '';
  $('#inputCoArtists').value = d.co_artists || '';
  $('#inputReleaseDate').value = d.release_date || '';
  $('#inputExplicit').checked = Boolean(d.explicit);
  $$('#manualPanel input').forEach((inp) => { inp.value = ''; });
  setSourceUI('auto');
  $('#manualPanel').classList.add('hidden');

  renderTags();
  renderInfoChips();
  renderMeters();
  renderSliders();
  renderArtist(state.artist);
  renderPrediction(state.prediction);
  renderShap();

  requestAnimationFrame(() => {
    renderMeters(true);
    $('#uploadSection').classList.add('hidden');
    $('#dashboard').classList.remove('hidden');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    drawWave(0);
  });
}

/* ---------------- 音频播放器与波形 ---------------- */
const audioEl = $('#audioPlayer');
function isPlaying() { return !audioEl.paused && !audioEl.ended; }

function drawWave(progress = state.progress) {
  const canvas = $('#waveformCanvas');
  if (!canvas) return;
  const parent = canvas.parentElement;
  const cssW = Math.max(120, parent ? parent.clientWidth : 400);
  const cssH = 52;
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(cssW * dpr);
  canvas.height = Math.round(cssH * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const data = state.waveform && state.waveform.length ? state.waveform : new Array(72).fill(0.25);
  const n = data.length;
  const gap = 2;
  const barW = Math.max(1.2, (cssW - gap * (n - 1)) / n);
  const mid = cssH / 2;
  for (let i = 0; i < n; i++) {
    const v = clamp(Number(data[i]) || 0.05, 0.04, 1);
    const h = Math.max(3, v * (cssH - 8));
    const x = i * (barW + gap);
    const y = mid - h / 2;
    const played = (i + 0.5) / n <= progress;
    if (played) {
      ctx.fillStyle = '#3e544c';
    } else {
      ctx.fillStyle = 'rgba(52, 50, 44, 0.18)';
    }
    const r = Math.min(barW / 2, 2.2);
    if (ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(x, y, barW, h, r);
      ctx.fill();
    } else {
      ctx.fillRect(x, y, barW, h);
    }
  }
}

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => drawWave(), 120);
});

audioEl.addEventListener('timeupdate', () => {
  const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : state.durationSec;
  if (!dur) return;
  state.progress = clamp(audioEl.currentTime / dur, 0, 1);
  $('#curTime').textContent = fmtDuration(audioEl.currentTime);
  drawWave(state.progress);
});
audioEl.addEventListener('loadedmetadata', () => {
  if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
    state.durationSec = audioEl.duration;
    $('#totTime').textContent = fmtDuration(audioEl.duration);
  }
});
audioEl.addEventListener('play', () => {
  $('#playBtn .icon-play').classList.add('hidden');
  $('#playBtn .icon-pause').classList.remove('hidden');
});
audioEl.addEventListener('pause', () => {
  $('#playBtn .icon-play').classList.remove('hidden');
  $('#playBtn .icon-pause').classList.add('hidden');
});
audioEl.addEventListener('ended', () => {
  $('#playBtn .icon-play').classList.remove('hidden');
  $('#playBtn .icon-pause').classList.add('hidden');
});

function togglePlay() {
  if (!state.objectUrl) return;
  if (audioEl.paused) {
    audioEl.play().catch(() => showToast('浏览器无法预览该文件音频，但特征分析不受影响', true));
  } else {
    audioEl.pause();
  }
}

function seekByRatio(ratio) {
  if (!state.objectUrl) return;
  const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : state.durationSec;
  if (!dur) return;
  audioEl.currentTime = clamp(ratio, 0, 0.999) * dur;
  state.progress = clamp(ratio, 0, 1);
  $('#curTime').textContent = fmtDuration(audioEl.currentTime);
  drawWave(state.progress);
}

/* ---------------- 表单与歌手热度 ---------------- */
function setSourceUI(src) {
  state.preferSource = src;
  $$('#sourceSeg button').forEach((b) => b.classList.toggle('active', b.dataset.source === src));
  $('#sourceHint').textContent = SOURCE_HINTS[src] || '';
  const manualPanel = $('#manualPanel');
  if (src === 'manual') {
    manualPanel.classList.remove('hidden');
  } else {
    manualPanel.classList.add('hidden');
  }
}

function readManual() {
  const map = {
    followers: '#mFollowers',
    monthly_listeners: '#mListeners',
    platform_score: '#mPlatform',
    top_song_pop: '#mTopSong',
    monthly_plays: '#mPlays',
  };
  const out = {};
  for (const [key, sel] of Object.entries(map)) {
    const raw = $(sel).value.trim();
    if (raw !== '') {
      const num = Number(raw);
      if (Number.isFinite(num) && num >= 0) out[key] = num;
    }
  }
  return out;
}

function setBusy(busy) {
  state.busy = busy;
  const btn = $('#btnRecalc');
  btn.disabled = busy;
  $('#btnApplyAdvanced').disabled = busy;
  btn.querySelector('.btn-spinner').classList.toggle('hidden', !busy);
  btn.querySelector('.btn-label').textContent = busy ? '计算中…' : '重新计算热度预测';
}

function collectPayload() {
  const manual = state.preferSource === 'manual' ? readManual() : null;
  return {
    audio_features: state.audioFeatures,
    track_name: $('#inputTitle').value.trim(),
    artist: $('#inputArtist').value.trim(),
    co_artists: $('#inputCoArtists').value.trim(),
    release_date: $('#inputReleaseDate').value,
    explicit: $('#inputExplicit').checked,
    manual,
    prefer_source: state.preferSource === 'manual' ? 'auto' : state.preferSource,
  };
}

async function runPredict() {
  if (state.busy || !state.analysis) return;
  if (state.preferSource === 'manual') {
    const manual = readManual();
    if (Object.keys(manual).length === 0) {
      showToast('手动指标模式至少填写一项歌手指标（如粉丝数）后再重新计算', true);
      return;
    }
  }
  const seq = ++state.requestSeq;
  setBusy(true);
  try {
    const resp = await fetch('/api/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(collectPayload()),
    });
    if (!resp.ok) throw new Error(await parseError(resp));
    const data = await resp.json();
    if (seq !== state.requestSeq) return;
    state.artist = data.artist;
    state.prediction = data.prediction;
    renderArtist(state.artist);
    renderPrediction(state.prediction);
    renderShap();
  } catch (err) {
    showToast(`重新计算失败：${err.message || '未知错误'}`, true);
  } finally {
    if (seq === state.requestSeq) setBusy(false);
  }
}

function offerRow(offer, useSource) {
  const pop = offer.artist_popularity;
  if (pop === null || pop === undefined) return '';
  const isLocal = offer.source === 'local_db';
  const fol = offer.followers;
  const parts = [`热度 ${fmtNum(pop, 1)}`];
  if (fol !== null && fol !== undefined) parts.push(`粉丝${offer.followers_estimated ? '估算' : ''} ${formatCount(fol)}`);
  const label = isLocal ? '内置歌手库档案' : `${offer.source_label || '平台估算'}`;
  return `
    <div class="offer-row">
      <span>${esc(label)}：${esc(parts.join(' · '))}</span>
      <button class="btn ghost" type="button" data-use-offer="${useSource}">使用该档案</button>
    </div>`;
}

function renderArtist(artist) {
  const box = $('#artistResult');
  if (!artist) { box.innerHTML = ''; return; }
  if (!artist.matched) {
    const offers = [];
    if (artist.external_offer) offers.push(offerRow(artist.external_offer, 'auto'));
    box.innerHTML = `
      <div class="artist-unmatched">
        <b>未匹配到歌手档案</b><br>
        ${esc(artist.note || '未找到该歌手的平台档案或内置档案，将按缺失值处理。')}
      </div>
      ${offers.length ? `<div class="offer-list">${offers.join('')}</div>` : ''}`;
    return;
  }

  const genresText = artist.genres && artist.genres.length
    ? artist.genres.slice(0, 6).map((g) => esc(g)).join(' / ') + (artist.genres.length > 6 ? ' …' : '')
    : '暂无（按缺失标记处理）';
  const followersText = artist.followers !== null && artist.followers !== undefined
    ? `${formatCount(artist.followers)}${artist.followers_estimated ? '（按热度映射估算）' : `（${fmtInt(artist.followers)}）`}`
    : '缺失';

  const offers = [];
  if (artist.external_offer && artist.source !== artist.external_offer.source) {
    offers.push(offerRow(artist.external_offer, 'auto'));
  }
  if (artist.local_offer && artist.source !== 'local_db') {
    offers.push(offerRow(artist.local_offer, 'local'));
  }

  let detailsHtml = '';
  const signals = artist.signals || {};
  const sigKeys = Object.keys(signals).filter((k) => signals[k] !== null && signals[k] !== undefined);
  if (sigKeys.length || artist.formula) {
    const sigChips = sigKeys.map((k) => {
      const label = SIGNAL_LABELS[k] || k;
      const val = typeof signals[k] === 'number' ? fmtNum(signals[k], Number.isInteger(signals[k]) ? 0 : 1) : signals[k];
      return `<span class="signal-chip">${esc(label)}：<b>${esc(val)}</b></span>`;
    }).join('');

    let formulaHtml = '';
    const f = artist.formula;
    if (f && Array.isArray(f.components)) {
      formulaHtml = `<div class="comp-list">${f.components.map((c) => {
        const rawText = c.raw >= 10000 ? fmtInt(c.raw) : fmtNum(c.raw, Number.isInteger(c.raw) ? 0 : 1);
        return `<div class="comp-row">
          <span class="comp-label">${esc(c.label)}</span>
          <span class="comp-bar"><i style="width:${clamp(c.score, 0, 100)}%"></i></span>
          <span class="comp-val">${esc(rawText)} → ${fmtNum(c.score, 1)} 分 × ${fmtNum(c.weight_used * 100, 0)}%</span>
        </div>`;
      }).join('')}</div>
      <div class="formula-total"><span>综合歌手热度</span><b>${fmtNum(artist.artist_popularity, 1)} / 100</b></div>
      <div style="margin-top:6px">${esc(f.note || '')}</div>`;
    } else if (f && typeof f === 'object') {
      const fKeys = Object.keys(f).filter((k) => FORMULA_LABELS[k] && f[k] !== null && f[k] !== undefined);
      const fChips = fKeys.map((k) => `<span class="signal-chip">${esc(FORMULA_LABELS[k])}：<b>${fmtNum(f[k], 1)}</b></span>`).join('');
      let weightText = '';
      if (f.weights && typeof f.weights === 'object') {
        const wParts = Object.entries(f.weights).map(([k, v]) => `${fmtNum(v * 100, 0)}%×${FORMULA_LABELS[k.replace('hit', 'hit_score').replace('depth', 'depth_score').replace('support', 'support_score').replace('plays', 'plays_score').replace('catalog', 'catalog_score')] || k}`);
        weightText = `<div style="margin-top:7px">折算公式：${esc(wParts.join(' + '))}${f.support_basis ? `；综合支撑分依据：${esc(f.support_basis)}` : ''}</div>`;
      }
      formulaHtml = `${fChips ? `<div class="signal-chips">${fChips}</div>` : ''}${weightText}`;
    }
    detailsHtml = `
      <details class="formula-box">
        <summary>查看歌手热度计算过程</summary>
        <div class="formula-inner">
          ${sigChips ? `<div class="signal-chips">${sigChips}</div>` : ''}
          ${formulaHtml}
        </div>
      </details>`;
  }

  box.innerHTML = `
    <div class="artist-head">
      <div>
        <div class="artist-score"><span class="num">${fmtNum(artist.artist_popularity, 1)}</span><span class="den">/100</span></div>
        <div class="artist-score-label">歌手热度（输入模型）</div>
      </div>
      <div class="artist-main">
        <div class="artist-name">${esc(artist.artist_name || artist.query || '未知歌手')}<span class="badge violet">${esc(artist.source_label || '')}</span></div>
        <div class="artist-sub">粉丝规模：${esc(followersText)} · 曲风标签：${genresText}</div>
        ${artist.confidence ? `<div class="artist-sub">匹配置信度：${esc(artist.confidence)}</div>` : ''}
      </div>
    </div>
    ${artist.note ? `<div class="artist-note">${esc(artist.note)}</div>` : ''}
    ${offers.length ? `<div class="offer-list">${offers.join('')}</div>` : ''}
    ${detailsHtml}`;
}

/* ---------------- 预测结果 ---------------- */
function modelBoxHtml(model, isFull, pred) {
  const pct = clamp(Number(model.probability_pct) || 0, 0, 100);
  const r = 46;
  const C = 2 * Math.PI * r;
  const offset = C * (1 - pct / 100);
  const levelCode = (model.level && model.level.code) || 'low';
  const levelLabel = (model.level && model.level.label) || '';
  const color = levelCode === 'high' ? '#9a5b45' : levelCode === 'medium' ? '#8a7448' : '#4e6472';

  const stats = isFull
    ? `<div class="model-stat">预测热度分（回归参考）：<b>${fmtNum(model.predicted_popularity, 1)}</b> / 100</div>
       <div class="model-stat">分类阈值：概率 ≥ 50% 判为高热度潜力</div>`
    : `<div class="model-stat">使用特征：21 项歌曲音频 + 发行情境特征</div>
       <div class="model-stat">分类阈值：概率 ≥ 50% 判为高热度潜力</div>`;

  return `
    <div class="model-title-row">
      <span class="model-title">${isFull ? '完整模型（含歌手特征）' : '纯歌曲模型（不含歌手特征）'}</span>
      <span class="badge ${isFull ? 'violet' : 'cyan'}">${isFull ? '主模型' : '对照'}</span>
    </div>
    <div class="model-body">
      <div class="gauge" role="img" aria-label="高热度概率 ${fmtNum(pct, 1)}%">
        <svg viewBox="0 0 112 112">
          <circle class="g-track" cx="56" cy="56" r="${r}"></circle>
          <circle class="g-value" cx="56" cy="56" r="${r}" stroke="${color}"
            stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${C.toFixed(2)}" data-offset="${offset.toFixed(2)}"></circle>
        </svg>
        <div class="gauge-center">
          <span class="gauge-num" style="color:${color}">${fmtNum(pct, 1)}%</span>
          <span class="gauge-sub">高热度概率</span>
        </div>
      </div>
      <div class="model-info-col">
        <span class="level-badge level-${levelCode}">${esc(levelLabel)}</span>
        ${stats}
      </div>
    </div>
    <div class="model-note">${esc(model.reliability || '')}</div>
    ${isFull && model.artist_data_source ? `<div class="model-source">歌手数据来源：${esc(model.artist_data_source)}</div>` : ''}`;
}

function renderPrediction(pred) {
  if (!pred) return;
  const full = pred.full_model;
  const song = pred.song_model;
  const fullBox = $('#fullModelBox');
  const songBox = $('#songModelBox');
  fullBox.className = 'model-box primary-box';
  songBox.className = 'model-box secondary-box';
  fullBox.innerHTML = modelBoxHtml(full, true, pred);
  songBox.innerHTML = modelBoxHtml(song, false, pred);

  // 动画更新 SVG 圆环
  $$('.g-value').forEach((circle) => {
    const target = circle.dataset.offset;
    circle.style.strokeDashoffset = circle.getAttribute('stroke-dashoffset');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      circle.style.strokeDashoffset = target;
    }));
  });

  const warn = $('#artistMissingWarn');
  if (full.artist_data_complete === false) {
    warn.innerHTML = '<b>缺少歌手热度 / 粉丝数据：</b>完整模型已用训练集中位数填补并标记缺失，结果受限。请优先参考右侧「纯歌曲模型」，或在上方补充歌手信息 / 手动指标后重新计算。';
    warn.classList.remove('hidden');
  } else {
    warn.classList.add('hidden');
  }

  const diff = Number(pred.difference_pp) || 0;
  let diffText;
  if (Math.abs(diff) < 0.1) diffText = '两个模型结果基本一致';
  else if (diff > 0) diffText = `完整模型比纯歌曲模型高 <b>${fmtNum(Math.abs(diff), 1)}</b> 个百分点`;
  else diffText = `完整模型比纯歌曲模型低 <b>${fmtNum(Math.abs(diff), 1)}</b> 个百分点`;
  const extra = full.artist_data_complete === false
    ? ' 当前缺少歌手数据，完整模型仅作参考。'
    : ' 两者差异主要反映歌手热度与粉丝规模带来的增量。';
  $('#diffLine').innerHTML = `<b>模型差异：</b>${diffText}。${extra}`;
}

/* ---------------- SHAP ---------------- */
function renderShap() {
  const pred = state.prediction;
  if (!pred) return;
  const data = state.activeShap === 'full' ? pred.shap_full : pred.shap_song;
  if (!data) return;

  const pos = (data.top_positive || []);
  const neg = (data.top_negative || []);
  const driverChips = [
    ...pos.map((d) => `<span class="driver-chip pos">加分 · ${esc(d.label)} <b>+${fmtNum(d.shap, 2)}</b></span>`),
    ...neg.map((d) => `<span class="driver-chip neg">减分 · ${esc(d.label)} <b>${fmtNum(d.shap, 2)}</b></span>`),
  ].join('');

  const feats = (data.features || []).slice(0, 8);
  const bars = feats.map((f) => {
    const isPos = f.shap >= 0;
    const width = Math.max(2.2, clamp(Number(f.bar_ratio) || 0, 0, 1) * 48);
    const sign = isPos ? '+' : '';
    return `
      <div class="shap-row">
        <div class="shap-label">
          <div class="name" title="${esc(f.label)}">${esc(f.label)}</div>
          <div class="val" title="${esc(f.display_value)}">${esc(f.display_value)}</div>
        </div>
        <div class="shap-track">
          <span class="shap-bar ${isPos ? 'pos' : 'neg'}" style="${isPos ? 'left:50%;' : 'right:50%;'} width:0%"></span>
        </div>
        <div class="shap-value ${isPos ? 'pos' : 'neg'}" title="SHAP 值（对数几率空间）">${sign}${fmtNum(f.shap, 2)}</div>
      </div>`;
  }).join('');

  const catColors = ['#4f5f58', '#9a7f5f', '#a86f5c', '#8a8f89'];
  const cats = data.categories || [];
  const catBar = cats.map((c, i) => `<span style="width:${clamp(c.share, 0, 100)}%;background:${catColors[i % catColors.length]}"></span>`).join('');
  const catLegend = cats.map((c, i) => `
    <span class="cat-legend-item">
      <span class="cat-dot" style="background:${catColors[i % catColors.length]}"></span>
      ${esc(c.category)} <b>${fmtNum(c.share, 1)}%</b>
    </span>`).join('');

  $('#shapContent').innerHTML = `
    <div class="drivers">${driverChips || '<span class="driver-chip">各特征贡献较小</span>'}</div>
    <div class="shap-bars">${bars}</div>
    <div class="cat-block">
      <div class="block-title" style="margin-top:0">特征类别贡献占比（按 |SHAP| 汇总）</div>
      <div class="cat-bar">${catBar}</div>
      <div class="cat-legend">${catLegend}</div>
    </div>
    <div class="shap-hint">SHAP 值表示该特征对「高热度倾向」的推动大小：红色为推高，蓝色为拉低。${state.activeShap === 'full' ? '当前展示完整模型解释。' : '当前展示纯歌曲模型解释（不含歌手特征）。'}</div>`;

  // 条形动画
  requestAnimationFrame(() => requestAnimationFrame(() => {
    $$('#shapContent .shap-bar').forEach((bar, i) => {
      const f = feats[i];
      if (!f) return;
      const width = Math.max(2.2, clamp(Number(f.bar_ratio) || 0, 0, 1) * 48);
      bar.style.width = `${width}%`;
    });
  }));
}

/* ---------------- 标签、指标与高级参数 ---------------- */
function renderTags() {
  const tags = (state.analysis && state.analysis.tags) || [];
  $('#tagList').innerHTML = tags.map((t) => `<span class="tag ${esc(t.tone || 'neutral')}" title="${esc(t.group || '')}">${esc(t.label)}</span>`).join('');
}

function renderInfoChips() {
  const f = state.audioFeatures;
  if (!f || !Object.keys(f).length) return;
  const key = ((Math.round(Number(f.key) || 0) % 12) + 12) % 12;
  const modeName = Number(f.mode) === 1 ? '大调' : '小调';
  const chips = [
    ['速度', `${fmtNum(f.tempo, 0)} BPM`],
    ['调性', `${KEY_NAMES[key]} ${modeName}`],
    ['拍号', `${Math.round(Number(f.time_signature) || 4)}/4`],
    ['响度', `${fmtNum(f.loudness, 1)} dB`],
    ['时长', `${fmtNum(f.duration_min, 2)} 分钟`],
  ];
  $('#infoChips').innerHTML = chips.map(([label, val]) => `<span class="info-chip"><span>${esc(label)}</span><b>${esc(val)}</b></span>`).join('');
}

function renderMeters(animate = true) {
  const meters = (state.analysis && state.analysis.meters) || [];
  const grid = $('#metersGrid');
  grid.innerHTML = meters.map((m) => {
    const val = state.audioFeatures[m.key] !== undefined ? Number(state.audioFeatures[m.key]) : Number(m.value);
    const pct = clamp(val * 100, 0, 100);
    return `
      <div class="meter" data-meter-key="${esc(m.key)}">
        <div class="meter-head">
          <span class="meter-name">${esc(m.label)}</span>
          <span class="meter-val" data-val="${esc(m.key)}">${fmtNum(pct, 1)}%</span>
        </div>
        <div class="meter-track"><div class="meter-fill" style="width:0%"></div></div>
        <div class="meter-desc">${esc(m.desc || '')}</div>
      </div>`;
  }).join('');
  if (animate) {
    requestAnimationFrame(() => requestAnimationFrame(() => updateMeterFills()));
  } else {
    updateMeterFills();
  }
}

function updateMeterFills() {
  const meters = (state.analysis && state.analysis.meters) || [];
  meters.forEach((m) => {
    const val = state.audioFeatures[m.key];
    if (val === undefined) return;
    const pct = clamp(Number(val) * 100, 0, 100);
    const row = $(`[data-meter-key="${m.key}"]`);
    if (!row) return;
    const fill = $('.meter-fill', row);
    if (fill) fill.style.width = `${pct}%`;
    const valEl = $(`[data-val="${m.key}"]`, row);
    if (valEl) valEl.textContent = `${fmtNum(pct, 1)}%`;
  });
}

function renderSliders() {
  const grid = $('#slidersGrid');
  grid.innerHTML = SLIDER_SPECS.map((s) => {
    const val = Number(state.audioFeatures[s.key] ?? 0);
    const shown = s.decimals === 0 ? fmtNum(val, 0) : fmtNum(val, s.decimals);
    return `
      <div class="slider-row">
        <div class="slider-head">
          <span>${esc(s.label)}</span>
          <b data-slider-val="${esc(s.key)}">${esc(shown)}</b>
        </div>
        <input type="range" data-slider="${esc(s.key)}" min="${s.min}" max="${s.max}" step="${s.step}" value="${val}">
      </div>`;
  }).join('');
}

function onSliderInput(input) {
  const key = input.dataset.slider;
  const spec = SLIDER_SPECS.find((s) => s.key === key);
  if (!spec) return;
  const val = Number(input.value);
  state.audioFeatures[key] = val;
  const out = $(`[data-slider-val="${key}"]`);
  if (out) out.textContent = spec.decimals === 0 ? fmtNum(val, 0) : fmtNum(val, spec.decimals);
  updateMeterFills();
  renderInfoChips();
}

/* ---------------- 弹窗 ---------------- */
function openModelModal() {
  $('#modelModal').classList.remove('hidden');
  renderModelModal();
}

function closeModelModal() {
  $('#modelModal').classList.add('hidden');
}

function renderModelModal() {
  const body = $('#modelModalBody');
  const holdout = state.health && state.health.holdout_metrics;
  let table = '';
  if (holdout) {
    const f = holdout.full || {};
    const s = holdout.song_only || {};
    const r = holdout.regression_full || {};
    table = `
      <h4>2021 年时间外测试集表现</h4>
      <table class="metric-table">
        <thead><tr><th>模型</th><th>特征</th><th>ROC-AUC</th><th>PR-AUC</th><th>准确率</th><th>F1</th></tr></thead>
        <tbody>
          <tr><td>完整模型（XGBoost）</td><td>29 项（含 8 项艺人/合作特征）</td><td>${fmtNum(f.roc_auc, 4)}</td><td>${fmtNum(f.pr_auc, 4)}</td><td>${fmtNum(f.accuracy, 4)}</td><td>${fmtNum(f.f1, 4)}</td></tr>
          <tr><td>纯歌曲模型（XGBoost）</td><td>21 项（不含艺人特征）</td><td>${fmtNum(s.roc_auc, 4)}</td><td>${fmtNum(s.pr_auc, 4)}</td><td>${fmtNum(s.accuracy, 4)}</td><td>${fmtNum(s.f1, 4)}</td></tr>
          <tr><td>热度回归模型（辅助）</td><td>29 项</td><td colspan="4">MAE ${fmtNum(r.mae, 2)} · RMSE ${fmtNum(r.rmse, 2)} · R² ${fmtNum(r.r2, 3)}</td></tr>
        </tbody>
      </table>
      <div class="mini" style="margin-top:8px">训练集为 2019–2020 年 24,778 首，测试集为 2021 年 4,637 首；生产模型用全部 2019–2021 年 29,415 首重新拟合。</div>`;
  }

  let catInfo = '';
  const pred = state.prediction;
  if (pred && pred.shap_full && pred.shap_full.categories) {
    const cats = pred.shap_full.categories;
    catInfo = `
      <h4>当前歌曲的特征类别贡献（完整模型）</h4>
      <ul>${cats.map((c) => `<li>${esc(c.category)}：${fmtNum(c.share, 1)}%</li>`).join('')}</ul>`;
  }

  body.innerHTML = `
    <h4>任务定义</h4>
    <p>以歌曲热度 <b>popularity</b> 为目标：主任务为「popularity ≥ 60 是否为高热度歌曲」的二分类，辅助任务为 0–100 连续热度分回归。输入 29 项数值特征（去重后的优化方案），分为艺人/合作、音频、歌曲/发行情境三类。</p>

    ${table}

    <h4>歌手热度计算程序</h4>
    <p>默认「自动（平台优先）」：先调用网易云音乐公开接口（歌手搜索、歌手档案、热门歌曲 pop 值），失败时用酷狗音乐公开接口兜底；外部接口未命中则回退到内置歌手库（训练数据里的 10,708 位歌手档案）。也可选择「手动指标公式」，由粉丝数 35%、月听众 25%、平台热度分 20%、代表作热度分 10%、近 30 天播放量 10% 加权计算，未填指标自动归一化权重。</p>
    <div class="modal-callout">平台接口的歌手热度为公开信号折算的估算值，粉丝数由「热度—粉丝」分布映射估算；不同平台口径与训练数据的 Spotify 风格艺人热度并不完全一致，结果仅供参考。</div>

    <h4>音频特征与标签</h4>
    <p>上传 mp3 / mp4 后在浏览器本地解码音频，并用与 librosa 口径一致的启发式算法估算可舞性、能量感、调性、BPM、响度、语音感、原声度、器乐度、现场感、情绪正向度等指标，再生成易读标签；只把轻量特征发送到后端，上传速度快。由于平台官方音频特征不公开，估算算法为启发式近似，尤其是「器乐度 / 人声判断」可能与平台口径存在差异，可在「高级参数」中按听感微调后重新预测。</p>

    ${catInfo}

    <h4>已知限制</h4>
    <ul>
      <li>训练数据仅覆盖 2019–2021 年欧美平台风格歌曲，直接迁移到其他市场、其他年份时结论会打折扣；发行年份晚于 2021 时会落入模型最晚时间段分支，可能偏保守，可在表单中调整发行日期观察敏感性。</li>
      <li>标签按「同曲目保留最高热度快照 + popularity ≥ 60」口径构建，反映观察期峰值而非固定发行窗口表现。</li>
      <li>完整模型高度依赖歌手热度（SHAP 中占比最高）；缺少歌手数据时会退化到中位数填补，请优先参考纯歌曲模型。</li>
      <li>预测仅用于课程研究、创作与营销参考，不构成商业决策依据。</li>
    </ul>`;
}

/* ---------------- 重置 ---------------- */
function resetToUpload() {
  clearInterval(state.loadingTimer);
  if (audioEl) { audioEl.pause(); }
  if (state.objectUrl) {
    URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = null;
  }
  audioEl.removeAttribute('src');
  audioEl.load();
  state.file = null;
  state.analysis = null;
  state.prediction = null;
  state.artist = null;
  state.audioFeatures = {};
  state.waveform = [];
  state.requestSeq += 1;
  setBusy(false);
  showUploadError('');
  $('#dashboard').classList.add('hidden');
  $('#loadingPanel').classList.add('hidden');
  $('#uploadSection').classList.remove('hidden');
  $('#heroArea').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/* ---------------- 事件绑定 ---------------- */
function bindEvents() {
  const dropzone = $('#dropzone');
  const fileInput = $('#fileInput');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    handleFile(file);
  });
  ['dragenter', 'dragover'].forEach((evt) => dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach((evt) => dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropzone.classList.remove('dragging');
  }));
  dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    handleFile(file);
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  $('#playBtn').addEventListener('click', togglePlay);
  $('#waveformCanvas').addEventListener('click', (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    seekByRatio((e.clientX - rect.left) / rect.width);
  });
  $('#btnReset').addEventListener('click', resetToUpload);

  $('#sourceSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-source]');
    if (!btn || state.busy) return;
    const src = btn.dataset.source;
    if (src === state.preferSource) return;
    setSourceUI(src);
    if (src === 'manual') {
      const first = $('#mFollowers');
      if (first) first.focus();
    } else {
      runPredict();
    }
  });

  $('#manualPanel').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runPredict();
  });

  $('#artistResult').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-use-offer]');
    if (!btn || state.busy) return;
    const target = btn.dataset.useOffer; // 'auto' | 'local'
    setSourceUI(target);
    runPredict();
  });

  $('#btnRecalc').addEventListener('click', runPredict);
  ['#inputTitle', '#inputArtist', '#inputCoArtists', '#inputReleaseDate'].forEach((sel) => {
    $(sel).addEventListener('keydown', (e) => { if (e.key === 'Enter') runPredict(); });
  });

  $('#shapTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-tab]');
    if (!btn) return;
    state.activeShap = btn.dataset.tab;
    $$('#shapTabs button').forEach((b) => b.classList.toggle('active', b === btn));
    renderShap();
  });

  $('#slidersGrid').addEventListener('input', (e) => {
    const input = e.target.closest('input[data-slider]');
    if (input) onSliderInput(input);
  });
  $('#btnApplyAdvanced').addEventListener('click', runPredict);
  $('#btnResetAdvanced').addEventListener('click', () => {
    if (!state.analysis) return;
    state.audioFeatures = { ...state.analysis.audio_features };
    renderSliders();
    renderMeters(true);
    renderInfoChips();
    runPredict();
  });

  $('#btnModelInfo').addEventListener('click', openModelModal);
  $('#btnCloseModal').addEventListener('click', closeModelModal);
  $('#modelModal').addEventListener('click', (e) => {
    if (e.target.id === 'modelModal') closeModelModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModelModal();
  });
}

async function loadHealth() {
  try {
    const resp = await fetch('/api/health');
    if (resp.ok) state.health = await resp.json();
  } catch (e) { /* 忽略，模型说明弹窗会使用已有数据 */ }
}

bindEvents();
loadHealth();
