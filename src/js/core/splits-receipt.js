// Pure client-side orienteering split-receipt parser, GPS/official-tracker clock-offset
// synchronizer, and split-locked QuickRoute anchor builder (zero DOM, Node-testable).

import { applyGpxAlignment } from './align.js';

export function formatSecSmart(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function formatClockHms(ms) {
  if (!Number.isFinite(ms)) return '--:--:--';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

/**
 * Normalize common OCR artifacts inside time tokens and parse H:MM:SS or MM:SS into seconds.
 */
export function parseClockTimeSec(str) {
  if (str === null || str === undefined) return null;
  let s = String(str).trim();
  if (!s) return null;
  s = s
    .replace(/[Oo]/g, '0')
    .replace(/[lI|]/g, '1')
    .replace(/[：；'′’"`]/g, ':')
    .replace(/(\d)\.(\d{2})(?!\d)/g, '$1:$2')
    .replace(/(\d)\.(\d{2}):/g, '$1:$2:')
    .replace(/\s*:\s*/g, ':');
  const m = /^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  if (m[3] !== undefined) {
    const h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    const sec = parseInt(m[3], 10);
    if (h > 23 || min >= 60 || sec >= 60) return null;
    return h * 3600 + min * 60 + sec;
  }
  const min = parseInt(m[1], 10);
  const sec = parseInt(m[2], 10);
  if (sec >= 60 || min > 99) return null;
  return min * 60 + sec;
}

function extractTimeTokens(line) {
  const norm = line
    .replace(/[：；'′’"]/g, ':')
    .replace(/\b(\d{1,2})\.(\d{2})\.(\d{2})\b/g, '$1:$2:$3')
    .replace(/\b(\d{1,2})\.(\d{2})\b/g, '$1:$2');
  const tokens = [];
  const re = /(?<![\d:])([0-9OoIl|]{1,2}:[0-9OoIl|]{2}(?::[0-9OoIl|]{2})?)(?![\d:])/g;
  let m;
  while ((m = re.exec(norm)) !== null) {
    const raw = m[1];
    const sec = parseClockTimeSec(raw);
    if (sec !== null) {
      const hasHours = raw.split(':').length === 3;
      tokens.push({ raw, sec, hasHours, index: m.index });
    }
  }
  return tokens;
}

function isMonotonicRatio(arr) {
  if (arr.length < 2) return 1;
  let ok = 0;
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] > arr[i - 1]) ok++;
  }
  return ok / (arr.length - 1);
}

function diffMatchScore(cum, leg) {
  if (cum.length < 2) return 0;
  let match = 0;
  for (let i = 1; i < cum.length; i++) {
    const d = cum[i] - cum[i - 1];
    if (d > 0 && Math.abs(d - leg[i]) <= 2) match++;
  }
  return match;
}

function normalizeStartClock(sec) {
  const s = ((Math.round(sec) % 86400) + 86400) % 86400;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

/**
 * Parse orienteering thermal split receipts (SI, 华瑞, 乐嘉, 东方道尔, EMIT) or pasted text.
 * mode: 'auto' | 'cumulative' | 'leg'
 */
export function parseReceiptText(rawText, mode = 'auto') {
  const warnings = [];
  if (!rawText || !String(rawText).trim()) {
    return { startClockStr: '', finishClockStr: '', detectedMode: mode, rows: [], warnings: ['empty'] };
  }
  const lines = String(rawText).replace(/\r\n?/g, '\n').split('\n');
  let startClockStr = '';
  let finishClockStr = '';
  let startClockSec = null;

  const parsedLines = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const tokens = extractTimeTokens(line);
    if (!tokens.length) continue;

    const isStartLine = /(^|\s)(start|st|s|起点|出发|开始)\b/i.test(line) || /^(起点|出发|开始|start)/i.test(line);
    const isFinishLine = /(^|\s)(finish|fin|f|终点|完赛|总计|成绩)\b/i.test(line) || /^(终点|完赛|finish|fin)/i.test(line);
    const isHeaderStart = /(起跑|出发|开始|start)\s*(时间|时刻|time)?\s*[:：]?\s*/i.test(line) && tokens[0].hasHours;
    const isHeaderFinish = /(终点|完赛|finish)\s*(时间|时刻|time)?\s*[:：]?\s*/i.test(line) && tokens[0].hasHours;

    if (isHeaderStart && !startClockStr && (tokens.length === 1) && !/^\d+\s+/.test(line)) {
      startClockStr = normalizeStartClock(tokens[0].sec);
      startClockSec = tokens[0].sec;
      continue;
    }
    if (isHeaderFinish && !finishClockStr && (tokens.length === 1) && !/^\d+\s+/.test(line) && !isFinishLine) {
      finishClockStr = normalizeStartClock(tokens[0].sec);
      continue;
    }

    // Extract optional order label & control code from text before the first time token
    const prefix = line.slice(0, tokens[0].index).trim();
    let code = '';
    const parenCode = /\((\d{2,3})\)/.exec(prefix);
    if (parenCode) {
      code = parenCode[1];
    } else {
      const nums = prefix.match(/\b\d{1,3}\b/g);
      if (nums && nums.length >= 2) code = nums[1];
      else if (nums && nums.length === 1 && parseInt(nums[0], 10) >= 31 && !isFinishLine && !isStartLine) code = nums[0];
    }

    parsedLines.push({ line, prefix, code, isStartLine, isFinishLine, tokens });
  }

  if (!parsedLines.length) {
    return { startClockStr, finishClockStr, detectedMode: 'empty', rows: [], warnings: ['no_times_found'] };
  }

  // Decide format across candidate rows
  const twoColRows = parsedLines.filter(p => p.tokens.length >= 2);
  let detectedMode = mode;
  const rawEntries = []; // { code, isStart, isFinish, cumSec, legSec }

  const hasWallClockCol =
    mode === 'auto' &&
    parsedLines.length >= 2 &&
    parsedLines.filter(p => p.tokens[0].hasHours && p.tokens[0].sec >= 4 * 3600).length >= parsedLines.length * 0.8 &&
    twoColRows.length < parsedLines.length * 0.5 &&
    (parsedLines[0].isStartLine || startClockSec !== null);

  if (hasWallClockCol) {
    detectedMode = 'clock';
    const baseClock = startClockSec !== null ? startClockSec : parsedLines[0].tokens[0].sec;
    if (!startClockStr) startClockStr = normalizeStartClock(baseClock);
    for (const p of parsedLines) {
      let dt = p.tokens[0].sec - baseClock;
      if (dt < -43200) dt += 86400; // midnight rollover
      rawEntries.push({
        code: p.code,
        isStart: p.isStartLine,
        isFinish: p.isFinishLine,
        cumSec: Math.max(0, dt),
        legSec: null,
      });
    }
    const lastP = parsedLines[parsedLines.length - 1];
    if (lastP.isFinishLine && !finishClockStr) finishClockStr = normalizeStartClock(lastP.tokens[0].sec);
  } else if (twoColRows.length >= parsedLines.length * 0.6 && mode === 'auto') {
    const colA = twoColRows.map(p => p.tokens[0].sec);
    const colB = twoColRows.map(p => p.tokens[1].sec);
    const diffAB = diffMatchScore(colA, colB);
    const diffBA = diffMatchScore(colB, colA);
    const monoA = isMonotonicRatio(colA);
    const monoB = isMonotonicRatio(colB);

    const aIsCum = (diffAB > diffBA) || (diffAB === diffBA && monoA >= monoB);
    detectedMode = aIsCum ? 'two_col_cum_leg' : 'two_col_leg_cum';
    for (const p of parsedLines) {
      if (p.tokens.length >= 2) {
        const cum = aIsCum ? p.tokens[0].sec : p.tokens[1].sec;
        const leg = aIsCum ? p.tokens[1].sec : p.tokens[0].sec;
        rawEntries.push({ code: p.code, isStart: p.isStartLine, isFinish: p.isFinishLine, cumSec: cum, legSec: leg });
      } else {
        rawEntries.push({ code: p.code, isStart: p.isStartLine, isFinish: p.isFinishLine, cumSec: p.tokens[0].sec, legSec: null });
      }
    }
  } else {
    // Single-column times
    const vals = parsedLines.map(p => p.tokens[0].sec);
    let useCum = mode === 'cumulative';
    if (mode === 'auto') {
      const mono = isMonotonicRatio(vals);
      const sumAll = vals.reduce((s, v) => s + v, 0);
      const lastV = vals[vals.length - 1];
      // Strictly non-decreasing >=80% AND last value is large relative to average -> cumulative
      useCum = mono >= 0.8 && vals.length >= 2 && lastV >= sumAll / vals.length * 1.45;
      if (mono >= 0.99 && vals.length >= 2 && vals[0] === 0) useCum = true;
    }
    detectedMode = useCum ? 'cumulative' : 'leg';
    let acc = 0;
    for (const p of parsedLines) {
      const v = p.tokens[0].sec;
      if (useCum) {
        rawEntries.push({ code: p.code, isStart: p.isStartLine, isFinish: p.isFinishLine, cumSec: v, legSec: null });
      } else {
        acc += v;
        rawEntries.push({ code: p.code, isStart: p.isStartLine, isFinish: p.isFinishLine, cumSec: acc, legSec: v });
      }
    }
  }

  // Ensure row 0 is Start (cumSec = 0)
  const rows = [];
  if (rawEntries.length > 0 && !(rawEntries[0].isStart || rawEntries[0].cumSec === 0)) {
    rows.push({ id: 'S', code: 'S', kind: 'start', cumSec: 0, legSec: 0, anomaly: false });
  }
  for (let i = 0; i < rawEntries.length; i++) {
    const e = rawEntries[i];
    if (i === 0 && rows.length === 0 && (e.isStart || e.cumSec === 0)) {
      rows.push({ id: 'S', code: 'S', kind: 'start', cumSec: 0, legSec: 0, anomaly: false });
      continue;
    }
    rows.push({
      id: '',
      code: e.code || '',
      kind: e.isFinish ? 'finish' : 'control',
      cumSec: Math.round(e.cumSec),
      legSec: e.legSec !== null ? Math.round(e.legSec) : 0,
      anomaly: false,
    });
  }

  // Re-label ids and compute legSec + anomaly flags
  for (let k = 0; k < rows.length; k++) {
    if (k === 0) {
      rows[k].id = 'S';
      rows[k].code = rows[k].code || 'S';
      rows[k].kind = 'start';
      rows[k].cumSec = 0;
      rows[k].legSec = 0;
      rows[k].anomaly = false;
    } else if (k === rows.length - 1) {
      rows[k].id = 'F';
      rows[k].code = rows[k].code || 'F';
      rows[k].kind = 'finish';
    } else {
      rows[k].id = String(k);
      rows[k].code = rows[k].code || String(k);
      rows[k].kind = 'control';
    }
    if (k > 0) {
      rows[k].legSec = rows[k].cumSec - rows[k - 1].cumSec;
      rows[k].anomaly = rows[k].cumSec <= rows[k - 1].cumSec || rows[k].legSec <= 0 || rows[k].legSec > 7200;
      if (rows[k].anomaly) warnings.push(`row_${rows[k].id}_non_monotonic`);
    }
  }

  return { startClockStr, finishClockStr, detectedMode, rows, warnings };
}

/**
 * Compute offsetSec such that t_GPX = t_receipt + offsetSec.
 */
export function computeClockOffsetSec(gpxStartTimeMs, startClockStr) {
  if (!Number.isFinite(gpxStartTimeMs)) {
    return { ok: false, offsetSec: 0, gpxStartClockStr: '--', reason: 'missing_gpx_time' };
  }
  const clockSec = parseClockTimeSec(startClockStr);
  if (clockSec === null) {
    return { ok: false, offsetSec: 0, gpxStartClockStr: formatClockHms(gpxStartTimeMs), reason: 'invalid_clock' };
  }
  const d0 = new Date(gpxStartTimeMs);
  const hh = Math.floor(clockSec / 3600);
  const mm = Math.floor((clockSec % 3600) / 60);
  const ss = clockSec % 60;

  let bestDiff = Infinity;
  for (const dayDelta of [-1, 0, 1]) {
    const cand = new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + dayDelta, hh, mm, ss, 0).getTime();
    const diff = cand - gpxStartTimeMs;
    if (Math.abs(diff) < Math.abs(bestDiff)) bestDiff = diff;
  }
  return {
    ok: true,
    offsetSec: Math.round(bestDiff / 1000),
    gpxStartClockStr: formatClockHms(gpxStartTimeMs),
  };
}

function findTrackPointAtTime(track, targetT) {
  const n = track.length;
  if (targetT <= track[0][2]) return track[0];
  if (targetT >= track[n - 1][2]) return track[n - 1];
  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid][2] <= targetT) lo = mid; else hi = mid;
  }
  return Math.abs(track[lo][2] - targetT) <= Math.abs(track[hi][2] - targetT) ? track[lo] : track[hi];
}

