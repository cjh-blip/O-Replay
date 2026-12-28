// Dock tabs, header KPIs, live HUD, legs table, PK comparison matrix, insights & anchor list.
// All untrusted strings are escaped via escapeHtml() and CSS colors validated via sanitizeColor().

import { t } from './i18n.js';
import { escapeHtml, sanitizeColor } from './dom-utils.js';
import {
  state, getPrimaryRunner, getVisibleRunners,
  getInterpolatedState, getLegAtTime, getRunnerTimeAtGlobal,
  getGlobalMaxTime, fmtTime, fmtPaceFromSpeed, fmtPaceFromSec,
} from '../core/state.js';
import { drawProfile } from '../render/profile-renderer.js';
import { buildPkComparison, computeLivePkStandings } from '../core/metrics.js';
import { updateVideoMetaAndPreview } from '../export/video-export.js';

let _ctx = null;

export function configurePanelsContext(ctx) {
  _ctx = ctx;
}

function getMapImg() { return _ctx?.mapImg || null; }
function getMapCanvas() { return _ctx?.mapCanvas || null; }
function getProfileCanvas() { return _ctx?.profileCanvas || null; }
function getProfileCtx() { return _ctx?.profileCtx || null; }
function callFitBox(x0, y0, x1, y1, instant) { _ctx?.fitBox?.(x0, y0, x1, y1, instant); }
function callRealignGpx() { _ctx?.realignAllGpxRunners?.(); }

export function refreshProfileCanvas() {
  const pc = getProfileCanvas();
  const pctx = getProfileCtx();
  if (pc && pctx) drawProfile(pc, pctx);
}

export function refreshAllViews() {
  updateHeaderAndMeta();
  renderLegsTable();
  renderPkPanel();
  renderInsights();
  renderAnchorList();
  updateHUD();
  refreshProfileCanvas();
  const mi = getMapImg(), mc = getMapCanvas();
  if (mi && mc) updateVideoMetaAndPreview(mi, mc);
}

export function updateHeaderAndMeta() {
  const title = state.lang === 'en' ? (state.course.titleEn || state.course.title) : state.course.title;
  const sub = state.lang === 'en' ? (state.course.subtitleEn || state.course.subtitle) : state.course.subtitle;
  document.getElementById('hdrTitle').textContent = title || 'O-Replay';
  document.getElementById('hdrSub').textContent = sub || '';
  document.getElementById('inpRaceTitle').value = state.course.title || '';

  const p = getPrimaryRunner();
  document.getElementById('kpiTime').textContent = p ? fmtTime(p.meta?.total_time) : '--:--';
  document.getElementById('kpiDist').textContent = p ? `${((p.meta?.total_dist || 0) / 1000).toFixed(2)} km` : '-- km';
  document.getElementById('kpiClimb').textContent = p ? `${Math.round(p.meta?.total_climb || 0)} m` : '-- m';
  document.getElementById('kpiHr').textContent = (p && p.meta?.avg_hr > 0) ? `${Math.round(p.meta.avg_hr)} bpm` : '-- bpm';
  const readTot = (p?.meta?.reading_moving_s || 0) + (p?.meta?.reading_stopped_s || 0);
  document.getElementById('kpiReadWrap').classList.toggle('hidden', readTot <= 0);
  if (readTot > 0) document.getElementById('kpiRead').textContent = fmtTime(readTot);
  if (p) document.getElementById('inpRunnerTag').value = p.tag || '';

  const hasPk = getVisibleRunners().length > 1;
  document.getElementById('selPkSync').classList.toggle('hidden', !hasPk);
  document.getElementById('hudPkBoard').classList.toggle('hidden', !hasPk);
  document.getElementById('btnViewA')?.classList.toggle('hidden', !state.course.hasDualMap);
  document.getElementById('btnViewB')?.classList.toggle('hidden', !state.course.hasDualMap);
}

