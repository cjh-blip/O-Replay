// v2.1 Tripod-Locked Per-Leg Camera Planner (zero in-leg jitter!)
// Multi-runner PK aware: every leg shot encompasses ALL visible runners' paths on that leg.

import {
  getUiScale, getPrimaryRunner, getVisibleRunners,
  getInterpolatedState, getHeadingAtTime, getLegAtTime, getRunnerTimeAtGlobal,
} from './state.js';

export function easeInOutCubic(t) {
  const u = Math.max(0, Math.min(1, t));
  return u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
}

export function clampCamToMap(cx, cy, cz, vidW, vidH, imgW, imgH) {
  const halfW = vidW / (2 * Math.max(1e-5, cz));
  const halfH = vidH / (2 * Math.max(1e-5, cz));
  const x = (halfW * 2 >= imgW) ? (imgW / 2) : Math.max(halfW, Math.min(imgW - halfW, cx));
  const y = (halfH * 2 >= imgH) ? (imgH / 2) : Math.max(halfH, Math.min(imgH - halfH, cy));
  return { x, y, z: cz };
}

export function computeBounds(runners, course, scopeLegIdx = null) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const expand = (x, y) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  for (const r of runners) {
    if (!r.track || !r.track.length) continue;
    let i1 = 0, i2 = r.track.length - 1;
    if (scopeLegIdx !== null && r.legs?.[scopeLegIdx]) {
      if (r.legs[scopeLegIdx].missed) continue;
      i1 = Math.max(0, r.legs[scopeLegIdx].i1);
      i2 = Math.min(r.track.length - 1, r.legs[scopeLegIdx].i2);
    }
    for (let i = i1; i <= i2; i++) expand(r.track[i][0], r.track[i][1]);
  }
  if (scopeLegIdx === null && course.controls) {
    for (const c of course.controls) expand(c.x, c.y);
  } else if (scopeLegIdx !== null && course.controls?.[scopeLegIdx] && course.controls?.[scopeLegIdx + 1]) {
    expand(course.controls[scopeLegIdx].x, course.controls[scopeLegIdx].y);
    expand(course.controls[scopeLegIdx + 1].x, course.controls[scopeLegIdx + 1].y);
  }
  const iw = course.imgW || 2048, ih = course.imgH || 2048;
  if (!isFinite(minX)) return [0, 0, iw, ih];
  const padRatio = scopeLegIdx !== null ? 0.14 : 0.055;
  const pad = Math.max(40, Math.max(maxX - minX, maxY - minY) * padRatio);
  return [
    Math.max(0, minX - pad),
    Math.max(0, minY - pad),
    Math.min(iw, maxX + pad),
    Math.min(ih, maxY + pad),
  ];
}