/**
 * Coarse-to-fine search for Δt (offsetSec) minimizing mean control-to-track distance
 * when a receipt has only relative split times (no start wall clock).
 */
export function estimateOffsetFromCourse(gpx, anchors, controls, receiptRows, imgW, imgH) {
  if (!gpx?.enu?.length || !controls || controls.length < 2 || controls.length !== receiptRows.length) {
    throw new Error('Controls count must match receipt rows (>=2)');
  }
  const rough = applyGpxAlignment(gpx, anchors || [], imgW || 2048, imgH || 2048, false);
  const track = rough.track;
  const gpxMaxT = track[track.length - 1][2];
  const recMaxT = receiptRows[receiptRows.length - 1].cumSec;
  const approxDiff = Math.max(0, gpxMaxT - recMaxT);

  const lo = Math.min(-180, Math.floor(approxDiff - 300));
  const hi = Math.max(600, Math.ceil(approxDiff + 300));

  const evalOffset = dt => {
    let sum = 0;
    for (let k = 0; k < controls.length; k++) {
      const targetT = receiptRows[k].cumSec + dt;
      const pt = findTrackPointAtTime(track, targetT);
      let d = Math.hypot(pt[0] - controls[k].x, pt[1] - controls[k].y);
      if (targetT < 0) d += (-targetT) * 2;
      else if (targetT > gpxMaxT) d += (targetT - gpxMaxT) * 2;
      sum += d;
    }
    return sum / controls.length;
  };

  let bestDt = 0;
  let bestErr = Infinity;
  for (let dt = lo; dt <= hi; dt += 5) {
    const err = evalOffset(dt);
    if (err < bestErr) { bestErr = err; bestDt = dt; }
  }
  for (let dt = bestDt - 10; dt <= bestDt + 10; dt += 1) {
    const err = evalOffset(dt);
    if (err < bestErr) { bestErr = err; bestDt = dt; }
  }
  return { offsetSec: bestDt, meanErrPx: Math.round(bestErr * 10) / 10 };
}

