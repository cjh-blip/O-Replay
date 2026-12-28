// Unified client-side parsers:
//  - GPX (XML with optional HR / cadence / elevation)
//  - O-SIM Course JSON (both v1 center-origin & O-SIM.course NW-origin)
//  - O-SIM Run Replay JSON (trace / timeline / punches / splits / pulse / reading / terrain)
//  - Purple Pen (.ppen) & IOF XML 3.0 CourseData
//  - O-Replay bundle JSON
// Works in both browser (DOMParser) and Node.js unit tests (lightweight XML regex fallback).

let _osimReplaySeq = 0;

function parseXmlDoc(xmlText) {
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
    const err = doc.querySelector('parsererror');
    if (err) throw new Error('Invalid XML: ' + (err.textContent || '').slice(0, 80));
    return doc;
  }
  return null;
}

function getAttr(tagStr, name) {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tagStr);
  return m ? (m[1] !== undefined ? m[1] : m[2]) : null;
}

function getTagVal(block, tag) {
  const m = new RegExp(`<[^>/\\s]*:?${tag}\\b[^>]*>([^<]*)</`).exec(block);
  return m ? m[1].trim() : null;
}

export function parseGpxXml(xmlText, name = 'GPX', refOrigin = null) {
  const raw = [];
  const doc = parseXmlDoc(xmlText);
  if (doc) {
    const pts = doc.getElementsByTagName('trkpt');
    for (const pt of pts) {
      const lat = parseFloat(pt.getAttribute('lat'));
      const lon = parseFloat(pt.getAttribute('lon'));
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const eleEl = pt.getElementsByTagName('ele')[0];
      const timeEl = pt.getElementsByTagName('time')[0];
      const ele = eleEl ? parseFloat(eleEl.textContent) : 0;
      const tMs = timeEl ? Date.parse(timeEl.textContent) : NaN;
      let hr = 0, cad = 0;
      const all = pt.getElementsByTagName('*');
      for (const ch of all) {
        const ln = (ch.localName || ch.tagName || '').toLowerCase();
        if (ln === 'hr') hr = parseInt(ch.textContent, 10) || 0;
        if (ln === 'cad') cad = parseInt(ch.textContent, 10) || 0;
      }
      raw.push({ lat, lon, ele: isFinite(ele) ? ele : 0, tMs, hr, cad });
    }
  } else {
    // Node.js fallback parser
    const re = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/g;
    let m;
    while ((m = re.exec(xmlText)) !== null) {
      const lat = parseFloat(getAttr(m[1], 'lat'));
      const lon = parseFloat(getAttr(m[1], 'lon'));
      if (!isFinite(lat) || !isFinite(lon)) continue;
      const body = m[2];
      const ele = parseFloat(getTagVal(body, 'ele') || '0') || 0;
      const timeStr = getTagVal(body, 'time');
      const tMs = timeStr ? Date.parse(timeStr) : NaN;
      const hr = parseInt(getTagVal(body, 'hr') || '0', 10) || 0;
      const cad = parseInt(getTagVal(body, 'cad') || '0', 10) || 0;
      raw.push({ lat, lon, ele, tMs, hr, cad });
    }
  }
  if (raw.length < 2) throw new Error('GPX has fewer than 2 track points');

  const useRef = refOrigin && Number.isFinite(refOrigin.lat0) && Number.isFinite(refOrigin.lon0);
  const lat0 = useRef ? refOrigin.lat0 : raw.reduce((s, p) => s + p.lat, 0) / raw.length;
  const lon0 = useRef ? refOrigin.lon0 : raw.reduce((s, p) => s + p.lon, 0) / raw.length;
  const R = 6371000;
  const cosLat = Math.cos((lat0 * Math.PI) / 180);
  const firstTimed = raw.find(p => Number.isFinite(p.tMs));
  const t0 = firstTimed ? firstTimed.tMs : 0;

  const enu = [], ts = [], dist = [0], ele = [], hr = [], cad = [];
  for (let i = 0; i < raw.length; i++) {
    const e = ((raw[i].lon - lon0) * Math.PI) / 180 * R * cosLat;
    const n = ((raw[i].lat - lat0) * Math.PI) / 180 * R;
    enu.push([e, n]);
    ts.push(isNaN(raw[i].tMs) ? i : (raw[i].tMs - t0) / 1000);
    if (i > 0) dist.push(dist[i - 1] + Math.hypot(e - enu[i - 1][0], n - enu[i - 1][1]));
    ele.push(raw[i].ele);
    hr.push(raw[i].hr);
    cad.push(raw[i].cad);
  }
  // Smoothed speed (+-8s, skipping GPS gaps > 30s)
  const spd = new Array(raw.length).fill(0);
  for (let i = 0; i < raw.length; i++) {
    let j0 = i, j1 = i;
    while (j0 > 0 && ts[i] - ts[j0] < 8 && (ts[j0] - ts[j0 - 1] < 30)) j0--;
    while (j1 < raw.length - 1 && ts[j1] - ts[i] < 8 && (ts[j1 + 1] - ts[j1] < 30)) j1++;
    const dt = ts[j1] - ts[j0];
    spd[i] = dt > 0 ? Math.min(8.0, (dist[j1] - dist[j0]) / dt) : 0;
  }
  return { name, lat0, lon0, enu, ts, dist, spd, ele, hr, cad, startTimeMs: firstTimed ? firstTimed.tMs : null };
}

