// O-Replay thin application orchestrator (wires core, render, export, ui & integration modules).

import { t, applyI18n } from './ui/i18n.js';
import {
  showToast, setStatus, triggerDownload, openModal, closeModal, getLastModalPayload,
} from './ui/dom-utils.js';
import {
  MAX_RUNNERS, getRunnerColor, state, getPrimaryRunner, getVisibleRunners,
  getInterpolatedState, getRunnerTimeAtGlobal, getGlobalMaxTime,
} from './core/state.js';
import { parseOsimCourseJson, parseOsimReplayJson } from './core/parsers.js';
import { detectSlowZones } from './core/metrics.js';
import {
  buildLegShotPlan, resolveLegShotAtTime, easeInOutCubic, computeBounds,
} from './core/camera.js';
import {
  configureVideoExportHooks, getCurrentVideoFrameRect, renderVideoPreviewFrame,
  updateVideoMetaAndPreview, syncZoomFromMainMap, cancelVideoExport, exportTrajectoryVideo,
} from './export/video-export.js';
import { exportStaticTrackMapPng, buildOfflineHtmlString } from './export/static-export.js';
import { installOsimBridge, getLaunchParams } from './integration/osim-bridge.js';
import {
  configurePanelsContext, refreshAllViews, refreshProfileCanvas, updateHUD,
  renderPkPanel, setPkVisibilityPreset, selectLeg, clearSelectedLeg, switchTab,
} from './ui/panels.js';
import {
  fitBox, applyViewPreset, zoomViewportBy, drawMap, setPickMode, bindMapInteractions, bindProfileInteractions,
} from './ui/viewport.js';
import {
  loadBundle, loadQingshilingDemo, realignAllGpxRunners,
  importMapFile, importTrackFiles, importCourseFile, resetToBlank, runDpSnapOnRunners,
  setAlignMode, setAlignSubMode, resetGpxAlignment, nudgeGpxAlignment, updateAlignUi, handleDroppedFiles,
  parseAndLoadReceipt, syncReceiptClockOffset, autoEstimateReceiptOffset, applyReceiptAlignment,
  renderReceiptTable, updateGpxClockInfo, updateOffsetHintLabel, refreshReceiptPreviewPts,
} from './ui/importers.js';
import {
  VISION_PROVIDERS, preprocessReceiptImage, runLocalTesseractOcr, runAiVisionOcr,
} from './ui/receipt-ocr.js';

const mapCanvas = document.getElementById('mapCanvas');
const mapCtx = mapCanvas.getContext('2d');
const profileCanvas = document.getElementById('profileCanvas');
const profileCtx = profileCanvas.getContext('2d');
const mapImg = new Image();

let lastPreviewSig = '';
let lastPreviewTs = 0;
let lastTs = performance.now();

// Live Camera v2.1 tripod state
let lastViewMode = state.viewMode;
let livePlanSig = '';
let liveShotPlan = null;
let liveShotKey = null;
let liveTransFrom = null;
let liveTransTo = null;
let liveTransStart = 0;
let liveTransDur = 750;

