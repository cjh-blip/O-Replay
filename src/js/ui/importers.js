// Bundle/demo loading, map/track/course importing, multi-GPX alignment & DP snapping.

import { t } from './i18n.js';
import { setStatus, showToast, isSafeImageSrc } from './dom-utils.js';
import { MAX_RUNNERS, getRunnerColor, state, getPrimaryRunner } from '../core/state.js';
import {
  parseGpxXml, parsePpenOrIofXml, detectAndParseJson, parseOsimCourseJson,
} from '../core/parsers.js';
import { applyGpxAlignment, snapControlsToTrackDP, createDefaultAlignPins, transformAnchors } from '../core/align.js';
import {
  parseReceiptText, computeClockOffsetSec, estimateOffsetFromCourse,
  buildSplitLockedAnchors, formatClockHms, formatSecSmart, parseClockTimeSec,
} from '../core/splits-receipt.js';
import { computeTrackStats, buildRunnerLegs, detectSlowZones } from '../core/metrics.js';
import { escapeHtml } from './dom-utils.js';
import { refreshAllViews, switchTab } from './panels.js';
import { applyViewPreset, setPickMode } from './viewport.js';

let _gpxSeq = 0;

function isCrossOriginHttp(url) {
  if (!/^https?:\/\//i.test(url)) return false;
  try { return new URL(url).origin !== window.location.origin; } catch (_) { return false; }
}

function setOverprintVisible(flag) {
  state.showOverprint = !!flag;
  const chk = document.getElementById('chkOverprint');
  if (chk) chk.checked = !!flag;
}

function setLayerCheck(id, stateKey, flag) {
  state[stateKey] = !!flag;
  const chk = document.getElementById(id);
  if (chk) chk.checked = !!flag;
}

function setTagModeUi(mode) {
  const m = ['smart', 'focus', 'all', 'off'].includes(mode) ? mode : 'smart';
  state.tagMode = m;
  state.showRunnerTag = m !== 'off';
  const sel = document.getElementById('selTagMode');
  if (sel) sel.value = m;
}

export function updateGpxClockInfo() {
  const el = document.getElementById('gpxClockInfo');
  if (!el) return;
  const p = getPrimaryRunner();
  if (!p || p.source !== 'gpx' || !p._gpxRaw) {
    el.textContent = state.lang === 'en'
      ? 'Import GPX to read watch start clock'
      : '导入 GPX 后自动读取手表开始时间';
    return;
  }
  const ms = p._gpxRaw.startTimeMs;
  if (Number.isFinite(ms)) {
    el.textContent = state.lang === 'en'
      ? `Watch started: ${formatClockHms(ms)}`
      : `手表开始记录：${formatClockHms(ms)}`;
  } else {
    el.textContent = state.lang === 'en'
      ? 'No clock in GPX — use Auto Match'
      : '该 GPX 未含时钟，请用「自动匹配起跑」';
  }
}

export function updateOffsetHintLabel() {
  const el = document.getElementById('offsetHumanHint');
  if (!el) return;
  const off = Math.round(Number(state.receiptTimeOffset) || 0);
  if (off > 0) {
    el.textContent = state.lang === 'en'
      ? `Watch started ${off}s early`
      : `手表比打起点早按了 ${off} 秒`;
  } else if (off < 0) {
    el.textContent = state.lang === 'en'
      ? `Watch started ${-off}s late`
      : `手表比打起点晚按了 ${-off} 秒`;
  } else {
    el.textContent = state.lang === 'en'
      ? 'Watch matches start'
      : '手表与起跑时刻一致';
  }
}

export function refreshReceiptPreviewPts() {
  const p = getPrimaryRunner();
  const rows = state.receiptRows || [];
  if (!p || p.source !== 'gpx' || !p._gpxRaw || !p.track?.length || rows.length < 2) {
    state.receiptPreviewPts = [];
    return;
  }
  const gpx = p._gpxRaw;
  const baseIdx = p._trimRange ? p._trimRange.startIdx : 0;
  const trk = p.track;
  const off = Number(state.receiptTimeOffset) || 0;
  const pts = [];
  for (let k = 0; k < rows.length; k++) {
    const targetT = rows[k].cumSec + off;
    let bestI = 0;
    let bestD = Infinity;
    for (let i = 0; i < gpx.ts.length; i++) {
      const d = Math.abs(gpx.ts[i] - targetT);
      if (d < bestD) { bestD = d; bestI = i; }
      else if (gpx.ts[i] > targetT && d > bestD) break;
    }
    const ti = Math.max(0, Math.min(trk.length - 1, bestI - baseIdx));
    if (trk[ti]) pts.push({ id: rows[k].id, x: trk[ti][0], y: trk[ti][1] });
  }
  state.receiptPreviewPts = pts;
}

export function renderReceiptTable() {
  const wrap = document.getElementById('receiptTableWrap');
  if (!wrap) return;
  const rows = state.receiptRows || [];
  if (!rows.length) { wrap.innerHTML = ''; return; }
  const isEn = state.lang === 'en';
  wrap.innerHTML = `
    <table class="receipt-table">
      <thead>
        <tr>
          <th>#</th>
          <th>${isEn ? 'Code' : '点号'}</th>
          <th>${isEn ? 'Cum' : '累计'}</th>
          <th>${isEn ? 'Leg' : '单段'}</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        ${rows.map((r, i) => `
          <tr class="${r.anomaly ? 'receipt-row-warn' : ''}">
            <td class="mono">${escapeHtml(r.id)}</td>
            <td class="mono">${escapeHtml(r.code || r.id)}</td>
            <td><input class="receipt-time-inp mono" data-rec-idx="${i}" value="${escapeHtml(formatSecSmart(r.cumSec))}" /></td>
            <td class="mono">${i === 0 ? '--' : escapeHtml(formatSecSmart(r.legSec))}</td>
            <td>${(i > 0 && i < rows.length - 1) ? `<button type="button" class="receipt-del-btn" data-rec-del="${i}">✕</button>` : ''}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
  `;
  wrap.querySelectorAll('[data-rec-idx]').forEach(inp => {
    inp.addEventListener('change', e => {
      const idx = parseInt(e.target.dataset.recIdx, 10);
      const sec = parseClockTimeSec(e.target.value);
      if (sec === null || !state.receiptRows[idx]) return;
      state.receiptRows[idx].cumSec = sec;
      for (let k = 1; k < state.receiptRows.length; k++) {
        state.receiptRows[k].legSec = state.receiptRows[k].cumSec - state.receiptRows[k - 1].cumSec;
        state.receiptRows[k].anomaly = state.receiptRows[k].legSec <= 0 || state.receiptRows[k].legSec > 7200;
      }
      renderReceiptTable();
    });
  });
  wrap.querySelectorAll('[data-rec-del]').forEach(btn => {
    btn.addEventListener('click', e => {
      const idx = parseInt(e.target.dataset.recDel, 10);
      if (idx > 0 && idx < state.receiptRows.length - 1) {
        state.receiptRows.splice(idx, 1);
        for (let k = 1; k < state.receiptRows.length - 1; k++) {
          state.receiptRows[k].id = String(k);
        }
        for (let k = 1; k < state.receiptRows.length; k++) {
          state.receiptRows[k].legSec = state.receiptRows[k].cumSec - state.receiptRows[k - 1].cumSec;
          state.receiptRows[k].anomaly = state.receiptRows[k].legSec <= 0 || state.receiptRows[k].legSec > 7200;
        }
        renderReceiptTable();
      }
    });
  });
}

export function syncReceiptClockOffset() {
  const p = getPrimaryRunner();
  const clockInp = document.getElementById('inpStartClock');
  const startClockStr = (clockInp?.value || state.receiptStartClock || '').trim();
  state.receiptStartClock = startClockStr;
  const res = computeClockOffsetSec(p?._gpxRaw?.startTimeMs, startClockStr);
  if (!res.ok) {
    setStatus(
      'receiptStatus',
      state.lang === 'en'
        ? `Clock sync skipped (${res.reason === 'missing_gpx_time' ? 'GPX has no absolute time' : 'invalid HH:MM:SS'})`
        : `无法按钟表算偏移（${res.reason === 'missing_gpx_time' ? 'GPX 无绝对时间戳，请用「自动反推」' : '起跑时刻格式需为 HH:MM:SS'}）`
    );
    return res;
  }
  state.receiptTimeOffset = res.offsetSec;
  const offInp = document.getElementById('inpTimeOffset');
  if (offInp) offInp.value = String(res.offsetSec);
  updateOffsetHintLabel();
  refreshReceiptPreviewPts();
  setStatus(
    'receiptStatus',
    state.lang === 'en'
      ? `Synced start ${startClockStr} vs watch ${res.gpxStartClockStr} (${res.offsetSec >= 0 ? `started ${res.offsetSec}s early` : `started ${-res.offsetSec}s late`})`
      : `已按起跑 ${startClockStr} 与手表 ${res.gpxStartClockStr} 对齐（${res.offsetSec >= 0 ? `早按 ${res.offsetSec}s` : `晚按 ${-res.offsetSec}s`}）`
  );
  return res;
}

export function parseAndLoadReceipt(rawText, mode = 'auto') {
  const parsed = parseReceiptText(rawText, mode);
  state.receiptRows = parsed.rows;
  if (parsed.startClockStr) {
    state.receiptStartClock = parsed.startClockStr;
    const inp = document.getElementById('inpStartClock');
    if (inp) inp.value = parsed.startClockStr;
  }
  renderReceiptTable();
  if (!parsed.rows.length) {
    setStatus('receiptStatus', state.lang === 'en' ? 'No valid split times detected.' : '未识别到有效打卡时间，请检查文本格式。');
    return parsed;
  }
  let msg = state.lang === 'en'
    ? `Parsed ${parsed.rows.length} points (${parsed.detectedMode})`
    : `已解析 ${parsed.rows.length} 个点标（含起点/终点，识别为 ${parsed.detectedMode}）`;
  if (parsed.warnings.length) {
    msg += state.lang === 'en' ? ` · ${parsed.warnings.length} anomalies highlighted` : ` · ${parsed.warnings.length} 行异常已标黄`;
  }
  setStatus('receiptStatus', msg);
  const p = getPrimaryRunner();
  if (parsed.startClockStr && Number.isFinite(p?._gpxRaw?.startTimeMs)) {
    syncReceiptClockOffset();
  } else {
    updateOffsetHintLabel();
    refreshReceiptPreviewPts();
  }
  return parsed;
}

export function autoEstimateReceiptOffset() {
  const p = getPrimaryRunner();
  const srcCtrls = state.draftControls.length >= 2 ? state.draftControls : state.course.controls;
  if (!p?._gpxRaw) {
    setStatus('receiptStatus', state.lang === 'en' ? 'Import GPX first.' : '请先导入 GPX 轨迹。');
    return null;
  }
  if (!state.receiptRows.length || srcCtrls.length !== state.receiptRows.length) {
    setStatus(
      'receiptStatus',
      state.lang === 'en'
        ? `Need matching control count (${srcCtrls.length}) and receipt rows (${state.receiptRows.length}).`
        : `地图点标数（${srcCtrls.length}）与成绩条行数（${state.receiptRows.length}）需一致后再反推偏移。`
    );
    return null;
  }
  try {
    const est = estimateOffsetFromCourse(p._gpxRaw, state.customAnchors, srcCtrls, state.receiptRows, state.course.imgW, state.course.imgH);
    state.receiptTimeOffset = est.offsetSec;
    const offInp = document.getElementById('inpTimeOffset');
    if (offInp) offInp.value = String(est.offsetSec);
    updateOffsetHintLabel();
    refreshReceiptPreviewPts();
    setStatus(
      'receiptStatus',
      state.lang === 'en'
        ? `Auto matched offset: ${est.offsetSec >= 0 ? `watch started ${est.offsetSec}s early` : `watch started ${-est.offsetSec}s late`} (mean err ${est.meanErrPx} px)`
        : `已自动匹配起跑：${est.offsetSec >= 0 ? `手表早按 ${est.offsetSec}s` : `手表晚按 ${-est.offsetSec}s`}（平均误差 ${est.meanErrPx} px）`
    );
    return est;
  } catch (err) {
    setStatus('receiptStatus', String(err.message || err));
    return null;
  }
}

export function applyReceiptAlignment() {
  const p = getPrimaryRunner();
  if (!p?._gpxRaw) {
    setStatus('receiptStatus', state.lang === 'en' ? 'Import a GPX track first.' : '请先导入 GPX 轨迹。');
    return false;
  }
  const srcCtrls = state.draftControls.length >= 2 ? state.draftControls : state.course.controls;
  if (state.receiptRows.length < 2) {
    setStatus('receiptStatus', state.lang === 'en' ? 'Parse a split receipt (>=2 rows) first.' : '请先解析成绩条（至少包含起点和终点）。');
    return false;
  }
  if (!srcCtrls || srcCtrls.length !== state.receiptRows.length) {
    setStatus(
      'receiptStatus',
      state.lang === 'en'
        ? `Control count (${srcCtrls?.length || 0}) must match receipt rows (${state.receiptRows.length}). Tap controls on map first.`
        : `地图点标数（${srcCtrls?.length || 0}）与成绩条行数（${state.receiptRows.length}）不一致，请先按顺序点齐 S→1→…→F。`
    );
    return false;
  }
  const offInp = document.getElementById('inpTimeOffset');
  if (offInp) state.receiptTimeOffset = Number(offInp.value) || 0;
  const trimChk = document.getElementById('chkTrimToRace');
  state.receiptTrimToRace = trimChk ? trimChk.checked : state.receiptTrimToRace;

  try {
    const gpx = p._gpxRaw;
    const locked = buildSplitLockedAnchors(gpx, srcCtrls, state.receiptRows, state.receiptTimeOffset);
    state.customAnchors = locked.anchors;
    const aligned = applyGpxAlignment(gpx, state.customAnchors, state.course.imgW, state.course.imgH, false);
    state.course.scalePxPerM = aligned.scalePxPerM;

    let finalTrack = aligned.track;
    let finalControls = locked.matchedControls;

    if (state.receiptTrimToRace && locked.endIdx > locked.startIdx) {
      const sI = locked.startIdx;
      const eI = locked.endIdx;
      const t0 = finalTrack[sI][2];
      const d0 = finalTrack[sI][3];
      finalTrack = finalTrack.slice(sI, eI + 1).map(pt => [
        pt[0], pt[1],
        Math.round((pt[2] - t0) * 10) / 10,
        Math.round((pt[3] - d0) * 10) / 10,
        pt[4], pt[5], pt[6], pt[7], pt[8],
      ]);
      finalControls = finalControls.map((c, k) => ({
        ...c,
        idx: Math.max(0, Math.min(finalTrack.length - 1, c.idx - sI)),
        t: state.receiptRows[k].cumSec,
      }));
      p._trimRange = { startIdx: sI, endIdx: eI };
    } else {
      p._trimRange = null;
    }

    p.track = finalTrack;
    p.controls = finalControls;
    p.legs = buildRunnerLegs(finalTrack, finalControls, aligned.scalePxPerM);
    p.slowZones = detectSlowZones(finalTrack, aligned.scalePxPerM);
    p.meta = computeTrackStats(finalTrack);
    state.course.controls = finalControls.map(c => ({ ...c }));
    state.draftControls = [];
    state.receiptPreviewPts = [];
    state.alignMode = false;
    state.currentTime = 0;
    state.playing = false;
    setPickMode(null);
    if (p.source === 'gpx' && state.imgLoaded) setOverprintVisible(false);
    updateAlignUi();
    const fitEl = document.getElementById('anchorFitInfo');
    if (fitEl) {
      fitEl.textContent = state.lang === 'en'
        ? `split-locked · ${finalControls.length} pins · 0.0 px`
        : `成绩条全点钉死 · ${finalControls.length} 点 · 0.0 px`;
    }
    let msg = state.lang === 'en'
      ? `Locked ${finalControls.length} controls → ${p.legs.length} official legs (0.0 px at pins, Δt=${state.receiptTimeOffset}s)`
      : `已按成绩条钉死 ${finalControls.length} 点 → ${p.legs.length} 个官方分段（钉点 0.0 px，Δt=${state.receiptTimeOffset}s）`;
    if (locked.outOfRangeCount > 0) {
      msg += state.lang === 'en' ? ` · ${locked.outOfRangeCount} out of GPX range` : ` · ${locked.outOfRangeCount} 点超出 GPX 时间范围，请检查 Δt`;
    }
    setStatus('receiptStatus', msg);
    showToast(state.lang === 'en' ? 'Aligned by official splits!' : '已按官方成绩条一键钉齐！');
    refreshAllViews();
    return true;
  } catch (err) {
    setStatus('receiptStatus', String(err.message || err));
    return false;
  }
}

export function setAlignSubMode(subMode) {
  state.alignSubMode = subMode === 'grab' ? 'grab' : 'move';
  updateAlignUi();
}

export function updateAlignUi() {
  const hasGpx = state.runners.some(r => r.source === 'gpx' && r._gpxRaw);
  const tb = document.getElementById('alignToolbar');
  if (tb) tb.classList.toggle('hidden', !(state.alignMode && hasGpx));
  const banner = document.getElementById('noMapBanner');
  if (banner) banner.classList.toggle('hidden', !(hasGpx && !state.imgLoaded));
  const btn = document.getElementById('btnToggleAlign');
  if (btn) {
    btn.disabled = !hasGpx;
    btn.classList.toggle('active', state.alignMode && hasGpx);
    btn.textContent = t(state.lang, (state.alignMode && hasGpx) ? 'imp.exitAlign' : 'imp.enterAlign');
  }
  const rstBtn = document.getElementById('btnResetAlign');
  if (rstBtn) rstBtn.disabled = !hasGpx;
  document.getElementById('btnAlignModeMove')?.classList.toggle('active', state.alignSubMode !== 'grab');
  document.getElementById('btnAlignModeGrab')?.classList.toggle('active', state.alignSubMode === 'grab');
  const hint = document.getElementById('alignHintText');
  if (hint) {
    hint.textContent = t(state.lang, state.alignSubMode === 'grab' ? 'align.hintGrab' : 'align.hintMove');
  }
}

export function setAlignMode(enabled) {
  const next = !!enabled;
  const firstGpx = state.runners.find(r => r.source === 'gpx' && r._gpxRaw);
  if (next && !firstGpx) {
    showToast(state.lang === 'en' ? 'Import a GPX track first' : '请先导入 GPX 轨迹');
    return;
  }
  state.alignMode = next;
  if (next) {
    setPickMode(null);
    if (!state.customAnchors.length && firstGpx) {
      state.customAnchors = createDefaultAlignPins(firstGpx._gpxRaw, state.course.imgW, state.course.imgH);
      realignAllGpxRunners({ fast: true });
    }
  } else {
    state.hoveredPinIdx = -1;
    state.hoveredTrack = false;
  }
  updateAlignUi();
  refreshAllViews();
}

export function resetGpxAlignment(mapCanvas) {
  const firstGpx = state.runners.find(r => r.source === 'gpx' && r._gpxRaw);
  if (!firstGpx) return;
  for (const r of state.runners) {
    if (r._trimRange) r._trimRange = null;
  }
  state.customAnchors = createDefaultAlignPins(firstGpx._gpxRaw, state.course.imgW, state.course.imgH);
  state.anchorsNeedMapRefit = !state.imgLoaded;
  realignAllGpxRunners({ fast: false });
  if (mapCanvas) applyViewPreset(mapCanvas, 'full', false);
  showToast(state.lang === 'en' ? 'Track position reset' : '已重置轨迹位置');
}

export function nudgeGpxAlignment(opts) {
  if (!state.customAnchors.length) return;
  state.customAnchors = transformAnchors(state.customAnchors, opts);
  realignAllGpxRunners({ fast: false });
}

function assignMapImageSrc(mapImg, mapCanvas, mapSrcUrl, onLoadedStatus) {
  if (!isSafeImageSrc(mapSrcUrl)) {
    setStatus('importStatus', state.lang === 'en' ? 'Blocked unsupported map URL scheme.' : '已拦截不支持的地图地址协议。');
    return;
  }
  state.imgLoaded = false;
  state.mapSrc = mapSrcUrl;
  if (isCrossOriginHttp(mapSrcUrl)) mapImg.crossOrigin = 'anonymous';
  else mapImg.removeAttribute('crossorigin');

  mapImg.onload = () => {
    state.imgLoaded = true;
    state.course.imgW = mapImg.naturalWidth || state.course.imgW;
    state.course.imgH = mapImg.naturalHeight || state.course.imgH;
    const firstGpx = state.runners.find(r => r.source === 'gpx' && r._gpxRaw);
    if (firstGpx && (state.anchorsNeedMapRefit || state.customAnchors.length === 0)) {
      state.customAnchors = createDefaultAlignPins(firstGpx._gpxRaw, state.course.imgW, state.course.imgH);
      state.anchorsNeedMapRefit = false;
      state.alignMode = true;
      realignAllGpxRunners({ fast: false });
      showToast(
        state.lang === 'en'
          ? 'Map loaded — drag track to move, drag A/B pins to rotate & scale'
          : '底图已载入：直接拖轨迹平移，拖 A/B 图钉旋转缩放'
      );
    }
    applyViewPreset(mapCanvas, 'full', true);
    if (onLoadedStatus) onLoadedStatus(mapImg.naturalWidth, mapImg.naturalHeight);
    updateAlignUi();
    refreshAllViews();
  };
  mapImg.onerror = () => {
    state.imgLoaded = false;
    setStatus('importStatus', state.lang === 'en' ? 'Failed to load map image.' : '地图图片加载失败。');
    updateAlignUi();
    refreshAllViews();
  };
  mapImg.src = mapSrcUrl;
}

export function loadBundle(mapImg, mapCanvas, bundle, mapSrcUrl) {
  state.course = { ...state.course, ...bundle.course };
  state.runners = (bundle.runners || []).map((r, i) => {
    const color = r.color || getRunnerColor(i);
    const slowZones = r.slowZones || detectSlowZones(r.track, state.course.scalePxPerM);
    const meta = r.meta || computeTrackStats(r.track);
    return { ...r, color, visible: r.visible !== false, slowZones, meta };
  });
  state.primaryRunnerIdx = 0;
  state.currentTime = 0;
  state.playing = false;
  state.selectedLegIdx = null;
  state.customAnchors = [];
  state.draftControls = [];
  state.pendingGpx = null;
  state.alignMode = false;
  state.alignSubMode = 'move';
  state.overprintScale = 1.0;
  const ovInp = document.getElementById('rngOverprintSz');
  if (ovInp) ovInp.value = '1';
  const ovVal = document.getElementById('valOverprintSz');
  if (ovVal) ovVal.textContent = '1.00×';
  state.receiptRows = [];
  state.receiptStartClock = '';
  state.receiptTimeOffset = 0;
  const recTxt = document.getElementById('txtReceiptInput');
  if (recTxt) recTxt.value = '';
  const clkInp = document.getElementById('inpStartClock');
  if (clkInp) clkInp.value = '';
  const offInp = document.getElementById('inpTimeOffset');
  if (offInp) offInp.value = '0';
  const recTbl = document.getElementById('receiptTableWrap');
  if (recTbl) recTbl.innerHTML = '';
  const recStat = document.getElementById('receiptStatus');
  if (recStat) recStat.textContent = '';
  state.receiptPreviewPts = [];
  updateGpxClockInfo();
  updateOffsetHintLabel();
  state.anchorsNeedMapRefit = false;
  state.hoveredPinIdx = -1;
  state.hoveredTrack = false;
  setOverprintVisible(true);
  setTagModeUi('smart');
  setLayerCheck('chkSplitLabels', 'showSplitLabels', true);
  updateGpxClockInfo();
  document.getElementById('selectedLegBadge')?.classList.add('hidden');
  const ppBtn = document.getElementById('btnPlayPause');
  if (ppBtn) ppBtn.innerHTML = `▶ <span data-i18n="btn.play">${t(state.lang, 'btn.play')}</span>`;
  updateAlignUi();

  if (mapSrcUrl) {
    assignMapImageSrc(mapImg, mapCanvas, mapSrcUrl);
  } else {
    refreshAllViews();
  }
}

export async function loadQingshilingDemo(mapImg, mapCanvas) {
  const embedEl = document.getElementById('__OREPLAY_EMBED__');
  if (embedEl && embedEl.textContent.trim().length > 10) {
    const bundle = JSON.parse(embedEl.textContent);
    const src = window.__OREPLAY_MAP_SRC__ || '';
    loadBundle(mapImg, mapCanvas, bundle, src);
    return;
  }
  try {
    const resp = await fetch('demo/qingshiling_demo_bundle.json');
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const bundle = await resp.json();
    loadBundle(mapImg, mapCanvas, bundle, 'demo/qingshiling_base_2048.jpg');
  } catch (err) {
    setStatus('importStatus', `Demo load error: ${err.message}`);
    switchTab('import');
  }
}

export function realignAllGpxRunners(opts = {}) {
  const fast = !!opts.fast;
  const dual = !!document.getElementById('chkDualMap')?.checked;
  const gpxRunners = state.runners.filter(r => r.source === 'gpx' && r._gpxRaw);
  if (!gpxRunners.length) return;

  let lastRes = null;
  for (const r of gpxRunners) {
    const res = applyGpxAlignment(r._gpxRaw, state.customAnchors, state.course.imgW, state.course.imgH, dual);
    if (r._trimRange) {
      const sI = Math.max(0, Math.min(res.track.length - 1, r._trimRange.startIdx));
      const eI = Math.max(sI, Math.min(res.track.length - 1, r._trimRange.endIdx));
      const t0 = res.track[sI][2];
      const d0 = res.track[sI][3];
      r.track = res.track.slice(sI, eI + 1).map(pt => [
        pt[0], pt[1],
        Math.round((pt[2] - t0) * 10) / 10,
        Math.round((pt[3] - d0) * 10) / 10,
        pt[4], pt[5], pt[6], pt[7], pt[8],
      ]);
    } else {
      r.track = res.track;
    }
    if (!fast) {
      r.slowZones = detectSlowZones(r.track, res.scalePxPerM);
      r.meta = computeTrackStats(r.track);
      if (r.controls?.length >= 2) {
        if (r._trimRange) {
          r.legs = buildRunnerLegs(r.track, r.controls, res.scalePxPerM);
        } else {
          try {
            const snap = snapControlsToTrackDP(r.controls, r.track, { scalePxPerM: res.scalePxPerM });
            r.controls = snap.matchedControls;
            r.legs = buildRunnerLegs(r.track, r.controls, res.scalePxPerM);
          } catch (_) {}
        }
      }
    }
    lastRes = res;
  }
  if (lastRes) {
    state.course.scalePxPerM = lastRes.scalePxPerM;
    const fitEl = document.getElementById('anchorFitInfo');
    if (fitEl) {
      const nPins = state.customAnchors.length;
      if (lastRes.mode === 'piecewise') {
        fitEl.textContent = state.lang === 'en'
          ? `piecewise · ${nPins} pins · 0.0 px at pins`
          : `分段弹性 · ${nPins} 图钉 · 钉点零误差`;
      } else {
        fitEl.textContent = `${lastRes.mode} · ${nPins} ${state.lang === 'en' ? 'pins' : '图钉'} · ${lastRes.rmsPx > 0 ? `RMS ${lastRes.rmsPx.toFixed(1)} px` : (state.lang === 'en' ? '0.0 px at pins' : '钉点零误差')}`;
      }
    }
  }
  if (!fast) {
    updateAlignUi();
    refreshAllViews();
  }
}

export function importMapFile(mapImg, mapCanvas, file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = ev => {
    assignMapImageSrc(mapImg, mapCanvas, ev.target.result, (w, h) => {
      setStatus('importStatus', `${file.name} (${w}×${h})`);
    });
  };
  reader.readAsDataURL(file);
}

export async function importTrackFiles(mapImg, mapCanvas, files) {
  if (!files || !files.length) return;
  for (const f of files) {
    if (state.runners.length >= MAX_RUNNERS) {
      showToast(t(state.lang, 'pk.maxReached', { max: MAX_RUNNERS }));
      break;
    }
    const text = await f.text();
    if (f.name.toLowerCase().endsWith('.json')) {
      try {
        const parsed = detectAndParseJson(text, state.course.imgW, state.course.imgH, state.course.mapWidthM, state.course.mapHeightM, f.name);
        if (parsed.type === 'bundle') {
          loadBundle(mapImg, mapCanvas, parsed.data, state.mapSrc);
          setStatus('importStatus', `Loaded bundle: ${f.name}`);
        } else if (parsed.type === 'osim-replay') {
          const rr = parsed.data;
          const replacingDemo = state.runners.length > 0 && state.runners.every(r => r.source === 'synthetic-demo');
          if (!state.runners.length || replacingDemo) {
            state.course = {
              ...state.course,
              title: rr.name || f.name.replace(/\.json$/i, ''),
              titleEn: rr.name || f.name.replace(/\.json$/i, ''),
              subtitle: 'O-SIM Run Replay',
              subtitleEn: 'O-SIM Run Replay',
              controls: rr.controls || [],
              marked: [],
              hasDualMap: false,
              scalePxPerM: rr.scalePxPerM || state.course.scalePxPerM,
            };
            rr.color = getRunnerColor(0);
            rr.visible = true;
            rr.slowZones = detectSlowZones(rr.track, rr.scalePxPerM || state.course.scalePxPerM);
            state.runners = [rr];
            state.primaryRunnerIdx = 0;
            state.selectedLegIdx = null;
            setOverprintVisible(true);
          } else {
            rr.color = getRunnerColor(state.runners.length);
            rr.visible = true;
            rr.slowZones = detectSlowZones(rr.track, rr.scalePxPerM || state.course.scalePxPerM);
            state.runners.push(rr);
          }
          setStatus('importStatus', `O-SIM replay loaded (zero calibration): ${f.name} (${rr.legs.length} legs)`);
        } else if (parsed.type === 'osim-course') {
          Object.assign(state.course, parsed.data);
          setOverprintVisible(true);
          setStatus('importStatus', `O-SIM course loaded: ${parsed.data.title} (${parsed.data.controls.length} controls)`);
        }
      } catch (err) {
        setStatus('importStatus', `JSON error: ${err.message}`);
      }
    } else {
      try {
        const cleanName = f.name.replace(/\.gpx$/i, '');
        const replacingDemo = state.runners.length > 0 && state.runners.every(r => r.source === 'synthetic-demo');
        if (replacingDemo) {
          state.runners = [];
          state.customAnchors = [];
          state.course = {
            ...state.course,
            title: cleanName,
            titleEn: cleanName,
            subtitle: 'GPX Import',
            subtitleEn: 'GPX Import',
            controls: [],
            marked: [],
            hasDualMap: false,
          };
          state.selectedLegIdx = null;
        }
        const existingGpx = state.runners.find(r => r._gpxRaw && Number.isFinite(r._gpxRaw.lat0))?._gpxRaw;
        const refOrigin = existingGpx ? { lat0: existingGpx.lat0, lon0: existingGpx.lon0 } : null;
        const gpx = parseGpxXml(text, cleanName, refOrigin);
        _gpxSeq += 1;
        setOverprintVisible(false);
        const dual = !!document.getElementById('chkDualMap')?.checked;
        if (!state.customAnchors.length) {
          state.customAnchors = createDefaultAlignPins(gpx, state.course.imgW, state.course.imgH);
        }
        const aligned = applyGpxAlignment(gpx, state.customAnchors, state.course.imgW, state.course.imgH, dual);
        state.course.scalePxPerM = aligned.scalePxPerM;
        const idx = state.runners.length;
        const runnerObj = {
          id: 'gpx-' + Date.now() + '-' + _gpxSeq,
          tag: cleanName.slice(0, 12) || `RUN${idx + 1}`,
          name: cleanName,
          source: 'gpx',
          color: getRunnerColor(idx),
          visible: true,
          track: aligned.track,
          controls: [],
          legs: [],
          slowZones: detectSlowZones(aligned.track, aligned.scalePxPerM),
          meta: computeTrackStats(aligned.track),
          _gpxRaw: gpx,
        };
        state.runners.push(runnerObj);
        state.pendingGpx = gpx;
        if (state.runners.length === 1) {
          state.primaryRunnerIdx = 0;
          setTagModeUi('off');
          setLayerCheck('chkSplitLabels', 'showSplitLabels', false);
        } else {
          setTagModeUi('smart');
        }
        updateGpxClockInfo();
        if (!state.imgLoaded) {
          state.anchorsNeedMapRefit = true;
          state.alignMode = false;
        } else {
          state.anchorsNeedMapRefit = false;
          state.alignMode = true;
        }
        applyViewPreset(mapCanvas, 'full', true);
        updateAlignUi();
        const fitEl = document.getElementById('anchorFitInfo');
        if (fitEl) {
          fitEl.textContent = `${aligned.mode} · ${state.customAnchors.length} ${state.lang === 'en' ? 'pins' : '图钉'} · RMS ${aligned.rmsPx.toFixed(1)} px`;
        }
        if (state.imgLoaded) {
          setStatus('importStatus', `GPX (${state.runners.length}/${MAX_RUNNERS}): ${f.name} (${gpx.enu.length} pts)`);
          showToast(
            state.lang === 'en'
              ? 'Drag track to move, drag A/B pins to rotate & scale'
              : '直接拖轨迹平移，拖 A/B 图钉旋转缩放，点轨迹可加图钉'
          );
        } else {
          setStatus(
            'importStatus',
            state.lang === 'en'
              ? `GPX loaded (${gpx.enu.length} pts). Upload or drop a map image to align.`
              : `已载入 GPX（${gpx.enu.length} 点），请上传或拖入比赛底图进行拖拽对齐。`
          );
          showToast(state.lang === 'en' ? 'GPX loaded — now upload a map image' : '已载入 GPX，请继续上传底图');
        }
      } catch (err) {
        setStatus('importStatus', `GPX error: ${err.message}`);
      }
    }
  }
  refreshAllViews();
}

export async function handleDroppedFiles(mapImg, mapCanvas, fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  const images = [];
  const tracks = [];
  const courses = [];
  for (const f of files) {
    const low = f.name.toLowerCase();
    if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp|gif)$/.test(low)) images.push(f);
    else if (/\.(ppen|xml)$/.test(low)) courses.push(f);
    else if (/\.(gpx|json)$/.test(low)) tracks.push(f);
  }
  if (images.length) importMapFile(mapImg, mapCanvas, images[0]);
  if (tracks.length) await importTrackFiles(mapImg, mapCanvas, tracks);
  if (courses.length) await importCourseFile(courses[0]);
  if (!images.length && !tracks.length && !courses.length) {
    showToast(state.lang === 'en' ? 'Unsupported file type' : '不支持的文件格式');
  }
}

export async function importCourseFile(file) {
  if (!file) return;
  const text = await file.text();
  try {
    const course = file.name.toLowerCase().endsWith('.json')
      ? parseOsimCourseJson(JSON.parse(text), state.course.imgW, state.course.imgH)
      : parsePpenOrIofXml(text, state.course.imgW, state.course.imgH, state.course.mapWidthM, state.course.mapHeightM);
    Object.assign(state.course, course);
    state.draftControls = [];
    setStatus('importStatus', `Course imported: ${course.title} (${course.controls.length} controls)`);
    showToast(`Imported ${course.controls.length} controls`);
    refreshAllViews();
  } catch (err) {
    setStatus('importStatus', `Course error: ${err.message}`);
  }
}

export function resetToBlank() {
  state.runners = [];
  state.primaryRunnerIdx = 0;
  state.currentTime = 0;
  state.playing = false;
  state.selectedLegIdx = null;
  state.draftControls = [];
  state.customAnchors = [];
  state.pendingGpx = null;
  state.alignMode = false;
  state.alignSubMode = 'move';
  state.overprintScale = 1.0;
  const ovInp = document.getElementById('rngOverprintSz');
  if (ovInp) ovInp.value = '1';
  const ovVal = document.getElementById('valOverprintSz');
  if (ovVal) ovVal.textContent = '1.00×';
  state.receiptRows = [];
  state.receiptStartClock = '';
  state.receiptTimeOffset = 0;
  const recTxt = document.getElementById('txtReceiptInput');
  if (recTxt) recTxt.value = '';
  const clkInp = document.getElementById('inpStartClock');
  if (clkInp) clkInp.value = '';
  const offInp = document.getElementById('inpTimeOffset');
  if (offInp) offInp.value = '0';
  const recTbl = document.getElementById('receiptTableWrap');
  if (recTbl) recTbl.innerHTML = '';
  const recStat = document.getElementById('receiptStatus');
  if (recStat) recStat.textContent = '';
  state.receiptPreviewPts = [];
  updateGpxClockInfo();
  updateOffsetHintLabel();
  state.anchorsNeedMapRefit = false;
  state.hoveredPinIdx = -1;
  state.hoveredTrack = false;
  state.imgLoaded = false;
  state.mapSrc = '';
  state.course = {
    title: 'New Event',
    titleEn: 'New Event',
    subtitle: '',
    subtitleEn: '',
    scale: 10000,
    mapWidthM: 2000,
    mapHeightM: 2000,
    imgW: 2048,
    imgH: 2048,
    scalePxPerM: 1.0,
    courseDist: 0,
    drawOverprint: true,
    hasDualMap: false,
    controls: [],
    marked: [],
  };
  document.getElementById('selectedLegBadge')?.classList.add('hidden');
  document.getElementById('anchorFitInfo').textContent = '--';
  document.getElementById('dpStatus').textContent = '';
  const tagInp = document.getElementById('inpRunnerTag');
  if (tagInp) tagInp.value = '';
  const titleInp = document.getElementById('inpRaceTitle');
  if (titleInp) titleInp.value = '';
  setPickMode(null);
  updateAlignUi();
  refreshAllViews();
  setStatus('importStatus', state.lang === 'en' ? 'Cleared. Upload map + GPX / O-SIM JSON.' : '已清空，请上传地图与 GPX 或 O-SIM JSON。');
}

export function runDpSnapOnRunners() {
  const p = getPrimaryRunner();
  if (!p || !p.track?.length) return setStatus('dpStatus', state.lang === 'en' ? 'Import track first' : '请先导入轨迹');
  const srcCtrls = state.draftControls.length >= 2 ? state.draftControls : state.course.controls;
  if (!srcCtrls || srcCtrls.length < 2) return setStatus('dpStatus', state.lang === 'en' ? 'Tap or import >=2 controls first' : '请先点选或导入 ≥2 个检查点');
  const fixed = srcCtrls.map((c, i) => ({
    ...c,
    id: i === 0 ? 'S' : (i === srcCtrls.length - 1 ? 'F' : String(i)),
  }));
  try {
    const res = snapControlsToTrackDP(fixed, p.track, { scalePxPerM: state.course.scalePxPerM });
    p.controls = res.matchedControls;
    p.legs = buildRunnerLegs(p.track, p.controls, state.course.scalePxPerM);
    state.course.controls = p.controls.map((c, i) => ({
      ...c,
      kind: i === 0 ? 'start' : (i === p.controls.length - 1 ? 'finish' : 'control'),
    }));
    // Also snap any secondary GPX runners that lack split legs
    for (const r of state.runners) {
      if (r === p || !r.track?.length || (r.legs && r.legs.length > 0)) continue;
      try {
        const sr = snapControlsToTrackDP(fixed, r.track, { scalePxPerM: state.course.scalePxPerM });
        r.controls = sr.matchedControls;
        r.legs = buildRunnerLegs(r.track, r.controls, state.course.scalePxPerM);
      } catch (_) {}
    }
    state.draftControls = [];
    setPickMode(null);
    let msg = `DP snapped ${p.controls.length} controls → ${p.legs.length} legs (RMS ${res.rmsPx.toFixed(1)} px)`;
    if (p.source === 'gpx' && state.imgLoaded) {
      setOverprintVisible(false);
      msg += state.lang === 'en'
        ? ' · Overprint auto-hidden to avoid doubling printed circles'
        : ' · 已自动隐藏紫线避免与底图双圈（可在顶部重新勾选）';
    }
    setStatus('dpStatus', msg);
    refreshAllViews();
  } catch (err) {
    setStatus('dpStatus', `DP snap error: ${err.message}`);
  }
}
