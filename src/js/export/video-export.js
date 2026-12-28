// Pure client-side MP4 / WebM Trajectory Video Export Engine (v2.1 Tripod-Locked)
// - Speed multiplier (5x~200x + custom) with live estimated duration readout
// - Zoom ceiling / follow zoom slider (multiplier ONLY, no meter width) + Match Map Zoom button
// - Always-visible framing preview canvas & main-map viewfinder rectangle
// - Single-runner AND multi-runner PK HUD overlay

import {
  state, getPrimaryRunner, getVisibleRunners, getInterpolatedState,
  getLegAtTime, getRunnerTimeAtGlobal, fmtTime, fmtDurationCn, fmtPaceFromSpeed,
} from '../core/state.js';
import {
  easeInOutCubic, buildLegShotPlan, computeTargetCam, getVideoScopeInfo,
} from '../core/camera.js';
import { computeLivePkStandings } from '../core/metrics.js';
import { renderSceneOnContext } from '../render/scene-renderer.js';
import { t } from '../ui/i18n.js';
import { escapeHtml } from '../ui/dom-utils.js';

let videoExportAborted = false;
let activeRecorder = null;
let activeVideoUrl = null;
let onOpenModal = null;
let onNotify = null;

export function configureVideoExportHooks(hooks) {
  onOpenModal = hooks.onOpenModal;
  onNotify = hooks.onNotify;
}

export function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const cands = [
    'video/mp4;codecs=avc1.4d002a',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  for (const m of cands) {
    try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (_) {}
  }
  return '';
}

export function getVideoSpeed() {
  const sel = document.getElementById('selVidSpeed');
  if (!sel) return 30;
  if (sel.value === 'custom') {
    const inp = document.getElementById('inpVidSpeedCustom');
    const v = Number(inp && inp.value);
    if (!isFinite(v) || v <= 0) return 30;
    return Math.max(1, Math.min(2000, v));
  }
  const v = Number(sel.value);
  return (isFinite(v) && v > 0) ? Math.max(1, Math.min(2000, v)) : 30;
}

export function getVideoDims(aspect, quality) {
  const shortE = quality === '720' ? 720 : 1080;
  const longE = quality === '720' ? 1280 : 1920;
  return aspect === '9:16' ? { vidW: shortE, vidH: longE } : { vidW: longE, vidH: shortE };
}

export function getVideoZoomMul() {
  const rng = document.getElementById('rngVidZoom');
  const v = Number(rng && rng.value);
  return (isFinite(v) && v >= 1.0) ? Math.min(6.0, v) : 2.4;
}

function getPreviewTime(scopeInfo) {
  if (!scopeInfo.ok) return 0;
  if (state.currentTime >= scopeInfo.tStart && state.currentTime <= scopeInfo.tEnd) {
    return state.currentTime;
  }
  return scopeInfo.tStart;
}

export function getCurrentVideoFrameRect(mapCanvas) {
  const aspect = document.getElementById('selVidAspect')?.value || '16:9';
  const quality = document.getElementById('selVidQuality')?.value || '720';
  const camMode = document.getElementById('selVidCam')?.value || 'leg_fixed';
  const zoomMul = getVideoZoomMul();
  const speed = getVideoSpeed();
  const { vidW, vidH } = getVideoDims(aspect, quality);
  const scopeInfo = getVideoScopeInfo(state);
  if (!scopeInfo.ok) return null;

  const globalT = getPreviewTime(scopeInfo);
  const ffz = scopeInfo.fullFitZoom(vidW, vidH);
  const rfz = scopeInfo.raceFitZoom(vidW, vidH);
  const mainRect = mapCanvas ? mapCanvas.getBoundingClientRect() : null;
  const legPlan = (camMode === 'leg_fixed' || camMode === 'leg_approach')
    ? buildLegShotPlan(scopeInfo.runners, state.course, vidW, vidH, rfz, zoomMul, speed)
    : null;
  const cam = computeTargetCam({
    state,
    runners: scopeInfo.runners,
    globalT,
    camMode,
    vidW, vidH,
    zoomMul,
    fullFitZoom: ffz,
    raceFitZoom: rfz,
    fullCenterX: scopeInfo.fullCenterX,
    fullCenterY: scopeInfo.fullCenterY,
    scopeLegIdx: scopeInfo.scopeLegIdx,
    legPlan,
    mainRect,
  });
  return {
    x: cam.x, y: cam.y, z: cam.z,
    vidW, vidH, aspect, globalT, scopeInfo, camMode, zoomMul,
    phaseKey: cam.phaseKey,
  };
}