export function buildLegShotPlan(runners, course, vidW, vidH, raceFitZoom, zoomMul, speed = null) {
  const primary = runners[0];
  if (!primary || !primary.legs || !primary.legs.length) return [];
  const iw = course.imgW || 2048, ih = course.imgH || 2048;
  const us = getUiScale();
  const zMax = raceFitZoom * Math.max(1.0, zoomMul);
  const plan = [];

  for (let idx = 0; idx < primary.legs.length; idx++) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const expand = (x, y) => {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    };
    let maxLegDt = primary.legs[idx].missed ? 0 : primary.legs[idx].dt;
    for (const r of runners) {
      const L = r.legs?.[idx];
      if (!L || L.missed || !r.track?.length) continue;
      maxLegDt = Math.max(maxLegDt, L.dt);
      const i1 = Math.max(0, Math.min(r.track.length - 1, L.i1));
      const i2 = Math.max(i1, Math.min(r.track.length - 1, L.i2));
      for (let i = i1; i <= i2; i++) expand(r.track[i][0], r.track[i][1]);
    }
    const cf = course.controls?.[idx] || primary.controls?.[idx];
    const ct = course.controls?.[idx + 1] || primary.controls?.[idx + 1];
    if (cf) expand(cf.x, cf.y);
    if (ct) expand(ct.x, ct.y);

    const spanX = Math.max(20, maxX - minX);
    const spanY = Math.max(20, maxY - minY);
    const padX = Math.max(70 * us, spanX * 0.16);
    const padY = Math.max(70 * us, spanY * 0.21);
    const zLeg = Math.max(raceFitZoom, Math.min(zMax, Math.min(vidW / (spanX + 2 * padX), vidH / (spanY + 2 * padY))));
    const overview = clampCamToMap((minX + maxX) / 2, (minY + maxY) / 2, zLeg, vidW, vidH, iw, ih);

    // Optional single approach zoom (only for long legs where a noticeable zoom-in helps)
    let approach = null;
    let approachTime = Infinity;
    const pLeg = primary.legs[idx];
    const legDur = Math.max(0.5, pLeg.t2 - pLeg.t1);
    const videoLegSec = (speed && speed > 0) ? (maxLegDt / speed) : 99;
    if (zLeg < zMax * 0.82 && ct && videoLegSec >= 2.2) {
      const dStr = cf ? Math.hypot(ct.x - cf.x, ct.y - cf.y) : Math.hypot(spanX, spanY);
      const trigDist = Math.max(105 * us, Math.min(250 * us, dStr * 0.36));
      let iTrig = -1;
      for (let i = pLeg.i1; i <= pLeg.i2; i++) {
        const frac = (primary.track[i][2] - pLeg.t1) / legDur;
        if (frac < 0.38) continue;
        if (Math.hypot(ct.x - primary.track[i][0], ct.y - primary.track[i][1]) <= trigDist || frac >= 0.72) {
          iTrig = i;
          break;
        }
      }
      if (iTrig >= 0) {
        let ax0 = ct.x, ax1 = ct.x, ay0 = ct.y, ay1 = ct.y;
        const trigFrac = (primary.track[iTrig][2] - pLeg.t1) / legDur;
        for (const r of runners) {
          const L = r.legs?.[idx];
          if (!L || !r.track?.length) continue;
          const rStartT = L.t1 + (L.t2 - L.t1) * trigFrac;
          for (let i = L.i1; i <= L.i2; i++) {
            if (r.track[i][2] >= rStartT) {
              const p = r.track[i];
              if (p[0] < ax0) ax0 = p[0]; if (p[0] > ax1) ax1 = p[0];
              if (p[1] < ay0) ay0 = p[1]; if (p[1] > ay1) ay1 = p[1];
            }
          }
        }
        const asx = Math.max(20, ax1 - ax0);
        const asy = Math.max(20, ay1 - ay0);
        const apx = Math.max(65 * us, asx * 0.22);
        const apy = Math.max(65 * us, asy * 0.26);
        const zApp = Math.max(zLeg, Math.min(zMax, Math.min(vidW / (asx + 2 * apx), vidH / (asy + 2 * apy))));
        if (zApp > zLeg * 1.15) {
          approach = clampCamToMap((ax0 + ax1) / 2, (ay0 + ay1) / 2, zApp, vidW, vidH, iw, ih);
          approachTime = primary.track[iTrig][2];
        }
      }
    }
    plan.push({ idx, legId: pLeg.id, overview, approach, approachTime });
  }
  return plan;
}

export function resolveLegShotAtTime(primary, curTime, camMode, scopeLegIdx, plan) {
  if (!plan || !plan.length) return null;
  let idx = 0;
  if (scopeLegIdx !== null) {
    idx = scopeLegIdx;
  } else {
    const info = getLegAtTime(primary, curTime);
    idx = (info && info.index >= 0) ? info.index : 0;
  }
  const shot = plan[Math.max(0, Math.min(plan.length - 1, idx))];
  if (!shot) return null;
  if (camMode === 'leg_approach' && shot.approach && curTime >= shot.approachTime) {
    return { key: `leg-${shot.idx}-app`, kind: 'approach', cam: shot.approach, phaseKey: 'phase.approach' };
  }
  return {
    key: `leg-${shot.idx}-ov`,
    kind: 'overview',
    cam: shot.overview,
    phaseKey: camMode === 'leg_approach' ? 'phase.overview' : 'phase.fixed',
  };
}