export function updateHUD() {
  const maxT = getGlobalMaxTime();
  const p = getPrimaryRunner();
  document.getElementById('timeTot').textContent = fmtTime(maxT);
  document.getElementById('timeCur').textContent = fmtTime(state.currentTime);
  const scrub = document.getElementById('rngScrub');
  if (scrub && maxT > 0) scrub.value = Math.round((state.currentTime / maxT) * 1000);

  if (!p || !p.track?.length) {
    document.getElementById('hudLeg').textContent = '--';
    document.getElementById('hudTime').textContent = '00:00';
    document.getElementById('hudStats').textContent = '--';
    return;
  }
  const pt = getRunnerTimeAtGlobal(p, state.currentTime, state.selectedLegIdx, state.pkSyncMode);
  const cur = getInterpolatedState(p.track, pt);
  const legInfo = getLegAtTime(p, pt);
  const badgeEl = document.getElementById('hudMapBadge');
  if (badgeEl) {
    badgeEl.textContent = p.source === 'gpx'
      ? 'GPX'
      : ((p.source === 'osim-replay' || p.source === 'synthetic-demo') ? 'O-SIM' : 'MAP');
  }
  document.getElementById('hudLeg').textContent = legInfo?.leg?.id || '--';
  document.getElementById('hudTime').textContent = fmtTime(pt);
  const statParts = [`${fmtPaceFromSpeed(cur.pt[4])}/km`];
  if (cur.pt[6] > 0) statParts.push(`${Math.round(cur.pt[6])} bpm`);
  if ((p.meta?.total_climb || 0) > 0) statParts.push(`${Math.round(cur.pt[5])} m`);
  statParts.push(`${(cur.pt[3] / 1000).toFixed(2)} km`);
  document.getElementById('hudStats').textContent = statParts.join(' · ');

  // Update PK live board safely (escaped tags & validated colors)
  const vis = getVisibleRunners();
  const pkEl = document.getElementById('hudPkBoard');
  if (vis.length > 1 && pkEl) {
    const prevList = pkEl.querySelector('.pk-hud-list');
    const prevScroll = prevList ? prevList.scrollTop : 0;
    const standings = computeLivePkStandings(vis, state.currentTime, state.selectedLegIdx, state.pkSyncMode, state.course);
    const primary = getPrimaryRunner();
    const canCollapse = standings.length > 6;
    const shown = (canCollapse && state.pkBoardCollapsed)
      ? (() => {
          const top = standings.slice(0, 5);
          if (primary && !top.some(it => it.r === primary)) {
            const pIdx = standings.findIndex(it => it.r === primary);
            if (pIdx >= 0) top.push({ ...standings[pIdx], rankOverride: pIdx + 1 });
          }
          return top;
        })()
      : standings;

    const headHtml = canCollapse ? `
      <div class="pk-hud-head">
        <span>${escapeHtml(t(state.lang, 'pk.boardTitle'))} · ${standings.length}</span>
        <button id="btnTogglePkBoard" type="button" class="pk-hud-toggle">${escapeHtml(t(state.lang, state.pkBoardCollapsed ? 'pk.expand' : 'pk.collapse'))}</button>
      </div>
    ` : '';
    const rowsHtml = shown.map((item, idx) => {
      const rank = item.rankOverride || (idx + 1);
      return `
      <div class="pk-hud-row ${item.missed ? 'pk-row-miss' : ''}" data-runner-id="${escapeHtml(item.r.id)}">
        <span class="pk-dot" style="background:${sanitizeColor(item.r.color)}"></span>
        <span class="pk-hud-name">${item.missed ? '—' : `${rank}.`} ${escapeHtml(item.r.tag)}</span>
        <span class="pk-gap ${item.finished ? 'pk-fin' : ''} ${item.missed ? 'pk-miss' : ''}">${escapeHtml(item.badge)}</span>
      </div>`;
    }).join('');
    pkEl.innerHTML = `${headHtml}<div class="pk-hud-list">${rowsHtml}</div>`;
    const newList = pkEl.querySelector('.pk-hud-list');
    if (newList && prevScroll > 0) newList.scrollTop = prevScroll;
    pkEl.querySelectorAll('.pk-hud-row[data-runner-id]').forEach(rowEl => {
      rowEl.addEventListener('mouseenter', () => { state.hoveredRunnerId = rowEl.dataset.runnerId; });
      rowEl.addEventListener('mouseleave', () => {
        if (state.hoveredRunnerId === rowEl.dataset.runnerId) state.hoveredRunnerId = null;
      });
    });
    pkEl.onmouseleave = () => { state.hoveredRunnerId = null; };
    pkEl.querySelector('#btnTogglePkBoard')?.addEventListener('click', e => {
      e.stopPropagation();
      state.pkBoardCollapsed = !state.pkBoardCollapsed;
      updateHUD();
    });
  }
}

