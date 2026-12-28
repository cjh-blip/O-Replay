// Map viewport camera controls, canvas drawing, pan/zoom/pick interactions & profile drag-to-seek.

import { state, getPrimaryRunner, getVisibleRunners, getGlobalMaxTime } from '../core/state.js';
import { renderSceneOnContext, drawMainMapViewfinder } from '../render/scene-renderer.js';
import { getCurrentVideoFrameRect } from '../export/video-export.js';
import { showToast } from './dom-utils.js';

export function fitBox(mapCanvas, x0, y0, x1, y1, instant = false) {
  const rect = mapCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const bw = Math.max(40, x1 - x0), bh = Math.max(40, y1 - y0);
  const z = Math.min(rect.width / bw, rect.height / bh) * 0.94;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (instant) {
    state.camX = cx; state.camY = cy; state.zoom = z;
    state.targetCamX = null; state.targetCamY = null; state.targetZoom = null;
  } else {
    state.targetCamX = cx; state.targetCamY = cy; state.targetZoom = z;
  }
}

export function applyViewPreset(mapCanvas, mode, instant = false) {
  state.viewMode = mode;
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
  if (mode === 'full') document.getElementById('btnViewFull')?.classList.add('active');
  if (mode === 'follow') document.getElementById('btnViewFollow')?.classList.add('active');

  if (mode === 'full') {
    const iw = state.course.imgW || 2048, ih = state.course.imgH || 2048;
    const vis = getVisibleRunners();
    if (!vis.length) return fitBox(mapCanvas, 0, 0, iw, ih, instant);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of vis) for (const p of r.track) {
      x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]);
      x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    }
    for (const c of state.course.controls || []) {
      x0 = Math.min(x0, c.x); y0 = Math.min(y0, c.y);
      x1 = Math.max(x1, c.x); y1 = Math.max(y1, c.y);
    }
    const pad = Math.max(60, Math.max(x1 - x0, y1 - y0) * 0.08);
    fitBox(mapCanvas, Math.max(0, x0 - pad), Math.max(0, y0 - pad), Math.min(iw, x1 + pad), Math.min(ih, y1 + pad), instant);
  }
}

export function drawMap(mapCanvas, mapCtx, mapImg) {
  const rect = mapCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(rect.width * dpr), ch = Math.round(rect.height * dpr);
  if (mapCanvas.width !== cw || mapCanvas.height !== ch) { mapCanvas.width = cw; mapCanvas.height = ch; }
  mapCtx.save();
  mapCtx.scale(dpr, dpr);
  mapCtx.fillStyle = '#e2e8f0';
  mapCtx.fillRect(0, 0, rect.width, rect.height);
  if (state.imgLoaded) {
    mapCtx.translate(rect.width / 2, rect.height / 2);
    mapCtx.scale(state.zoom, state.zoom);
    mapCtx.translate(-state.camX, -state.camY);
    mapCtx.drawImage(mapImg, 0, 0, state.course.imgW, state.course.imgH);
    renderSceneOnContext(mapCtx, state, { globalTime: state.currentTime });
    if (state.activeTab === 'export' && document.getElementById('chkVidFrameBox')?.checked && getVisibleRunners().length) {
      const fr = getCurrentVideoFrameRect(mapCanvas);
      drawMainMapViewfinder(mapCtx, fr, state.zoom, state.lang);
    }
  }
  mapCtx.restore();
}

export function screenToWorld(mapCanvas, cx, cy) {
  const rect = mapCanvas.getBoundingClientRect();
  return [
    state.camX + (cx - rect.left - rect.width / 2) / state.zoom,
    state.camY + (cy - rect.top - rect.height / 2) / state.zoom,
  ];
}

export function setPickMode(m) {
  state.pickMode = m;
  const wrap = document.getElementById('mapWrap');
  const ban = document.getElementById('pickBanner');
  wrap.classList.toggle('picking', !!m);
  if (!m) { ban.classList.add('hidden'); return; }
  ban.classList.remove('hidden');
  ban.textContent = m === 'anchor'
    ? (state.lang === 'en' ? 'Click map to place anchor at current playback time (Esc to exit)' : '点击地图放置对齐锚点（对应当前时间轴，Esc 退出）')
    : (state.lang === 'en' ? 'Tap controls in order S → 1 → 2 → … (Esc to stop)' : '按顺序点选地图点标 S → 1 → 2 → …（Esc 结束）');
}

