// Elevation, speed & heart-rate timeline profile canvas renderer.

import { state, getPrimaryRunner, getGlobalMaxTime } from '../core/state.js';

export function drawProfile(profileCanvas, profileCtx) {
  const rect = profileCanvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = window.devicePixelRatio || 1;
  const cw = Math.round(rect.width * dpr), ch = Math.round(rect.height * dpr);
  if (profileCanvas.width !== cw || profileCanvas.height !== ch) {
    profileCanvas.width = cw;
    profileCanvas.height = ch;
  }
  const w = rect.width, h = rect.height, ctx = profileCtx;
  ctx.save(); ctx.scale(dpr, dpr); ctx.clearRect(0, 0, w, h);

  const p = getPrimaryRunner();
  const trk = p?.track || [];
  const totalT = Math.max(1, getGlobalMaxTime());
  const padTop = 18, padBot = 4, plotH = h - padTop - padBot;

  if (state.selectedLegIdx !== null && p?.legs?.[state.selectedLegIdx]) {
    const L = p.legs[state.selectedLegIdx];
    ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
    ctx.fillRect((L.t1 / totalT) * w, padTop, ((L.t2 - L.t1) / totalT) * w, plotH);
  }
  if (trk.length > 1) {
    let minE = Infinity, maxE = -Infinity;
    for (const pt of trk) { if (pt[5] < minE) minE = pt[5]; if (pt[5] > maxE) maxE = pt[5]; }
    const eSpan = Math.max(15, maxE - minE);
    ctx.beginPath(); ctx.moveTo(0, h - padBot);
    for (const pt of trk) ctx.lineTo((pt[2] / totalT) * w, h - padBot - ((pt[5] - minE) / eSpan) * plotH);
    ctx.lineTo(w, h - padBot); ctx.closePath();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.28)'; ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < trk.length; i++) {
      const x = (trk[i][2] / totalT) * w;
      const y = h - padBot - Math.min(1, trk[i][4] / 4.8) * plotH;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#059669'; ctx.lineWidth = 1.5; ctx.stroke();

    if (p.meta?.avg_hr > 0) {
      ctx.beginPath();
      for (let i = 0; i < trk.length; i++) {
        if (!trk[i][6]) continue;
        const x = (trk[i][2] / totalT) * w;
        const y = h - padBot - Math.max(0, Math.min(1, (trk[i][6] - 100) / 95)) * plotH;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = 'rgba(239,68,68,0.75)'; ctx.lineWidth = 1.2; ctx.stroke();
    }
  }
  const cx = (state.currentTime / totalT) * w;
  ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.8;
  ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, h); ctx.stroke();
  ctx.restore();
}