function tick(now) {
  const dt = Math.min(0.1, (now - lastTs) / 1000);
  lastTs = now;
  const maxT = getGlobalMaxTime();
  if (state.playing && maxT > 0) {
    state.currentTime += dt * state.speed;
    if (state.currentTime >= maxT) {
      state.currentTime = maxT;
      state.playing = false;
      document.getElementById('btnPlayPause').innerHTML = `▶ <span data-i18n="btn.play">${t(state.lang, 'btn.play')}</span>`;
    }
    updateHUD();
    refreshProfileCanvas();
  }
  if (state._cancelLiveTrans) {
    liveTransFrom = null;
    liveTransTo = null;
    state._cancelLiveTrans = false;
  }
  if (lastViewMode !== state.viewMode) {
    lastViewMode = state.viewMode;
    liveShotKey = null;
    liveTransFrom = null;
    liveTransTo = null;
    livePlanSig = '';
  }
  if (state.viewMode === 'follow') {
    const p = getPrimaryRunner();
    if (p) {
      const pt = getRunnerTimeAtGlobal(p, state.currentTime, state.selectedLegIdx, state.pkSyncMode);
      const cur = getInterpolatedState(p.track, pt);
      state.targetCamX = cur.pos[0];
      state.targetCamY = cur.pos[1];
      state.targetZoom = state.followZoom;
    }
  } else if (state.viewMode === 'leg_fixed' || state.viewMode === 'leg_approach') {
    const vis = getVisibleRunners();
    const p = getPrimaryRunner();
    const rect = mapCanvas.getBoundingClientRect();
    if (p && p.legs?.length && rect.width > 40 && rect.height > 40) {
      const ordered = [p, ...vis.filter(r => r !== p)];
      const zMax = Math.max(1.0, Math.min(6.0, state.liveZoomMax || 2.6));
      const sig = `${Math.round(rect.width)}x${Math.round(rect.height)}|${ordered.map(r => `${r.id}:${r.legs?.length || 0}`).join(',')}|${state.course.imgW}x${state.course.imgH}|${zMax.toFixed(2)}`;
      if (sig !== livePlanSig || !liveShotPlan) {
        const rb = computeBounds(ordered, state.course, null);
        const rfz = Math.min(rect.width / Math.max(10, rb[2] - rb[0]), rect.height / Math.max(10, rb[3] - rb[1]));
        liveShotPlan = buildLegShotPlan(ordered, state.course, rect.width, rect.height, rfz, zMax, null);
        livePlanSig = sig;
      }
      const pt = getRunnerTimeAtGlobal(p, state.currentTime, state.selectedLegIdx, state.pkSyncMode);
      const shot = resolveLegShotAtTime(p, pt, state.viewMode, state.selectedLegIdx, liveShotPlan);
      if (shot && shot.key !== liveShotKey) {
        liveTransFrom = { x: state.camX, y: state.camY, z: state.zoom };
        liveTransTo = { x: shot.cam.x, y: shot.cam.y, z: shot.cam.z };
        liveTransStart = now;
        liveTransDur = liveShotKey === null ? 550 : 750;
        liveShotKey = shot.key;
        state.targetCamX = null;
        state.targetCamY = null;
        state.targetZoom = null;
      }
      if (liveTransTo && liveTransFrom) {
        const u = Math.min(1, (now - liveTransStart) / liveTransDur);
        const e = easeInOutCubic(u);
        state.camX = liveTransFrom.x + (liveTransTo.x - liveTransFrom.x) * e;
        state.camY = liveTransFrom.y + (liveTransTo.y - liveTransFrom.y) * e;
        state.zoom = liveTransFrom.z + (liveTransTo.z - liveTransFrom.z) * e;
        if (u >= 1) {
          state.camX = liveTransTo.x;
          state.camY = liveTransTo.y;
          state.zoom = liveTransTo.z;
          liveTransFrom = null;
          liveTransTo = null;
        }
      }
    }
  }
  if (state.targetCamX !== null) {
    const lerp = 0.16;
    state.camX += (state.targetCamX - state.camX) * lerp;
    state.camY += (state.targetCamY - state.camY) * lerp;
    state.zoom += (state.targetZoom - state.zoom) * lerp;
    if (
      Math.abs(state.targetCamX - state.camX) < 0.4 &&
      Math.abs(state.targetCamY - state.camY) < 0.4 &&
      Math.abs(state.targetZoom - state.zoom) < 0.002
    ) {
      state.camX = state.targetCamX;
      state.camY = state.targetCamY;
      state.zoom = state.targetZoom;
      if (state.viewMode !== 'follow') {
        state.targetCamX = null;
        state.targetCamY = null;
        state.targetZoom = null;
      }
    }
  }
  drawMap(mapCanvas, mapCtx, mapImg);

  if (state.activeTab === 'export' && state.imgLoaded && !state.videoExportActive && now - lastPreviewTs > 130) {
    const sig = [
      Math.round(state.currentTime * 10), state.selectedLegIdx, state.colorMode, state.trailMode,
      state.showOverprint ? 1 : 0, state.showSlowZones ? 1 : 0, state.showSplitLabels ? 1 : 0,
      state.showRunnerTag ? 1 : 0, state.tagMode, state.lineWidth, state.arrowScale, state.pkSyncMode,
      Math.round(state.camX), Math.round(state.camY), Math.round(state.zoom * 100),
      document.getElementById('selVidScope')?.value, document.getElementById('selVidCam')?.value,
      document.getElementById('selVidAspect')?.value, document.getElementById('rngVidZoom')?.value,
      document.getElementById('chkVidHud')?.checked ? 1 : 0, state.lang,
    ].join('|');
    if (sig !== lastPreviewSig) {
      lastPreviewSig = sig;
      lastPreviewTs = now;
      renderVideoPreviewFrame(mapImg, mapCanvas);
    }
  }
  requestAnimationFrame(tick);
}

