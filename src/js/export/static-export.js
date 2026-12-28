// QuickRoute-style static track map PNG exporter (clean mode with external dark footer bar)
// + 100% offline single-file HTML bundle packer.

import { state, getPrimaryRunner, getVisibleRunners, fmtTime } from '../core/state.js';
import { renderSceneOnContext } from '../render/scene-renderer.js';
import { sanitizeColor } from '../ui/dom-utils.js';

export function exportStaticTrackMapPng(mapImg, cleanMode = true) {
  const vis = getVisibleRunners();
  if (!state.imgLoaded || !vis.length) throw new Error('Load map and at least one track first');

  const W = state.course.imgW || 2048;
  const H = state.course.imgH || 2048;
  const padX = Math.round(W * 0.028);
  const watermarkReserve = Math.max(140, Math.round(W * 0.11));
  const primary = getPrimaryRunner() || vis[0];
  const baseBarH = Math.max(96, Math.round(H * 0.056));

  // Pre-wrap multi-runner legend rows so footer height expands cleanly for 15-30 runners
  let barH = baseBarH;
  let badgeFs = Math.max(15, Math.round(W * 0.0095));
  const legendRows = [];
  const gapPx = Math.max(20, Math.round(W * 0.016));
  const dotR = Math.max(5.5, badgeFs * 0.34);
  const titleBandH = Math.max(52, Math.round(H * 0.030));
  const rowStep = Math.round(badgeFs * 1.65);

  if (vis.length > 1) {
    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    mctx.font = `600 ${badgeFs}px ui-monospace, "Microsoft YaHei", sans-serif`;
    const availW = Math.max(240, W - padX * 2 - watermarkReserve);
    const items = vis.map(r => {
      const txt = `${String(r.tag || 'RUN').slice(0, 12)}  ${fmtTime(r.meta?.total_time)}  ${((r.meta?.total_dist || 0) / 1000).toFixed(2)}km`;
      return {
        color: sanitizeColor(r.color, '#dc2626'),
        txt,
        itemW: dotR * 2 + 8 + mctx.measureText(txt).width,
      };
    });
    let curRow = [];
    let curW = 0;
    for (const it of items) {
      const needW = curRow.length ? (gapPx + it.itemW) : it.itemW;
      if (curRow.length && curW + needW > availW) {
        legendRows.push(curRow);
        curRow = [it];
        curW = it.itemW;
      } else {
        curRow.push(it);
        curW += needW;
      }
    }
    if (curRow.length) legendRows.push(curRow);
    barH = Math.max(baseBarH, titleBandH + legendRows.length * rowStep + 20);
  }

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H + barH;
  const ctx = canvas.getContext('2d');

  // 1. Base map + track (clean QuickRoute style hides arrows/bubbles/slow circles!)
  ctx.drawImage(mapImg, 0, 0, W, H);
  renderSceneOnContext(ctx, state, { cleanStatic: cleanMode });

  // 2. Solid external dark footer bar (never covers map credits!)
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, H, W, barH);
  const titleStr = state.lang === 'en' ? (state.course.titleEn || state.course.title) : state.course.title;
  ctx.fillStyle = '#f8fafc';
  ctx.font = `700 ${Math.round(Math.min(38, baseBarH * 0.30))}px system-ui, "Microsoft YaHei", sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(titleStr, padX, H + (vis.length > 1 ? titleBandH * 0.56 : barH * 0.36));

  if (vis.length > 1) {
    ctx.font = `600 ${badgeFs}px ui-monospace, "Microsoft YaHei", sans-serif`;
    for (let ri = 0; ri < legendRows.length; ri++) {
      let lx = padX;
      const ly = H + titleBandH + ri * rowStep + rowStep * 0.45;
      for (const it of legendRows[ri]) {
        ctx.fillStyle = it.color;
        ctx.beginPath(); ctx.arc(lx + dotR, ly, dotR, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#e2e8f0';
        ctx.fillText(it.txt, lx + dotR * 2 + 8, ly);
        lx += it.itemW + gapPx;
      }
    }
  } else {
    const stat = `${fmtTime(primary.meta?.total_time)}  ·  ${((primary.meta?.total_dist || 0) / 1000).toFixed(2)} km  ·  +${Math.round(primary.meta?.total_climb || 0)} m` +
      (primary.meta?.avg_hr > 0 ? `  ·  ${Math.round(primary.meta.avg_hr)} bpm` : '');
    ctx.fillStyle = '#cbd5e1';
    ctx.font = `600 ${Math.round(barH * 0.23)}px ui-monospace, Consolas, monospace`;
    ctx.fillText(stat, padX, H + barH * 0.72);

    // Draw pace heatmap bar only when single-runner track is rendered in pace mode
    const showPaceBar = (state.colorMode === 'pace' || state.colorMode === 'auto');
    if (showPaceBar) {
      const barW = Math.min(360, W * 0.22);
      const bx = W - padX - barW;
      const by = H + barH * 0.56;
      const bh = Math.max(10, Math.round(barH * 0.14));
      const grad = ctx.createLinearGradient(bx, 0, bx + barW, 0);
      grad.addColorStop(0.0, '#16a34a');
      grad.addColorStop(0.35, '#84cc16');
      grad.addColorStop(0.60, '#facc15');
      grad.addColorStop(0.82, '#f97316');
      grad.addColorStop(1.0, '#dc2626');
      ctx.fillStyle = grad;
      ctx.beginPath(); ctx.roundRect(bx, by, barW, bh, bh / 2); ctx.fill();
      ctx.fillStyle = '#94a3b8';
      ctx.font = `600 ${Math.round(barH * 0.18)}px ui-monospace, Consolas, monospace`;
      ctx.textAlign = 'left'; ctx.fillText("4'30\"/km", bx, H + barH * 0.34);
      ctx.textAlign = 'right'; ctx.fillText("14'00\"+", bx + barW, H + barH * 0.34);
    }
  }

  // Watermark right bottom
  ctx.fillStyle = '#64748b';
  ctx.font = `700 ${Math.round(barH * 0.19)}px system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText('O-Replay', W - padX, H + barH * 0.72);

  const dataUrl = canvas.toDataURL('image/png');
  const safeTitle = (state.course.title || 'O-Replay').replace(/[\\/:*?"<>|\s]+/g, '_');
  const filename = `${safeTitle}_${cleanMode ? 'clean' : 'annotated'}_trackmap.png`;
  return { dataUrl, filename, width: canvas.width, height: canvas.height };
}

export async function buildOfflineHtmlString(currentMapDataUrl) {
  // Embed current course & runners into a truly self-contained offline HTML document
  const payload = {
    schema: 'O-Replay.bundle.v1',
    course: { ...state.course },
    runners: state.runners.map(r => {
      const { _hRef, _gpxRaw, _trimRange, ...clean } = r;
      return clean;
    }),
  };

  // Clone DOM and clear transient UI states & sensitive API key inputs before serializing
  const clone = document.documentElement.cloneNode(true);
  clone.querySelector('#exportModal')?.classList.add('hidden');
  clone.querySelector('#toast')?.classList.add('hidden');
  clone.querySelector('#pickBanner')?.classList.add('hidden');
  clone.querySelector('#alignToolbar')?.classList.add('hidden');
  clone.querySelector('#noMapBanner')?.classList.add('hidden');
  clone.querySelector('#dropOverlay')?.classList.add('hidden');
  clone.querySelector('#geminiKeyBox')?.classList.add('hidden');
  const keyInp = clone.querySelector('#inpGeminiKey');
  if (keyInp) { keyInp.value = ''; keyInp.removeAttribute('value'); }
  const recTa = clone.querySelector('#txtReceiptInput');
  if (recTa) { recTa.value = ''; recTa.textContent = ''; }
  clone.querySelectorAll('#legsTbody, #pkTbody, #pkThead, #pkRosterList, #insightsList, #anchorList, #receiptTableWrap').forEach(el => {
    el.innerHTML = '';
  });

  // Update or insert embedded bundle + map data tags via DOM APIs (never regex-match inside JS source!)
  const jsonStr = JSON.stringify(payload).replace(/<\/script>/gi, '<\\/script>');
  let embedEl = clone.querySelector('script#__OREPLAY_EMBED__');
  if (!embedEl) {
    embedEl = document.createElement('script');
    embedEl.id = '__OREPLAY_EMBED__';
    embedEl.type = 'application/json';
    clone.querySelector('body').appendChild(embedEl);
  }
  embedEl.textContent = jsonStr;

  const safeMapSrc = JSON.stringify(currentMapDataUrl || '').replace(/<\/script>/gi, '<\\/script>');
  let mapEl = clone.querySelector('script#__OREPLAY_MAP_SRC__');
  if (!mapEl) {
    // Also remove any legacy un-ID'd map src script tag if present
    clone.querySelectorAll('script').forEach(s => {
      if (!s.src && s.textContent.trim().startsWith('window.__OREPLAY_MAP_SRC__=')) s.remove();
    });
    mapEl = document.createElement('script');
    mapEl.id = '__OREPLAY_MAP_SRC__';
    clone.querySelector('body').appendChild(mapEl);
  }
  mapEl.textContent = `window.__OREPLAY_MAP_SRC__=${safeMapSrc};`;

  // If running from dist/web/ (external assets/app.css + assets/bundle.js), fetch & inline them
  const extCss = clone.querySelector('link[rel="stylesheet"][href="assets/app.css"]');
  const extJs = clone.querySelector('script[src="assets/bundle.js"]');
  const devModuleJs = clone.querySelector('script[type="module"][src="js/app.js"]');
  if (devModuleJs && !extJs) {
    throw new Error('Offline HTML export requires built dist/web/ or dist/O-Replay-Offline.html (run scripts/build.py first).');
  }
  if (extCss) {
    const cssResp = await fetch('assets/app.css');
    if (!cssResp.ok) throw new Error('Failed to fetch assets/app.css for offline export');
    const safeCss = (await cssResp.text()).replace(/<\/style>/gi, '<\\/style>');
    const styleEl = document.createElement('style');
    styleEl.textContent = safeCss;
    extCss.replaceWith(styleEl);
  }
  if (extJs) {
    const jsResp = await fetch('assets/bundle.js');
    if (!jsResp.ok) throw new Error('Failed to fetch assets/bundle.js for offline export');
    const safeJs = (await jsResp.text()).replace(/<\/script>/gi, '<\\/script>');
    const scEl = document.createElement('script');
    scEl.textContent = safeJs;
    extJs.replaceWith(scEl);
  }

  // Ensure embed/map tags appear BEFORE the main inline bundle script when newly created
  const bodyEl = clone.querySelector('body');
  if (bodyEl && embedEl.parentNode === bodyEl && mapEl.parentNode === bodyEl) {
    const mainSc = Array.from(bodyEl.querySelectorAll('script')).find(
      s => s !== embedEl && s !== mapEl && !s.type && s.textContent.includes('O-Replay bundled build')
    );
    if (mainSc) {
      bodyEl.insertBefore(embedEl, mainSc);
      bodyEl.insertBefore(mapEl, mainSc);
    }
  }

  const html = '<!DOCTYPE html>\n' + clone.outerHTML;
  const safeTitle = (state.course.title || 'O-Replay').replace(/[\\/:*?"<>|\s]+/g, '_');
  return { html, filename: `${safeTitle}_O-Replay_offline.html` };
}