function drawVideoHud(ctx, W, H, globalT, tStart, tEnd, scopeLegIdx, visRunners) {
  const primary = getPrimaryRunner() || visRunners[0];
  if (!primary) return;
  const hs = Math.min(W, H) / 1080;
  const pad = 26 * hs;
  const isVert = H > W;
  const pTime = getRunnerTimeAtGlobal(primary, globalT, scopeLegIdx, state.pkSyncMode);
  const curPt = getInterpolatedState(primary.track, pTime).pt;
  const legInfo = getLegAtTime(primary, pTime);
  const scopeLeg = scopeLegIdx !== null ? primary.legs?.[scopeLegIdx] : null;

  const rawTitle = state.lang === 'en' ? (state.course.titleEn || state.course.title) : state.course.title;
  const shortTitle = rawTitle.length > 26 && isVert ? rawTitle.slice(0, 25) + '…' : rawTitle;
  const legLbl = scopeLeg ? `${state.lang === 'en' ? 'Leg ' : '分段 '}${scopeLeg.id}` : (legInfo?.leg?.id || '');
  const timeDisplay = scopeLeg && state.pkSyncMode === 'leg'
    ? fmtTime(Math.max(0, globalT - scopeLeg.t1))
    : fmtTime(pTime);

  ctx.save();
  // Top-left title + timer pill
  ctx.font = `bold ${Math.round(20 * hs)}px system-ui, "Microsoft YaHei", sans-serif`;
  const twTitle = ctx.measureText(shortTitle).width;
  ctx.font = `bold ${Math.round(36 * hs)}px ui-monospace, Consolas, monospace`;
  const twTime = ctx.measureText(timeDisplay).width;
  ctx.font = `bold ${Math.round(22 * hs)}px system-ui, "Microsoft YaHei", sans-serif`;
  const twLeg = ctx.measureText(legLbl).width;
  const boxW = Math.max(twTitle, twLeg + 18 * hs + twTime) + 34 * hs;
  const boxH = 90 * hs;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
  ctx.beginPath(); ctx.roundRect(pad, pad, Math.min(W - pad * 2, boxW), boxH, 12 * hs); ctx.fill();
  ctx.fillStyle = 'rgba(226, 232, 240, 0.92)';
  ctx.font = `600 ${Math.round(17 * hs)}px system-ui, "Microsoft YaHei", sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'top';
  ctx.fillText(shortTitle, pad + 17 * hs, pad + 13 * hs);
  if (legLbl) {
    ctx.fillStyle = '#fbbf24';
    ctx.font = `bold ${Math.round(21 * hs)}px system-ui, "Microsoft YaHei", sans-serif`;
    ctx.fillText(legLbl, pad + 17 * hs, pad + 49 * hs);
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${Math.round(35 * hs)}px ui-monospace, Consolas, monospace`;
  ctx.fillText(timeDisplay, pad + 17 * hs + (legLbl ? twLeg + 18 * hs : 0), pad + 41 * hs);

  // PK live leaderboard under top-left box when 2+ runners visible (responsive 1-2 col for up to 30 runners)
  if (visRunners.length > 1) {
    const rawStandings = computeLivePkStandings(visRunners, globalT, scopeLegIdx, state.pkSyncMode, state.course);
    const standings = (scopeLegIdx !== null && state.pkSyncMode === 'leg')
      ? rawStandings.filter(it => !it.missed)
      : rawStandings;
    const n = standings.length;
    const startY = pad + boxH + 8 * hs;
    const availH = Math.max(80 * hs, H - startY - (pad + 68 * hs));
    let cols = 1, rowH = 28 * hs, gapY = 4 * hs, colW = 248 * hs, fs = 15.5 * hs;
    let display = standings.map((it, idx) => ({ ...it, rank: idx + 1 }));
    let overflowCount = 0;

    if (n > 8 && n <= 18) {
      if (n * (23 + 3) * hs <= availH) {
        rowH = 23 * hs; gapY = 3 * hs; colW = 236 * hs; fs = 13.5 * hs;
      } else {
        cols = 2; rowH = 22 * hs; gapY = 3 * hs; colW = 204 * hs; fs = 13 * hs;
      }
    } else if (n > 18) {
      cols = 2; rowH = 22 * hs; gapY = 3 * hs; colW = 204 * hs; fs = 13 * hs;
      display = standings.slice(0, 16).map((it, idx) => ({ ...it, rank: idx + 1 }));
      const pIdx = standings.findIndex(it => it.r === primary);
      if (pIdx >= 16) {
        display[15] = { ...standings[pIdx], rank: pIdx + 1 };
      }
      overflowCount = n - display.length;
    }

    const perCol = Math.ceil(display.length / cols);
    const gapX = 6 * hs;
    for (let i = 0; i < display.length; i++) {
      const item = display[i];
      const col = Math.floor(i / perCol);
      const row = i % perCol;
      const px = pad + col * (colW + gapX);
      const py = startY + row * (rowH + gapY);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.80)';
      ctx.beginPath(); ctx.roundRect(px, py, colW, rowH, 6 * hs); ctx.fill();
      ctx.fillStyle = item.r.color;
      ctx.beginPath(); ctx.arc(px + 12 * hs, py + rowH / 2, 4.8 * hs, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.font = `bold ${Math.round(fs)}px system-ui, "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const label = `${item.rank}. ${item.r.tag}`;
      ctx.fillText(label.length > 9 ? label.slice(0, 8) + '…' : label, px + 22 * hs, py + rowH / 2);
      ctx.fillStyle = item.finished ? '#34d399' : '#fbbf24';
      ctx.font = `600 ${Math.round(Math.max(11 * hs, fs - 1.5 * hs))}px ui-monospace, Consolas, monospace`;
      ctx.textAlign = 'right';
      ctx.fillText(item.badge, px + colW - 9 * hs, py + rowH / 2);
    }
    if (overflowCount > 0) {
      const my = startY + perCol * (rowH + gapY);
      const mw = 112 * hs, mh = 21 * hs;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.beginPath(); ctx.roundRect(pad, my, mw, mh, 5 * hs); ctx.fill();
      ctx.fillStyle = '#cbd5e1';
      ctx.font = `600 ${Math.round(12 * hs)}px system-ui, "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(`+${overflowCount} ${state.lang === 'en' ? 'more' : '人'}`, pad + mw / 2, my + mh / 2);
    }
  }

  // Bottom-right telemetry pill
  const parts = [];
  parts.push(`${state.lang === 'en' ? 'Pace ' : '配速 '}${fmtPaceFromSpeed(curPt[4])}${curPt[4] >= 0.25 ? '/km' : ''}`);
  if (curPt[6] > 0) parts.push(`${Math.round(curPt[6])} bpm`);
  if ((primary.meta?.total_climb || 0) > 0) parts.push(`${Math.round(curPt[5])} m`);
  parts.push(`${(curPt[3] / 1000).toFixed(2)} km`);
  const statTxt = parts.join('  ·  ');
  ctx.font = `600 ${Math.round(19 * hs)}px ui-monospace, "Microsoft YaHei", sans-serif`;
  const sw = Math.min(W - pad * 2, ctx.measureText(statTxt).width + 34 * hs);
  const sh = 46 * hs;
  const sx = isVert ? (W - sw) / 2 : (W - pad - sw);
  const sy = H - pad - sh - 10 * hs;
  ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
  ctx.beginPath(); ctx.roundRect(sx, sy, sw, sh, 10 * hs); ctx.fill();
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(statTxt, sx + sw / 2, sy + sh / 2 + 1 * hs);

  // Progress bar along bottom edge
  const prog = Math.max(0, Math.min(1, (globalT - tStart) / Math.max(0.5, tEnd - tStart)));
  const ph = Math.max(4, Math.round(5 * hs));
  ctx.fillStyle = 'rgba(15, 23, 42, 0.45)';
  ctx.fillRect(0, H - ph, W, ph);
  ctx.fillStyle = '#e11d48';
  ctx.fillRect(0, H - ph, W * prog, ph);
  ctx.restore();
}

