// Map canvas rendering:
//  - ISOM purple course overprint (start triangle, control circles, clipped legs, finish double circle, taped routes)
//  - Single-runner pace/HR heatmap OR multi-runner PK colored tracks
//  - Heading-smoothed solid arrow + editable pill tag
//  - Clean static mode (QuickRoute style, zero bubbles/circles)
//  - Optional viewfinder frame overlay on main map (never exported!)

import {
  getUiScale, getPrimaryRunner, getVisibleRunners,
  getInterpolatedState, getHeadingAtTime, getRunnerTimeAtGlobal,
  fmtTime,
} from '../core/state.js';
import { computeLivePkStandings, computeRunnerLifecycle } from '../core/metrics.js';
import { t } from '../ui/i18n.js';

export function paceToColor(mps) {
  // Green (fast >= 3.7 m/s = 4'30"/km) -> Yellow -> Orange -> Red (slow <= 1.2 m/s = 14'00"/km)
  const f = Math.max(0, Math.min(1, (mps - 1.2) / 2.5));
  const stops = [
    [0.0, [220, 38, 38]],
    [0.32, [249, 115, 22]],
    [0.58, [250, 204, 21]],
    [0.80, [132, 204, 22]],
    [1.0, [22, 163, 74]],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    if (f >= stops[i][0] && f <= stops[i + 1][0]) {
      const u = (f - stops[i][0]) / (stops[i + 1][0] - stops[i][0]);
      const a = stops[i][1], b = stops[i + 1][1];
      return `rgb(${Math.round(a[0] + (b[0] - a[0]) * u)},${Math.round(a[1] + (b[1] - a[1]) * u)},${Math.round(a[2] + (b[2] - a[2]) * u)})`;
    }
  }
  return 'rgb(22,163,74)';
}

export function hrToColor(hr) {
  const f = Math.max(0, Math.min(1, ((hr || 120) - 115) / 70));
  const r = Math.round(59 + f * 180);
  const g = Math.round(180 - f * 145);
  const b = Math.round(230 - f * 195);
  return `rgb(${r},${g},${b})`;
}

