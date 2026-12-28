// Leg metrics, GPS-gap-safe slow-zone detection & multi-runner PK gap matrix.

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
    const times = valid.map(r => r.legs[i].dt);
    const minDt = Math.min(...times);
    const minRounded = Math.round(minDt);
    rows.push({
      legIdx: i,
      legId,
      minDt,
      entries: valid.map((r, ri) => {
        const gap = times[ri] - minDt;
        const gapRounded = Math.round(times[ri]) - minRounded;
        const isBest = Math.abs(gap) < 0.05 || gapRounded <= 0;
        return {
          runnerId: r.id,
          tag: r.tag,
          color: r.color,
          dt: times[ri],
          gap: Math.max(0, gap),
          gapRounded: Math.max(0, gapRounded),
          isBest,
          detour: r.legs[i].detour,
        };
      }),
    });
  }
  return { runners: valid, rows };
}
