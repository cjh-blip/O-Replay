// Shared state & formatting helpers for O-Replay

export const MAX_RUNNERS = 30;
export const RUNNER_PALETTE = [
  '#dc2626', '#2563eb', '#16a34a', '#9333ea', '#ea580c',
  '#0891b2', '#db2777', '#4f46e5', '#0d9488', '#ca8a04',
  '#b91c1c', '#1d4ed8', '#15803d', '#7e22ce', '#c2410c',
  '#0284c7', '#be185d', '#65a30d', '#334155', '#e11d48',
];

function hslToHex(h, s, l) {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) { r = c; g = x; }
  else if (hp < 2) { r = x; g = c; }
  else if (hp < 3) { g = c; b = x; }
  else if (hp < 4) { g = x; b = c; }
  else if (hp < 5) { r = x; b = c; }
  else { r = c; b = x; }
  const m = ln - c / 2;
  const toHex = v => Math.round((v + m) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function getRunnerColor(idx) {
  const i = Math.max(0, Math.floor(idx || 0));
  if (i < RUNNER_PALETTE.length) return RUNNER_PALETTE[i];
  const hue = (i * 137.508) % 360;
  return hslToHex(hue, 76, 42);
}

export const state = {
  lang: 'zh',
  course: {
    title: 'O-Replay',
    titleEn: 'O-Replay',
    subtitle: '',
    subtitleEn: '',
    scale: 10000,
    mapWidthM: 2000,
    mapHeightM: 2000,
    imgW: 2048,
    imgH: 2048,
    scalePxPerM: 1.024,
    courseDist: 0,
    drawOverprint: true,
    hasDualMap: false,
    controls: [],
    marked: [],
  },
  runners: [],          // Up to 30 runner objects
  primaryRunnerIdx: 0,
  pkSyncMode: 'race',   // 'race' | 'leg'
  pkBoardCollapsed: false,
  currentTime: 0,
  playing: false,
  speed: 20,
  viewMode: 'full',     // 'full' | 'follow' | 'A' | 'B' | 'custom'
  colorMode: 'auto',    // 'auto' | 'runner' | 'pace' | 'hr'
  trailMode: 'full',    // 'full' | 'progress' | 'comet'
  showOverprint: true,
  showSlowZones: true,
  showSplitLabels: true,
  showStraightRef: true,
  showRunnerTag: true,
  tagMode: 'smart',     // 'smart' | 'focus' | 'all' | 'off'
  hoveredRunnerId: null,
  selectedLegIdx: null,
  sortBy: 'order',
  lineWidth: 4.2,
  trackOpacity: 0.85,
  arrowScale: 1.0,
  overprintScale: 1.0,
  camX: 1024,
  camY: 1024,
  zoom: 0.4,
  followZoom: 1.0,
  liveZoomMax: 2.6,
  _cancelLiveTrans: false,
  targetCamX: null,
  targetCamY: null,
  targetZoom: null,
  activeTab: 'legs',
  isFullscreen: false,
  pickMode: null,       // null | 'anchor' | 'course'
  alignMode: false,     // true when dragging track/pins directly on map
  alignSubMode: 'move', // 'move' (translate track) | 'grab' (click-drag track to pull new pin)
  anchorsNeedMapRefit: false,
  hoveredPinIdx: -1,
  hoveredTrack: false,
  customAnchors: [],    // [{ map, id, x, y, e, n, idx, t }]
  draftControls: [],    // [{ id, x, y, map }]
  pendingGpx: null,     // parsed GPX object awaiting alignment
  receiptRows: [],      // [{ id, code, kind, cumSec, legSec, anomaly }]
  receiptStartClock: '',
  receiptTimeOffset: 0,
  receiptTrimToRace: true,
  receiptPreviewPts: [], // [{ id, x, y }] cyan beads previewing clock offset on map
  mapSrc: '',
  imgLoaded: false,
  videoExportActive: false,
};

export function getPrimaryRunner() {
  if (!state.runners.length) return null;
  const idx = Math.max(0, Math.min(state.runners.length - 1, state.primaryRunnerIdx));
  return state.runners[idx];
}

export function getVisibleRunners() {
  return state.runners.filter(r => r.visible && r.track && r.track.length >= 2);
}

export function getUiScale() {
  return Math.max(0.85, (state.course.imgW || 1920) / 1920);
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function fmtDurationCn(sec, lang = 'zh') {
  const s = Math.max(0, Math.round(sec || 0));
  if (lang === 'en') {
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60), r = s % 60;
    return r ? `${m}m ${r}s` : `${m}m`;
  }
  if (s < 60) return `${s}秒`;
  const m = Math.floor(s / 60), r = s % 60;
  if (m < 60) return r ? `${m}分${r}秒` : `${m}分钟`;
  const h = Math.floor(m / 60), rm = m % 60;
  return `${h}小时${rm}分${r ? r + '秒' : ''}`;
}

export function fmtPaceFromSpeed(mps) {
  if (!mps || mps < 0.25) return '--';
  const spk = 1000 / mps;
  if (spk > 1800) return '>30\'00"';
  const totalS = Math.round(spk);
  return `${Math.floor(totalS / 60)}'${String(totalS % 60).padStart(2, '0')}"`;
}

export function fmtPaceFromSec(spk) {
  if (!spk || spk <= 0 || spk > 1800) return '--';
  const totalS = Math.round(spk);
  return `${Math.floor(totalS / 60)}'${String(totalS % 60).padStart(2, '0')}"`;
}

export function getTrackIndexAtTime(track, t) {
  if (!track || !track.length) return 0;
  let lo = 0, hi = track.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (track[mid][2] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function getInterpolatedState(track, t) {
  if (!track || !track.length) return { idx: 0, pt: [0, 0, 0, 0, 0, 0, 0, 0, 0], pos: [0, 0] };
  if (t <= track[0][2]) return { idx: 0, pt: track[0], pos: [track[0][0], track[0][1]] };
  const last = track[track.length - 1];
  if (t >= last[2]) return { idx: track.length - 1, pt: last, pos: [last[0], last[1]] };
  const idx = getTrackIndexAtTime(track, t);
  const p1 = track[idx - 1], p2 = track[idx];
  const dt = p2[2] - p1[2];
  const f = dt > 0 ? (t - p1[2]) / dt : 0;
  if (p1[8] !== p2[8]) {
    const ch = f < 0.5 ? p1 : p2;
    return { idx, pt: ch, pos: [ch[0], ch[1]] };
  }
  const x = p1[0] + (p2[0] - p1[0]) * f;
  const y = p1[1] + (p2[1] - p1[1]) * f;
  return {
    idx,
    pos: [x, y],
    pt: [
      x, y, t,
      p1[3] + (p2[3] - p1[3]) * f,
      p1[4] + (p2[4] - p1[4]) * f,
      p1[5] + (p2[5] - p1[5]) * f,
      Math.round(p1[6] + (p2[6] - p1[6]) * f),
      Math.round(p1[7] + (p2[7] - p1[7]) * f),
      p2[8]
    ]
  };
}

export function getHeadingAtTime(track, t, headingRef = null) {
  const prevH = headingRef ? (headingRef.val || 0) : 0;
  if (!track || track.length < 2) return prevH;
  const curIdx = getTrackIndexAtTime(track, t);
  const minMove = 4.0 * getUiScale();
  for (let k = 1; k <= 16; k++) {
    const a = Math.max(0, curIdx - k);
    const b = Math.min(track.length - 1, curIdx + k);
    const p0 = track[a], p1 = track[b];
    if (p0[8] !== p1[8]) continue;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1];
    if (Math.hypot(dx, dy) >= minMove) {
      const target = Math.atan2(dy, dx);
      let diff = target - prevH;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      const nextH = prevH + (Math.abs(diff) > 1.8 ? diff : diff * 0.45);
      if (headingRef) headingRef.val = nextH;
      return nextH;
    }
  }
  return prevH;
}

export function getLegAtTime(runner, t) {
  if (!runner || !runner.legs || !runner.legs.length) {
    return { leg: { id: runner && runner.track?.length ? 'ALL' : '--', map: 'A' }, index: -1 };
  }
  for (let i = 0; i < runner.legs.length; i++) {
    const L = runner.legs[i];
    if (t >= L.t1 && t <= L.t2) return { leg: L, index: i };
  }
  if (t < runner.legs[0].t1) return { leg: runner.legs[0], index: 0 };
  return { leg: runner.legs[runner.legs.length - 1], index: runner.legs.length - 1 };
}

/**
 * Map global timeline clock -> specific runner's track time.
 * In 'leg' sync mode with a selected leg, every runner starts that leg simultaneously!
 */
export function getRunnerTimeAtGlobal(runner, globalT, selectedLegIdx, pkSyncMode) {
  const primary = getPrimaryRunner();
  if (!runner || !runner.track || !runner.track.length) return 0;
  const maxT = runner.meta?.total_time || runner.track[runner.track.length - 1][2] || 0;
  if (pkSyncMode === 'leg' && selectedLegIdx !== null && primary?.legs?.[selectedLegIdx] && runner.legs?.[selectedLegIdx]) {
    const pLeg = primary.legs[selectedLegIdx];
    const rLeg = runner.legs[selectedLegIdx];
    const elapsed = Math.max(0, globalT - pLeg.t1);
    return Math.min(rLeg.t2, rLeg.t1 + elapsed);
  }
  return Math.max(0, Math.min(maxT, globalT));
}

export function getGlobalMaxTime() {
  const vis = getVisibleRunners();
  if (!vis.length) return 0;
  if (state.pkSyncMode === 'leg' && state.selectedLegIdx !== null) {
    const primary = getPrimaryRunner();
    const pLeg = primary?.legs?.[state.selectedLegIdx];
    if (pLeg) {
      let maxDt = pLeg.missed ? 0 : pLeg.dt;
      for (const r of vis) {
        const rL = r.legs?.[state.selectedLegIdx];
        if (rL && !rL.missed) maxDt = Math.max(maxDt, rL.dt);
      }
      return pLeg.t1 + maxDt;
    }
  }
  return Math.max(...vis.map(r => r.meta?.total_time || r.track[r.track.length - 1][2] || 0));
}