export function renderVideoPreviewFrame(mapImg, mapCanvas) {
  if (state.videoExportActive) return;
  const prevCanvas = document.getElementById('vidPreviewCanvas');
  if (!prevCanvas) return;
  const aspect = document.getElementById('selVidAspect')?.value || '16:9';
  const pw = aspect === '9:16' ? 180 : 320;
  const ph = aspect === '9:16' ? 320 : 180;
  if (prevCanvas.width !== pw || prevCanvas.height !== ph) {
    prevCanvas.width = pw; prevCanvas.height = ph;
  }
  const pctx = prevCanvas.getContext('2d');
  pctx.fillStyle = '#0f172a';
  pctx.fillRect(0, 0, pw, ph);

  const fr = getCurrentVideoFrameRect(mapCanvas);
  if (!state.imgLoaded || !fr) {
    pctx.fillStyle = '#cbd5e1';
    pctx.font = '12px system-ui, "Microsoft YaHei", sans-serif';
    pctx.textAlign = 'center'; pctx.textBaseline = 'middle';
    const msg = !state.imgLoaded || !getVisibleRunners().length
      ? (state.lang === 'en' ? 'Load map & track for preview' : '载入地图与轨迹后显示预览')
      : (state.lang === 'en' ? 'Select a leg first' : '请先在分段列表选段');
    pctx.fillText(msg, pw / 2, ph / 2);
    return;
  }

  const tagEl = document.getElementById('vidPreviewTag');
  if (tagEl) {
    const phaseTxt = t(state.lang, fr.phaseKey || 'phase.fixed');
    const zTxt = (fr.camMode === 'full' || fr.camMode === 'current') ? '' : ` · ${fr.zoomMul.toFixed(1)}×`;
    tagEl.textContent = `${aspect} · ${phaseTxt}${zTxt}`;
  }

  const scaleToPrev = pw / fr.vidW;
  pctx.save();
  pctx.fillStyle = '#e2e8f0';
  pctx.fillRect(0, 0, pw, ph);
  pctx.translate(pw / 2, ph / 2);
  pctx.scale(fr.z * scaleToPrev, fr.z * scaleToPrev);
  pctx.translate(-fr.x, -fr.y);
  pctx.drawImage(mapImg, 0, 0, state.course.imgW, state.course.imgH);
  renderSceneOnContext(pctx, state, { globalTime: fr.globalT, headingRefs: {} });
  pctx.restore();

  if (document.getElementById('chkVidHud')?.checked) {
    pctx.save();
    pctx.scale(scaleToPrev, scaleToPrev);
    drawVideoHud(pctx, fr.vidW, fr.vidH, fr.globalT, fr.scopeInfo.tStart, fr.scopeInfo.tEnd, fr.scopeInfo.scopeLegIdx, fr.scopeInfo.runners);
    pctx.restore();
  }
}

