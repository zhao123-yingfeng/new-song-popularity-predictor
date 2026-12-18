/* ============================================================
 * 浏览器端音频分析模块
 * 在浏览器本地完成 mp3/mp4 解码与歌曲特征估算，只把轻量 JSON
 * 特征发送给后端，避免通过公网隧道上传大文件。
 * ============================================================ */
(function (global) {
  'use strict';

  const SR = 22050;
  const N_FFT = 2048;
  const HOP = 512;
  const N_BINS = N_FFT / 2 + 1;
  const MAX_ANALYSIS_SECONDS = 900;
  const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function round(v, d) { const p = Math.pow(10, d); return Math.round(v * p) / p; }
  function percentile(sorted, q) {
    if (!sorted.length) return 0;
    const pos = (sorted.length - 1) * q;
    const base = Math.floor(pos);
    const rest = pos - base;
    if (sorted[base + 1] !== undefined) return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
    return sorted[base];
  }

  /* ---------------- FFT ---------------- */
  const fftCache = (() => {
    const rev = new Uint16Array(N_FFT);
    const bits = Math.log2(N_FFT);
    for (let i = 0; i < N_FFT; i++) {
      let x = i, r = 0;
      for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    const cosT = new Float64Array(N_FFT / 2);
    const sinT = new Float64Array(N_FFT / 2);
    for (let k = 0; k < N_FFT / 2; k++) {
      const a = 2 * Math.PI * k / N_FFT;
      cosT[k] = Math.cos(a);
      sinT[k] = Math.sin(a);
    }
    const win = new Float64Array(N_FFT);
    for (let n = 0; n < N_FFT; n++) {
      win[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N_FFT);
    }
    const freqs = new Float64Array(N_BINS);
    for (let k = 0; k < N_BINS; k++) freqs[k] = k * SR / N_FFT;

    // 与 librosa.filters.chroma 相同的色度滤波器（每列保留 3 个主要音级）
    const A0 = 440.0 / 16.0;
    const frqbins = new Float64Array(N_BINS + 1);
    const raw1 = 12.0 * Math.log2((SR / N_FFT) / A0);
    frqbins[0] = raw1 - 1.5 * 12.0;
    for (let k = 1; k <= N_BINS; k++) frqbins[k] = 12.0 * Math.log2((k * SR / N_FFT) / A0);
    const binwidth = new Float64Array(N_BINS);
    for (let k = 0; k < N_BINS; k++) {
      binwidth[k] = k < N_BINS - 1 ? Math.max(frqbins[k + 1] - frqbins[k], 1.0) : 1.0;
    }
    const chromaPc = new Int8Array(N_BINS * 3).fill(-1);
    const chromaW = new Float32Array(N_BINS * 3);
    for (let k = 0; k < N_BINS; k++) {
      const oldW = new Float64Array(12);
      let normSq = 0;
      for (let i = 0; i < 12; i++) {
        let d = frqbins[k] - i;
        d = ((d + 6 + 120) % 12 + 12) % 12 - 6;
        const w = Math.exp(-0.5 * Math.pow(2 * d / binwidth[k], 2));
        oldW[i] = w;
        normSq += w * w;
      }
      const invNorm = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
      const octW = Math.exp(-0.5 * Math.pow((frqbins[k] / 12.0 - 5.0) / 2.0, 2));
      const finalW = new Float64Array(12);
      for (let p = 0; p < 12; p++) {
        // np.roll(wts, -3, axis=0): new[p] = old[(p+3)%12]
        finalW[p] = oldW[(p + 3) % 12] * invNorm * octW;
      }
      const top = [];
      for (let p = 0; p < 12; p++) top.push([p, finalW[p]]);
      top.sort((a, b) => b[1] - a[1]);
      for (let j = 0; j < 3; j++) {
        chromaPc[k * 3 + j] = top[j][0];
        chromaW[k * 3 + j] = top[j][1];
      }
    }
    return { rev, cosT, sinT, win, freqs, chromaPc, chromaW };
  })();

  function fft(re, im) {
    const { rev, cosT, sinT } = fftCache;
    const n = N_FFT;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const tr = re[i]; re[i] = re[j]; re[j] = tr;
        const ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        let k = 0;
        for (let j = 0; j < half; j++, k += step) {
          const p = i + j;
          const q = p + half;
          const c = cosT[k];
          const s = sinT[k];
          const xr = re[q], xi = im[q];
          const tr = c * xr + s * xi;
          const ti = c * xi - s * xr;
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
      }
    }
  }

  /* ---------------- 特征计算 ---------------- */
  function estimateKeyMode(chromaMean) {
    let mean = 0;
    for (let i = 0; i < 12; i++) mean += chromaMean[i];
    mean /= 12;
    const c = new Float64Array(12);
    let cn = 0;
    for (let i = 0; i < 12; i++) { c[i] = chromaMean[i] - mean; cn += c[i] * c[i]; }
    cn = Math.sqrt(cn) + 1e-9;
    let bestCorr = -2, bestKey = 0, bestMode = 1;
    for (let tonic = 0; tonic < 12; tonic++) {
      for (let mi = 0; mi < 2; mi++) {
        const mode = mi === 0 ? 1 : 0;
        const profile = mode === 1 ? MAJOR_PROFILE : MINOR_PROFILE;
        let pm = 0;
        const p = new Float64Array(12);
        for (let i = 0; i < 12; i++) {
          p[i] = profile[(i - tonic + 12) % 12];
          pm += p[i];
        }
        pm /= 12;
        let pn = 0, dot = 0;
        for (let i = 0; i < 12; i++) {
          p[i] -= pm;
          pn += p[i] * p[i];
          dot += c[i] * p[i];
        }
        pn = Math.sqrt(pn) + 1e-9;
        const corr = dot / (cn * pn);
        if (corr > bestCorr) { bestCorr = corr; bestKey = tonic; bestMode = mode; }
      }
    }
    return { key: bestKey, mode: bestMode, keyCorr: bestCorr };
  }

  function computeFeatures(yIn, sr, durationMin) {
    if (!sr) sr = SR;
    if (!yIn || yIn.length === 0) throw new Error('音频为空，无法分析');
    if (yIn.length < sr * 0.3) throw new Error('音频太短，无法分析（至少需要 0.5 秒）');
    const y = yIn instanceof Float32Array ? yIn : new Float32Array(yIn);
    let peak = 0;
    for (let i = 0; i < y.length; i++) { const a = Math.abs(y[i]); if (a > peak) peak = a; }
    if (peak < 1e-4) throw new Error('音频几乎静音，无法提取特征');

    const { win, freqs, chromaPc, chromaW } = fftCache;
    const frames = 1 + Math.floor(y.length / HOP);
    const re = new Float64Array(N_FFT);
    const im = new Float64Array(N_FFT);
    const mag = new Float32Array(N_BINS);
    const prevLogMag = new Float32Array(N_BINS);
    const pain = new Float64Array(1025);

    const onset = new Float32Array(Math.max(0, frames - 1));
    let rmsAcc = 0, flatAcc = 0, centroidAcc = 0, rolloffAcc = 0;
    const chroma = new Float64Array(12);
    const LOG_SCALE = 10.0;

    for (let t = 0; t < frames; t++) {
      const start = t * HOP - (N_FFT >> 1);
      for (let n = 0; n < N_FFT; n++) {
        const idx = start + n;
        const sample = (idx >= 0 && idx < y.length) ? y[idx] : 0;
        re[n] = sample * win[n];
        im[n] = 0;
      }
      fft(re, im);

      let magSum = 0, powerSum = 0, logPowSum = 0, centNum = 0;
      for (let k = 0; k < N_BINS; k++) {
        const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
        mag[k] = m;
        magSum += m;
        centNum += freqs[k] * m;
        const pw = m * m;
        powerSum += pw;
        logPowSum += Math.log(pw + 1e-10);
        const base = k * 3;
        for (let j = 0; j < 3; j++) {
          const pc = chromaPc[base + j];
          if (pc >= 0) chroma[pc] += m * chromaW[base + j];
        }
      }
      // RMS 与 librosa.feature.rms(S=...) 的功率谱口径保持一致（含常数校准）
      rmsAcc += Math.sqrt(powerSum / N_BINS * 2.0) / (N_FFT * 0.5) * 16.0;
      const flatFrame = Math.exp(logPowSum / N_BINS) / (powerSum / N_BINS + 1e-10);
      flatAcc += flatFrame;
      centroidAcc += magSum > 1e-12 ? centNum / magSum : 0;

      // 85% 频谱滚降
      const target = 0.85 * magSum;
      let cum = 0, rollBin = 0;
      for (let k = 0; k < N_BINS; k++) {
        cum += mag[k];
        if (cum >= target) { rollBin = k; break; }
      }
      rolloffAcc += freqs[rollBin];

      // 对数谱正向通量（近似 onset strength）
      if (t > 0) {
        let flux = 0;
        for (let k = 1; k < N_BINS; k++) {
          const cur = Math.log1p(mag[k] * LOG_SCALE);
          const prev = prevLogMag[k];
          if (cur > prev) flux += cur - prev;
          prevLogMag[k] = cur;
        }
        onset[t - 1] = flux / (N_BINS - 1);
      } else {
        for (let k = 1; k < N_BINS; k++) prevLogMag[k] = Math.log1p(mag[k] * LOG_SCALE);
      }
    }

    const rmsMean = rmsAcc / frames + 1e-9;
    const loudnessDbfs = 20.0 * Math.log10(rmsMean);
    const loudness = clamp(loudnessDbfs + 6.0, -45.0, 0.0);
    const loudNorm = clamp((loudness + 25.0) / 25.0, 0.0, 1.0);

    // 过零率
    let crossings = 0;
    for (let i = 1; i < y.length; i++) {
      if ((y[i - 1] >= 0) !== (y[i] >= 0)) crossings++;
    }
    const zcr = clamp(crossings / Math.max(1, y.length - 1), 0, 1);

    const flatness = flatAcc / frames;
    const centroid = centroidAcc / frames;
    const rolloff = rolloffAcc / frames;

    // 调性与大小调
    let chromaMax = 1e-12;
    for (let i = 0; i < 12; i++) if (chroma[i] > chromaMax) chromaMax = chroma[i];
    const chromaMean = new Float64Array(12);
    for (let i = 0; i < 12; i++) chromaMean[i] = chroma[i] / chromaMax;
    const keyInfo = estimateKeyMode(chromaMean);

    // 打击/谐波比例启发式估计（与平台口径的近似）
    const percRatio = clamp(0.045 + 4.2 * flatness + 0.15 * Math.max(0, zcr - 0.06), 0.02, 0.85);

    // onset 统计与速度估计
    let fluxNorm = 0.35, fluxCv = 0.2;
    let tempo = 110.0, beatStrength = 0.75, rhythmRegularity = 0.7;
    if (onset.length >= 8) {
      const onSorted = Array.from(onset).sort((a, b) => a - b);
      let sum = 0, sq = 0;
      for (let i = 0; i < onset.length; i++) { sum += onset[i]; sq += onset[i] * onset[i]; }
      const mean = sum / onset.length;
      const std = Math.sqrt(Math.max(0, sq / onset.length - mean * mean));
      const p95 = percentile(onSorted, 0.95) + 1e-9;
      fluxNorm = clamp(mean / p95, 0, 1);
      fluxCv = clamp(std / (mean + 1e-9), 0, 3) / 3;

      // 去均值自相关，附 120 BPM 附近先验
      const d = new Float32Array(onset.length);
      for (let i = 0; i < onset.length; i++) d[i] = onset[i] - mean;
      let energy = 0;
      for (let i = 0; i < d.length; i++) energy += d[i] * d[i];
      let bestScore = -1, bestLag = 0, bestCorr = 0;
      const lagMin = 12, lagMax = 52;
      for (let lag = lagMin; lag <= lagMax && lag < d.length; lag++) {
        let s = 0;
        const cnt = d.length - lag;
        for (let i = 0; i < cnt; i++) s += d[i] * d[i + lag];
        const corr = s / (energy * (cnt / d.length) + 1e-9);
        if (corr <= 0) continue;
        const bpm = 60.0 * SR / (HOP * lag);
        const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120.0) / 0.95, 2));
        const score = corr * prior;
        if (score > bestScore) { bestScore = score; bestLag = lag; bestCorr = corr; }
      }
      if (bestLag > 0) {
        tempo = 60.0 * SR / (HOP * bestLag);
        while (tempo < 60) tempo *= 2;
        while (tempo > 190) tempo /= 2;
        tempo = clamp(tempo, 40, 220);
        const c = clamp(bestCorr, 0, 1);
        beatStrength = clamp(0.78 + 0.35 * c, 0.25, 1.0);
        rhythmRegularity = clamp(0.78 + 0.35 * c, 0.3, 0.95);
      }
    }

    // 能量、可舞性等指标（与 Python 版启发式公式一致）
    const energy = clamp(0.68 * loudNorm + 0.32 * fluxNorm, 0, 1);
    const tempoSweet = Math.exp(-Math.pow((tempo - 115.0) / 55.0, 2));
    const percGate = clamp(percRatio * 3.0, 0.1, 1.0);
    const danceability = clamp(
      0.06
      + 0.35 * beatStrength * percGate
      + 0.22 * tempoSweet
      + 0.13 * rhythmRegularity
      + 0.12 * loudNorm
      + 0.18 * clamp(percRatio * 2.5, 0, 1)
      - 0.10 * flatness,
      0.03, 0.98
    );
    const midBandRatio = clamp((centroid - 700.0) / 2600.0, 0, 1);
    const speechiness = clamp(0.035 + 1.15 * flatness + 0.45 * Math.max(0, zcr - 0.06) + 0.30 * midBandRatio, 0.01, 0.95);
    const acousticness = clamp(0.90 - 0.75 * energy - 0.85 * percRatio + 0.20 * (1 - loudNorm) - 0.15 * fluxNorm, 0.02, 0.98);
    const vocalLikelihood = clamp(0.42 + 2.4 * speechiness + 1.3 * percRatio + 0.5 * fluxNorm - 0.45 * (1 - loudNorm), 0, 1);
    const instrumentalness = clamp(1.05 - 1.25 * vocalLikelihood, 0, 0.90);
    const liveness = clamp(0.07 + 0.55 * flatness + 0.25 * fluxCv + 0.10 * (1 - loudNorm), 0.03, 0.9);
    const modeScore = keyInfo.mode === 1 ? 0.64 : 0.36;
    const tempoNorm = clamp((tempo - 70.0) / 100.0, 0, 1);
    const brightness = clamp((centroid - 900.0) / 3200.0, 0, 1);
    const valence = clamp(0.48 * modeScore + 0.20 * tempoNorm + 0.14 * brightness + 0.18 * energy, 0.02, 0.98);

    const features = {
      danceability: round(danceability, 3),
      energy: round(energy, 3),
      key: keyInfo.key,
      loudness: round(loudness, 2),
      mode: keyInfo.mode,
      speechiness: round(speechiness, 3),
      acousticness: round(acousticness, 3),
      instrumentalness: round(instrumentalness, 3),
      liveness: round(liveness, 3),
      valence: round(valence, 3),
      tempo: round(tempo, 1),
      time_signature: 4,
      duration_min: round(Math.max(0.01, durationMin), 3),
    };
    const debug = {
      rms_dbfs: round(loudnessDbfs, 2),
      beat_strength: round(beatStrength, 3),
      rhythm_regularity: round(rhythmRegularity, 3),
      spectral_flatness: round(flatness, 4),
      zcr: round(zcr, 4),
      centroid_hz: round(centroid, 1),
      rolloff_hz: round(rolloff, 1),
      percussive_ratio: round(percRatio, 3),
      key_corr: round(keyInfo.keyCorr, 3),
      mid_band_ratio: round(midBandRatio, 3),
    };
    return { features, debug };
  }

  /* ---------------- 标签 / 仪表 / 波形 ---------------- */
  function buildTags(f) {
    const tags = [];
    const d = f.danceability, e = f.energy, ac = f.acousticness, ins = f.instrumentalness;
    const sp = f.speechiness, lv = f.liveness, va = f.valence;
    const tempo = f.tempo, loud = f.loudness, dur = f.duration_min;
    const keyName = KEY_NAMES[((f.key % 12) + 12) % 12];
    const modeName = f.mode === 1 ? '大调' : '小调';
    if (d >= 0.72) tags.push({ label: '高可舞性', group: '节奏', tone: 'good' });
    else if (d <= 0.44) tags.push({ label: '节奏沉稳', group: '节奏', tone: 'neutral' });
    if (e >= 0.75) tags.push({ label: '高能量', group: '能量', tone: 'hot' });
    else if (e <= 0.35) tags.push({ label: '柔和安静', group: '能量', tone: 'cool' });
    if (ac >= 0.55) tags.push({ label: '原声倾向', group: '音色', tone: 'warm' });
    else if (ac <= 0.08) tags.push({ label: '电子制作感', group: '音色', tone: 'cool' });
    if (ins >= 0.5) tags.push({ label: '器乐/纯音乐倾向', group: '音色', tone: 'warm' });
    if (sp >= 0.33) tags.push({ label: '说唱/语音感强', group: '人声', tone: 'hot' });
    else if (sp >= 0.16) tags.push({ label: '半说唱/念白感', group: '人声', tone: 'neutral' });
    if (lv >= 0.5) tags.push({ label: '现场感强', group: '场景', tone: 'warm' });
    if (va >= 0.66) tags.push({ label: '情绪明快', group: '情绪', tone: 'good' });
    else if (va <= 0.33) tags.push({ label: '情绪忧郁/内省', group: '情绪', tone: 'cool' });
    if (tempo >= 140) tags.push({ label: '快节奏', group: '节奏', tone: 'hot' });
    else if (tempo >= 95) tags.push({ label: '中速律动', group: '节奏', tone: 'neutral' });
    else tags.push({ label: '慢速抒情', group: '节奏', tone: 'cool' });
    tags.push({ label: `${keyName} ${modeName}`, group: '调性', tone: 'neutral' });
    if (loud >= -5.0) tags.push({ label: '响度饱满', group: '制作', tone: 'hot' });
    else if (loud <= -13.0) tags.push({ label: '响度偏轻', group: '制作', tone: 'cool' });
    if (dur >= 5.0) tags.push({ label: '长时长作品', group: '时长', tone: 'neutral' });
    else if (dur <= 2.3) tags.push({ label: '短平快时长', group: '时长', tone: 'neutral' });
    return tags;
  }

  function buildMeters(f) {
    const specs = [
      ['danceability', '可舞性', '节奏与律动适合跟着摇摆的程度'],
      ['energy', '能量感', '响度、节奏密度与整体强度'],
      ['valence', '情绪正向度', '明快积极 vs 忧郁内省'],
      ['acousticness', '原声度', '原声乐器比例，越低越偏电子制作'],
      ['instrumentalness', '器乐度', '不含人声、偏纯器乐的程度'],
      ['speechiness', '语音/说唱感', '说唱、念白或口语化程度'],
      ['liveness', '现场感', '现场录音、观众氛围的倾向'],
    ];
    return specs.map(([key, label, desc]) => {
      const v = Number(f[key]) || 0;
      return { key, label, value: round(v, 3), percent: round(clamp(v, 0, 1) * 100, 1), desc };
    });
  }

  function buildWaveform(y, bars = 88) {
    if (!y || !y.length) return [];
    const chunk = Math.max(1, Math.floor(y.length / bars));
    const n = Math.floor(y.length / chunk);
    const peaks = new Array(n);
    let maxPeak = 0;
    for (let i = 0; i < n; i++) {
      let pk = 0;
      const start = i * chunk;
      for (let j = 0; j < chunk; j++) {
        const a = Math.abs(y[start + j]);
        if (a > pk) pk = a;
      }
      peaks[i] = pk;
      if (pk > maxPeak) maxPeak = pk;
    }
    const m = maxPeak || 1.0;
    return peaks.map((p) => round(p / m, 3));
  }

  /* ---------------- 元数据解析 ---------------- */
  function readSynchsafe(bytes, off) {
    return ((bytes[off] & 0x7f) << 21) | ((bytes[off + 1] & 0x7f) << 14) | ((bytes[off + 2] & 0x7f) << 7) | (bytes[off + 3] & 0x7f);
  }
  function decodeTextPayload(bytes, start, end) {
    if (start >= end) return '';
    const enc = bytes[start];
    let s = start + 1;
    const data = bytes.subarray(s, end);
    let text = '';
    try {
      if (enc === 0) {
        text = new TextDecoder('latin1').decode(data);
      } else if (enc === 1) {
        text = new TextDecoder('utf-16').decode(data);
      } else if (enc === 2) {
        text = new TextDecoder('utf-16be').decode(data);
      } else {
        text = new TextDecoder('utf-8').decode(data);
      }
    } catch (e) {
      text = '';
    }
    return text.replace(/\u0000+$/g, '').replace(/\u0000/g, ' / ').trim();
  }
  function parseId3(bytes) {
    const out = {};
    if (bytes.length < 10) return out;
    if (String.fromCharCode(bytes[0], bytes[1], bytes[2]) !== 'ID3') return out;
    const ver = bytes[3];
    const flags = bytes[5];
    let size = readSynchsafe(bytes, 6);
    let pos = 10;
    const end = Math.min(bytes.length, 10 + size);
    if (flags & 0x40) {
      if (ver === 4) {
        const extSize = readSynchsafe(bytes, pos);
        pos += extSize;
      } else {
        const extSize = (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
        pos += 4 + extSize;
      }
    }
    while (pos < end) {
      let id, frameSize, headerLen;
      if (ver === 2) {
        if (pos + 6 > end) break;
        id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2]);
        if (!/^[A-Z0-9]{3}$/.test(id)) break;
        frameSize = (bytes[pos + 3] << 16) | (bytes[pos + 4] << 8) | bytes[pos + 5];
        headerLen = 6;
      } else {
        if (pos + 10 > end) break;
        id = String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        frameSize = ver === 4 ? readSynchsafe(bytes, pos + 4) : ((bytes[pos + 4] << 24) | (bytes[pos + 5] << 16) | (bytes[pos + 6] << 8) | bytes[pos + 7]);
        headerLen = 10;
      }
      const dataStart = pos + headerLen;
      const dataEnd = Math.min(end, dataStart + frameSize);
      if (frameSize <= 0 || dataStart >= end) break;
      if (id === 'TIT2' || id === 'TT2') out.title = decodeTextPayload(bytes, dataStart, dataEnd);
      else if (id === 'TPE1' || id === 'TP1') out.artist = decodeTextPayload(bytes, dataStart, dataEnd);
      else if (id === 'TALB' || id === 'TAL') out.album = decodeTextPayload(bytes, dataStart, dataEnd);
      else if (id === 'TCON' || id === 'TCO') out.genre = decodeTextPayload(bytes, dataStart, dataEnd);
      else if (id === 'TDRC' || id === 'TYER' || id === 'TYE') out.date_raw = decodeTextPayload(bytes, dataStart, dataEnd);
      else if (id === 'TXXX' || id === 'TXX') {
        const txt = decodeTextPayload(bytes, dataStart, dataEnd);
        if (/explicit|itunesadvisory/i.test(txt)) out.explicit_raw = txt;
      }
      pos = dataEnd;
    }
    return out;
  }
  function parseMp4Tags(bytes) {
    const out = {};
    const txt = new TextDecoder('utf-8');
    const patterns = [
      ['©nam', 'title'],
      ['©ART', 'artist'],
      ['©alb', 'album'],
      ['©day', 'date_raw'],
      ['©gen', 'genre'],
    ];
    for (const [tag, key] of patterns) {
      const needle = [];
      for (let i = 0; i < tag.length; i++) needle.push(tag.charCodeAt(i));
      for (let i = 0; i < bytes.length - 16; i++) {
        let ok = true;
        for (let j = 0; j < needle.length; j++) {
          if (bytes[i + j] !== needle[j]) { ok = false; break; }
        }
        if (!ok) continue;
        // 在附近查找 data atom
        for (let k = i + 4; k < Math.min(bytes.length - 12, i + 400); k++) {
          if (bytes[k] === 0x64 && bytes[k + 1] === 0x61 && bytes[k + 2] === 0x74 && bytes[k + 3] === 0x61) {
            const dsize = (bytes[k - 4] << 24) | (bytes[k - 3] << 16) | (bytes[k - 2] << 8) | bytes[k - 1];
            if (dsize > 16 && dsize < 4000 && k + dsize <= bytes.length + 24) {
              const valStart = k + 12;
              const valEnd = Math.min(bytes.length, k - 4 + dsize);
              const s = txt.decode(bytes.subarray(valStart, valEnd)).replace(/\u0000+$/g, '').trim();
              if (s) { out[key] = s; break; }
            }
          }
        }
        if (out[key]) break;
      }
    }
    return out;
  }
  function parseFilename(filename) {
    let base = (filename || '').replace(/\.[^.]+$/, '');
    base = base.replace(/^\s*\d{1,3}[\s._-]+/, '').trim();
    const parts = base.split(/\s+-\s+/);
    if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() };
    return { title: base.trim(), artist: '' };
  }

  async function extractMetadata(file) {
    const ext = (file.name.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    const format = ext ? ext.slice(1).toUpperCase() : 'AUDIO';
    const readLen = Math.min(file.size, 8 * 1024 * 1024);
    const buf = await file.slice(0, readLen).arrayBuffer();
    const bytes = new Uint8Array(buf);
    let tags = {};
    if (format === 'MP3') tags = parseId3(bytes);
    else if (['MP4', 'M4A', 'MOV'].includes(format)) tags = parseMp4Tags(bytes);
    const fb = parseFilename(file.name);
    const title = (tags.title || fb.title || '').trim();
    const artist = (tags.artist || fb.artist || '').trim();
    return {
      title,
      artist,
      album: tags.album || '',
      date_raw: tags.date_raw || '',
      genre: tags.genre || '',
      format,
      duration_sec: null,
      release_year: null,
      release_month: null,
      release_date: '',
    };
  }

  /* ---------------- 浏览器文件解码与完整分析 ---------------- */
  async function decodeAudioToMono22050(file) {
    const AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) throw new Error('当前浏览器不支持 Web Audio，请使用 Chrome 或 Edge');
    const buf = await file.arrayBuffer();
    const ctx = new AC();
    let decoded;
    try {
      decoded = await new Promise((resolve, reject) => {
        let settled = false;
        const done = (b) => { if (!settled) { settled = true; resolve(b); } };
        const fail = (e) => { if (!settled) { settled = true; reject(e || new Error('无法解码')); } };
        try {
          const p = ctx.decodeAudioData(buf, done, fail);
          if (p && typeof p.then === 'function') p.then(done).catch(fail);
        } catch (e) { fail(e); }
      });
    } catch (e) {
      throw new Error('浏览器无法解码该音频文件。请确认文件为有效的 MP3 / MP4 音频；MP4 视频若无法解码，可先转换为 MP3 后上传');
    } finally {
      try { if (ctx.close) await ctx.close(); } catch (e) { /* ignore */ }
    }
    const totalDur = decoded.duration;
    const usedDur = Math.min(totalDur, MAX_ANALYSIS_SECONDS);
    const OAC = global.OfflineAudioContext || global.webkitOfflineAudioContext;
    const targetLen = Math.max(1, Math.ceil(usedDur * SR));
    const off = new OAC(1, targetLen, SR);
    const src = off.createBufferSource();
    src.buffer = decoded;
    src.connect(off.destination);
    src.start(0, 0, usedDur);
    const rendered = await off.startRendering();
    return { y: rendered.getChannelData(0), durationSec: totalDur, analyzedSec: Math.min(usedDur, rendered.length / SR) };
  }

  async function analyzeFile(file) {
    const metadata = await extractMetadata(file);
    const { y, durationSec, analyzedSec } = await decodeAudioToMono22050(file);
    metadata.duration_sec = round(durationSec, 2);
    metadata.format = (file.name.match(/\.[^.]+$/) || ['.audio'])[0].slice(1).toUpperCase() || 'AUDIO';
    const out = computeFeatures(y, SR, durationSec / 60.0);
    return {
      metadata,
      audio_features: out.features,
      debug_features: out.debug,
      tags: buildTags(out.features),
      meters: buildMeters(out.features),
      waveform: buildWaveform(y),
      duration_sec: round(durationSec, 2),
      analyzed_seconds: round(analyzedSec, 2),
    };
  }

  const api = {
    SR, N_FFT, HOP,
    computeFeatures, buildTags, buildMeters, buildWaveform,
    extractMetadata, decodeAudioToMono22050, analyzeFile,
    parseId3, parseMp4Tags, parseFilename,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SongAnalyzer = api;
})(typeof window !== 'undefined' ? window : globalThis);