function inferMapSizeM(obj, knownArea) {
  if (knownArea === 'qingshiling') return { w: 2000, h: 2000 };
  if (obj.sheet && obj.sheet.full && obj.sheet.cx && obj.sheet.cy) {
    return { w: obj.sheet.cx * 2, h: obj.sheet.cy * 2 };
  }
  return { w: 2000, h: 2000 };
}

/**
 * Parse O-SIM Course JSON:
 *  - New format: { format: "O-SIM.course" | "O-SIM.<venue>", coordinates: "NW:E,S:m", points: [...], marked: [...] }
 *  - Legacy v1 format: { version: 1, area: "qingshiling", start: {x,z}, controls: [{x,z,code}], finish: {x,z} }
 */
export function parseOsimCourseJson(obj, imgW = 2048, imgH = 2048, mapWOverride = null, mapHOverride = null) {
  const isNew = obj && typeof obj.format === 'string' && obj.format.startsWith('O-SIM.') && Array.isArray(obj.points);
  const isLegacy = obj && obj.start && obj.finish && Array.isArray(obj.controls);
  if (!isNew && !isLegacy) throw new Error('Unrecognized O-SIM course JSON format');

  const inferred = inferMapSizeM(obj, obj.venue || obj.area);
  const mapW = mapWOverride || inferred.w;
  const mapH = mapHOverride || inferred.h;
  const sx = imgW / mapW;
  const sy = imgH / mapH;

  let controls = [];
  let marked = [];
  let scale = (obj.sheet && obj.sheet.scale) || obj.scale || 10000;
  let title = obj.name || obj.title || 'O-SIM Course';

  if (isNew) {
    const isNW = !obj.coordinates || obj.coordinates.startsWith('NW');
    controls = obj.points.map((pt, idx) => {
      const xm = pt.x;
      const ym = isNW ? pt.y : (mapH - pt.y);
      const dispId = pt.kind === 'start' ? 'S' : (pt.kind === 'finish' ? 'F' : String(idx));
      return {
        id: dispId,
        code: String(pt.code || dispId),
        kind: pt.kind || 'control',
        map: 'A',
        x: Math.round(xm * sx * 10) / 10,
        y: Math.round(ym * sy * 10) / 10,
        x_m: xm,
        y_m: ym,
        iof: pt.iof || {}
      };
    });
    if (Array.isArray(obj.marked)) {
      marked = obj.marked.map(m => ({
        leg: m.leg,
        via: (m.via || []).map(v => [
          Math.round(v.x * sx * 10) / 10,
          Math.round((isNW ? v.y : (mapH - v.y)) * sy * 10) / 10
        ])
      }));
    }
  } else {
    // Legacy center-origin (x east, z south)
    const seq = [
      { ...obj.start, kind: 'start', code: obj.start.code || 'S' },
      ...obj.controls.map(c => ({ ...c, kind: 'control' })),
      { ...obj.finish, kind: 'finish', code: obj.finish.code || 'F' }
    ];
    let maxAbs = 0;
    for (const p of seq) maxAbs = Math.max(maxAbs, Math.abs(p.x || 0), Math.abs(p.z || 0));
    const halfW = mapWOverride ? mapW / 2 : (obj.area === 'qingshiling' ? 1000 : Math.max(1000, Math.ceil(maxAbs / 500) * 500));
    const halfH = mapHOverride ? mapH / 2 : halfW;
    const effSx = imgW / (halfW * 2);
    const effSy = imgH / (halfH * 2);
    controls = seq.map((pt, idx) => {
      const xm = pt.x + halfW;
      const ym = pt.z + halfH;
      const dispId = pt.kind === 'start' ? 'S' : (pt.kind === 'finish' ? 'F' : String(idx));
      return {
        id: dispId,
        code: String(pt.code || dispId),
        kind: pt.kind,
        map: 'A',
        x: Math.round(xm * effSx * 10) / 10,
        y: Math.round(ym * effSy * 10) / 10,
        x_m: xm,
        y_m: ym,
        iof: pt.description ? { desc: pt.description } : {}
      };
    });
  }

  let courseDist = 0;
  for (let i = 0; i < controls.length - 1; i++) {
    courseDist += Math.hypot(controls[i + 1].x_m - controls[i].x_m, controls[i + 1].y_m - controls[i].y_m);
  }
  return {
    format: isNew ? obj.format : 'O-SIM.v1',
    title,
    scale,
    mapWidthM: mapW,
    mapHeightM: mapH,
    courseDist: Math.round(courseDist),
    controls,
    marked,
  };
}