export function updateVideoMetaAndPreview(mapImg, mapCanvas) {
  const camMode = document.getElementById('selVidCam')?.value || 'leg_fixed';
  const aspect = document.getElementById('selVidAspect')?.value || '16:9';
  const speedSel = document.getElementById('selVidSpeed')?.value || '30';
  const customWrap = document.getElementById('vidSpeedCustomWrap');
  if (customWrap) customWrap.classList.toggle('hidden', speedSel !== 'custom');

  const speed = getVideoSpeed();
  const zoomMul = getVideoZoomMul();
  const outroHold = !!document.getElementById('chkVidOutro')?.checked;

  const lblZoom = document.getElementById('lblVidZoom');
  const valZoom = document.getElementById('valVidZoom');
  const rngZoom = document.getElementById('rngVidZoom');
  const zoomRow = document.getElementById('vidZoomRow');
  if (lblZoom) lblZoom.textContent = t(state.lang, camMode === 'follow' ? 'vid.zoomFollow' : 'vid.zoomMax');
  if (valZoom) valZoom.textContent = `${zoomMul.toFixed(1)}×`; // Multiplier ONLY (no meter width)
  const zoomDisabled = (camMode === 'full' || camMode === 'current');
  if (rngZoom) rngZoom.disabled = zoomDisabled;
  if (zoomRow) zoomRow.style.opacity = zoomDisabled ? '0.5' : '1';

  const estEl = document.getElementById('vidEstDuration');
  const scopeInfo = getVideoScopeInfo(state);
  if (estEl) {
    estEl.classList.remove('warn');
    if (!scopeInfo.ok) {
      estEl.textContent = t(state.lang, scopeInfo.reason === 'no_leg' ? 'est.needLeg' : 'est.noTrack');
    } else {
      const spanSec = scopeInfo.tEnd - scopeInfo.tStart;
      const runSec = Math.max(0.5, spanSec / speed);
      const totSec = runSec + (outroHold ? 2.0 : 0);
      const spdLbl = Number.isInteger(speed) ? `${speed}×` : `${speed.toFixed(1)}×`;
      const primary = getPrimaryRunner();
      const segName = scopeInfo.scopeLegIdx !== null && primary?.legs?.[scopeInfo.scopeLegIdx]
        ? `${state.lang === 'en' ? 'Leg ' : '分段 '}${escapeHtml(primary.legs[scopeInfo.scopeLegIdx].id)} `
        : (state.lang === 'en' ? 'Full ' : '全程 ');
      let html = `${t(state.lang, 'est.prefix')}<b>${fmtDurationCn(totSec, state.lang)}</b> (${segName}${fmtTime(spanSec)} @ ${spdLbl}${outroHold ? (state.lang === 'en' ? ' + 2s overview' : ' + 2秒全景') : ''})`;
      if (totSec > 180) {
        estEl.classList.add('warn');
        html += `<div style="font-size:10.5px;margin-top:2px">${t(state.lang, 'est.warn', { dur: fmtDurationCn(totSec, state.lang) })}</div>`;
      }
      estEl.innerHTML = html;
    }
  }
  if (!state.videoExportActive) renderVideoPreviewFrame(mapImg, mapCanvas);
}

