// Leg metrics, GPS-gap-safe slow-zone detection & multi-runner PK gap matrix.

import {
  getPrimaryRunner, getInterpolatedState, getLegAtTime,
  getRunnerTimeAtGlobal, fmtTime,
} from './state.js';

export function computeTrackStats(track) {
  if (!track || !track.length) {
    return { total_dist: 0, total_time: 0, total_climb: 0, avg_hr: 0, max_hr: 0 };
  }
  let climb = 0, ref = track[0][5] || 0;
  let hrSum = 0, hrCnt = 0, maxHr = 0;
  for (let i = 0; i < track.length; i++) {
    const e = track[i][5] || 0;
    if (e > ref + 1.5) { climb += e - ref; ref = e; }
    else if (e < ref - 1.5) ref = e;
    const hr = track[i][6] || 0;
    if (hr > 0) {
      hrSum += hr; hrCnt++;
      if (hr > maxHr) maxHr = hr;
    }
  }
  const last = track[track.length - 1];
  return {
    total_dist: Math.round((last[3] || 0) * 10) / 10,
    total_time: Math.round((last[2] || 0) * 10) / 10,
    total_climb: Math.round(climb * 10) / 10,
    avg_hr: hrCnt ? Math.round((hrSum / hrCnt) * 10) / 10 : 0,
    max_hr: Math.round(maxHr),
  };
}

export function buildRunnerLegs(track, matchedControls, scalePxPerM = 1.0) {
  const legs = [];
  if (!track || track.length < 2 || !matchedControls || matchedControls.length < 2) return legs;
  const sc = Math.max(1e-4, scalePxPerM || 1.0);
  for (let k = 0; k < matchedControls.length - 1; k++) {
    const c1 = matchedControls[k], c2 = matchedControls[k + 1];
    const i1 = Math.max(0, Math.min(track.length - 1, c1.idx));
    const i2 = Math.max(i1, Math.min(track.length - 1, c2.idx));
    const t1 = Number.isFinite(c1.receiptCumSec) ? c1.receiptCumSec : track[i1][2];
    const t2 = Number.isFinite(c2.receiptCumSec) ? c2.receiptCumSec : track[i2][2];
    const dt = Math.max(0.1, t2 - t1);
    const actD = Math.max(0, track[i2][3] - track[i1][3]);
    const strD = Math.hypot(c2.x - c1.x, c2.y - c1.y) / sc;
    const detour = strD > 1 ? ((actD / strD) - 1) * 100 : 0;
    const paceS = actD > 5 ? dt / (actD / 1000) : 0;
    let climb = 0, ref = track[i1][5] || 0, lowS = 0, hrSum = 0, hrCnt = 0;
    for (let j = i1 + 1; j <= i2; j++) {
      const stepDt = track[j][2] - track[j - 1][2];
      if (stepDt > 30) continue; // GPS gap guard
      const e = track[j][5] || 0;
      if (e > ref + 1.5) { climb += e - ref; ref = e; }
      else if (e < ref - 1.5) ref = e;
      if ((track[j][4] || 0) < 1.1) lowS += stepDt;
      if (track[j][6] > 0) { hrSum += track[j][6]; hrCnt++; }
    }
    const missed = (k > 0 && !!c1.missed) || !!c2.missed;
    legs.push({
      id: `${c1.id}→${c2.id}`,
      from: c1.id, to: c2.id,
      fromCode: c1.code || c1.id, toCode: c2.code || c2.id,
      map: c2.map || 'A',
      i1, i2, t1: Math.round(t1 * 10) / 10, t2: Math.round(t2 * 10) / 10, dt: Math.round(dt * 10) / 10,
      act_d: Math.round(actD * 10) / 10, str_d: Math.round(strD * 10) / 10,
      detour: Math.round(detour * 10) / 10, pace_s: Math.round(paceS * 10) / 10,
      climb: Math.round(climb * 10) / 10, avg_hr: hrCnt ? Math.round((hrSum / hrCnt) * 10) / 10 : 0,
      low_s: Math.round(lowS),
      missed,
    });
  }
  return legs;
}

