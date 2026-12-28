// Map viewport camera controls, canvas drawing, pan/zoom/pick interactions & profile drag-to-seek.

import { state, getPrimaryRunner, getVisibleRunners, getGlobalMaxTime } from '../core/state.js';
import { transformAnchors, findNearestTrackPoint } from '../core/align.js';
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
  if ((mode === 'leg_fixed' || mode === 'leg_approach')) {
    const p = getPrimaryRunner();
    if (!p || !p.legs?.length) {
      showToast(
        state.lang === 'en'
          ? 'Split legs required first (import course or tap-to-snap)'
          : '请先完成分段（导入路线或点图自动吸点）'
      );
      mode = 'full';
    }
  }
  state.viewMode = mode;
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
  if (mode === 'full') document.getElementById('btnViewFull')?.classList.add('active');
  if (mode === 'leg_fixed') document.getElementById('btnViewLegFixed')?.classList.add('active');
  if (mode === 'leg_approach') document.getElementById('btnViewLegApproach')?.classList.add('active');
  if (mode === 'follow') {
    document.getElementById('btnViewFollow')?.classList.add('active');
    state.followZoom = Math.max(0.12, Math.min(8, state.zoom || 1.0));
  }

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

export function zoomViewportBy(mapCanvas, factor, anchorClientX = null, anchorClientY = null) {
  const baseZ = state.viewMode === 'follow' ? (state.followZoom || state.zoom || 1.0) : (state.zoom || 1.0);
  const nextZ = Math.max(0.12, Math.min(8, baseZ * factor));
  if (state.viewMode === 'follow') {
    state.followZoom = nextZ;
    state.zoom = nextZ;
    state.targetZoom = nextZ;
    return;
  }
  if (anchorClientX !== null && anchorClientY !== null) {
    const before = screenToWorld(mapCanvas, anchorClientX, anchorClientY);
    state.zoom = nextZ;
    const after = screenToWorld(mapCanvas, anchorClientX, anchorClientY);
    state.camX += before[0] - after[0];
    state.camY += before[1] - after[1];
  } else {
    state.zoom = nextZ;
  }
  state.targetCamX = null;
  state.targetCamY = null;
  state.targetZoom = null;
  state._cancelLiveTrans = true;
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
  const hasScene = state.imgLoaded || state.runners.length > 0 || (state.course.controls?.length > 0) || (state.draftControls?.length > 0);
  if (hasScene) {
    mapCtx.translate(rect.width / 2, rect.height / 2);
    mapCtx.scale(state.zoom, state.zoom);
    mapCtx.translate(-state.camX, -state.camY);
    if (state.imgLoaded) {
      mapCtx.drawImage(mapImg, 0, 0, state.course.imgW, state.course.imgH);
    } else {
      const iw = state.course.imgW || 2048;
      const ih = state.course.imgH || 2048;
      mapCtx.fillStyle = '#ffffff';
      mapCtx.fillRect(0, 0, iw, ih);
      mapCtx.strokeStyle = '#e2e8f0';
      mapCtx.lineWidth = Math.max(1, 1 / Math.max(0.08, state.zoom));
      mapCtx.beginPath();
      for (let gx = 0; gx <= iw; gx += 128) { mapCtx.moveTo(gx, 0); mapCtx.lineTo(gx, ih); }
      for (let gy = 0; gy <= ih; gy += 128) { mapCtx.moveTo(0, gy); mapCtx.lineTo(iw, gy); }
      mapCtx.stroke();
      mapCtx.strokeStyle = '#cbd5e1';
      mapCtx.lineWidth = Math.max(2, 2 / Math.max(0.08, state.zoom));
      mapCtx.strokeRect(0, 0, iw, ih);
    }
    renderSceneOnContext(mapCtx, state, { globalTime: state.currentTime });
    if (state.activeTab === 'export' && document.getElementById('chkVidFrameBox')?.checked && getVisibleRunners().length) {
      const fr = getCurrentVideoFrameRect(mapCanvas);
      drawMainMapViewfinder(mapCtx, fr, state.zoom, state.lang);
    }
  } else {
    mapCtx.fillStyle = '#64748b';
    mapCtx.font = '600 14px system-ui, "Microsoft YaHei", sans-serif';
    mapCtx.textAlign = 'center';
    mapCtx.textBaseline = 'middle';
    mapCtx.fillText(
      state.lang === 'en'
        ? 'Drop map image + GPX / O-SIM JSON here, or use Import on the right'
        : '拖入比赛底图 + GPX / O-SIM JSON，或点击右侧按钮上传',
      rect.width / 2,
      rect.height / 2
    );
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
  let dragMode = null; // null | 'map' | 'pin' | 'track'
  let activePinIdx = -1;
  let newlySpawnedPin = false;
  let newlySpawnedPinId = '';
  let dX = 0, dY = 0, cX0 = 0, cY0 = 0;
  let wX0 = 0, wY0 = 0;
  let dragStartAnchors = null;
  let trackHit = null;
  let trackDragged = false;

  const hitTestPin = (clientX, clientY) => {
    const anchors = state.customAnchors || [];
    if (!anchors.length) return -1;
    const rect = mapCanvas.getBoundingClientRect();
    let bestIdx = -1;
    let bestDist = 20;
    for (let i = 0; i < anchors.length; i++) {
      const sx = rect.left + rect.width / 2 + (anchors[i].x - state.camX) * state.zoom;
      const sy = rect.top + rect.height / 2 + (anchors[i].y - state.camY) * state.zoom;
      const d = Math.hypot(clientX - sx, clientY - sy);
      if (d <= bestDist) { bestDist = d; bestIdx = i; }
    }
    return bestIdx;
  };

  const hitTestPrimaryGpxTrack = (clientX, clientY) => {
    const r = state.runners.find(x => x.source === 'gpx' && x.track?.length);
    if (!r) return null;
    const [wx, wy] = screenToWorld(mapCanvas, clientX, clientY);
    return findNearestTrackPoint(r.track, wx, wy, 15 / Math.max(0.08, state.zoom));
  };

  const nextPinId = () => {
    const used = new Set((state.customAnchors || []).map(a => a.id));
    for (let c = 67; c <= 90; c++) { // C..Z
      const ch = String.fromCharCode(c);
      if (!used.has(ch)) return ch;
    }
    let n = 1;
    while (used.has('P' + n)) n++;
    return 'P' + n;
  };

  mapCanvas.addEventListener('contextmenu', e => {
    if (!state.alignMode) return;
    const hit = hitTestPin(e.clientX, e.clientY);
    if (hit >= 0 && state.customAnchors.length > 2) {
      e.preventDefault();
      const removed = state.customAnchors.splice(hit, 1)[0];
      state.hoveredPinIdx = -1;
      hooks.onAlignCommit?.();
      showToast(state.lang === 'en' ? `Removed pin ${removed.id}` : `已删除图钉 ${removed.id}`);
    }
  });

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
      const id = idInp?.value.trim() || String(state.customAnchors.length);
      state.customAnchors.push({
        map: document.getElementById('selAnchorMap')?.value || 'A',
        id, x: wx, y: wy,
        e: refGpx.enu[idx][0], n: refGpx.enu[idx][1],
        idx, t: refGpx.ts[idx],
      });
      if (idInp) idInp.value = id === 'S' ? '1' : (/^\d+$/.test(id) ? String(+id + 1) : '');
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
    if (e.button === 0 && state.alignMode && state.customAnchors.length > 0) {
      const pinHit = hitTestPin(e.clientX, e.clientY);
      if (pinHit >= 0) {
        dragMode = 'pin';
        activePinIdx = pinHit;
        mapCanvas.style.cursor = 'grabbing';
        mapCanvas.setPointerCapture(e.pointerId);
        return;
      }
      const th = hitTestPrimaryGpxTrack(e.clientX, e.clientY);
      if (th) {
        if (state.alignSubMode === 'grab') {
          const refGpx = state.pendingGpx || state.runners.find(r => r._gpxRaw)?._gpxRaw;
          if (refGpx && refGpx.enu[th.idx]) {
            const id = nextPinId();
            state.customAnchors.push({
              map: 'A',
              id,
              x: th.x,
              y: th.y,
              e: refGpx.enu[th.idx][0],
              n: refGpx.enu[th.idx][1],
              idx: th.idx,
              t: refGpx.ts[th.idx] || 0,
            });
            dragMode = 'pin';
            activePinIdx = state.customAnchors.length - 1;
            newlySpawnedPin = true;
            newlySpawnedPinId = id;
            mapCanvas.style.cursor = 'grabbing';
            mapCanvas.setPointerCapture(e.pointerId);
            return;
          }
        }
        dragMode = 'track';
        trackHit = th;
        trackDragged = false;
        dX = e.clientX; dY = e.clientY;
        const [wx, wy] = screenToWorld(mapCanvas, e.clientX, e.clientY);
        wX0 = wx; wY0 = wy;
        dragStartAnchors = state.customAnchors.map(a => ({ ...a }));
        mapCanvas.style.cursor = 'grabbing';
        mapCanvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    dragMode = 'map'; dX = e.clientX; dY = e.clientY; cX0 = state.camX; cY0 = state.camY;
    state.targetCamX = null; state.targetCamY = null; state.targetZoom = null;
    if (state.viewMode === 'follow' || state.viewMode === 'leg_fixed' || state.viewMode === 'leg_approach') {
      state.viewMode = 'custom';
      document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
    }
    mapCanvas.setPointerCapture(e.pointerId);
  });

  mapCanvas.addEventListener('pointermove', e => {
    if (dragMode === 'pin' && activePinIdx >= 0 && state.customAnchors[activePinIdx]) {
      const [wx, wy] = screenToWorld(mapCanvas, e.clientX, e.clientY);
      state.customAnchors[activePinIdx].x = wx;
      state.customAnchors[activePinIdx].y = wy;
      hooks.onAlignDrag?.();
      return;
    }
    if (dragMode === 'track' && dragStartAnchors) {
      if (!trackDragged && Math.hypot(e.clientX - dX, e.clientY - dY) < 4) return;
      trackDragged = true;
      const [wx, wy] = screenToWorld(mapCanvas, e.clientX, e.clientY);
      state.customAnchors = transformAnchors(dragStartAnchors, { dx: wx - wX0, dy: wy - wY0 });
      hooks.onAlignDrag?.();
      return;
    }
    if (dragMode === 'map') {
      state.camX = cX0 - (e.clientX - dX) / state.zoom;
      state.camY = cY0 - (e.clientY - dY) / state.zoom;
      return;
    }
    if (state.alignMode) {
      const pinHit = hitTestPin(e.clientX, e.clientY);
      state.hoveredPinIdx = pinHit;
      if (pinHit >= 0) {
        state.hoveredTrack = false;
        mapCanvas.style.cursor = 'grab';
      } else {
        const th = hitTestPrimaryGpxTrack(e.clientX, e.clientY);
        state.hoveredTrack = !!th;
        mapCanvas.style.cursor = th ? (state.alignSubMode === 'grab' ? 'crosshair' : 'move') : '';
      }
    } else if (state.hoveredPinIdx !== -1 || state.hoveredTrack) {
      state.hoveredPinIdx = -1;
      state.hoveredTrack = false;
      mapCanvas.style.cursor = '';
    }
  });

  const finishDrag = () => {
    if (dragMode === 'pin') {
      hooks.onAlignCommit?.();
      if (newlySpawnedPin) {
        showToast(
          state.lang === 'en'
            ? `Pinned ${newlySpawnedPinId} — right-click any extra pin to remove`
            : `已钉住图钉 ${newlySpawnedPinId}（右键多余图钉可删除）`
        );
      }
    } else if (dragMode === 'track') {
      if (!trackDragged && trackHit) {
        const refGpx = state.pendingGpx || state.runners.find(r => r._gpxRaw)?._gpxRaw;
        if (refGpx && refGpx.enu[trackHit.idx]) {
          const id = nextPinId();
          state.customAnchors.push({
            map: 'A',
            id,
            x: trackHit.x,
            y: trackHit.y,
            e: refGpx.enu[trackHit.idx][0],
            n: refGpx.enu[trackHit.idx][1],
            idx: trackHit.idx,
            t: refGpx.ts[trackHit.idx] || 0,
          });
          hooks.onAlignCommit?.();
          showToast(
            state.lang === 'en'
              ? `Added pin ${id} — drag to fine-tune; right-click to remove`
              : `已添加图钉 ${id}，拖动它微调；右键图钉可删除`
          );
        }
      } else if (trackDragged) {
        hooks.onAlignCommit?.();
      }
    }
    dragMode = null;
    activePinIdx = -1;
    newlySpawnedPin = false;
    newlySpawnedPinId = '';
    dragStartAnchors = null;
    trackHit = null;
    trackDragged = false;
    mapCanvas.style.cursor = '';
  };
  mapCanvas.addEventListener('pointerup', finishDrag);
  mapCanvas.addEventListener('pointercancel', finishDrag);

  mapCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    zoomViewportBy(mapCanvas, factor, e.clientX, e.clientY);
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