export function syncZoomFromMainMap(mapCanvas) {
  const scopeInfo = getVideoScopeInfo(state);
  if (!scopeInfo.ok || !mapCanvas) return;
  const aspect = document.getElementById('selVidAspect')?.value || '16:9';
  const quality = document.getElementById('selVidQuality')?.value || '720';
  const { vidW, vidH } = getVideoDims(aspect, quality);
  const rfz = scopeInfo.raceFitZoom(vidW, vidH);
  const rect = mapCanvas.getBoundingClientRect();
  const equivZ = state.zoom * Math.min(vidW / Math.max(200, rect.width || 800), vidH / Math.max(200, rect.height || 600));
  const mul = Math.max(1.0, Math.min(6.0, Math.round((equivZ / Math.max(1e-5, rfz)) * 10) / 10));
  const rng = document.getElementById('rngVidZoom');
  if (rng) rng.value = mul.toFixed(1);
  const camSel = document.getElementById('selVidCam');
  if (camSel && (camSel.value === 'full' || camSel.value === 'current')) camSel.value = 'follow';
  if (onNotify) onNotify(state.lang === 'en' ? `Synced zoom: ${mul.toFixed(1)}×` : `已同步当前倍率：${mul.toFixed(1)}×`);
}

export function cancelVideoExport() {
  videoExportAborted = true;
  if (activeRecorder && activeRecorder.state !== 'inactive') {
    try { activeRecorder.stop(); } catch (_) {}
  }
}