export function renderLegsTable() {
  const tbody = document.getElementById('legsTbody');
  const p = getPrimaryRunner();
  if (!p || !p.legs?.length) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#94a3b8;padding:18px">${state.lang === 'en' ? 'No splits yet' : '暂无分段数据'}</td></tr>`;
    return;
  }
  const list = p.legs.map((L, idx) => ({ ...L, origIdx: idx }));
  if (state.sortBy === 'dt') list.sort((a, b) => b.dt - a.dt);
  else if (state.sortBy === 'detour') list.sort((a, b) => b.detour - a.detour);
  else if (state.sortBy === 'low') list.sort((a, b) => (b.low_s || 0) - (a.low_s || 0));

  tbody.innerHTML = list.map(L => `
    <tr data-leg="${L.origIdx}" class="${state.selectedLegIdx === L.origIdx ? 'selected' : ''} ${L.missed ? 'pk-miss' : ''}">
      <td><strong>${escapeHtml(L.id)}</strong></td>
      <td class="mono">${L.missed ? '--' : fmtTime(L.dt)}</td>
      <td class="mono">${L.missed ? '--' : `${Math.round(L.act_d)}/${Math.round(L.str_d)}`}</td>
      <td class="mono ${L.missed ? 'pk-miss' : (L.detour >= 25 ? 'detour-hi' : 'detour-ok')}">${L.missed ? '--' : `${L.detour >= 0 ? '+' : ''}${L.detour.toFixed(0)}%`}</td>
      <td class="mono">${L.missed ? '--' : fmtPaceFromSec(L.pace_s)}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr[data-leg]').forEach(tr => {
    tr.addEventListener('click', () => selectLeg(parseInt(tr.dataset.leg, 10)));
  });
}

export function setPkVisibilityPreset(mode) {
  if (!state.runners.length) return;
  if (mode === 'all') {
    for (const r of state.runners) r.visible = true;
  } else if (mode === 'solo') {
    state.runners.forEach((r, i) => { r.visible = (i === state.primaryRunnerIdx); });
  } else if (mode === 'top5') {
    const legIdx = state.selectedLegIdx;
    const ranked = state.runners.map((r, i) => ({
      i,
      metric: (legIdx !== null && r.legs?.[legIdx])
        ? (r.legs[legIdx].missed ? Infinity : r.legs[legIdx].dt)
        : (r.meta?.total_time || Infinity),
    })).sort((a, b) => a.metric - b.metric);
    const keep = new Set(ranked.slice(0, 5).map(x => x.i));
    state.runners.forEach((r, i) => { r.visible = keep.has(i); });
  }
  updateHeaderAndMeta();
  renderPkPanel();
  updateHUD();
  updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
}

export function renderPkPanel() {
  const countEl = document.getElementById('pkCountBadge');
  if (countEl) countEl.textContent = `${getVisibleRunners().length}/${state.runners.length}`;
  const rosterEl = document.getElementById('pkRosterList');
  rosterEl.innerHTML = state.runners.map((r, idx) => {
    const selLeg = state.selectedLegIdx !== null ? r.legs?.[state.selectedLegIdx] : null;
    const metaTxt = selLeg
      ? (selLeg.missed ? (state.lang === 'en' ? 'Missed' : '未跑该段') : `${fmtTime(selLeg.dt)} · ${Math.round(selLeg.act_d)}m`)
      : `${fmtTime(r.meta?.total_time)} · ${((r.meta?.total_dist || 0) / 1000).toFixed(2)}k`;
    return `
    <div class="pk-card" data-runner-id="${escapeHtml(r.id)}">
      <input type="checkbox" data-pk-vis="${idx}" ${r.visible ? 'checked' : ''} title="Show/Hide" />
      <input type="color" class="pk-color-inp" data-pk-color="${idx}" value="${sanitizeColor(r.color)}" title="Color" />
      <input class="pk-tag-inp" data-pk-tag="${idx}" value="${escapeHtml(r.tag)}" maxlength="12" />
      <span class="pk-meta mono">${metaTxt}</span>
      <button class="pk-mini-btn ${idx === state.primaryRunnerIdx ? 'active' : ''}" data-pk-prim="${idx}" title="Set primary">★</button>
      ${state.runners.length > 1 ? `<button class="pk-mini-btn" data-pk-del="${idx}" title="Remove">✕</button>` : ''}
    </div>`;
  }).join('');
  rosterEl.querySelectorAll('.pk-card[data-runner-id]').forEach(cardEl => {
    cardEl.addEventListener('mouseenter', () => { state.hoveredRunnerId = cardEl.dataset.runnerId; });
    cardEl.addEventListener('mouseleave', () => {
      if (state.hoveredRunnerId === cardEl.dataset.runnerId) state.hoveredRunnerId = null;
    });
  });
  rosterEl.onmouseleave = () => { state.hoveredRunnerId = null; };

  rosterEl.querySelectorAll('[data-pk-vis]').forEach(el => {
    el.addEventListener('change', e => {
      state.runners[+e.target.dataset.pkVis].visible = e.target.checked;
      updateHeaderAndMeta();
      renderPkPanel();
      updateHUD();
      updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
    });
  });
  rosterEl.querySelectorAll('[data-pk-color]').forEach(el => {
    el.addEventListener('input', e => {
      const i = +e.target.dataset.pkColor;
      state.runners[i].color = sanitizeColor(e.target.value, state.runners[i].color);
      const ths = document.querySelectorAll('#pkThead th');
      // Refresh matrix header colors and HUD
      const cmp = buildPkComparison(state.runners);
      if (ths.length === cmp.runners.length + 1) {
        cmp.runners.forEach((cr, ci) => { ths[ci + 1].style.color = sanitizeColor(cr.color); });
      }
      updateHUD();
      updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
    });
  });
  rosterEl.querySelectorAll('[data-pk-tag]').forEach(el => {
    el.addEventListener('input', e => {
      const i = +e.target.dataset.pkTag;
      state.runners[i].tag = e.target.value;
      if (i === state.primaryRunnerIdx) document.getElementById('inpRunnerTag').value = e.target.value;
      updateHUD();
    });
  });
  rosterEl.querySelectorAll('[data-pk-prim]').forEach(el => {
    el.addEventListener('click', e => {
      state.primaryRunnerIdx = +e.target.dataset.pkPrim;
      updateHeaderAndMeta(); renderLegsTable(); renderInsights(); renderPkPanel();
    });
  });
  rosterEl.querySelectorAll('[data-pk-del]').forEach(el => {
    el.addEventListener('click', e => {
      const i = +e.target.dataset.pkDel;
      state.runners.splice(i, 1);
      if (state.primaryRunnerIdx >= state.runners.length) state.primaryRunnerIdx = 0;
      refreshAllViews();
    });
  });

  // Comparison matrix
  const cmp = buildPkComparison(state.runners);
  const thead = document.getElementById('pkThead');
  const tbody = document.getElementById('pkTbody');
  if (!cmp.rows.length) {
    thead.innerHTML = '';
    tbody.innerHTML = `<tr><td style="padding:14px;text-align:center;color:#94a3b8">${state.lang === 'en' ? 'Need >=1 runner with split legs' : '至少需 1 名含分段数据的选手'}</td></tr>`;
    return;
  }
  thead.innerHTML = `<tr><th>${escapeHtml(t(state.lang, 'th.leg'))}</th>${cmp.runners.map(r => `<th style="color:${sanitizeColor(r.color)}">${escapeHtml(r.tag)}</th>`).join('')}</tr>`;
  tbody.innerHTML = cmp.rows.map(row => `
    <tr data-pk-leg="${row.legIdx}" class="${state.selectedLegIdx === row.legIdx ? 'selected' : ''}">
      <td><strong>${escapeHtml(row.legId)}</strong></td>
      ${row.entries.map(en => {
        if (en.missed) return `<td class="mono pk-miss">--</td>`;
        const showGap = !en.isBest && (en.gapRounded ?? Math.round(en.gap)) > 0;
        return `
        <td class="mono ${en.isBest ? 'pk-win' : 'pk-lag'}">
          ${fmtTime(en.dt)}${showGap ? ` <small>+${en.gapRounded ?? Math.round(en.gap)}s</small>` : ''}
        </td>`;
      }).join('')}
    </tr>
  `).join('');
  tbody.querySelectorAll('tr[data-pk-leg]').forEach(tr => {
    tr.addEventListener('click', () => selectLeg(parseInt(tr.dataset.pkLeg, 10)));
  });

  document.getElementById('btnSyncRace').classList.toggle('active', state.pkSyncMode === 'race');
  document.getElementById('btnSyncLeg').classList.toggle('active', state.pkSyncMode === 'leg');
  document.getElementById('selPkSync').value = state.pkSyncMode;
}

export function renderInsights() {
  const p = getPrimaryRunner();
  const sumEl = document.getElementById('insightsSummary');
  const extraEl = document.getElementById('osimExtraStats');
  const listEl = document.getElementById('insightsList');
  if (!p) { sumEl.textContent = '--'; listEl.innerHTML = ''; return; }
  const m = p.meta || {};
  sumEl.textContent = state.lang === 'en'
    ? `${p.tag}: ${((m.total_dist || 0) / 1000).toFixed(2)} km, ${fmtTime(m.total_time)}, climb ${Math.round(m.total_climb || 0)} m` + (m.avg_hr > 0 ? `, avg HR ${Math.round(m.avg_hr)} bpm` : '')
    : `${p.tag}：实跑 ${((m.total_dist || 0) / 1000).toFixed(2)} km，总用时 ${fmtTime(m.total_time)}，爬升 ${Math.round(m.total_climb || 0)} m` + (m.avg_hr > 0 ? `，平均心率 ${Math.round(m.avg_hr)} bpm` : '');

  const chips = [];
  if (m.reading_moving_s > 0 || m.reading_stopped_s > 0) {
    chips.push(`${state.lang === 'en' ? 'Move Read' : '跑动读图'} ${m.reading_moving_s}s`);
    chips.push(`${state.lang === 'en' ? 'Stop Read' : '停步读图'} ${m.reading_stopped_s}s`);
  }
  if (m.fight_meters > 0) chips.push(`${state.lang === 'en' ? 'Fight' : '重丛'} ${m.fight_meters}m`);
  if (m.lowest_energy) chips.push(`${state.lang === 'en' ? 'Min Energy' : '最低体力'} ${m.lowest_energy}%`);
  extraEl.classList.toggle('hidden', !chips.length);
  extraEl.innerHTML = chips.map(c => `<span class="extra-chip">${escapeHtml(c)}</span>`).join('');

  const legs = (p.legs || []).map((L, idx) => ({ ...L, idx }));
  if (!legs.length) { listEl.innerHTML = ''; return; }
  const topDetour = [...legs].sort((a, b) => b.detour - a.detour).slice(0, 2);
  const topLong = [...legs].sort((a, b) => b.dt - a.dt).slice(0, 2);
  const picks = [];
  for (const x of [...topLong, ...topDetour]) if (!picks.some(y => y.idx === x.idx)) picks.push(x);

  listEl.innerHTML = picks.slice(0, 4).map(L => `
    <div class="insight-card" data-ins-leg="${L.idx}">
      <strong>${escapeHtml(L.id)}</strong> · <span class="mono">${fmtTime(L.dt)}</span> · ${Math.round(L.act_d)}m / ${Math.round(L.str_d)}m
      (<span class="${L.detour >= 25 ? 'detour-hi' : 'detour-ok'}">${L.detour >= 0 ? '+' : ''}${L.detour.toFixed(0)}%</span>)
    </div>
  `).join('');
  listEl.querySelectorAll('[data-ins-leg]').forEach(el => {
    el.addEventListener('click', () => selectLeg(parseInt(el.dataset.insLeg, 10)));
  });
}

export function renderAnchorList() {
  const box = document.getElementById('anchorList');
  box.innerHTML = state.customAnchors.map((a, idx) => `
    <div class="mini-item">
      <span><strong>[${escapeHtml(a.map)}] ${escapeHtml(a.id)}</strong> · ${fmtTime(a.t)} → (${Math.round(a.x)}, ${Math.round(a.y)})</span>
      <button type="button" data-del-anc="${idx}">✕</button>
    </div>
  `).join('');
  box.querySelectorAll('[data-del-anc]').forEach(b => {
    b.addEventListener('click', () => {
      state.customAnchors.splice(+b.dataset.delAnc, 1);
      renderAnchorList();
      callRealignGpx();
    });
  });
}

export function selectLeg(idx) {
  const p = getPrimaryRunner();
  if (!p || !p.legs?.[idx]) return;
  const L = p.legs[idx];
  state.selectedLegIdx = idx;
  state.currentTime = L.t1;

  // Fit all visible runners that actually possess leg idx
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const r of getVisibleRunners()) {
    const rL = r.legs?.[idx];
    if (!rL || rL.missed || !r.track?.length) continue;
    for (let i = Math.max(0, rL.i1); i <= Math.min(r.track.length - 1, rL.i2); i++) {
      const pt = r.track[i];
      if (!pt) continue;
      if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
      if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
    }
  }
  if (Number.isFinite(minX)) {
    const pad = Math.max(70, Math.max(maxX - minX, maxY - minY) * 0.25);
    callFitBox(minX - pad, minY - pad, maxX + pad, maxY + pad, false);
  }
  state.viewMode = 'custom';
  document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
  document.getElementById('selectedLegBadge').classList.remove('hidden');
  document.getElementById('selectedLegText').textContent =
    `${L.id} (${fmtTime(L.dt)} · ${Math.round(L.act_d)}m/${Math.round(L.str_d)}m · ${L.detour >= 0 ? '+' : ''}${L.detour.toFixed(0)}%)`;
  renderLegsTable();
  renderPkPanel();
  updateHUD();
  refreshProfileCanvas();
  updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
}

export function clearSelectedLeg() {
  state.selectedLegIdx = null;
  document.getElementById('selectedLegBadge').classList.add('hidden');
  renderLegsTable();
  renderPkPanel();
  updateHUD();
  refreshProfileCanvas();
  updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
}

export function switchTab(k) {
  state.activeTab = k;
  const tabMap = {
    legs: ['tabBtnLegs', 'tabLegs'],
    pk: ['tabBtnPk', 'tabPk'],
    insights: ['tabBtnInsights', 'tabInsights'],
    import: ['tabBtnImport', 'tabImport'],
    export: ['tabBtnExport', 'tabExport'],
  };
  for (const [id, [bId, pId]] of Object.entries(tabMap)) {
    document.getElementById(bId)?.classList.toggle('active', id === k);
    document.getElementById(pId)?.classList.toggle('hidden', id !== k);
  }
  if (k === 'export') updateVideoMetaAndPreview(getMapImg(), getMapCanvas());
  if (k === 'pk') renderPkPanel();
}