export function bindMapInteractions(mapCanvas, hooks) {
  let dragging = false, dX = 0, dY = 0, cX0 = 0, cY0 = 0;

  mapCanvas.addEventListener('pointerdown', e => {
    if (state.pickMode === 'anchor') {
      const refGpx = state.pendingGpx || state.runners.find(r => r._gpxRaw)?._gpxRaw;
      if (!refGpx) { setPickMode(null); showToast('Import GPX first'); return; }
      const [wx, wy] = screenToWorld(mapCanvas, e.clientX, e.clientY);
      const curT = state.currentTime;
      let idx = 0;
      for (let i = 0; i < refGpx.ts.length; i++) {
        if (refGpx.ts[i] >= curT) { idx = i; break; }
        idx = i;
      }
      const idInp = document.getElementById('inpAnchorId');
      const id = idInp.value.trim() || String(state.customAnchors.length);
      state.customAnchors.push({
        map: document.getElementById('selAnchorMap')?.value || 'A',
        id, x: wx, y: wy,
        e: refGpx.enu[idx][0], n: refGpx.enu[idx][1],
        idx, t: refGpx.ts[idx],
      });
      idInp.value = id === 'S' ? '1' : (/^\d+$/.test(id) ? String(+id + 1) : '');
      setPickMode(null);
      hooks.onAnchorAdded?.(id);
      return;
    }
    if (state.pickMode === 'course') {
      const [wx, wy] = screenToWorld(mapCanvas, e.clientX, e.clientY);
      const n = state.draftControls.length;
      const id = n === 0 ? 'S' : String(n);
      state.draftControls.push({ id, code: id, kind: n === 0 ? 'start' : 'control', map: 'A', x: wx, y: wy });
      document.getElementById('dpStatus').textContent = `${state.draftControls.length} controls drafted (click Auto-Snap when done)`;
      return;
    }
    dragging = true; dX = e.clientX; dY = e.clientY; cX0 = state.camX; cY0 = state.camY;
    state.targetCamX = null; state.targetCamY = null; state.targetZoom = null;
    if (state.viewMode === 'follow') { state.viewMode = 'custom'; document.getElementById('btnViewFollow')?.classList.remove('active'); }
    mapCanvas.setPointerCapture(e.pointerId);
  });

  mapCanvas.addEventListener('pointermove', e => {
    if (!dragging) return;
    state.camX = cX0 - (e.clientX - dX) / state.zoom;
    state.camY = cY0 - (e.clientY - dY) / state.zoom;
  });
  mapCanvas.addEventListener('pointerup', () => { dragging = false; });
  mapCanvas.addEventListener('pointercancel', () => { dragging = false; });

  mapCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    const before = screenToWorld(mapCanvas, e.clientX, e.clientY);
    state.zoom = Math.max(0.12, Math.min(8, state.zoom * factor));
    const after = screenToWorld(mapCanvas, e.clientX, e.clientY);
    state.camX += before[0] - after[0];
    state.camY += before[1] - after[1];
    state.targetCamX = null; state.targetCamY = null; state.targetZoom = null;
  }, { passive: false });
}

export function bindProfileInteractions(profileCanvas, onSeek) {
  let scrubbing = false;
  const seekAt = clientX => {
    const rect = profileCanvas.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    state.currentTime = f * getGlobalMaxTime();
    onSeek?.();
  };
  profileCanvas.addEventListener('pointerdown', e => {
    scrubbing = true;
    try { profileCanvas.setPointerCapture(e.pointerId); } catch (_) {}
    seekAt(e.clientX);
  });
  profileCanvas.addEventListener('pointermove', e => {
    if (!scrubbing) return;
    seekAt(e.clientX);
  });
  profileCanvas.addEventListener('pointerup', () => { scrubbing = false; });
  profileCanvas.addEventListener('pointercancel', () => { scrubbing = false; });
}