function bindEvents() {
  configurePanelsContext({
    mapImg,
    mapCanvas,
    profileCanvas,
    profileCtx,
    fitBox: (x0, y0, x1, y1, instant) => fitBox(mapCanvas, x0, y0, x1, y1, instant),
    realignAllGpxRunners,
  });
  configureVideoExportHooks({
    onOpenModal: opts => openModal(opts),
    onNotify: msg => showToast(msg),
  });

  bindMapInteractions(mapCanvas, {
    onAnchorAdded: id => {
      realignAllGpxRunners();
      showToast(`Anchor ${id} added`);
    },
    onAlignDrag: () => realignAllGpxRunners({ fast: true }),
    onAlignCommit: () => realignAllGpxRunners({ fast: false }),
  });
  bindProfileInteractions(profileCanvas, () => {
    updateHUD();
    refreshProfileCanvas();
  });

  document.getElementById('btnLangToggle').addEventListener('click', () => {
    state.lang = state.lang === 'zh' ? 'en' : 'zh';
    applyI18n(state.lang);
    updateAlignUi();
    updateGpxClockInfo();
    updateOffsetHintLabel();
    renderReceiptTable();
    refreshAllViews();
  });
  document.querySelectorAll('.dock-tab').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // View controls
  document.getElementById('btnViewFull').addEventListener('click', () => applyViewPreset(mapCanvas, 'full', false));
  document.getElementById('btnViewLegFixed')?.addEventListener('click', () => applyViewPreset(mapCanvas, 'leg_fixed', false));
  document.getElementById('btnViewLegApproach')?.addEventListener('click', () => applyViewPreset(mapCanvas, 'leg_approach', false));
  document.getElementById('btnViewFollow').addEventListener('click', () => applyViewPreset(mapCanvas, 'follow', false));
  document.getElementById('btnZoomIn').addEventListener('click', () => zoomViewportBy(mapCanvas, 1.28));
  document.getElementById('btnZoomOut').addEventListener('click', () => zoomViewportBy(mapCanvas, 1 / 1.28));
  document.getElementById('btnResetView').addEventListener('click', () => applyViewPreset(mapCanvas, 'full', false));
  document.getElementById('btnMapFs').addEventListener('click', () => {
    const el = document.getElementById('mapWrap');
    if (!document.fullscreenElement) el.requestFullscreen?.();
    else document.exitFullscreen?.();
  });

  // Layer toggles
  document.getElementById('selColorMode').addEventListener('change', e => { state.colorMode = e.target.value; });
  document.getElementById('selTrailMode').addEventListener('change', e => { state.trailMode = e.target.value; });
  document.getElementById('chkOverprint').addEventListener('change', e => { state.showOverprint = e.target.checked; });
  document.getElementById('chkSlowZones').addEventListener('change', e => { state.showSlowZones = e.target.checked; });
  document.getElementById('chkSplitLabels').addEventListener('change', e => { state.showSplitLabels = e.target.checked; });
  document.getElementById('chkStraightRef').addEventListener('change', e => { state.showStraightRef = e.target.checked; });
  document.getElementById('selTagMode')?.addEventListener('change', e => {
    state.tagMode = e.target.value;
    state.showRunnerTag = e.target.value !== 'off';
  });

  document.getElementById('btnClearLeg').addEventListener('click', () => clearSelectedLeg());
  document.getElementById('selLegSort').addEventListener('change', e => { state.sortBy = e.target.value; refreshAllViews(); });

  // Playback
  document.getElementById('btnPlayPause').addEventListener('click', () => {
    const maxT = getGlobalMaxTime();
    if (!maxT) return;
    if (state.currentTime >= maxT) state.currentTime = 0;
    state.playing = !state.playing;
    document.getElementById('btnPlayPause').innerHTML = state.playing
      ? `⏸ <span data-i18n="btn.pause">${t(state.lang, 'btn.pause')}</span>`
      : `▶ <span data-i18n="btn.play">${t(state.lang, 'btn.play')}</span>`;
  });
  const setPlaybackSpeed = val => {
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) return;
    state.speed = Math.max(0.5, Math.min(1000, n));
  };
  document.getElementById('selPlaySpeed')?.addEventListener('change', e => {
    const customInp = document.getElementById('inpPlaySpeedCustom');
    if (e.target.value === 'custom') {
      customInp?.classList.remove('hidden');
      setPlaybackSpeed(customInp?.value || 60);
    } else {
      customInp?.classList.add('hidden');
      setPlaybackSpeed(e.target.value);
    }
  });
  document.getElementById('inpPlaySpeedCustom')?.addEventListener('input', e => {
    setPlaybackSpeed(e.target.value);
  });
  document.getElementById('rngScrub').addEventListener('input', e => {
    const maxT = getGlobalMaxTime();
    state.currentTime = (Number(e.target.value) / 1000) * maxT;
    updateHUD();
    refreshProfileCanvas();
  });

  // PK sync mode
  const setSync = mode => {
    state.pkSyncMode = mode;
    renderPkPanel();
    updateHUD();
    updateVideoMetaAndPreview(mapImg, mapCanvas);
  };
  document.getElementById('selPkSync').addEventListener('change', e => setSync(e.target.value));
  document.getElementById('btnSyncRace').addEventListener('click', () => setSync('race'));
  document.getElementById('btnSyncLeg').addEventListener('click', () => setSync('leg'));
  document.getElementById('btnAddPkRunner').addEventListener('click', () => {
    switchTab('import');
    document.getElementById('fileTrackInput').click();
  });
  document.getElementById('btnPkShowAll')?.addEventListener('click', () => setPkVisibilityPreset('all'));
  document.getElementById('btnPkTop5')?.addEventListener('click', () => setPkVisibilityPreset('top5'));
  document.getElementById('btnPkSolo')?.addEventListener('click', () => setPkVisibilityPreset('solo'));

  // Import & Align
  document.getElementById('inpRaceTitle').addEventListener('input', e => {
    state.course.title = e.target.value;
    document.getElementById('hdrTitle').textContent = e.target.value || 'O-Replay';
  });
  document.getElementById('fileMapInput').addEventListener('change', e => {
    importMapFile(mapImg, mapCanvas, e.target.files[0]);
    e.target.value = '';
  });
  document.getElementById('fileTrackInput').addEventListener('change', async e => {
    await importTrackFiles(mapImg, mapCanvas, Array.from(e.target.files || []));
    e.target.value = '';
  });
  document.getElementById('fileCourseInput').addEventListener('change', async e => {
    await importCourseFile(e.target.files[0]);
    e.target.value = '';
  });
  document.getElementById('btnLoadDemo').addEventListener('click', () => loadQingshilingDemo(mapImg, mapCanvas));
  document.getElementById('btnStartBlank').addEventListener('click', () => resetToBlank());

  document.getElementById('btnToggleAlign')?.addEventListener('click', () => setAlignMode(!state.alignMode));
  document.getElementById('btnAlignModeMove')?.addEventListener('click', () => setAlignSubMode('move'));
  document.getElementById('btnAlignModeGrab')?.addEventListener('click', () => setAlignSubMode('grab'));
  document.getElementById('btnResetAlign')?.addEventListener('click', () => resetGpxAlignment(mapCanvas));
  document.getElementById('btnAlignReset')?.addEventListener('click', () => resetGpxAlignment(mapCanvas));
  document.getElementById('btnAlignDone')?.addEventListener('click', () => setAlignMode(false));
  document.getElementById('btnRotL5')?.addEventListener('click', () => nudgeGpxAlignment({ rotateDeg: -5 }));
  document.getElementById('btnRotL1')?.addEventListener('click', () => nudgeGpxAlignment({ rotateDeg: -1 }));
  document.getElementById('btnRotR1')?.addEventListener('click', () => nudgeGpxAlignment({ rotateDeg: 1 }));
  document.getElementById('btnRotR5')?.addEventListener('click', () => nudgeGpxAlignment({ rotateDeg: 5 }));
  document.getElementById('btnScaleDn')?.addEventListener('click', () => nudgeGpxAlignment({ scaleFactor: 0.95 }));
  document.getElementById('btnScaleUp')?.addEventListener('click', () => nudgeGpxAlignment({ scaleFactor: 1.05 }));
  document.getElementById('btnQuickUploadMap')?.addEventListener('click', () => document.getElementById('fileMapInput')?.click());

  // Full-viewport drag-and-drop for map images, GPX, O-SIM JSON, .ppen, IOF XML
  const dropOverlay = document.getElementById('dropOverlay');
  let dragDepth = 0;
  const hasFiles = e => Array.from(e.dataTransfer?.types || []).includes('Files');
  window.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay?.classList.remove('hidden');
  });
  window.addEventListener('dragover', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
  });
  window.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay?.classList.add('hidden');
  });
  window.addEventListener('drop', async e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay?.classList.add('hidden');
    await handleDroppedFiles(mapImg, mapCanvas, e.dataTransfer.files);
  });

  document.getElementById('btnPickCoursePt').addEventListener('click', () => {
    if (state.alignMode) setAlignMode(false);
    setPickMode('course');
  });
  document.getElementById('btnClearCoursePts').addEventListener('click', () => {
    state.draftControls = [];
    document.getElementById('dpStatus').textContent = '';
  });
  document.getElementById('btnRunDpSnap').addEventListener('click', () => runDpSnapOnRunners());

  // Receipt OCR & clock-offset sync (multi-provider Vision OCR)
  let pendingOcrMode = 'local';
  const selProv = document.getElementById('selAiProvider');
  const inpBase = document.getElementById('inpAiBaseUrl');
  const inpKey = document.getElementById('inpGeminiKey');
  const inpMdl = document.getElementById('inpGeminiModel');

  const applyProviderUi = provKey => {
    const preset = VISION_PROVIDERS[provKey] || VISION_PROVIDERS.custom;
    if (inpBase) inpBase.classList.toggle('hidden', preset.protocol === 'gemini');
  };
  const savedProv = localStorage.getItem('oreplay_ai_provider') || (localStorage.getItem('oreplay_gemini_key') ? 'gemini' : 'zhipu');
  const savedPreset = VISION_PROVIDERS[savedProv] || VISION_PROVIDERS.zhipu;
  const savedBase = localStorage.getItem('oreplay_ai_baseurl') ?? savedPreset.baseUrl;
  const savedKey = localStorage.getItem('oreplay_ai_key') || localStorage.getItem('oreplay_gemini_key') || '';
  const savedMdl = localStorage.getItem('oreplay_ai_model') || savedPreset.model;
  if (selProv) selProv.value = savedProv;
  if (inpBase) inpBase.value = savedBase;
  if (inpKey) inpKey.value = savedKey;
  if (inpMdl) inpMdl.value = savedMdl;
  applyProviderUi(savedProv);

  selProv?.addEventListener('change', e => {
    const pk = e.target.value;
    const preset = VISION_PROVIDERS[pk] || VISION_PROVIDERS.custom;
    if (inpBase) inpBase.value = preset.baseUrl;
    if (inpMdl && preset.model) inpMdl.value = preset.model;
    applyProviderUi(pk);
  });
  document.getElementById('btnToggleGeminiKey')?.addEventListener('click', () => {
    document.getElementById('geminiKeyBox')?.classList.toggle('hidden');
  });
  document.getElementById('btnSaveGeminiKey')?.addEventListener('click', () => {
    const pk = selProv?.value || 'zhipu';
    const b = inpBase?.value.trim() || '';
    const k = inpKey?.value.trim() || '';
    const m = inpMdl?.value.trim() || '';
    localStorage.setItem('oreplay_ai_provider', pk);
    localStorage.setItem('oreplay_ai_baseurl', b);
    localStorage.setItem('oreplay_ai_key', k);
    localStorage.setItem('oreplay_ai_model', m);
    document.getElementById('geminiKeyBox')?.classList.add('hidden');
    showToast(state.lang === 'en' ? 'AI OCR settings saved locally' : '已保存到本地浏览器');
  });
  document.getElementById('btnClearGeminiKey')?.addEventListener('click', () => {
    localStorage.removeItem('oreplay_ai_key');
    localStorage.removeItem('oreplay_gemini_key');
    if (inpKey) inpKey.value = '';
    showToast(state.lang === 'en' ? 'Key cleared' : '已清除本地 Key');
  });
  document.getElementById('btnOcrLocal')?.addEventListener('click', () => {
    pendingOcrMode = 'local';
    document.getElementById('fileReceiptInput')?.click();
  });
  document.getElementById('btnOcrGemini')?.addEventListener('click', () => {
    const pk = selProv?.value || 'zhipu';
    const k = inpKey?.value.trim() || localStorage.getItem('oreplay_ai_key') || localStorage.getItem('oreplay_gemini_key') || '';
    if (!k && pk !== 'ollama') {
      document.getElementById('geminiKeyBox')?.classList.remove('hidden');
      showToast(state.lang === 'en' ? 'Configure AI Vision key first (or use Local OCR)' : '请先填写 AI 视觉模型 Key（支持智谱/千问/硅基/OpenAI/Gemini/Ollama）');
      return;
    }
    pendingOcrMode = 'ai';
    document.getElementById('fileReceiptInput')?.click();
  });
  document.getElementById('fileReceiptInput')?.addEventListener('change', async e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setStatus('receiptStatus', state.lang === 'en' ? 'Preprocessing receipt image...' : '正在增强热敏纸对比度...');
      const prep = await preprocessReceiptImage(file);
      let txt = '';
      if (pendingOcrMode === 'ai') {
        const pk = selProv?.value || 'zhipu';
        const preset = VISION_PROVIDERS[pk] || VISION_PROVIDERS.custom;
        const cfg = {
          protocol: preset.protocol,
          baseUrl: inpBase?.value.trim() || preset.baseUrl,
          apiKey: inpKey?.value.trim() || localStorage.getItem('oreplay_ai_key') || localStorage.getItem('oreplay_gemini_key') || '',
          model: inpMdl?.value.trim() || preset.model,
        };
        setStatus('receiptStatus', state.lang === 'en' ? `Running AI OCR (${cfg.model})...` : `正在调用 ${cfg.model} 识图...`);
        txt = await runAiVisionOcr(prep.rawBase64, prep.mimeType, cfg);
      } else {
        txt = await runLocalTesseractOcr(prep.processedDataUrl, msg => setStatus('receiptStatus', `OCR: ${msg}`));
      }
      const ta = document.getElementById('txtReceiptInput');
      if (ta) ta.value = txt;
      parseAndLoadReceipt(txt, document.getElementById('selReceiptMode')?.value || 'auto');
    } catch (err) {
      setStatus('receiptStatus', String(err.message || err));
    }
  });
  document.getElementById('btnParseReceipt')?.addEventListener('click', () => {
    const txt = document.getElementById('txtReceiptInput')?.value || '';
    parseAndLoadReceipt(txt, document.getElementById('selReceiptMode')?.value || 'auto');
  });
  document.getElementById('btnSyncClockOffset')?.addEventListener('click', () => syncReceiptClockOffset());
  document.getElementById('btnAutoOffset')?.addEventListener('click', () => autoEstimateReceiptOffset());
  const nudgeOff = delta => {
    const inp = document.getElementById('inpTimeOffset');
    const next = (Number(inp?.value) || 0) + delta;
    state.receiptTimeOffset = next;
    if (inp) inp.value = String(next);
    updateOffsetHintLabel();
    refreshReceiptPreviewPts();
  };
  document.getElementById('inpTimeOffset')?.addEventListener('input', e => {
    state.receiptTimeOffset = Number(e.target.value) || 0;
    updateOffsetHintLabel();
    refreshReceiptPreviewPts();
  });
  document.getElementById('btnOffM10')?.addEventListener('click', () => nudgeOff(-10));
  document.getElementById('btnOffM1')?.addEventListener('click', () => nudgeOff(-1));
  document.getElementById('btnOffP1')?.addEventListener('click', () => nudgeOff(1));
  document.getElementById('btnOffP10')?.addEventListener('click', () => nudgeOff(10));
  document.getElementById('chkTrimToRace')?.addEventListener('change', e => { state.receiptTrimToRace = e.target.checked; });
  document.getElementById('btnApplyReceiptAlign')?.addEventListener('click', () => applyReceiptAlignment());

  // Display tuning
  document.getElementById('rngLineW').addEventListener('input', e => {
    state.lineWidth = Number(e.target.value);
    document.getElementById('valLineW').textContent = `${state.lineWidth.toFixed(1)} px`;
  });
  document.getElementById('rngTrackOpacity')?.addEventListener('input', e => {
    state.trackOpacity = Number(e.target.value);
    document.getElementById('valTrackOpacity').textContent = `${Math.round(state.trackOpacity * 100)}%`;
  });
  document.getElementById('rngArrowSz').addEventListener('input', e => {
    state.arrowScale = Number(e.target.value);
    document.getElementById('valArrowSz').textContent = `${state.arrowScale.toFixed(2)}×`;
  });
  document.getElementById('rngOverprintSz')?.addEventListener('input', e => {
    state.overprintScale = Number(e.target.value);
    document.getElementById('valOverprintSz').textContent = `${state.overprintScale.toFixed(2)}×`;
  });
  document.getElementById('inpRunnerTag').addEventListener('input', e => {
    const p = getPrimaryRunner();
    if (p) { p.tag = e.target.value; renderPkPanel(); updateHUD(); }
  });

  // Video export controls
  ['selVidScope', 'selVidCam', 'selVidAspect', 'selVidQuality', 'selVidSpeed', 'chkVidHud', 'chkVidOutro', 'chkVidFrameBox'].forEach(id => {
    document.getElementById(id)?.addEventListener('change', () => updateVideoMetaAndPreview(mapImg, mapCanvas));
  });
  document.getElementById('inpVidSpeedCustom')?.addEventListener('input', () => updateVideoMetaAndPreview(mapImg, mapCanvas));
  document.getElementById('rngVidZoom')?.addEventListener('input', e => {
    state.liveZoomMax = Number(e.target.value) || 2.6;
    updateVideoMetaAndPreview(mapImg, mapCanvas);
  });
  document.getElementById('btnSyncExportFromPlay')?.addEventListener('click', () => {
    const camSel = document.getElementById('selVidCam');
    if (camSel && ['full', 'leg_fixed', 'leg_approach', 'follow'].includes(state.viewMode)) {
      camSel.value = state.viewMode;
    }
    const spdSel = document.getElementById('selVidSpeed');
    const spdCustom = document.getElementById('inpVidSpeedCustom');
    if (spdSel) {
      const optMatch = Array.from(spdSel.options).some(o => o.value === String(state.speed));
      if (optMatch) {
        spdSel.value = String(state.speed);
        spdCustom?.classList.add('hidden');
      } else {
        spdSel.value = 'custom';
        if (spdCustom) { spdCustom.value = String(state.speed); spdCustom.classList.remove('hidden'); }
      }
    }
    updateVideoMetaAndPreview(mapImg, mapCanvas);
    showToast(state.lang === 'en' ? 'Synced camera & speed from playback' : '已同步当前播放视角与倍速');
  });
  document.getElementById('btnSyncVidZoom')?.addEventListener('click', () => {
    syncZoomFromMainMap(mapCanvas);
    updateVideoMetaAndPreview(mapImg, mapCanvas);
  });
  document.getElementById('btnExportVideo').addEventListener('click', () => exportTrajectoryVideo(mapImg, mapCanvas));
  document.getElementById('btnCancelVideo').addEventListener('click', () => cancelVideoExport());

  // Static PNG export
  document.getElementById('btnExportStaticPng').addEventListener('click', () => {
    try {
      const clean = document.getElementById('chkStaticClean').checked;
      const out = exportStaticTrackMapPng(mapImg, clean);
      window.__lastStaticMap = { width: out.width, height: out.height, filename: out.filename, dataUrlLen: out.dataUrl.length };
      openModal({
        kind: 'png',
        title: `${state.lang === 'en' ? 'Track Map Ready' : '静态轨迹图已生成'} (${out.width}×${out.height})`,
        hint: out.filename,
        dataUrl: out.dataUrl,
        filename: out.filename,
      });
      setStatus('staticStatus', `${out.filename} (${out.width}×${out.height})`);
    } catch (err) {
      setStatus('staticStatus', String(err.message || err));
    }
  });

  // Offline single-file HTML export
  document.getElementById('btnExportOfflineHtml').addEventListener('click', async () => {
    try {
      let mapDataUrl = state.mapSrc;
      if (state.imgLoaded && !mapDataUrl.startsWith('data:')) {
        const c = document.createElement('canvas');
        c.width = state.course.imgW;
        c.height = state.course.imgH;
        c.getContext('2d').drawImage(mapImg, 0, 0);
        mapDataUrl = c.toDataURL('image/jpeg', 0.85);
      }
      const { html, filename } = await buildOfflineHtmlString(mapDataUrl);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      triggerDownload(url, filename, 1500);
      setStatus('htmlExportStatus', `${filename} (${(blob.size / 1024 / 1024).toFixed(2)} MB)`);
    } catch (err) {
      setStatus('htmlExportStatus', String(err.message || err));
    }
  });

  // Modal controls
  document.getElementById('btnCloseModal').addEventListener('click', closeModal);
  document.getElementById('btnModalClose2').addEventListener('click', closeModal);
  document.getElementById('btnModalDownload').addEventListener('click', () => {
    const p = getLastModalPayload();
    if (!p) return;
    if (p.kind === 'png') triggerDownload(p.dataUrl, p.filename);
    else if (p.url) triggerDownload(p.url, p.filename);
  });
  document.getElementById('btnModalShare').addEventListener('click', async () => {
    const p = getLastModalPayload();
    if (p?.file && navigator.share) {
      try { await navigator.share({ files: [p.file], title: p.filename }); } catch (_) {}
    }
  });

  // Keyboard shortcuts
  window.addEventListener('keydown', e => {
    if (e.code === 'Escape') {
      if (state.pickMode) setPickMode(null);
      else closeModal();
    } else if (e.code === 'Space' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      document.getElementById('btnPlayPause').click();
    }
  });

  // O-SIM postMessage bridge (origin-validated)
  installOsimBridge(async msg => {
    if (msg.courseJson) {
      const c = parseOsimCourseJson(msg.courseJson, state.course.imgW, state.course.imgH);
      Object.assign(state.course, c);
    }
    if (Array.isArray(msg.replayJsons) && msg.replayJsons.length) {
      state.runners = msg.replayJsons.slice(0, MAX_RUNNERS).map((obj, idx) => {
        const rr = parseOsimReplayJson(obj, state.course.imgW, state.course.imgH, state.course.mapWidthM, state.course.mapHeightM, `Runner ${idx + 1}`);
        rr.color = getRunnerColor(idx);
        rr.visible = true;
        rr.slowZones = detectSlowZones(rr.track, rr.scalePxPerM || state.course.scalePxPerM);
        return rr;
      });
      state.primaryRunnerIdx = 0;
    }
    if (msg.mapDataUrl || msg.mapUrl) {
      loadBundle(mapImg, mapCanvas, { course: state.course, runners: state.runners }, msg.mapDataUrl || msg.mapUrl);
    } else {
      refreshAllViews();
    }
  });
}