export function detectSlowZones(track, scalePxPerM = 1.0) {
  const zones = [];
  if (!track || track.length < 4) return zones;
  let start = -1, dur = 0;
  const finishZone = endIdx => {
    if (start < 0 || dur < 14) { start = -1; dur = 0; return; }
    let sx = 0, sy = 0, cnt = 0;
    for (let k = start; k <= endIdx; k++) { sx += track[k][0]; sy += track[k][1]; cnt++; }
    if (cnt > 0) {
      zones.push({
        x: sx / cnt, y: sy / cnt,
        r: Math.max(18 * Math.max(0.8, scalePxPerM), 26),
        dur: Math.round(dur),
        t1: track[start][2], t2: track[endIdx][2],
        map: track[start][8] === 1 ? 'B' : 'A',
      });
    }
    start = -1; dur = 0;
  };
  for (let i = 1; i < track.length; i++) {
    const dt = track[i][2] - track[i - 1][2];
    if (dt > 30 || dt <= 0) { finishZone(i - 1); continue; } // GPS dropout guard
    if (track[i][4] < 1.25 && track[i][2] > 10) {
      if (start < 0) { start = i; dur = dt; }
      else dur += dt;
    } else {
      finishZone(i - 1);
    }
  }
  finishZone(track.length - 1);
  return zones;
}

export function buildPkComparison(runners) {
  const valid = runners.filter(r => r.visible && r.legs && r.legs.length > 0);
  if (!valid.length) return { runners: [], rows: [] };
  const nLegs = Math.min(...valid.map(r => r.legs.length));
  const rows = [];
  for (let i = 0; i < nLegs; i++) {
    const legId = valid[0].legs[i].id;
    const validTimes = valid.filter(r => !r.legs[i].missed).map(r => r.legs[i].dt);
    const minDt = validTimes.length ? Math.min(...validTimes) : Infinity;
    const minRounded = Number.isFinite(minDt) ? Math.round(minDt) : Infinity;
    rows.push({
      legIdx: i,
      legId,
      minDt,
      entries: valid.map(r => {
        const L = r.legs[i];
        if (L.missed) {
          return {
            runnerId: r.id,
            tag: r.tag,
            color: r.color,
            dt: null,
            gap: Infinity,
            gapRounded: null,
            isBest: false,
            missed: true,
            detour: 0,
          };
        }
        const gap = L.dt - minDt;
        const gapRounded = Math.round(L.dt) - minRounded;
        const isBest = Number.isFinite(minDt) && (Math.abs(gap) < 0.05 || gapRounded <= 0);
        return {
          runnerId: r.id,
          tag: r.tag,
          color: r.color,
          dt: L.dt,
          gap: Math.max(0, gap),
          gapRounded: Math.max(0, gapRounded),
          isBest,
          missed: false,
          detour: L.detour,
        };
      }),
    });
  }
  return { runners: valid, rows };
}

/**
 * First-principles live PK standings:
 * - In 'leg' sync mode with a selected leg: finishers first (by leg duration asc),
 *   then active runners sorted by remaining straight-line distance to target control asc.
 * - In 'race' mode (when runners have legs): finishers first (by total time asc),
 *   then further leg index desc, then closer remaining distance to next control asc.
 * - Fallback (no legs): distance covered desc.
 */