/**
 * Convert receipt split times + clock offset into strictly monotonic GPX anchors
 * that lock every single control onto the map at 0.0 px error.
 */
export function buildSplitLockedAnchors(gpx, controls, receiptRows, offsetSec = 0) {
  if (!gpx?.enu?.length || gpx.enu.length < 2) throw new Error('GPX track is empty');
  const K = controls?.length || 0;
  if (K < 2 || K !== (receiptRows?.length || 0)) {
    throw new Error(`Control count (${K}) must match receipt row count (${receiptRows?.length || 0})`);
  }
  const N = gpx.ts.length;
  const gpxMaxT = gpx.ts[N - 1];
  const off = Number(offsetSec) || 0;

  let outOfRangeCount = 0;
  const indices = new Array(K);
  for (let k = 0; k < K; k++) {
    const targetT = receiptRows[k].cumSec + off;
    if (targetT < -10 || targetT > gpxMaxT + 10) outOfRangeCount++;
    const minIdx = k === 0 ? 0 : indices[k - 1] + 1;
    const maxIdx = Math.max(minIdx, N - (K - k));
    let bestI = minIdx;
    let bestD = Infinity;
    for (let i = minIdx; i <= maxIdx; i++) {
      const d = Math.abs(gpx.ts[i] - targetT);
      if (d < bestD) { bestD = d; bestI = i; }
      else if (gpx.ts[i] > targetT && d > bestD) break;
    }
    indices[k] = Math.min(N - 1, bestI);
  }

  const anchors = [];
  const matchedControls = [];
  for (let k = 0; k < K; k++) {
    const c = controls[k];
    const r = receiptRows[k];
    const idx = indices[k];
    const id = k === 0 ? 'S' : (k === K - 1 ? 'F' : String(k));
    const kind = k === 0 ? 'start' : (k === K - 1 ? 'finish' : 'control');
    const code = r.code || c.code || id;
    anchors.push({
      map: 'A',
      id,
      x: c.x,
      y: c.y,
      e: gpx.enu[idx][0],
      n: gpx.enu[idx][1],
      idx,
      t: gpx.ts[idx],
    });
    matchedControls.push({
      ...c,
      id,
      code,
      kind,
      map: 'A',
      idx,
      t: Math.round(gpx.ts[idx] * 10) / 10,
      receiptCumSec: r.cumSec,
      snapErrPx: 0,
    });
  }
  return {
    anchors,
    matchedControls,
    startIdx: indices[0],
    endIdx: indices[K - 1],
    outOfRangeCount,
  };
}