// Public debug / QA API
window.__OREPLAY__ = {
  state,
  switchTab,
  selectLeg,
  clearSelectedLeg,
  getCurrentVideoFrameRect: () => getCurrentVideoFrameRect(mapCanvas),
  exportTrajectoryVideo: opts => exportTrajectoryVideo(mapImg, mapCanvas, opts),
  exportStaticTrackMapPng: clean => exportStaticTrackMapPng(mapImg, clean),
  buildOfflineHtmlString: mapUrl => buildOfflineHtmlString(mapUrl),
  renderPkPanel,
  setPkVisibilityPreset,
  MAX_RUNNERS,
  setTagMode: mode => {
    const m = ['smart', 'focus', 'all', 'off'].includes(mode) ? mode : 'smart';
    state.tagMode = m;
    state.showRunnerTag = m !== 'off';
    const sel = document.getElementById('selTagMode');
    if (sel) sel.value = m;
  },
  setLang: lang => {
    state.lang = lang;
    applyI18n(lang);
    updateAlignUi();
    refreshAllViews();
  },
  loadQingshilingDemo: () => loadQingshilingDemo(mapImg, mapCanvas),
  importTrackFiles: files => importTrackFiles(mapImg, mapCanvas, files),
  importMapFile: file => importMapFile(mapImg, mapCanvas, file),
  resetToBlank: () => resetToBlank(),
  setAlignMode: enabled => setAlignMode(enabled),
  setAlignSubMode: m => setAlignSubMode(m),
  nudgeGpxAlignment: opts => nudgeGpxAlignment(opts),
  zoomViewportBy: (factor, cx, cy) => zoomViewportBy(mapCanvas, factor, cx, cy),
  applyViewPreset: (mode, instant) => applyViewPreset(mapCanvas, mode, instant),
  parseAndLoadReceipt: (txt, mode) => parseAndLoadReceipt(txt, mode),
  syncReceiptClockOffset: () => syncReceiptClockOffset(),
  autoEstimateReceiptOffset: () => autoEstimateReceiptOffset(),
  applyReceiptAlignment: () => applyReceiptAlignment(),
  realignAllGpxRunners: opts => realignAllGpxRunners(opts),
  refreshReceiptPreviewPts: () => refreshReceiptPreviewPts(),
  setPlaybackSpeed: v => {
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) state.speed = Math.max(0.5, Math.min(1000, n));
  },
};

// Boot
const lp = getLaunchParams();
if (lp.lang) state.lang = lp.lang;
applyI18n(state.lang);
bindEvents();
if (lp.blank) switchTab('import');
else loadQingshilingDemo(mapImg, mapCanvas);
if (lp.tab) switchTab(lp.tab);
requestAnimationFrame(tick);