export function computeLivePkStandings(visRunners, globalT, selectedLegIdx, pkSyncMode, course) {
  if (!visRunners || !visRunners.length) return [];
  const primary = getPrimaryRunner();
  const scalePxPerM = Math.max(1e-4, course?.scalePxPerM || 1.0);
  const inLegSync = pkSyncMode === 'leg' && selectedLegIdx !== null && !!primary?.legs?.[selectedLegIdx];

  if (inLegSync) {
    const pLeg = primary.legs[selectedLegIdx];
    const elapsed = Math.max(0, globalT - pLeg.t1);
    const courseTarget = course?.controls?.[selectedLegIdx + 1] || primary.controls?.[selectedLegIdx + 1] || null;
    return visRunners.map(r => {
      const rt = getRunnerTimeAtGlobal(r, globalT, selectedLegIdx, 'leg');
      const st = getInterpolatedState(r.track, rt);
      const rLeg = r.legs?.[selectedLegIdx];
      if (rLeg && rLeg.missed) {
        return { r, finished: false, missed: true, finishSec: Infinity, remM: Infinity, distM: 0, legIdx: selectedLegIdx, badge: '--' };
      }
      if (rLeg && r.track?.length) {
        const finished = elapsed >= rLeg.dt - 0.05;
        const fallbackPt = r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i2))];
        const tx = courseTarget ? courseTarget.x : fallbackPt[0];
        const ty = courseTarget ? courseTarget.y : fallbackPt[1];
        const remM = finished ? 0 : Math.hypot(st.pos[0] - tx, st.pos[1] - ty) / scalePxPerM;
        const dBase = r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i1))]?.[3] || 0;
        const distM = Math.max(0, (st.pt[3] || 0) - dBase);
        const badge = finished ? `✓ ${fmtTime(rLeg.dt)}` : `→${Math.round(remM)}m`;
        return { r, finished, missed: false, finishSec: rLeg.dt, remM, distM, legIdx: selectedLegIdx, badge };
      }
      const distM = Math.max(0, st.pt[3] || 0);
      return { r, finished: false, missed: false, finishSec: Infinity, remM: Infinity, distM, legIdx: -1, badge: `${Math.round(distM)}m` };
    }).sort((a, b) => {
      if (!!a.missed !== !!b.missed) return a.missed ? 1 : -1;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.finishSec - b.finishSec;
      if (a.remM !== b.remM) return a.remM - b.remM;
      return b.distM - a.distM;
    });
  }

  const anyHasLegs = visRunners.some(r => r.legs && r.legs.length > 0);
  if (anyHasLegs) {
    return visRunners.map(r => {
      const rt = getRunnerTimeAtGlobal(r, globalT, selectedLegIdx, pkSyncMode);
      const st = getInterpolatedState(r.track, rt);
      const distM = Math.max(0, st.pt[3] || 0);
      if (r.legs?.length) {
        const totalT = r.meta?.total_time || r.track[r.track.length - 1][2] || 0;
        const finished = rt >= totalT - 0.05;
        const li = getLegAtTime(r, rt);
        const cIdx = li.index >= 0 ? li.index : 0;
        const leg = r.legs[cIdx];
        const target = r.controls?.[cIdx + 1] || course?.controls?.[cIdx + 1] || {
          x: r.track[Math.min(r.track.length - 1, Math.max(0, leg.i2))][0],
          y: r.track[Math.min(r.track.length - 1, Math.max(0, leg.i2))][1],
        };
        const remM = finished ? 0 : Math.hypot(st.pos[0] - target.x, st.pos[1] - target.y) / scalePxPerM;
        const badge = finished ? `✓ ${fmtTime(totalT)}` : `${leg.id} · ${Math.round(remM)}m`;
        return { r, finished, finishSec: totalT, remM, distM, legIdx: cIdx, badge };
      }
      return { r, finished: false, finishSec: Infinity, remM: Infinity, distM, legIdx: -1, badge: `${Math.round(distM)}m` };
    }).sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished) return a.finishSec - b.finishSec;
      if (a.legIdx !== b.legIdx) return b.legIdx - a.legIdx;
      if (a.remM !== b.remM) return a.remM - b.remM;
      return b.distM - a.distM;
    });
  }

  return visRunners.map(r => {
    const rt = getRunnerTimeAtGlobal(r, globalT, selectedLegIdx, pkSyncMode);
    const st = getInterpolatedState(r.track, rt);
    const distM = Math.max(0, st.pt[3] || 0);
    return { r, finished: false, finishSec: Infinity, remM: Infinity, distM, legIdx: -1, badge: `${Math.round(distM)}m` };
  }).sort((a, b) => b.distM - a.distM);
}