/**
 * Parse O-SIM Run Replay JSON (exported after finishing a simulated run).
 * Example fields: course, scale, time, meters, splits[], trace[{x,z}], timeline[[t,x,z,dist,hr,pace,state,event?]], punches[{code,time,meters,position:{x,z}}], pulse{mean,peak,samples}, reading{movingSeconds,stoppedSeconds}, terrain
 */
export function parseOsimReplayJson(obj, imgW = 2048, imgH = 2048, mapW = null, mapH = null, filename = 'O-SIM Run') {
  if (!obj || (!Array.isArray(obj.timeline) && !Array.isArray(obj.trace))) {
    throw new Error('Not a valid O-SIM replay JSON');
  }
  const hasTimeline = Array.isArray(obj.timeline) && obj.timeline.length >= 2;
  const ptsRaw = hasTimeline
    ? obj.timeline.map(row => ({ t: row[0], x: row[1], z: row[2], d: row[3] || 0, hr: row[4] || 0, pace: row[5] || 0, evt: row[7] || '' }))
    : obj.trace.map((p, i) => ({ t: i * ((obj.time || 600) / Math.max(1, obj.trace.length - 1)), x: p.x, z: p.z, d: 0, hr: 0, pace: 0, evt: '' }));

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of ptsRaw) {
    if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
  }
  const punches = Array.isArray(obj.punches) ? obj.punches : [];
  for (const pu of punches) {
    if (pu.position) {
      minX = Math.min(minX, pu.position.x); maxX = Math.max(maxX, pu.position.x);
      minZ = Math.min(minZ, pu.position.z); maxZ = Math.max(maxZ, pu.position.z);
    }
  }

  // Coordinate mapping:
  // If explicit mapW/mapH given and coordinates fit [0, mapW], use direct NW mapping;
  // otherwise auto-fit bounding box with clean margin so any map image displays immediately.
  let offsetX = 0, offsetY = 0, sx = 1, sy = 1, scalePxPerM = 1;
  if (mapW && mapH && minX >= -50 && maxX <= mapW + 50 && minZ >= -50 && maxZ <= mapH + 50) {
    sx = imgW / mapW; sy = imgH / mapH;
    scalePxPerM = (sx + sy) / 2;
  } else {
    const spanX = Math.max(50, maxX - minX);
    const spanZ = Math.max(50, maxZ - minZ);
    const pad = Math.max(spanX, spanZ) * 0.08;
    offsetX = minX - pad;
    offsetY = minZ - pad;
    const s = Math.min(imgW / (spanX + pad * 2), imgH / (spanZ + pad * 2));
    sx = s; sy = s; scalePxPerM = s;
  }

  const mapPt = (xm, zm) => [(xm - offsetX) * sx, (zm - offsetY) * sy];
  const track = [];
  let cumD = 0;
  for (let i = 0; i < ptsRaw.length; i++) {
    const p = ptsRaw[i];
    if (i > 0) {
      const prev = ptsRaw[i - 1];
      cumD += Math.hypot(p.x - prev.x, p.z - prev.z);
    }
    const distM = p.d > 0 ? p.d : cumD;
    let spd = 0;
    if (p.pace && p.pace > 30) spd = Math.min(8.0, 1000 / p.pace);
    else if (i > 0) {
      const prev = ptsRaw[i - 1];
      const dt = p.t - prev.t;
      const dd = Math.hypot(p.x - prev.x, p.z - prev.z);
      spd = dt > 0 ? Math.min(8.0, dd / dt) : 0;
    }
    const [px, py] = mapPt(p.x, p.z);
    track.push([
      Math.round(px * 10) / 10, Math.round(py * 10) / 10,
      Math.round(p.t * 10) / 10, Math.round(distM * 10) / 10,
      Math.round(spd * 100) / 100, 0,
      Math.round(p.hr || 0), 0, 0
    ]);
  }

  // Controls & legs from exact punches
  const controls = [];
  const startPos = mapPt(ptsRaw[0].x, ptsRaw[0].z);
  controls.push({ id: 'S', code: 'S', kind: 'start', map: 'A', x: Math.round(startPos[0] * 10) / 10, y: Math.round(startPos[1] * 10) / 10, idx: 0, t: track[0][2] });
  for (let i = 0; i < punches.length; i++) {
    const pu = punches[i];
    const isFin = pu.code === 'F' || pu.code === 'Finish';
    const pos = pu.position ? mapPt(pu.position.x, pu.position.z) : [0, 0];
    let idx = 0;
    for (let j = 0; j < track.length; j++) {
      if (track[j][2] >= pu.time) { idx = j; break; }
      idx = j;
    }
    controls.push({
      id: isFin ? 'F' : String(i + 1),
      code: String(pu.code),
      kind: isFin ? 'finish' : 'control',
      map: 'A',
      x: Math.round(pos[0] * 10) / 10,
      y: Math.round(pos[1] * 10) / 10,
      idx,
      t: Math.round(pu.time * 10) / 10
    });
  }

  const legs = [];
  for (let k = 0; k < controls.length - 1; k++) {
    const c1 = controls[k], c2 = controls[k + 1];
    const dt = Math.max(0, c2.t - c1.t);
    const actD = Math.max(0, (track[c2.idx][3] - track[c1.idx][3]));
    const strD = Math.hypot(c2.x - c1.x, c2.y - c1.y) / Math.max(1e-5, scalePxPerM);
    const detour = strD > 1 ? ((actD / strD) - 1) * 100 : 0;
    const paceS = actD > 5 ? dt / (actD / 1000) : 0;
    let hrSum = 0, hrCnt = 0, lowS = 0;
    for (let j = c1.idx + 1; j <= c2.idx; j++) {
      if (track[j][6] > 0) { hrSum += track[j][6]; hrCnt++; }
      if (track[j][4] < 1.1) lowS += (track[j][2] - track[j - 1][2]);
    }
    legs.push({
      id: `${c1.id}→${c2.id}`, from: c1.id, to: c2.id, fromCode: c1.code, toCode: c2.code,
      map: 'A', i1: c1.idx, i2: c2.idx, t1: c1.t, t2: c2.t, dt: Math.round(dt * 10) / 10,
      act_d: Math.round(actD * 10) / 10, str_d: Math.round(strD * 10) / 10,
      detour: Math.round(detour * 10) / 10, pace_s: Math.round(paceS * 10) / 10,
      climb: 0, avg_hr: hrCnt ? Math.round((hrSum / hrCnt) * 10) / 10 : 0, low_s: Math.round(lowS)
    });
  }

  _osimReplaySeq += 1;
  const baseTag = (obj.course || filename.replace(/\.json$/i, '') || 'O-SIM').trim();
  return {
    id: 'osim-' + Date.now() + '-' + _osimReplaySeq,
    tag: baseTag.slice(0, 12),
    name: obj.course || filename,
    source: 'osim-replay',
    track,
    controls,
    legs,
    scalePxPerM,
    meta: {
      total_dist: Math.round((obj.meters || track[track.length - 1][3]) * 10) / 10,
      total_time: Math.round((obj.time || track[track.length - 1][2]) * 10) / 10,
      total_climb: 0,
      avg_hr: obj.pulse?.mean || 0,
      max_hr: obj.pulse?.peak || 0,
      reading_moving_s: Math.round(obj.reading?.movingSeconds || 0),
      reading_stopped_s: Math.round(obj.reading?.stoppedSeconds || 0),
      fight_meters: Math.round(obj.terrain?.fightMeters || 0),
      wet_meters: Math.round(obj.terrain?.wetMeters || 0),
      lowest_energy: obj.terrain?.lowestEnergy ? Math.round(obj.terrain.lowestEnergy) : null,
      mistakes: obj.mistakes ?? 0,
      status: obj.status || 'OK',
    }
  };
}