export function drawCourseOverprint(ctx, course, scalePxPerM, overprintScale = 1.0) {
  const ctrls = course.controls || [];
  if (!ctrls.length) return;
  const pxPerM = Math.max(0.5, scalePxPerM || 1.0);
  const os = Math.max(0.35, Math.min(2.5, overprintScale || 1.0));
  const rCircle = 28 * pxPerM * os; // ISOM ~5.6mm diameter at 1:10k
  const lw = Math.max(2.0, 3.3 * pxPerM * os);
  const purple = 'rgba(168, 22, 148, 0.88)';

  ctx.save();
  ctx.strokeStyle = purple;
  ctx.fillStyle = purple;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Marked taped routes (707 dashed)
  if (Array.isArray(course.marked)) {
    ctx.save();
    ctx.setLineDash([lw * 3.0, lw * 2.0]);
    for (const m of course.marked) {
      if (!m.via || m.via.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(m.via[0][0], m.via[0][1]);
      for (let i = 1; i < m.via.length; i++) ctx.lineTo(m.via[i][0], m.via[i][1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Straight legs clipped outside control circles
  for (let i = 0; i < ctrls.length - 1; i++) {
    const a = ctrls[i], b = ctrls[i + 1];
    const dx = b.x - a.x, dy = b.y - a.y;
    const d = Math.hypot(dx, dy);
    const ra = a.kind === 'start' ? rCircle * 1.15 : rCircle;
    const rb = b.kind === 'finish' ? rCircle * 1.18 : rCircle;
    if (d <= ra + rb + 4) continue;
    const ux = dx / d, uy = dy / d;
    ctx.beginPath();
    ctx.moveTo(a.x + ux * ra, a.y + uy * ra);
    ctx.lineTo(b.x - ux * rb, b.y - uy * rb);
    ctx.stroke();
  }

  // Symbols: start triangle, control circles, finish double circle
  for (let i = 0; i < ctrls.length; i++) {
    const c = ctrls[i];
    if (c.kind === 'start') {
      const next = ctrls[1];
      const ang = next ? Math.atan2(next.y - c.y, next.x - c.x) : -Math.PI / 2;
      const rTri = rCircle * 1.2;
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = ang + (k * Math.PI * 2) / 3;
        const px = c.x + Math.cos(a) * rTri;
        const py = c.y + Math.sin(a) * rTri;
        if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    } else if (c.kind === 'finish') {
      ctx.beginPath(); ctx.arc(c.x, c.y, rCircle * 1.18, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(c.x, c.y, rCircle * 0.78, 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.beginPath(); ctx.arc(c.x, c.y, rCircle, 0, Math.PI * 2); ctx.stroke();
      // Place control number away from neighboring legs
      const prev = ctrls[i - 1], next = ctrls[i + 1];
      let bx = 0, by = 0;
      if (prev) { const d = Math.hypot(prev.x - c.x, prev.y - c.y) || 1; bx += (prev.x - c.x) / d; by += (prev.y - c.y) / d; }
      if (next) { const d = Math.hypot(next.x - c.x, next.y - c.y) || 1; bx += (next.x - c.x) / d; by += (next.y - c.y) / d; }
      const bl = Math.hypot(bx, by);
      const lx = c.x + (bl > 0.1 ? (-bx / bl) : 0.7) * (rCircle + 20 * pxPerM * os);
      const ly = c.y + (bl > 0.1 ? (-by / bl) : -0.7) * (rCircle + 20 * pxPerM * os);
      ctx.save();
      ctx.font = `bold ${Math.round(25 * pxPerM * os)}px system-ui, "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = 'rgba(255,255,255,0.88)';
      ctx.lineWidth = Math.max(3.2, 5.5 * pxPerM * os);
      ctx.strokeText(String(c.id), lx, ly);
      ctx.fillStyle = purple;
      ctx.fillText(String(c.id), lx, ly);
      ctx.restore();
    }
  }
  ctx.restore();
}

function drawRunnerArrow(ctx, x, y, heading, color, us, arrowScale, alpha = 1.0) {
  const s = us * arrowScale;
  ctx.save();
  ctx.globalAlpha = Math.max(0.08, Math.min(1, alpha));
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.beginPath();
  ctx.moveTo(22 * s, 0);
  ctx.lineTo(-14 * s, -12.5 * s);
  ctx.lineTo(-7.5 * s, 0);
  ctx.lineTo(-14 * s, 12.5 * s);
  ctx.closePath();
  ctx.shadowColor = alpha > 0.5 ? 'rgba(0,0,0,0.34)' : 'rgba(0,0,0,0.12)';
  ctx.shadowBlur = (alpha > 0.5 ? 7 : 3) * s;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.lineWidth = 2.6 * s;
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function rectOverlapArea(a, b, pad) {
  const ix = Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x);
  const iy = Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y);
  return (ix > 0 && iy > 0) ? ix * iy : 0;
}

/**
 * Pure anti-clutter layout solver (canvas-free so unit tests can assert directly).
 * Supports 'smart' (start/finish cluster folding + tight-pack +N culling, zero spiderweb),
 * 'focus' (primary + top 3 + hovered), 'all' (multi-ring with leader lines), and 'off'.
 */
export function computeSmartTagLayout(entries, opts = {}) {
  const tagMode = opts.tagMode || 'smart';
  if (tagMode === 'off' || !entries || !entries.length) {
    return { tags: [], clusterBadges: [] };
  }
  const visCount = opts.visCount ?? entries.length;
  const s = opts.s || 1.0;
  const lang = opts.lang || 'zh';
  const compact = visCount >= 6;
  const fs = Math.round((compact ? 12.5 : 14) * s);
  const ph = (compact ? 17.5 : 20) * s;
  const pad = 3 * s;
  const measureFn = opts.measureText || (txt => String(txt || '').length * fs * 0.62);

  const clusterBadges = [];
  const placedRects = [];
  const reserveBadge = (kind, count, text, anchor) => {
    if (!anchor) return;
    const bw = measureFn(text) + 14 * s;
    const bh = (compact ? 20 : 22) * s;
    const bx = anchor.x + 12 * s;
    const by = anchor.y - bh - 10 * s;
    const rect = { x: bx, y: by, w: bw, h: bh, cx: bx + bw / 2, cy: by + bh / 2 };
    clusterBadges.push({ kind, count, text, ...rect });
    placedRects.push(rect);
  };

  let pool = [...entries];
  if ((tagMode === 'smart' || tagMode === 'focus') && visCount >= 4) {
    // 1. Start cluster folding
    const startItems = pool.filter(e => e.atStart && !e.isHovered);
    if (startItems.length >= 3) {
      const startSet = new Set(startItems);
      pool = pool.filter(e => !startSet.has(e));
      reserveBadge(
        'start',
        startItems.length,
        t(lang, 'tag.startCluster', { n: startItems.length }),
        opts.startAnchor || { x: startItems[0].x, y: startItems[0].y }
      );
    }
    // 2. Finish cluster folding (fade out old finished individual tags, keep one crisp badge)
    const finishedTotal = entries.filter(e => e.finished).length;
    let finishedHidden = 0;
    const nextPool = [];
    for (const e of pool) {
      if (e.finished && (e.finishTagAlpha ?? 1) <= 0.05 && !e.isHovered) {
        finishedHidden++;
      } else {
        nextPool.push(e);
      }
    }
    pool = nextPool;
    if (finishedTotal >= 2 || finishedHidden >= 1) {
      const fa = opts.finishAnchor || entries.find(e => e.finished);
      reserveBadge(
        'finish',
        finishedTotal,
        t(lang, 'tag.finishCluster', { n: finishedTotal }),
        fa ? { x: fa.x, y: fa.y } : null
      );
    }
  }

  // 3. Focus mode filter (primary + Top 3 + hovered)
  if (tagMode === 'focus') {
    pool = pool.filter(e => e.isHovered || e.isPrimary || (Number.isFinite(e.rank) && e.rank <= 3));
  }

  // 4. Compute isolation distance for remaining active candidates
  for (const e of pool) {
    let minD = Infinity;
    for (const other of pool) {
      if (other === e) continue;
      const d = Math.hypot(e.x - other.x, e.y - other.y);
      if (d < minD) minD = d;
    }
    e._minNeighborDist = Number.isFinite(minD) ? minD : 1e6;
  }

  // Priority order: hovered -> primary -> Top 3 active -> most isolated -> rank asc
  const rankTier = e => {
    if (e.isHovered) return 0;
    if (e.isPrimary) return 1;
    if (!e.finished && Number.isFinite(e.rank) && e.rank <= 3) return 2;
    return 3;
  };
  pool.sort((a, b) => {
    const ta = rankTier(a), tb = rankTier(b);
    if (ta !== tb) return ta - tb;
    if (ta === 2) return (a.rank || 999) - (b.rank || 999);
    if (Math.abs(a._minNeighborDist - b._minNeighborDist) > 12 * s) {
      return b._minNeighborDist - a._minNeighborDist;
    }
    return (a.rank || 999) - (b.rank || 999);
  });

  const tags = [];
  const tightRings = [
    { r: 14 * s, angles: [-Math.PI / 4, Math.PI / 4, -3 * Math.PI / 4, 3 * Math.PI / 4, 0, Math.PI, -Math.PI / 2, Math.PI / 2] },
    { r: 25 * s, angles: [-Math.PI / 4, Math.PI / 4, -3 * Math.PI / 4, 3 * Math.PI / 4, 0, Math.PI, -Math.PI / 2, Math.PI / 2] },
  ];
  const allRings = [
    { r: 18 * s, angles: [-Math.PI / 4, Math.PI / 4, -3 * Math.PI / 4, 3 * Math.PI / 4, 0, Math.PI, -Math.PI / 2, Math.PI / 2] },
    { r: 44 * s, angles: Array.from({ length: 12 }, (_, k) => (k * Math.PI * 2) / 12 - Math.PI / 4) },
    { r: 76 * s, angles: Array.from({ length: 16 }, (_, k) => (k * Math.PI * 2) / 16 - Math.PI / 4) },
    { r: 110 * s, angles: Array.from({ length: 16 }, (_, k) => (k * Math.PI * 2) / 16) },
  ];
  const rings = tagMode === 'all' ? allRings : tightRings;

  for (const item of pool) {
    const label = item.tag || item.r?.tag || '';
    if (!label) continue;
    // In smart/focus mode, if another runner is tightly packed at the exact same point
    // (within 18*s) and already has a pill placed, fold immediately into +N instead of fanning 4 pills around one dot!
    if ((tagMode === 'smart' || tagMode === 'focus') && !item.isHovered) {
      let tightHost = null;
      let tightBest = 18 * s;
      for (const tg of tags) {
        const d = Math.hypot(item.x - tg.ax, item.y - tg.ay);
        if (d < tightBest) { tightBest = d; tightHost = tg; }
      }
      if (tightHost) {
        tightHost.packExtra = (tightHost.packExtra || 0) + 1;
        continue;
      }
    }
    const tw = measureFn(label);
    const pw = tw + (compact ? 9 : 11) * s;
    let bestRect = null;
    let bestScore = Infinity;

    outer:
    for (const ring of rings) {
      for (const ang of ring.angles) {
        const cx = item.x + Math.cos(ang) * (ring.r + pw * 0.35);
        const cy = item.y + Math.sin(ang) * (ring.r + ph * 0.35);
        const cand = { x: cx - pw / 2, y: cy - ph / 2, w: pw, h: ph, cx, cy };
        let overlap = 0;
        for (const p of placedRects) {
          overlap += rectOverlapArea(cand, p, pad);
          if (overlap >= bestScore) break;
        }
        if (overlap === 0) {
          bestRect = cand;
          bestScore = 0;
          break outer;
        }
        if (tagMode === 'all') {
          const score = overlap + ring.r * 0.1;
          if (score < bestScore) {
            bestScore = score;
            bestRect = cand;
          }
        }
      }
    }

    if (!bestRect && tagMode !== 'all') {
      if (item.isHovered) {
        const cx = item.x + Math.cos(-Math.PI / 4) * (14 * s + pw * 0.35);
        const cy = item.y + Math.sin(-Math.PI / 4) * (14 * s + ph * 0.35);
        bestRect = { x: cx - pw / 2, y: cy - ph / 2, w: pw, h: ph, cx, cy };
      } else {
        // Cull cleanly and merge into nearest already-placed pill as +N
        let nearest = null;
        let bestD = 60 * s;
        for (const tg of tags) {
          const d = Math.hypot(item.x - tg.ax, item.y - tg.ay);
          if (d < bestD) { bestD = d; nearest = tg; }
        }
        if (nearest) nearest.packExtra = (nearest.packExtra || 0) + 1;
        continue;
      }
    }
    if (!bestRect) continue;

    const leader = tagMode === 'all' && Math.hypot(bestRect.cx - item.x, bestRect.cy - item.y) > 34 * s;
    const tagObj = {
      ...bestRect,
      r: item.r,
      color: item.color || item.r?.color || '#dc2626',
      ax: item.x,
      ay: item.y,
      tag: label,
      alpha: item.isHovered ? 1 : (item.finished ? (item.finishTagAlpha ?? 1) : 1),
      leader,
      packExtra: 0,
      isHovered: !!item.isHovered,
      isPrimary: !!item.isPrimary,
    };
    tags.push(tagObj);
    placedRects.push(bestRect);
  }

  return { tags, clusterBadges };
}

function drawSmartRunnerTags(ctx, entries, opts) {
  if (!entries.length) return;
  const s = opts.s || 1.0;
  const compact = (opts.visCount ?? entries.length) >= 6;
  const fs = Math.round((compact ? 12.5 : 14) * s);
  const ph = (compact ? 17.5 : 20) * s;

  ctx.save();
  ctx.font = `800 ${fs}px system-ui, "Microsoft YaHei", sans-serif`;
  const layout = computeSmartTagLayout(entries, {
    ...opts,
    measureText: txt => ctx.measureText(txt).width,
  });

  // Leader lines (only in 'all' mode when displaced far)
  for (const p of layout.tags) {
    if (!p.leader) continue;
    ctx.save();
    ctx.globalAlpha = 0.72 * p.alpha;
    ctx.strokeStyle = p.color;
    ctx.lineWidth = 1.4 * s;
    ctx.beginPath();
    ctx.moveTo(p.ax, p.ay);
    ctx.lineTo(p.cx, p.cy);
    ctx.stroke();
    ctx.restore();
  }

  // Draw runner pills in reverse priority so primary / hovered stays cleanly on top
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let i = layout.tags.length - 1; i >= 0; i--) {
    const p = layout.tags[i];
    const extraTxt = p.packExtra > 0 ? ` +${p.packExtra}` : '';
    const extraW = extraTxt ? ctx.measureText(extraTxt).width : 0;
    const drawW = p.w + extraW;
    ctx.save();
    ctx.globalAlpha = Math.max(0.05, Math.min(1, p.alpha));
    ctx.fillStyle = p.isHovered ? '#ffffff' : 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = p.color;
    ctx.lineWidth = (p.isHovered ? 2.6 : (compact ? 1.6 : 2)) * s;
    ctx.beginPath();
    ctx.roundRect(p.x, p.y, drawW, ph, 5 * s);
    ctx.fill();
    ctx.stroke();
    const tx = p.x + (compact ? 4.5 : 5.5) * s;
    ctx.fillStyle = p.color;
    ctx.fillText(p.tag, tx, p.y + ph / 2 + 0.5 * s);
    if (extraTxt) {
      ctx.fillStyle = '#64748b';
      ctx.fillText(extraTxt, tx + ctx.measureText(p.tag).width, p.y + ph / 2 + 0.5 * s);
    }
    ctx.restore();
  }

  // Draw start/finish cluster summary badges
  if (layout.clusterBadges.length) {
    ctx.font = `700 ${Math.round((compact ? 12 : 13) * s)}px system-ui, "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const b of layout.clusterBadges) {
      ctx.save();
      ctx.fillStyle = b.kind === 'finish' ? 'rgba(5, 150, 105, 0.92)' : 'rgba(15, 23, 42, 0.88)';
      ctx.strokeStyle = 'rgba(255,255,255,0.92)';
      ctx.lineWidth = 1.6 * s;
      ctx.beginPath();
      ctx.roundRect(b.x, b.y, b.w, b.h, b.h / 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(b.text, b.cx, b.cy + 0.5 * s);
      ctx.restore();
    }
  }
  ctx.restore();
}

export function renderSceneOnContext(ctx, state, opts = {}) {
  const us = getUiScale();
  const isCleanStatic = !!opts.cleanStatic;
  const globalT = typeof opts.globalTime === 'number' ? opts.globalTime : state.currentTime;
  const headingRefs = opts.headingRefs || null;
  const visRunners = getVisibleRunners();
  const primary = getPrimaryRunner();
  const effectiveColorMode = state.colorMode === 'auto'
    ? (visRunners.length > 1 ? 'runner' : 'pace')
    : state.colorMode;

  // 1. Optional ISOM purple course overprint
  if (state.showOverprint && state.course.controls?.length) {
    drawCourseOverprint(ctx, state.course, state.course.scalePxPerM, state.overprintScale);
  }

  // 2. Straight reference line for selected leg
  if (!isCleanStatic && state.showStraightRef && state.selectedLegIdx !== null && primary?.legs?.[state.selectedLegIdx]) {
    const L = primary.legs[state.selectedLegIdx];
    const p1 = primary.track[L.i1], p2 = primary.track[L.i2];
    if (p1 && p2) {
      ctx.save();
      ctx.setLineDash([12 * us, 8 * us]);
      ctx.strokeStyle = 'rgba(30, 41, 59, 0.72)';
      ctx.lineWidth = 2.6 * us;
      ctx.beginPath(); ctx.moveTo(p1[0], p1[1]); ctx.lineTo(p2[0], p2[1]); ctx.stroke();
      ctx.restore();
    }
  }

  // 3. Draw tracks (hovered runner last, else primary last so focus stays cleanly on top)
  const hoveredId = !isCleanStatic ? (state.hoveredRunnerId || null) : null;
  const hasHover = !!(hoveredId && visRunners.some(r => r.id === hoveredId));
  const drawOrder = [...visRunners].sort((a, b) => {
    const pa = hasHover && a.id === hoveredId ? 2 : (a === primary ? 1 : 0);
    const pb = hasHover && b.id === hoveredId ? 2 : (b === primary ? 1 : 0);
    return pa - pb;
  });
  const baseLineW = (state.lineWidth || 5) * us;
  const selectedLeg = (state.selectedLegIdx !== null && primary?.legs?.[state.selectedLegIdx]) ? primary.legs[state.selectedLegIdx] : null;
  const hideMissedLeg = !isCleanStatic && state.pkSyncMode === 'leg' && state.selectedLegIdx !== null;

  for (const r of drawOrder) {
    if (hideMissedLeg && r.legs?.[state.selectedLegIdx]?.missed) continue;
    const isHov = hasHover && r.id === hoveredId;
    const lineW = isHov ? baseLineW * 1.35 : baseLineW;
    const trk = r.track;
    const rt = isCleanStatic
      ? (r.meta?.total_time || trk[trk.length - 1][2])
      : getRunnerTimeAtGlobal(r, globalT, state.selectedLegIdx, state.pkSyncMode);
    const cur = getInterpolatedState(trk, rt);
    const curIdx = cur.idx;

    // Background faded full track when trailMode === 'full' and not cleanStatic
    if (!isCleanStatic && state.trailMode === 'full') {
      ctx.save();
      ctx.lineWidth = lineW * 0.7;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = effectiveColorMode === 'runner' ? r.color : '#334155';
      ctx.globalAlpha = 0.22;
      ctx.beginPath();
      for (let i = 0; i < trk.length; i++) {
        if (i === 0 || trk[i][8] !== trk[i - 1][8] || (trk[i][2] - trk[i - 1][2] > 30)) ctx.moveTo(trk[i][0], trk[i][1]);
        else ctx.lineTo(trk[i][0], trk[i][1]);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Active stroke segment bounds
    const fullBrightTrack = !isCleanStatic && (state.alignMode || !state.imgLoaded);
    let iStart = 0;
    const iEnd = (isCleanStatic || fullBrightTrack) ? trk.length - 1 : Math.max(0, curIdx);
    if (!isCleanStatic && !fullBrightTrack && state.trailMode === 'comet') {
      const tCut = rt - 60;
      while (iStart < iEnd && trk[iStart][2] < tCut) iStart++;
    }
    // In leg sync mode during video/playback with a selected leg, emphasize that leg cleanly
    const useSegHighlight = !isCleanStatic && !fullBrightTrack && selectedLeg && r.legs?.[state.selectedLegIdx] && state.pkSyncMode === 'leg';
    if (useSegHighlight) {
      iStart = Math.max(iStart, r.legs[state.selectedLegIdx].i1);
    }

    // Soft translucent white halo for map contour readability
    const trkAlpha = isHov ? 1.0 : (hasHover ? 0.18 : Math.max(0.25, Math.min(1, state.trackOpacity ?? 0.85)));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(255,255,255,${(0.56 * trkAlpha).toFixed(2)})`;
    ctx.lineWidth = lineW + (visRunners.length >= 8 && !isHov ? 1.4 : 2.2) * us;
    ctx.beginPath();
    let started = false;
    for (let i = iStart; i <= iEnd; i++) {
      if (!started || trk[i][8] !== trk[i - 1][8] || (trk[i][2] - trk[i - 1][2] > 30)) {
        ctx.moveTo(trk[i][0], trk[i][1]); started = true;
      } else ctx.lineTo(trk[i][0], trk[i][1]);
    }
    if (!isCleanStatic && !fullBrightTrack && iEnd >= iStart) ctx.lineTo(cur.pos[0], cur.pos[1]);
    ctx.stroke();
    ctx.restore();

    // Colored track pass
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = lineW;
    if (effectiveColorMode === 'runner') {
      ctx.globalAlpha = trkAlpha;
      ctx.strokeStyle = r.color;
      ctx.beginPath();
      started = false;
      for (let i = iStart; i <= iEnd; i++) {
        if (!started || trk[i][8] !== trk[i - 1][8] || (trk[i][2] - trk[i - 1][2] > 30)) {
          ctx.moveTo(trk[i][0], trk[i][1]); started = true;
        } else ctx.lineTo(trk[i][0], trk[i][1]);
      }
      if (!isCleanStatic && !fullBrightTrack && iEnd >= iStart) ctx.lineTo(cur.pos[0], cur.pos[1]);
      ctx.stroke();
    } else {
      for (let i = Math.max(1, iStart + 1); i <= iEnd; i++) {
        if (trk[i][8] !== trk[i - 1][8] || (trk[i][2] - trk[i - 1][2] > 30)) continue;
        const age = rt - trk[i][2];
        const alpha = ((!isCleanStatic && !fullBrightTrack && state.trailMode === 'comet') ? Math.max(0.12, 1 - age / 60) : 1) * trkAlpha;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = effectiveColorMode === 'hr' ? hrToColor(trk[i][6]) : paceToColor(trk[i][4]);
        ctx.beginPath();
        ctx.moveTo(trk[i - 1][0], trk[i - 1][1]);
        ctx.lineTo(trk[i][0], trk[i][1]);
        ctx.stroke();
      }
      if (!isCleanStatic && !fullBrightTrack && iEnd >= iStart && trk[iEnd]) {
        ctx.globalAlpha = trkAlpha;
        ctx.strokeStyle = effectiveColorMode === 'hr' ? hrToColor(cur.pt[6]) : paceToColor(cur.pt[4]);
        ctx.beginPath();
        ctx.moveTo(trk[iEnd][0], trk[iEnd][1]);
        ctx.lineTo(cur.pos[0], cur.pos[1]);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 4. Slow zones (primary runner only, hidden in cleanStatic)
  if (!isCleanStatic && state.showSlowZones && primary?.slowZones?.length) {
    ctx.save();
    for (const z of primary.slowZones) {
      ctx.strokeStyle = 'rgba(220, 38, 38, 0.86)';
      ctx.fillStyle = 'rgba(220, 38, 38, 0.14)';
      ctx.lineWidth = 2.6 * us;
      ctx.setLineDash([6 * us, 4 * us]);
      ctx.beginPath(); ctx.arc(z.x, z.y, z.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.setLineDash([]);
      const lbl = `${z.dur}s`;
      const fs = Math.round(13 * us);
      ctx.font = `bold ${fs}px system-ui, "Microsoft YaHei", sans-serif`;
      const tw = ctx.measureText(lbl).width;
      ctx.fillStyle = '#dc2626';
      ctx.beginPath(); ctx.roundRect(z.x - tw / 2 - 5 * us, z.y - z.r - 19 * us, tw + 10 * us, 18 * us, 4 * us); ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(lbl, z.x, z.y - z.r - 10 * us);
    }
    ctx.restore();
  }

  // 5. Split time bubbles (primary runner only, hidden in cleanStatic)
  if (!isCleanStatic && state.showSplitLabels && primary?.controls?.length) {
    ctx.save();
    const fs = Math.round(12 * us);
    ctx.font = `700 ${fs}px ui-monospace, Consolas, monospace`;
    for (const c of primary.controls) {
      if (c.id === 'S' || typeof c.t !== 'number') continue;
      const lbl = `${c.id} · ${fmtTime(c.t)}`;
      const tw = ctx.measureText(lbl).width;
      const pw = tw + 10 * us, ph = 18 * us;
      ctx.fillStyle = 'rgba(15, 23, 42, 0.82)';
      ctx.beginPath(); ctx.roundRect(c.x - pw / 2, c.y - 34 * us, pw, ph, 5 * us); ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(lbl, c.x, c.y - 25 * us);
    }
    ctx.restore();
  }

  // 6. Draft tap-to-snap points (while importing)
  if (!isCleanStatic && state.draftControls?.length) {
    ctx.save();
    ctx.strokeStyle = '#9333ea';
    ctx.fillStyle = '#9333ea';
    ctx.lineWidth = 3 * us;
    if (state.draftControls.length > 1) {
      ctx.beginPath();
      ctx.moveTo(state.draftControls[0].x, state.draftControls[0].y);
      for (let i = 1; i < state.draftControls.length; i++) ctx.lineTo(state.draftControls[i].x, state.draftControls[i].y);
      ctx.stroke();
    }
    for (const dc of state.draftControls) {
      ctx.beginPath(); ctx.arc(dc.x, dc.y, 14 * us, 0, Math.PI * 2); ctx.fillStyle = 'rgba(147,51,234,0.18)'; ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#581c87';
      ctx.font = `bold ${Math.round(14 * us)}px system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(dc.id, dc.x, dc.y - 22 * us);
    }
    ctx.restore();
  }

  // 7. Runner heading arrows (hidden in cleanStatic) + anti-clutter pill tags
  if (!isCleanStatic) {
    const tagMode = !state.showRunnerTag ? 'off' : (state.tagMode || 'smart');
    const crowdScale = visRunners.length >= 10 ? 0.80 : (visRunners.length >= 6 ? 0.90 : 1.0);
    const effArrowScale = (state.arrowScale || 1.0) * crowdScale;
    const rankMap = new Map();
    if (visRunners.length > 1) {
      const stList = computeLivePkStandings(visRunners, globalT, state.selectedLegIdx, state.pkSyncMode, state.course);
      stList.forEach((it, idx) => rankMap.set(it.r.id, idx + 1));
    }
    const tagEntries = [];
    let startAnchor = null;
    let finishAnchor = null;

    for (const r of drawOrder) {
      if (hideMissedLeg && r.legs?.[state.selectedLegIdx]?.missed) continue;
      const isHov = hasHover && r.id === hoveredId;
      const lc = computeRunnerLifecycle(r, globalT, state.selectedLegIdx, state.pkSyncMode, primary, state.course, visRunners.length);
      if (!startAnchor && lc.startPt) startAnchor = lc.startPt;
      if (!finishAnchor && lc.finishPt) finishAnchor = lc.finishPt;

      const refObj = headingRefs ? (headingRefs[r.id] || (headingRefs[r.id] = { val: 0 })) : (r._hRef || (r._hRef = { val: 0 }));
      const heading = getHeadingAtTime(r.track, lc.rt, refObj);
      const useFade = (tagMode === 'smart' || tagMode === 'focus') && !isHov && visRunners.length >= 4;
      const aAlpha = isHov ? 1.0 : (hasHover ? 0.22 : (useFade ? lc.arrowAlpha : 1.0));
      const aScale = isHov ? (state.arrowScale || 1.0) : (useFade ? effArrowScale * lc.arrowScaleMul : effArrowScale);
      drawRunnerArrow(ctx, lc.pos[0], lc.pos[1], heading, r.color, us, aScale, aAlpha);

      if (tagMode !== 'off' && r.tag && (!hasHover || isHov)) {
        tagEntries.push({
          r,
          tag: r.tag,
          color: r.color,
          x: lc.pos[0],
          y: lc.pos[1],
          rank: rankMap.get(r.id) || 999,
          isPrimary: r === primary,
          isHovered: isHov,
          finished: lc.finished,
          atStart: lc.atStart,
          finishTagAlpha: lc.finishTagAlpha,
        });
      }
    }
    if (tagMode !== 'off' && tagEntries.length) {
      drawSmartRunnerTags(ctx, tagEntries, {
        tagMode,
        visCount: visRunners.length,
        s: us * effArrowScale,
        startAnchor,
        finishAnchor,
        lang: state.lang,
      });
    }
  }

  // 8. Receipt offset preview beads (cyan dots updating live as user nudges offset)
  if (!isCleanStatic && state.receiptPreviewPts?.length) {
    const px = 1 / Math.max(0.08, state.zoom || 1);
    ctx.save();
    for (const bp of state.receiptPreviewPts) {
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, 7 * px, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(6, 182, 212, 0.92)';
      ctx.fill();
      ctx.lineWidth = 2 * px;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.font = `700 ${10 * px}px ui-monospace, Consolas, monospace`;
      ctx.fillStyle = '#0e7490';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 3 * px;
      ctx.strokeText(String(bp.id || ''), bp.x, bp.y - 9 * px);
      ctx.fillText(String(bp.id || ''), bp.x, bp.y - 9 * px);
    }
    ctx.restore();
  }

  // 9. Draggable alignment pins (only in alignMode)
  if (!isCleanStatic && state.alignMode && state.customAnchors?.length) {
    drawAlignPins(ctx, state);
  }
}

export function drawAlignPins(ctx, state) {
  const anchors = state.customAnchors || [];
  if (!anchors.length) return;
  const px = 1 / Math.max(0.08, state.zoom || 1);
  const colors = ['#16a34a', '#2563eb', '#9333ea', '#d97706', '#e11d48'];

  ctx.save();
  if (anchors.length >= 2) {
    const chain = [...anchors].sort((a, b) => ((Number.isInteger(a.idx) ? a.idx : 0) - (Number.isInteger(b.idx) ? b.idx : 0)));
    ctx.save();
    ctx.setLineDash([6 * px, 5 * px]);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
    ctx.lineWidth = 1.6 * px;
    ctx.beginPath();
    ctx.moveTo(chain[0].x, chain[0].y);
    for (let k = 1; k < chain.length; k++) ctx.lineTo(chain[k].x, chain[k].y);
    ctx.stroke();
    ctx.restore();
  }

  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i];
    const col = colors[i % colors.length];
    const hovered = state.hoveredPinIdx === i;
    const r = (hovered ? 17 : 14) * px;

    // Outer translucent ring with white halo so underlying map stays visible
    ctx.beginPath();
    ctx.arc(a.x, a.y, r, 0, Math.PI * 2);
    ctx.fillStyle = hovered ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.14)';
    ctx.fill();
    ctx.lineWidth = 5 * px;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.stroke();
    ctx.lineWidth = 2.6 * px;
    ctx.strokeStyle = col;
    ctx.stroke();

    // Crisp crosshair + center dot at exact anchor point
    const ch = 7 * px;
    ctx.lineWidth = 1.6 * px;
    ctx.strokeStyle = col;
    ctx.beginPath();
    ctx.moveTo(a.x - ch, a.y); ctx.lineTo(a.x + ch, a.y);
    ctx.moveTo(a.x, a.y - ch); ctx.lineTo(a.x, a.y + ch);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(a.x, a.y, 2.5 * px, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();

    // Offset pill label
    let lbl = String(a.id || i);
    if (a.id === 'A') lbl = state.lang === 'en' ? 'A Start' : 'A 起点';
    else if (a.id === 'B') lbl = state.lang === 'en' ? 'B Far' : 'B 远点';
    ctx.font = `700 ${11.5 * px}px system-ui, "Microsoft YaHei", sans-serif`;
    const tw = ctx.measureText(lbl).width;
    const lx = a.x + 14 * px;
    const ly = a.y - 20 * px;
    const pw = tw + 10 * px;
    const ph = 18 * px;
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.roundRect(lx, ly, pw, ph, 5 * px);
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.4 * px;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(lbl, lx + 5 * px, ly + ph / 2 + 0.5 * px);
  }
  ctx.restore();
}

export function drawMainMapViewfinder(ctx, fr, stateZoom, lang) {
  if (!fr || fr.z <= 0) return;
  const vw = fr.vidW / fr.z;
  const vh = fr.vidH / fr.z;
  const fx = fr.x - vw / 2;
  const fy = fr.y - vh / 2;
  const px = 1 / Math.max(0.05, stateZoom);

  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 4.5 * px;
  ctx.strokeRect(fx, fy, vw, vh);
  ctx.strokeStyle = '#e11d48';
  ctx.lineWidth = 2.2 * px;
  ctx.setLineDash([10 * px, 6 * px]);
  ctx.strokeRect(fx, fy, vw, vh);
  ctx.setLineDash([]);

  const bl = Math.min(vw, vh) * 0.12;
  ctx.lineWidth = 3.5 * px;
  ctx.beginPath();
  ctx.moveTo(fx, fy + bl); ctx.lineTo(fx, fy); ctx.lineTo(fx + bl, fy);
  ctx.moveTo(fx + vw - bl, fy); ctx.lineTo(fx + vw, fy); ctx.lineTo(fx + vw, fy + bl);
  ctx.moveTo(fx, fy + vh - bl); ctx.lineTo(fx, fy + vh); ctx.lineTo(fx + bl, fy + vh);
  ctx.moveTo(fx + vw - bl, fy + vh); ctx.lineTo(fx + vw, fy + vh); ctx.lineTo(fx + vw, fy + vh - bl);
  ctx.stroke();

  const lbl = `${t(lang, 'viewfinder.label')} ${fr.aspect}`;
  ctx.font = `bold ${11 * px}px system-ui, "Microsoft YaHei", sans-serif`;
  const tw = ctx.measureText(lbl).width;
  const pw = tw + 12 * px, ph = 20 * px;
  ctx.fillStyle = '#e11d48';
  ctx.fillRect(fx, fy - ph - 2 * px, pw, ph);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(lbl, fx + 6 * px, fy - ph / 2 - 2 * px);
  ctx.restore();
}