/**
 * Runner lifecycle model for crowd anti-clutter rendering.
 * Activates start/finish folding & post-finish fade/shrink when visCount >= 4.
 */
export function computeRunnerLifecycle(r, globalT, selectedLegIdx, pkSyncMode, primary, course, visCount) {
  const rt = getRunnerTimeAtGlobal(r, globalT, selectedLegIdx, pkSyncMode);
  const pos = getInterpolatedState(r.track, rt).pos;
  const scalePxPerM = Math.max(1e-4, course?.scalePxPerM || 1.0);
  const inLegSync = pkSyncMode === 'leg' && selectedLegIdx !== null && !!primary?.legs?.[selectedLegIdx] && !!r.legs?.[selectedLegIdx];

  let timeSinceStart = 0;
  let timeSinceFinish = -1;
  let startPt = null;
  let finishPt = null;
  let missed = false;

  if (inLegSync) {
    const pLeg = primary.legs[selectedLegIdx];
    const rLeg = r.legs[selectedLegIdx];
    missed = !!rLeg.missed;
    const elapsed = Math.max(0, globalT - pLeg.t1);
    timeSinceStart = elapsed;
    timeSinceFinish = elapsed - rLeg.dt;
    startPt = course?.controls?.[selectedLegIdx] || {
      x: r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i1))][0],
      y: r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i1))][1],
    };
    finishPt = course?.controls?.[selectedLegIdx + 1] || {
      x: r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i2))][0],
      y: r.track[Math.min(r.track.length - 1, Math.max(0, rLeg.i2))][1],
    };
  } else {
    const totalT = r.meta?.total_time || r.track[r.track.length - 1]?.[2] || 0;
    timeSinceStart = rt;
    timeSinceFinish = rt - totalT;
    startPt = course?.controls?.[0] || { x: r.track[0][0], y: r.track[0][1] };
    finishPt = (course?.controls?.length ? course.controls[course.controls.length - 1] : null) || {
      x: r.track[r.track.length - 1][0],
      y: r.track[r.track.length - 1][1],
    };
  }

  const finished = timeSinceFinish >= -0.05;
  const distFromStartM = Math.hypot(pos[0] - startPt.x, pos[1] - startPt.y) / scalePxPerM;
  const distToFinishM = Math.hypot(pos[0] - finishPt.x, pos[1] - finishPt.y) / scalePxPerM;

  if (visCount < 4) {
    return {
      rt, pos, finished, missed, timeSinceStart, timeSinceFinish,
      distFromStartM, distToFinishM,
      atStart: false, finishTagAlpha: 1, arrowAlpha: 1, arrowScaleMul: 1,
      startPt, finishPt,
    };
  }

  const atStart = !finished && timeSinceStart < 25 && distFromStartM < 30;
  let finishTagAlpha = 1;
  if (finished && timeSinceFinish > 15) {
    finishTagAlpha = timeSinceFinish >= 35 ? 0 : (1 - (timeSinceFinish - 15) / 20);
  }
  let arrowAlpha = 1;
  let arrowScaleMul = 1;
  if (finished && timeSinceFinish > 10) {
    const u = Math.min(1, (timeSinceFinish - 10) / 20);
    arrowAlpha = 1 - u * (1 - 0.28);
    arrowScaleMul = 1 - u * (1 - 0.58);
  }
  return {
    rt, pos, finished, missed, timeSinceStart, timeSinceFinish,
    distFromStartM, distToFinishM,
    atStart, finishTagAlpha, arrowAlpha, arrowScaleMul,
    startPt, finishPt,
  };
}