/**
 * Parse Purple Pen (.ppen) or IOF XML 3.0 CourseData to extract ordered control points.
 */
export function parsePpenOrIofXml(xmlText, imgW = 2048, imgH = 2048, mapW = 2000, mapH = 2000) {
  const isPpen = xmlText.includes('<course-scribe-event');
  const isIof = xmlText.includes('<CourseData') || xmlText.includes('datastandard/3.0');
  if (!isPpen && !isIof) throw new Error('Unrecognized .ppen or IOF XML 3.0 file');

  let scale = 10000;
  let title = 'Imported Course';
  let rawCtrls = [];

  if (isPpen) {
    const scM = /<scale>(\d+)<\/scale>/.exec(xmlText);
    if (scM) scale = parseInt(scM[1], 10);
    const tlM = /<title>([^<]+)<\/title>/.exec(xmlText);
    if (tlM) title = tlM[1].trim();
    const ctrlMap = new Map();
    const cRe = /<control\b([^>]*)>([\s\S]*?)<\/control>/g;
    let m;
    while ((m = cRe.exec(xmlText)) !== null) {
      const id = getAttr(m[1], 'id');
      const kind = getAttr(m[1], 'kind') || 'normal';
      const code = getTagVal(m[2], 'code') || id;
      const locM = /<location\b([^>]*)\/?>/.exec(m[2]);
      if (id && locM) {
        ctrlMap.set(id, {
          id, code, kind: kind === 'start' ? 'start' : (kind === 'finish' ? 'finish' : 'control'),
          xmm: parseFloat(getAttr(locM[1], 'x')),
          ymm: parseFloat(getAttr(locM[1], 'y')),
        });
      }
    }
    // Follow first course linked list
    const ccMap = new Map();
    const ccRe = /<course-control\b([^>]*)(?:\/>|>([\s\S]*?)<\/course-control>)/g;
    while ((m = ccRe.exec(xmlText)) !== null) {
      const ccId = getAttr(m[1], 'id');
      const ctrlId = getAttr(m[1], 'control');
      const inner = m[2] || '';
      const nextM = /<next\b[^>]*course-control="([^"]+)"/.exec(inner);
      if (ccId && ctrlId) ccMap.set(ccId, { ctrlId, next: nextM ? nextM[1] : null });
    }
    const firstM = /<course\b[^>]*>[\s\S]*?<first\b[^>]*course-control="([^"]+)"/.exec(xmlText);
    if (firstM) {
      let cur = firstM[1], guard = 0;
      while (cur && ccMap.has(cur) && guard++ < 200) {
        const node = ccMap.get(cur);
        const c = ctrlMap.get(node.ctrlId);
        if (c) rawCtrls.push(c);
        cur = node.next;
      }
    } else {
      rawCtrls = Array.from(ctrlMap.values());
    }
    if (!rawCtrls.length) throw new Error('No controls found in .ppen file');
    // Normalize mm coords to pixels inside image bounds
    const xs = rawCtrls.map(c => c.xmm), ys = rawCtrls.map(c => c.ymm);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const spanX = Math.max(10, maxX - minX), spanY = Math.max(10, maxY - minY);
    const pad = Math.max(spanX, spanY) * 0.1;
    const s = Math.min(imgW / (spanX + pad * 2), imgH / (spanY + pad * 2));
    return {
      format: 'ppen',
      title,
      scale,
      mapWidthM: mapW,
      mapHeightM: mapH,
      controls: rawCtrls.map((c, idx) => ({
        id: c.kind === 'start' ? 'S' : (c.kind === 'finish' ? 'F' : String(idx)),
        code: String(c.code),
        kind: c.kind,
        map: 'A',
        x: Math.round((c.xmm - minX + pad) * s * 10) / 10,
        y: Math.round((maxY - c.ymm + pad) * s * 10) / 10,
        iof: {}
      })),
      marked: []
    };
  }

  // IOF XML 3.0 CourseData
  const scM = /<Scale>(\d+(?:\.\d+)?)<\/Scale>/.exec(xmlText);
  if (scM) scale = Math.round(parseFloat(scM[1]));
  const nameM = /<Course>[\s\S]*?<Name>([^<]+)<\/Name>/.exec(xmlText);
  if (nameM) title = nameM[1].trim();
  const ctrlMap = new Map();
  const cRe = /<Control\b([^>]*)>([\s\S]*?)<\/Control>/g;
  let m;
  while ((m = cRe.exec(xmlText)) !== null) {
    const type = (getAttr(m[1], 'type') || 'Control').toLowerCase();
    const id = getTagVal(m[2], 'Id');
    const mpM = /<MapPosition\b([^>]*)\/?>/.exec(m[2]);
    if (id && mpM) {
      ctrlMap.set(id, {
        id, code: id, kind: type === 'start' ? 'start' : (type === 'finish' ? 'finish' : 'control'),
        xmm: parseFloat(getAttr(mpM[1], 'x')),
        ymm: parseFloat(getAttr(mpM[1], 'y')),
      });
    }
  }
  const firstCourseM = /<Course\b[^>]*>([\s\S]*?)<\/Course>/.exec(xmlText);
  const courseScope = firstCourseM ? firstCourseM[1] : xmlText;
  const orderRe = /<CourseControl\b[^>]*>[\s\S]*?<Control>([^<]+)<\/Control>/g;
  while ((m = orderRe.exec(courseScope)) !== null) {
    const cid = m[1].trim();
    if (ctrlMap.has(cid)) rawCtrls.push(ctrlMap.get(cid));
  }
  if (!rawCtrls.length) rawCtrls = Array.from(ctrlMap.values());
  if (!rawCtrls.length) throw new Error('No controls found in IOF XML 3.0 file');
  const xs = rawCtrls.map(c => c.xmm), ys = rawCtrls.map(c => c.ymm);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const spanX = Math.max(10, maxX - minX), spanY = Math.max(10, maxY - minY);
  const pad = Math.max(spanX, spanY) * 0.1;
  const s = Math.min(imgW / (spanX + pad * 2), imgH / (spanY + pad * 2));
  return {
    format: 'iof3',
    title,
    scale,
    mapWidthM: mapW,
    mapHeightM: mapH,
    controls: rawCtrls.map((c, idx) => ({
      id: c.kind === 'start' ? 'S' : (c.kind === 'finish' ? 'F' : String(idx)),
      code: String(c.code),
      kind: c.kind,
      map: 'A',
      x: Math.round((c.xmm - minX + pad) * s * 10) / 10,
      y: Math.round((maxY - c.ymm + pad) * s * 10) / 10,
      iof: {}
    })),
    marked: []
  };
}

export function detectAndParseJson(text, imgW, imgH, mapW = null, mapH = null, filename = 'file.json') {
  const obj = JSON.parse(text);
  if (obj && obj.schema === 'O-Replay.bundle.v1') return { type: 'bundle', data: obj };
  if (obj && (Array.isArray(obj.timeline) || (Array.isArray(obj.trace) && Array.isArray(obj.punches)))) {
    return { type: 'osim-replay', data: parseOsimReplayJson(obj, imgW, imgH, mapW, mapH, filename) };
  }
  if (obj && ((typeof obj.format === 'string' && obj.format.startsWith('O-SIM.')) || (obj.start && obj.finish && Array.isArray(obj.controls)))) {
    return { type: 'osim-course', data: parseOsimCourseJson(obj, imgW, imgH, mapW, mapH) };
  }
  throw new Error('Unsupported JSON schema');
}