export function computeTargetCam(p) {
  const { state, runners, globalT, camMode, vidW, vidH, zoomMul, fullFitZoom, raceFitZoom, fullCenterX, fullCenterY, scopeLegIdx, legPlan, mainRect } = p;
  const primary = runners[0];
  const iw = state.course.imgW || 2048, ih = state.course.imgH || 2048;

  if (camMode === 'full') {
    return { x: fullCenterX, y: fullCenterY, z: fullFitZoom, key: 'full', kind: 'full', phaseKey: 'phase.full' };
  }
  if (camMode === 'current') {
    const mw = Math.max(200, mainRect?.width || 800);
    const mh = Math.max(200, mainRect?.height || 600);
    const zScaled = state.zoom * Math.min(vidW / mw, vidH / mh);
    return { x: state.camX, y: state.camY, z: zScaled, key: 'current', kind: 'current', phaseKey: 'phase.current' };
  }
  if (camMode === 'leg_fixed' || camMode === 'leg_approach') {
    const plan = legPlan || buildLegShotPlan(runners, state.course, vidW, vidH, raceFitZoom, zoomMul, null);
    const pTime = getRunnerTimeAtGlobal(primary, globalT, scopeLegIdx, state.pkSyncMode);
    const shot = resolveLegShotAtTime(primary, pTime, camMode, scopeLegIdx, plan);
    if (shot) {
      return { x: shot.cam.x, y: shot.cam.y, z: shot.cam.z, key: shot.key, kind: shot.kind, phaseKey: shot.phaseKey };
    }
  }
  // follow primary runner
  const pTime = getRunnerTimeAtGlobal(primary, globalT, scopeLegIdx, state.pkSyncMode);
  const cur = getInterpolatedState(primary.track, pTime);
  const h = getHeadingAtTime(primary.track, pTime, { val: 0 });
  const us = getUiScale();
  const fc = clampCamToMap(cur.pos[0] + Math.cos(h) * 20 * us, cur.pos[1] + Math.sin(h) * 20 * us, raceFitZoom * zoomMul, vidW, vidH, iw, ih);
  return { x: fc.x, y: fc.y, z: fc.z, key: 'follow', kind: 'follow', phaseKey: 'phase.follow' };
}

export function getVideoScopeInfo(state, scopeOverride = null) {
  const vis = getVisibleRunners();
  const primary = getPrimaryRunner();
  const scope = scopeOverride || document.getElementById('selVidScope')?.value || 'full';
  const iw = state.course.imgW || 2048, ih = state.course.imgH || 2048;

  if (!vis.length || !primary) {
    return {
      ok: false, reason: 'no_track', scope, scopeLegIdx: null,
      tStart: 0, tEnd: 0, fullCenterX: iw / 2, fullCenterY: ih / 2,
      fullFitZoom: () => 1, raceFitZoom: () => 1, runners: []
    };
  }
  const raceBounds = computeBounds(vis, state.course, null);
  const raceFitZoom = (vidW, vidH) => Math.min(vidW / Math.max(10, raceBounds[2] - raceBounds[0]), vidH / Math.max(10, raceBounds[3] - raceBounds[1]));

  let scopeLegIdx = null;
  let tStart = 0;
  let tEnd = Math.max(...vis.map(r => r.meta?.total_time || r.track[r.track.length - 1][2] || 0));

  if (scope === 'leg') {
    if (state.selectedLegIdx === null || !primary.legs?.[state.selectedLegIdx]) {
      return {
        ok: false, reason: 'no_leg', scope, scopeLegIdx: null,
        tStart: 0, tEnd: 0, fullCenterX: (raceBounds[0] + raceBounds[2]) / 2, fullCenterY: (raceBounds[1] + raceBounds[3]) / 2,
        fullFitZoom: raceFitZoom, raceFitZoom, runners: vis
      };
    }
    scopeLegIdx = state.selectedLegIdx;
    const pLeg = primary.legs[scopeLegIdx];
    tStart = pLeg.t1;
    if (state.pkSyncMode === 'leg') {
      const validDts = vis.map(r => r.legs?.[scopeLegIdx]).filter(L => L && !L.missed).map(L => L.dt);
      const maxDt = validDts.length ? Math.max(...validDts) : pLeg.dt;
      tEnd = tStart + maxDt;
    } else {
      const validT2s = vis.map(r => r.legs?.[scopeLegIdx]).filter(L => L && !L.missed).map(L => L.t2);
      tEnd = validT2s.length ? Math.max(...validT2s) : pLeg.t2;
    }
  }
  const bounds = computeBounds(vis, state.course, scopeLegIdx);
  return {
    ok: true,
    scope,
    scopeLegIdx,
    tStart,
    tEnd: Math.max(tStart + 0.5, tEnd),
    bounds,
    fullCenterX: (bounds[0] + bounds[2]) / 2,
    fullCenterY: (bounds[1] + bounds[3]) / 2,
    fullFitZoom: (vidW, vidH) => Math.min(vidW / Math.max(10, bounds[2] - bounds[0]), vidH / Math.max(10, bounds[3] - bounds[1])),
    raceFitZoom,
    runners: vis,
  };
}