export function exportTrajectoryVideo(mapImg, mapCanvas, overrideOpts = null) {
  const stEl = document.getElementById('vidStatus');
  const pWrap = document.getElementById('vidProgressWrap');
  const pBar = document.getElementById('vidProgressBar');
  const pTxt = document.getElementById('vidProgressText');
  const btnGo = document.getElementById('btnExportVideo');
  const btnCancel = document.getElementById('btnCancelVideo');
  const prevCanvas = document.getElementById('vidPreviewCanvas');

  const showErr = msg => {
    if (stEl) { stEl.textContent = msg; stEl.classList.remove('hidden'); }
  };

  if (state.videoExportActive) return;
  if (!state.imgLoaded || !getVisibleRunners().length) {
    return showErr(state.lang === 'en' ? 'Load map and at least one track first.' : '请先载入地图与至少一条轨迹。');
  }
  if (typeof MediaRecorder === 'undefined' || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
    return showErr(state.lang === 'en' ? 'MediaRecorder not supported in this browser.' : '当前浏览器不支持离线视频录制，请使用新版 Chrome / Edge / Safari。');
  }
  const mime = pickVideoMime();
  if (mime === null) return showErr('No supported MP4/WebM encoder found.');

  const scope = overrideOpts?.scope || document.getElementById('selVidScope').value;
  const camMode = overrideOpts?.camMode || document.getElementById('selVidCam').value;
  const aspect = overrideOpts?.aspect || document.getElementById('selVidAspect').value;
  const quality = overrideOpts?.quality || document.getElementById('selVidQuality').value;
  const speed = Math.max(1, Math.min(2000, Number(overrideOpts?.speed || getVideoSpeed()) || 30));
  const zoomMul = Math.max(1.0, Math.min(6.0, Number(overrideOpts?.zoomMul || getVideoZoomMul()) || 2.4));
  const showHud = typeof overrideOpts?.showHud === 'boolean' ? overrideOpts.showHud : document.getElementById('chkVidHud').checked;
  const outroHold = typeof overrideOpts?.outroHold === 'boolean' ? overrideOpts.outroHold : !!document.getElementById('chkVidOutro')?.checked;

  const scopeInfo = getVideoScopeInfo(state, scope);
  if (!scopeInfo.ok) return showErr(t(state.lang, 'est.needLeg'));

  const { vidW, vidH } = getVideoDims(aspect, quality);
  const fullFitZoom = scopeInfo.fullFitZoom(vidW, vidH);
  const raceFitZoom = scopeInfo.raceFitZoom(vidW, vidH);
  const mainRect = mapCanvas ? mapCanvas.getBoundingClientRect() : null;
  const fps = 30;
  const bitrate = quality === '720' ? 3200000 : 6200000;
  const isMp4 = mime.includes('mp4');
  const ext = isMp4 ? '.mp4' : '.webm';

  const outroSec = outroHold ? 2.0 : 0;
  const runSec = Math.max(0.5, (scopeInfo.tEnd - scopeInfo.tStart) / speed);
  const durSec = runSec + outroSec;

  if (stEl) stEl.classList.add('hidden');
  if (pWrap) pWrap.classList.remove('hidden');
  if (btnGo) { btnGo.disabled = true; btnGo.style.opacity = '0.6'; }
  if (btnCancel) btnCancel.classList.remove('hidden');
  prevCanvas.width = aspect === '9:16' ? 180 : 320;
  prevCanvas.height = aspect === '9:16' ? 320 : 180;
  const prevCtx = prevCanvas.getContext('2d');

  const off = document.createElement('canvas');
  off.width = vidW; off.height = vidH;
  const ctx = off.getContext('2d');

  const legPlan = (camMode === 'leg_fixed' || camMode === 'leg_approach')
    ? buildLegShotPlan(scopeInfo.runners, state.course, vidW, vidH, raceFitZoom, zoomMul, speed)
    : null;
  const headingRefs = {};
  const initCam = computeTargetCam({
    state, runners: scopeInfo.runners, globalT: scopeInfo.tStart,
    camMode, vidW, vidH, zoomMul, fullFitZoom, raceFitZoom,
    fullCenterX: scopeInfo.fullCenterX, fullCenterY: scopeInfo.fullCenterY,
    scopeLegIdx: scopeInfo.scopeLegIdx, legPlan, mainRect,
  });

  let camX = initCam.x, camY = initCam.y, camZ = initCam.z;
  let activeShotKey = initCam.key;
  let transStart = 0, transDur = 0;
  let transFrom = { x: camX, y: camY, z: camZ };
  let transTo = { x: camX, y: camY, z: camZ };
  const isTripodMode = (camMode === 'leg_fixed' || camMode === 'leg_approach');
  const shotTransitions = [{ elapsed: 0, key: activeShotKey, x: camX, y: camY, z: camZ }];

  const stream = off.captureStream(fps);
  const recOpts = mime ? { mimeType: mime, videoBitsPerSecond: bitrate } : { videoBitsPerSecond: bitrate };
  let recorder;
  try { recorder = new MediaRecorder(stream, recOpts); }
  catch (e) {
    if (btnGo) { btnGo.disabled = false; btnGo.style.opacity = ''; }
    if (btnCancel) btnCancel.classList.add('hidden');
    if (pWrap) pWrap.classList.add('hidden');
    return showErr('Encoder error: ' + e.message);
  }

  const chunks = [];
  state.videoExportActive = true;
  videoExportAborted = false;
  activeRecorder = recorder;

  recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
  recorder.onstop = () => {
    state.videoExportActive = false;
    activeRecorder = null;
    try { stream.getTracks().forEach(tr => tr.stop()); } catch (_) {}
    if (btnGo) { btnGo.disabled = false; btnGo.style.opacity = ''; }
    if (btnCancel) btnCancel.classList.add('hidden');

    if (videoExportAborted || !chunks.length) {
      if (pWrap) pWrap.classList.add('hidden');
      showErr(videoExportAborted ? (state.lang === 'en' ? 'Export cancelled.' : '已取消录制。') : 'No video data recorded.');
      renderVideoPreviewFrame(mapImg, mapCanvas);
      return;
    }
    if (pBar) pBar.style.width = '100%';
    if (pTxt) pTxt.textContent = state.lang === 'en' ? 'Finalized!' : '封装完成！';

    const outMime = isMp4 ? 'video/mp4' : (mime || 'video/webm');
    const blob = new Blob(chunks, { type: outMime });
    if (activeVideoUrl) { try { URL.revokeObjectURL(activeVideoUrl); } catch (_) {} }
    activeVideoUrl = URL.createObjectURL(blob);

    const safeTitle = (state.course.title || 'O-Replay').replace(/[\\/:*?"<>|\s]+/g, '_');
    const primary = getPrimaryRunner();
    const segTag = scopeInfo.scopeLegIdx !== null && primary?.legs?.[scopeInfo.scopeLegIdx]
      ? ('_' + primary.legs[scopeInfo.scopeLegIdx].id.replace('→', '-')) : '';
    const pkTag = scopeInfo.runners.length > 1 ? '_PK' : '';
    const filename = `${safeTitle}${segTag}${pkTag}_${Math.round(speed)}x_${aspect.replace(':', 'x')}_${quality}p${ext}`;
    let fileObj = null;
    try { fileObj = new File([blob], filename, { type: outMime }); } catch (_) {}

    if (overrideOpts?.captureBlobForTest) {
      window.__lastExportedVideoBlob = blob;
    } else if (window.__lastExportedVideoBlob) {
      delete window.__lastExportedVideoBlob;
    }
    window.__lastExportedVideoInfo = {
      filename, mime: outMime, size: blob.size, vidW, vidH,
      durSec, runSec, outroSec, speed, zoomMul, camMode,
      runnerCount: scopeInfo.runners.length, shotTransitions,
    };

    if (!overrideOpts?.silent && onOpenModal) {
      onOpenModal({
        kind: 'video',
        filename, blob, url: activeVideoUrl, file: fileObj,
        title: `${state.lang === 'en' ? 'Video Ready' : '轨迹视频已生成'} (${vidW}×${vidH} ${ext.slice(1).toUpperCase()})`,
        hint: `${Math.round(speed)}× · ~${fmtDurationCn(durSec, state.lang)} · ${(blob.size / 1024 / 1024).toFixed(2)} MB`,
      });
    }
    if (stEl) {
      stEl.textContent = `${filename} (${(blob.size / 1024 / 1024).toFixed(2)} MB)`;
      stEl.classList.remove('hidden');
    }
    renderVideoPreviewFrame(mapImg, mapCanvas);
  };

  const tWall0 = performance.now();
  let lastWall = tWall0;
  recorder.start(250);

  function frame(now) {
    if (videoExportAborted) {
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch (_) {}
      return;
    }
    const elapsed = (now - tWall0) / 1000;
    const dt = Math.min(0.1, Math.max(0.001, (now - lastWall) / 1000));
    lastWall = now;

    const inOutro = (outroSec > 0 && elapsed > runSec);
    const progRun = Math.max(0, Math.min(1, elapsed / runSec));
    const globalT = inOutro ? scopeInfo.tEnd : (scopeInfo.tStart + progRun * (scopeInfo.tEnd - scopeInfo.tStart));

    const target = inOutro
      ? { x: scopeInfo.fullCenterX, y: scopeInfo.fullCenterY, z: fullFitZoom, key: 'outro', kind: 'outro' }
      : computeTargetCam({
          state, runners: scopeInfo.runners, globalT, camMode,
          vidW, vidH, zoomMul, fullFitZoom, raceFitZoom,
          fullCenterX: scopeInfo.fullCenterX, fullCenterY: scopeInfo.fullCenterY,
          scopeLegIdx: scopeInfo.scopeLegIdx, legPlan, mainRect,
        });

    if (isTripodMode && target.kind !== 'follow') {
      if (target.key !== activeShotKey) {
        transFrom = { x: camX, y: camY, z: camZ };
        transTo = { x: target.x, y: target.y, z: target.z };
        transStart = elapsed;
        transDur = target.kind === 'outro' ? 1.0 : (target.kind === 'approach' ? 0.90 : 0.85);
        activeShotKey = target.key;
        shotTransitions.push({ elapsed: Number(elapsed.toFixed(3)), key: activeShotKey, x: target.x, y: target.y, z: target.z });
      }
      if (transDur > 0 && (elapsed - transStart) < transDur) {
        const u = easeInOutCubic((elapsed - transStart) / transDur);
        camX = transFrom.x + (transTo.x - transFrom.x) * u;
        camY = transFrom.y + (transTo.y - transFrom.y) * u;
        camZ = transFrom.z + (transTo.z - transFrom.z) * u;
      } else {
        // Hard tripod lock: strictly 0 pixel drift inside the shot
        camX = transTo.x; camY = transTo.y; camZ = transTo.z;
      }
    } else if (target.kind === 'full' || target.kind === 'current') {
      camX = target.x; camY = target.y; camZ = target.z;
    } else {
      const dp = 1 - Math.exp(-dt * 4.0);
      const dz = 1 - Math.exp(-dt * 3.0);
      camX += (target.x - camX) * dp;
      camY += (target.y - camY) * dp;
      camZ += (target.z - camZ) * dz;
    }

    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(0, 0, vidW, vidH);
    ctx.save();
    ctx.translate(vidW / 2, vidH / 2);
    ctx.scale(camZ, camZ);
    ctx.translate(-camX, -camY);
    ctx.drawImage(mapImg, 0, 0, state.course.imgW, state.course.imgH);
    renderSceneOnContext(ctx, state, { globalTime: globalT, headingRefs });
    ctx.restore();

    if (showHud) {
      drawVideoHud(ctx, vidW, vidH, globalT, scopeInfo.tStart, scopeInfo.tEnd, scopeInfo.scopeLegIdx, scopeInfo.runners);
    }

    prevCtx.drawImage(off, 0, 0, prevCanvas.width, prevCanvas.height);

    const pct = Math.min(100, Math.round((elapsed / durSec) * 100));
    const rem = Math.max(0, Math.ceil(durSec - elapsed));
    if (pBar) pBar.style.width = `${pct}%`;
    if (pTxt) pTxt.textContent = `${pct}% · ~${rem}s · ${Math.round(speed)}× · ${isMp4 ? 'MP4 (H.264)' : 'WebM'}`;

    if (elapsed >= durSec) {
      try { if (recorder.state !== 'inactive') recorder.stop(); } catch (_) {}
      return;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
