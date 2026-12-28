// Bundle/demo loading, map/track/course importing, multi-GPX alignment & DP snapping.

import { t } from './i18n.js';
import { setStatus, showToast, isSafeImageSrc } from './dom-utils.js';
import { RUNNER_PALETTE, state, getPrimaryRunner } from '../core/state.js';
import {
  parseGpxXml, parsePpenOrIofXml, detectAndParseJson, parseOsimCourseJson,
} from '../core/parsers.js';
import { applyGpxAlignment, snapControlsToTrackDP, createDefaultAlignPins, transformAnchors } from '../core/align.js';
import { computeTrackStats, buildRunnerLegs, detectSlowZones } from '../core/metrics.js';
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
    const color = r.color || RUNNER_PALETTE[i % RUNNER_PALETTE.length];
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
  state.anchorsNeedMapRefit = false;
  state.hoveredPinIdx = -1;
  state.hoveredTrack = false;
  setOverprintVisible(true);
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
    r.track = res.track;
    if (!fast) {
      r.slowZones = detectSlowZones(res.track, res.scalePxPerM);
      r.meta = computeTrackStats(res.track);
      if (r.controls?.length >= 2) {
        try {
          const snap = snapControlsToTrackDP(r.controls, r.track);
          r.controls = snap.matchedControls;
          r.legs = buildRunnerLegs(r.track, r.controls, res.scalePxPerM);
        } catch (_) {}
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
    if (state.runners.length >= 5) { showToast('Max 5 runners'); break; }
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
            rr.color = RUNNER_PALETTE[0];
            rr.visible = true;
            rr.slowZones = detectSlowZones(rr.track, rr.scalePxPerM || state.course.scalePxPerM);
            state.runners = [rr];
            state.primaryRunnerIdx = 0;
            state.selectedLegIdx = null;
            setOverprintVisible(true);
          } else {
            rr.color = RUNNER_PALETTE[state.runners.length % RUNNER_PALETTE.length];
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
        const gpx = parseGpxXml(text, cleanName);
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
          color: RUNNER_PALETTE[idx % RUNNER_PALETTE.length],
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
        if (state.runners.length === 1) state.primaryRunnerIdx = 0;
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
          setStatus('importStatus', `GPX (${state.runners.length}/5): ${f.name} (${gpx.enu.length} pts)`);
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
    const res = snapControlsToTrackDP(fixed, p.track);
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
        const sr = snapControlsToTrackDP(fixed, r.track);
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
