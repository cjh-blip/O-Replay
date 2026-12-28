// Portable unit tests for O-Replay core parsers, georeferencing, DP snapping,
// metrics, tripod camera planner, and DOM security sanitizers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseGpxXml,
  parseOsimCourseJson,
  parseOsimReplayJson,
  parsePpenOrIofXml,
  detectAndParseJson,
} from '../src/js/core/parsers.js';
import {
  fitTransform,
  fitSimilarity2,
  applyGpxAlignment,
  snapControlsToTrackDP,
  createDefaultAlignPins,
  transformAnchors,
  findNearestTrackPoint,
} from '../src/js/core/align.js';
import { MAX_RUNNERS, RUNNER_PALETTE, getRunnerColor, state } from '../src/js/core/state.js';
import { buildRunnerLegs, detectSlowZones, buildPkComparison, computeLivePkStandings, computeRunnerLifecycle } from '../src/js/core/metrics.js';
import { computeSmartTagLayout } from '../src/js/render/scene-renderer.js';
import { buildLegShotPlan, resolveLegShotAtTime } from '../src/js/core/camera.js';
import {
  parseClockTimeSec,
  parseReceiptText,
  computeClockOffsetSec,
  estimateOffsetFromCourse,
  buildSplitLockedAnchors,
} from '../src/js/core/splits-receipt.js';
import { VISION_PROVIDERS } from '../src/js/ui/receipt-ocr.js';
import { escapeHtml, sanitizeColor, isSafeImageSrc } from '../src/js/ui/dom-utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const FIXTURES = path.join(__dirname, 'fixtures');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}

// 1. O-SIM.course (Qingshiling sample course)
test('parseOsimCourseJson (O-SIM.course NW-origin)', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/qingshiling_course.json'), 'utf8'));
  const res = parseOsimCourseJson(raw, 2048, 2048);
  assert.equal(res.format, 'O-SIM.course');
  assert.equal(res.controls.length, 21);
  assert.equal(res.controls[0].id, 'S');
  assert.equal(res.controls[20].id, 'F');
  assert.equal(res.marked.length, 2);
  assert.ok(res.courseDist > 6000 && res.courseDist < 6600, `Unexpected courseDist=${res.courseDist}`);
});

// 2. O-SIM v1 center-origin course (synthetic fixture)
test('parseOsimCourseJson (legacy v1 center-origin synthetic fixture)', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'synthetic_osim_course_v1.json'), 'utf8'));
  const res = parseOsimCourseJson(raw, 2048, 2048);
  assert.equal(res.format, 'O-SIM.v1');
  assert.equal(res.controls.length, 6); // S + 4 + F
  assert.ok(res.controls.every(c => c.x >= 0 && c.x <= 2048 && c.y >= 0 && c.y <= 2048));
});

// 3. O-SIM Run Replay JSON (synthetic fixture) + collision-free IDs
test('parseOsimReplayJson (synthetic replay + unique IDs)', () => {
  const txt = fs.readFileSync(path.join(FIXTURES, 'synthetic_osim_replay.json'), 'utf8');
  const d1 = detectAndParseJson(txt, 2048, 2048, null, null, 'replay_a.json');
  const d2 = detectAndParseJson(txt, 2048, 2048, null, null, 'replay_b.json');
  assert.equal(d1.type, 'osim-replay');
  const r = d1.data;
  assert.notEqual(r.id, d2.data.id, 'Concurrent replay imports must not collide on ID');
  assert.equal(r.track.length, 6);
  assert.equal(r.controls.length, 4); // S + 3 punches
  assert.equal(r.legs.length, 3);
  assert.equal(r.meta.avg_hr, 168);
  assert.equal(r.meta.max_hr, 184);
  assert.equal(r.meta.reading_moving_s, 42);
  assert.equal(r.meta.reading_stopped_s, 9);
  assert.equal(r.meta.fight_meters, 65);
});

// 4. GPX XML parsing (including missing initial timestamp & single-quoted attrs)
test('parseGpxXml (HR/ele/cad, single quotes, missing first time)', () => {
  const gpx = `<?xml version="1.0" encoding="UTF-8"?>
  <gpx version='1.1'><trk><trkseg>
    <trkpt lat='23.1000' lon='113.5000'><ele>50</ele></trkpt>
    <trkpt lat='23.1010' lon='113.5000'><ele>56</ele><time>2026-12-28T01:00:40Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>148</gpxtpx:hr><gpxtpx:cad>170</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
    <trkpt lat='23.1020' lon='113.5010'><ele>62</ele><time>2026-12-28T01:01:25Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>156</gpxtpx:hr><gpxtpx:cad>172</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>
  </trkseg></trk></gpx>`;
  const res = parseGpxXml(gpx, 'sample');
  assert.equal(res.enu.length, 3);
  assert.equal(res.ts[1], 0, 'First timed point should anchor t0');
  assert.equal(res.ts[2], 45);
  assert.equal(res.hr[1], 148);
  assert.equal(res.cad[2], 172);
  assert.ok(res.dist[2] > 200 && res.dist[2] < 320);
});

// 5. Purple Pen (.ppen) & IOF XML 3.0 (multi-course isolation!)
test('parsePpenOrIofXml (.ppen and multi-course IOF 3.0)', () => {
  const ppen = `<course-scribe-event><event id="1"><title>Test PP</title><map><scale>10000</scale></map></event>
    <control id="1" kind="start"><location x="10" y="20"/></control>
    <control id="2" kind="normal"><code>31</code><location x="40" y="60"/></control>
    <control id="3" kind="finish"><location x="90" y="100"/></control>
    <course id="1"><first course-control="101"/></course>
    <course-control id="101" control="1"><next course-control="102"/></course-control>
    <course-control id="102" control="2"><next course-control="103"/></course-control>
    <course-control id="103" control="3"/>
  </course-scribe-event>`;
  const r1 = parsePpenOrIofXml(ppen, 1000, 1000);
  assert.equal(r1.format, 'ppen');
  assert.equal(r1.controls.length, 3);
  assert.equal(r1.controls[1].code, '31');

  const iof = `<CourseData iofVersion="3.0" xmlns="http://www.orienteering.org/datastandard/3.0">
    <RaceCourseData><Map><Scale>4000</Scale></Map>
      <Control type="Start"><Id>S</Id><MapPosition x="0" y="0"/></Control>
      <Control type="Control"><Id>41</Id><MapPosition x="30" y="40"/></Control>
      <Control type="Control"><Id>42</Id><MapPosition x="50" y="60"/></Control>
      <Control type="Finish"><Id>F</Id><MapPosition x="80" y="90"/></Control>
      <Course><Name>Sprint A</Name>
        <CourseControl><Control>S</Control></CourseControl>
        <CourseControl><Control>41</Control></CourseControl>
        <CourseControl><Control>F</Control></CourseControl>
      </Course>
      <Course><Name>Sprint B</Name>
        <CourseControl><Control>S</Control></CourseControl>
        <CourseControl><Control>42</Control></CourseControl>
        <CourseControl><Control>F</Control></CourseControl>
      </Course>
    </RaceCourseData>
  </CourseData>`;
  const r2 = parsePpenOrIofXml(iof, 1000, 1000);
  assert.equal(r2.format, 'iof3');
  assert.equal(r2.scale, 4000);
  assert.equal(r2.controls.length, 3, 'Must isolate first <Course> block');
  assert.equal(r2.controls[1].code, '41');
});

// 6. Similarity & Affine transform accuracy
test('fitTransform (2-pt similarity & 4-pt affine residual < 0.01 px)', () => {
  const simAnc = [
    { e: 0, n: 0, x: 100, y: 500 },
    { e: 100, n: 0, x: 200, y: 500 },
  ];
  const tfSim = fitTransform(simAnc);
  assert.equal(tfSim.mode, 'similarity');
  const [sx, sy] = tfSim.map(100, 0);
  assert.ok(Math.hypot(sx - 200, sy - 500) < 0.01);

  const affAnc = [
    { e: 0, n: 0, x: 100, y: 500 },
    { e: 200, n: 0, x: 340, y: 490 },
    { e: 0, n: 200, x: 110, y: 260 },
    { e: 200, n: 200, x: 350, y: 250 },
  ];
  const tfAff = fitTransform(affAnc);
  assert.equal(tfAff.mode, 'affine');
  for (const a of affAnc) {
    const [x, y] = tfAff.map(a.e, a.n);
    assert.ok(Math.hypot(x - a.x, y - a.y) < 0.01);
  }
});

// 7. DP control snapping on QingShiLing demo track
test('snapControlsToTrackDP (21 controls strictly monotonic, low RMS)', () => {
  const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/qingshiling_demo_bundle.json'), 'utf8'));
  const r0 = bundle.runners[0];
  const res = snapControlsToTrackDP(bundle.course.controls, r0.track);
  assert.equal(res.matchedControls.length, 21);
  for (let i = 1; i < res.matchedControls.length; i++) {
    assert.ok(res.matchedControls[i].idx > res.matchedControls[i - 1].idx, 'Indices must strictly increase');
  }
  assert.ok(res.rmsPx < 8.0, `Expected RMS < 8px, got ${res.rmsPx}`);
  const legs = buildRunnerLegs(r0.track, res.matchedControls, bundle.course.scalePxPerM);
  assert.equal(legs.length, 20);
});

// 8. PK gap matrix, tie rounding (no +0s) & GPS gap slow-zone guard
test('buildPkComparison tie guard & detectSlowZones GPS gap guard', () => {
  const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/qingshiling_demo_bundle.json'), 'utf8'));
  const cmp = buildPkComparison(bundle.runners);
  assert.equal(cmp.runners.length, 2);
  assert.equal(cmp.rows.length, 20);
  const leg4445 = cmp.rows[14];
  assert.equal(leg4445.entries[1].isBest, true);
  assert.ok(leg4445.entries[0].gap > 40);

  // Sub-second rounding tie must be marked isBest (never "+0s")
  const tieCmp = buildPkComparison([
    { id: 'a', tag: 'A', color: '#dc2626', visible: true, legs: [{ id: '1→2', dt: 157.0, detour: 0 }] },
    { id: 'b', tag: 'B', color: '#2563eb', visible: true, legs: [{ id: '1→2', dt: 157.3, detour: 0 }] },
  ]);
  assert.equal(tieCmp.rows[0].entries[1].isBest, true);
  assert.equal(tieCmp.rows[0].entries[1].gapRounded, 0);

  // Synthetic track with 120s GPS dropout must NOT produce fake slow zone
  const gapTrk = [
    [0, 0, 0, 0, 3.0, 0, 140, 160, 0],
    [10, 0, 5, 10, 2.5, 0, 142, 162, 0],
    [100, 0, 125, 100, 0.5, 0, 130, 140, 0],
    [120, 0, 130, 120, 3.0, 0, 145, 165, 0],
  ];
  assert.equal(detectSlowZones(gapTrk, 1.0).length, 0);
});

// 9. Tripod-locked camera planner zero-drift check
test('buildLegShotPlan zero drift in leg_fixed & single transition in leg_approach', () => {
  const bundle = JSON.parse(fs.readFileSync(path.join(ROOT, 'demo/qingshiling_demo_bundle.json'), 'utf8'));
  const rfz = 1280 / 2048;
  const plan = buildLegShotPlan(bundle.runners, bundle.course, 1280, 720, rfz, 2.4, 30);
  assert.equal(plan.length, 20);
  const L14 = bundle.runners[0].legs[14];
  const s1 = resolveLegShotAtTime(bundle.runners[0], L14.t1 + 10, 'leg_fixed', 14, plan);
  const s2 = resolveLegShotAtTime(bundle.runners[0], L14.t1 + L14.dt * 0.5, 'leg_fixed', 14, plan);
  const s3 = resolveLegShotAtTime(bundle.runners[0], L14.t2 - 5, 'leg_fixed', 14, plan);
  assert.equal(s1.cam.x, s2.cam.x);
  assert.equal(s2.cam.x, s3.cam.x);
  assert.equal(s1.cam.z, s3.cam.z);
  const aEarly = resolveLegShotAtTime(bundle.runners[0], L14.t1 + 10, 'leg_approach', 14, plan);
  const aLate = resolveLegShotAtTime(bundle.runners[0], L14.t2 - 5, 'leg_approach', 14, plan);
  assert.ok(aLate.cam.z >= aEarly.cam.z);
});

// 10. DOM XSS & URL safety sanitizers
test('dom-utils sanitizers block XSS payloads and unsafe schemes', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(sanitizeColor('#2563eb'), '#2563eb');
  assert.equal(sanitizeColor('red;background:url(javascript:1)', '#000000'), '#000000');
  assert.equal(isSafeImageSrc('https://example.com/map.jpg'), true);
  assert.equal(isSafeImageSrc('demo/qingshiling_base_2048.jpg'), true);
  assert.equal(isSafeImageSrc('data:image/jpeg;base64,/9j/4AAQ'), true);
  assert.equal(isSafeImageSrc('javascript:alert(1)'), false);
  assert.equal(isSafeImageSrc('//evil.example/map.png'), false);
  assert.equal(isSafeImageSrc('data:text/html,<script>alert(1)</script>'), false);
});

// 11. Direct-manipulation GPX alignment helpers
test('createDefaultAlignPins, transformAnchors & findNearestTrackPoint', () => {
  const gpx = {
    enu: [[0, 0], [50, 10], [180, 120], [10, 5]], // start & finish close together; farthest point is idx 2
    ts: [0, 20, 90, 160],
  };
  const pins = createDefaultAlignPins(gpx, 2000, 1600);
  assert.equal(pins.length, 2);
  assert.equal(pins[0].id, 'A');
  assert.equal(pins[0].idx, 0);
  assert.equal(pins[1].id, 'B');
  assert.equal(pins[1].idx, 2);
  assert.ok(Math.hypot(pins[1].x - pins[0].x, pins[1].y - pins[0].y) > 400);

  const moved = transformAnchors(pins, { dx: 40, dy: -25 });
  assert.ok(Math.abs((moved[0].x - pins[0].x) - 40) < 1e-6);
  assert.ok(Math.abs((moved[0].y - pins[0].y) + 25) < 1e-6);

  const origLen = Math.hypot(pins[1].x - pins[0].x, pins[1].y - pins[0].y);
  const scaled = transformAnchors(pins, { rotateDeg: 90, scaleFactor: 1.5 });
  const newLen = Math.hypot(scaled[1].x - scaled[0].x, scaled[1].y - scaled[0].y);
  assert.ok(Math.abs(newLen - origLen * 1.5) < 1e-3);

  const trk = [[10, 10, 0], [100, 10, 10], [200, 50, 20]];
  const hit = findNearestTrackPoint(trk, 98, 13, 10);
  assert.equal(hit.idx, 1);
  assert.equal(findNearestTrackPoint(trk, 98, 13, 2), null);
});

// 12. QuickRoute-style piecewise segment similarity alignment
test('applyGpxAlignment piecewise mode gives 0.0 px error at every pin & local independence', () => {
  const enu = [];
  const ts = [];
  for (let i = 0; i <= 30; i++) {
    enu.push([i * 10, Math.sin(i * 0.3) * 30]);
    ts.push(i * 5);
  }
  const gpx = {
    name: 'pw',
    enu,
    ts,
    dist: ts.map((_, i) => i * 10),
    spd: ts.map(() => 2.5),
    ele: ts.map(() => 50),
    hr: ts.map(() => 150),
    cad: ts.map(() => 170),
  };
  const pins = [0, 10, 20, 30].map((idx, k) => ({
    map: 'A',
    id: String.fromCharCode(65 + k),
    idx,
    e: enu[idx][0],
    n: enu[idx][1],
    x: 100 + idx * 18 + (k === 3 ? 60 : 0),
    y: 400 + (k === 2 ? -80 : (k === 3 ? 110 : 0)),
    t: ts[idx],
  }));

  const res = applyGpxAlignment(gpx, pins, 2000, 1600, false);
  assert.equal(res.mode, 'piecewise');
  assert.equal(res.rmsPx, 0);
  for (const p of pins) {
    const pt = res.track[p.idx];
    assert.ok(Math.hypot(pt[0] - p.x, pt[1] - p.y) <= 0.15, `Pin ${p.id} drifted: ${pt[0]},${pt[1]} vs ${p.x},${p.y}`);
  }

  // Moving pin D (idx 30) must NOT move segment A->B (idx 0..10)!
  const movedPins = pins.map((p, k) => (k === 3 ? { ...p, x: p.x + 150, y: p.y - 90 } : p));
  const res2 = applyGpxAlignment(gpx, movedPins, 2000, 1600, false);
  for (let i = 0; i <= 10; i++) {
    assert.equal(res.track[i][0], res2.track[i][0]);
    assert.equal(res.track[i][1], res2.track[i][1]);
  }
  assert.notEqual(res.track[25][0], res2.track[25][0]);

  // fitSimilarity2 sanity: pure 90deg rotation + 2x scale
  const s2 = fitSimilarity2({ e: 0, n: 0, x: 100, y: 200 }, { e: 10, n: 0, x: 100, y: 220 });
  const mapped = s2.map(0, 10);
  assert.ok(Math.abs(mapped[0] - 120) < 1e-6 && Math.abs(mapped[1] - 200) < 1e-6);

  // Secondary runner with different ENU falls back to global affine cleanly
  const secGpx = {
    ...gpx,
    enu: enu.map(([e, n]) => [e + 50, n - 40]),
  };
  const secRes = applyGpxAlignment(secGpx, pins, 2000, 1600, false);
  assert.equal(secRes.mode, 'affine');
});

// 13. Split receipt parser across thermal formats, OCR typos & anomalies
test('parseReceiptText handles SI, reversed 2-col, leg-only, wall-clock & anomalies', () => {
  // Format A: header start + (cum, leg)
  const siTxt = `Start: 09:30:00
S 00:00
1 (31) 03:12 03:12
2 (32) 06:09 02:57
3 (33) 14:21 08:12
F 16:00 01:39`;
  const rA = parseReceiptText(siTxt);
  assert.equal(rA.startClockStr, '09:30:00');
  assert.equal(rA.detectedMode, 'two_col_cum_leg');
  assert.equal(rA.rows.length, 5);
  assert.equal(rA.rows[1].code, '31');
  assert.equal(rA.rows[2].cumSec, 369);
  assert.equal(rA.rows[2].legSec, 177);
  assert.equal(rA.warnings.length, 0);

  // Format B: reversed (leg, cum)
  const revTxt = `1 03:12 03:12
2 02:57 06:09
3 08:12 14:21
F 01:39 16:00`;
  const rB = parseReceiptText(revTxt);
  assert.equal(rB.detectedMode, 'two_col_leg_cum');
  assert.equal(rB.rows[2].cumSec, 369);
  assert.equal(rB.rows[4].cumSec, 960);

  // Format C: single-column leg splits + OCR typos (O->0, l->1)
  const legTxt = `1 03:l2
2 O2:57
3 02:10
4 01:55`;
  const rC = parseReceiptText(legTxt);
  assert.equal(rC.detectedMode, 'leg');
  assert.equal(rC.rows.length, 5); // auto-prepended Start
  assert.equal(rC.rows[1].cumSec, 192);
  assert.equal(rC.rows[2].cumSec, 369);
  assert.equal(rC.rows[4].cumSec, 614);

  // Format D: absolute wall-clock column
  const clkTxt = `S 09:30:00
1 09:33:12
2 09:36:09
F 09:46:00`;
  const rD = parseReceiptText(clkTxt);
  assert.equal(rD.detectedMode, 'clock');
  assert.equal(rD.startClockStr, '09:30:00');
  assert.equal(rD.rows[3].cumSec, 960);

  // Anomaly detection on non-monotonic row
  const badTxt = `S 00:00\n1 05:00\n2 04:00\nF 08:00`;
  const rBad = parseReceiptText(badTxt, 'cumulative');
  assert.equal(rBad.rows[2].anomaly, true);
  assert.ok(rBad.warnings.length >= 1);
  assert.equal(parseClockTimeSec('1：O5.30'), 3930);
});

// 14. Clock offset computation (watch early/late & official pre-started GPS) + auto estimate
test('computeClockOffsetSec & estimateOffsetFromCourse recover Δt accurately', () => {
  const mkLocal = (h, m, s) => new Date(2026, 11, 28, h, m, s, 0).getTime();
  // Watch started 23s early (09:29:37), receipt Start 09:30:00 -> offset +23s
  const oEarly = computeClockOffsetSec(mkLocal(9, 29, 37), '09:30:00');
  assert.equal(oEarly.ok, true);
  assert.equal(oEarly.offsetSec, 23);
  // Watch started 8s late (09:30:08) -> offset -8s
  const oLate = computeClockOffsetSec(mkLocal(9, 30, 8), '09:30:00');
  assert.equal(oLate.offsetSec, -8);
  // Official tracker turned on 28m (1680s) early at 09:02:00
  const oOff = computeClockOffsetSec(mkLocal(9, 2, 0), '09:30:00');
  assert.equal(oOff.offsetSec, 1680);

  // Auto-estimate offset when GPS starts 45s before Start punch
  const enu = [], ts = [];
  for (let t = 0; t <= 400; t += 2) {
    enu.push([t * 1.5, Math.sin(t * 0.04) * 80]);
    ts.push(t);
  }
  const gpx = { name: 'est', enu, ts, dist: ts.map(t => t * 1.5), spd: ts.map(() => 2), ele: ts.map(() => 0), hr: ts.map(() => 140), cad: ts.map(() => 170) };
  const trueOff = 45;
  const rows = [
    { id: 'S', cumSec: 0 },
    { id: '1', cumSec: 80 },
    { id: '2', cumSec: 180 },
    { id: 'F', cumSec: 300 },
  ];
  const basePins = createDefaultAlignPins(gpx, 2000, 1600);
  const rough = applyGpxAlignment(gpx, basePins, 2000, 1600, false);
  const controls = rows.map(r => {
    const idx = Math.round((r.cumSec + trueOff) / 2);
    return { id: r.id, x: rough.track[idx][0], y: rough.track[idx][1] };
  });
  const est = estimateOffsetFromCourse(gpx, basePins, controls, rows, 2000, 1600);
  assert.ok(Math.abs(est.offsetSec - trueOff) <= 1, `Expected ~${trueOff}, got ${est.offsetSec}`);
});

// 15. One-click split-locked anchors give 0.0 px error at every control
test('buildSplitLockedAnchors + piecewise applyGpxAlignment lock every control at 0.0 px', () => {
  const enu = [], ts = [];
  for (let t = 0; t <= 360; t += 2) {
    enu.push([t * 2, Math.cos(t * 0.05) * 60]);
    ts.push(t);
  }
  const gpx = { name: 'lock', enu, ts, dist: ts.map(t => t * 2), spd: ts.map(() => 2.2), ele: ts.map(() => 0), hr: ts.map(() => 150), cad: ts.map(() => 172) };
  const rows = [
    { id: 'S', code: 'S', cumSec: 0 },
    { id: '1', code: '31', cumSec: 90 },
    { id: '2', code: '32', cumSec: 200 },
    { id: 'F', code: 'F', cumSec: 300 },
  ];
  const controls = [
    { id: 'S', x: 200, y: 800 },
    { id: '1', x: 620, y: 520 },
    { id: '2', x: 1180, y: 940 },
    { id: 'F', x: 1700, y: 610 },
  ];
  const locked = buildSplitLockedAnchors(gpx, controls, rows, 30);
  assert.equal(locked.anchors.length, 4);
  assert.equal(locked.outOfRangeCount, 0);
  assert.equal(gpx.ts[locked.startIdx], 30);
  assert.equal(gpx.ts[locked.endIdx], 330);

  const aligned = applyGpxAlignment(gpx, locked.anchors, 2000, 1600, false);
  assert.equal(aligned.mode, 'piecewise');
  assert.equal(aligned.rmsPx, 0);
  for (let k = 0; k < controls.length; k++) {
    const pt = aligned.track[locked.matchedControls[k].idx];
    assert.ok(Math.hypot(pt[0] - controls[k].x, pt[1] - controls[k].y) <= 0.15);
  }
});

// 16. Audit regression: exact receiptCumSec leg timing + multi-provider Vision OCR presets
test('buildRunnerLegs honors exact receiptCumSec & VISION_PROVIDERS covers OpenAI-compatible + Gemini', () => {
  const trk = [
    [0, 0, 0, 0, 2.5, 0, 0, 0, 0],
    [100, 0, 94, 100, 2.5, 0, 0, 0, 0],   // GPX sample drifted 4s from official punch (90s)
    [220, 0, 211, 220, 2.5, 0, 0, 0, 0],  // GPX sample drifted 1s from official punch (210s)
  ];
  const ctrls = [
    { id: 'S', x: 0, y: 0, idx: 0, receiptCumSec: 0 },
    { id: '1', x: 100, y: 0, idx: 1, receiptCumSec: 90 },
    { id: 'F', x: 220, y: 0, idx: 2, receiptCumSec: 210 },
  ];
  const legs = buildRunnerLegs(trk, ctrls, 1.0);
  assert.equal(legs.length, 2);
  assert.equal(legs[0].dt, 90);
  assert.equal(legs[1].dt, 120);

  for (const k of ['zhipu', 'qwen', 'siliconflow', 'openai', 'openrouter', 'gemini', 'ollama', 'custom']) {
    assert.ok(VISION_PROVIDERS[k], `Missing Vision OCR provider preset: ${k}`);
  }
  assert.equal(VISION_PROVIDERS.gemini.protocol, 'gemini');
  assert.equal(VISION_PROVIDERS.zhipu.protocol, 'openai');
});

// 17. v1.4.0 Mass-PK: 30-runner cap, hex palette, shared ENU origin, smart live standings & 15-runner matrix
test('v1.4.0 Mass-PK palette, shared ENU origin, smart standings & 15-runner matrix', () => {
  assert.equal(MAX_RUNNERS, 30);
  assert.equal(RUNNER_PALETTE.length, 20);
  const colors = [];
  for (let i = 0; i < 30; i++) {
    const c = getRunnerColor(i);
    assert.match(c, /^#[0-9a-f]{6}$/i, `Color ${i} must be #rrggbb: ${c}`);
    colors.push(c.toLowerCase());
  }
  assert.equal(new Set(colors.slice(0, 20)).size, 20, 'First 20 curated colors must be unique');
  assert.equal(new Set(colors).size, 30, 'All 30 generated colors must be unique');

  // Shared ENU origin aligns two spatially shifted GPX tracks under the same anchors
  const gpxA = `<gpx><trk><trkseg>
    <trkpt lat="23.5000" lon="113.5000"><time>2026-12-27T01:00:00Z</time></trkpt>
    <trkpt lat="23.5040" lon="113.5040"><time>2026-12-27T01:05:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const gpxB = `<gpx><trk><trkseg>
    <trkpt lat="23.5020" lon="113.5020"><time>2026-12-27T01:00:00Z</time></trkpt>
    <trkpt lat="23.5040" lon="113.5040"><time>2026-12-27T01:03:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const pA = parseGpxXml(gpxA, 'A');
  const pB = parseGpxXml(gpxB, 'B', { lat0: pA.lat0, lon0: pA.lon0 });
  const anc = [
    { map: 'A', id: 'A', idx: 0, e: pA.enu[0][0], n: pA.enu[0][1], x: 200, y: 800 },
    { map: 'A', id: 'B', idx: 1, e: pA.enu[1][0], n: pA.enu[1][1], x: 1000, y: 200 },
  ];
  const rA = applyGpxAlignment(pA, anc, 1200, 1000, false);
  const rB = applyGpxAlignment(pB, anc, 1200, 1000, false);
  assert.ok(Math.hypot(rA.track[1][0] - rB.track[1][0], rA.track[1][1] - rB.track[1][1]) < 0.2);

  // Smart live standings: finisher ranks ahead of a lost runner who ran farther in circles
  const course = { scalePxPerM: 1.0, controls: [{ id: '4', x: 0, y: 0 }, { id: '5', x: 1000, y: 0 }] };
  const rFin = {
    id: 'fin', tag: 'Finisher', color: '#2563eb', visible: true,
    track: [[0, 0, 0, 0, 3, 0, 0, 0, 0], [1000, 0, 600, 1000, 3, 0, 0, 0, 0]],
    legs: [{ id: '4→5', i1: 0, i2: 1, t1: 0, t2: 600, dt: 600, detour: 0 }],
    meta: { total_time: 600, total_dist: 1000 },
  };
  const rLost = {
    id: 'lost', tag: 'Lost', color: '#dc2626', visible: true,
    track: [[0, 0, 0, 0, 3, 0, 0, 0, 0], [200, 800, 900, 2600, 3, 0, 0, 0, 0]],
    legs: [{ id: '4→5', i1: 0, i2: 1, t1: 0, t2: 900, dt: 900, detour: 160 }],
    meta: { total_time: 900, total_dist: 2600 },
  };
  state.runners = [rFin, rLost];
  state.primaryRunnerIdx = 0;
  const st = computeLivePkStandings([rLost, rFin], 650, 0, 'leg', course);
  assert.equal(st[0].r.id, 'fin');
  assert.equal(st[0].finished, true);
  assert.equal(st[1].r.id, 'lost');
  assert.equal(st[1].finished, false);

  // 15-runner comparison matrix
  const fifteen = Array.from({ length: 15 }, (_, idx) => ({
    id: `r${idx}`, tag: `R${idx + 1}`, color: getRunnerColor(idx), visible: true,
    legs: [{ id: '4→5', dt: 600 + idx * 35, detour: idx * 5 }],
  }));
  const cmp15 = buildPkComparison(fifteen);
  assert.equal(cmp15.runners.length, 15);
  assert.equal(cmp15.rows[0].entries[0].isBest, true);
  assert.equal(cmp15.rows[0].entries[14].gap, 14 * 35);
});

// 18. v1.5.0 Scientific anti-clutter lifecycle & smart tag layout
test('v1.5.0 computeRunnerLifecycle & computeSmartTagLayout anti-clutter rules', () => {
  const course = { scalePxPerM: 1.0, controls: [{ id: '4', x: 0, y: 0 }, { id: '5', x: 1000, y: 0 }] };
  const r1 = {
    id: 'r1', tag: '1105', color: '#2563eb', visible: true,
    track: [[0, 0, 0, 0, 3, 0, 0, 0, 0], [1000, 0, 100, 1000, 3, 0, 0, 0, 0]],
    legs: [{ id: '4→5', i1: 0, i2: 1, t1: 0, t2: 100, dt: 100, detour: 0 }],
    meta: { total_time: 100, total_dist: 1000 },
  };
  state.runners = [r1];
  state.primaryRunnerIdx = 0;

  const lcStart = computeRunnerLifecycle(r1, 2, 0, 'leg', r1, course, 15);
  assert.equal(lcStart.atStart, true);
  assert.equal(lcStart.finished, false);
  assert.equal(lcStart.finishTagAlpha, 1);

  const lcMid = computeRunnerLifecycle(r1, 50, 0, 'leg', r1, course, 15);
  assert.equal(lcMid.atStart, false);
  assert.equal(lcMid.finished, false);

  const lcFade = computeRunnerLifecycle(r1, 125, 0, 'leg', r1, course, 15);
  assert.equal(lcFade.finished, true);
  assert.ok(lcFade.finishTagAlpha > 0 && lcFade.finishTagAlpha < 1, `Expected fading alpha, got ${lcFade.finishTagAlpha}`);

  const lcDone = computeRunnerLifecycle(r1, 140, 0, 'leg', r1, course, 15);
  assert.equal(lcDone.finishTagAlpha, 0);
  assert.equal(lcDone.arrowAlpha, 0.28);
  assert.equal(lcDone.arrowScaleMul, 0.58);

  // Start cluster: 15 runners at start -> 0 individual tags + 1 start cluster badge
  const startEntries = Array.from({ length: 15 }, (_, i) => ({
    r: { id: 's' + i }, tag: String(1000 + i), color: '#2563eb', x: 0, y: 0,
    rank: i + 1, isPrimary: i === 0, isHovered: false, finished: false, atStart: true, finishTagAlpha: 1,
  }));
  const layStart = computeSmartTagLayout(startEntries, { tagMode: 'smart', visCount: 15, s: 1, startAnchor: { x: 0, y: 0 }, finishAnchor: { x: 1000, y: 0 }, lang: 'zh' });
  assert.equal(layStart.tags.length, 0);
  assert.equal(layStart.clusterBadges.length, 1);
  assert.equal(layStart.clusterBadges[0].kind, 'start');
  assert.equal(layStart.clusterBadges[0].count, 15);

  // Finish cluster: 10 finished (>35s) + 5 active isolated
  const lateEntries = Array.from({ length: 15 }, (_, i) => ({
    r: { id: 'l' + i }, tag: String(1000 + i), color: '#16a34a',
    x: i < 10 ? 1000 : 200 + i * 120, y: i < 10 ? 0 : 300,
    rank: i + 1, isPrimary: i === 0, isHovered: false,
    finished: i < 10, atStart: false, finishTagAlpha: i < 10 ? 0 : 1,
  }));
  const layLate = computeSmartTagLayout(lateEntries, { tagMode: 'smart', visCount: 15, s: 1, startAnchor: { x: 0, y: 0 }, finishAnchor: { x: 1000, y: 0 }, lang: 'zh' });
  assert.equal(layLate.clusterBadges.length, 1);
  assert.equal(layLate.clusterBadges[0].kind, 'finish');
  assert.equal(layLate.clusterBadges[0].count, 10);
  assert.equal(layLate.tags.length, 5);
  assert.ok(layLate.tags.every(tg => !tg.leader), 'Smart mode must never emit spiderweb leader lines');

  // Tight pack of 4 runners at exact same point -> 1 pill with packExtra === 3
  const packEntries = Array.from({ length: 4 }, (_, i) => ({
    r: { id: 'p' + i }, tag: '100' + i, color: '#ea580c', x: 500, y: 500,
    rank: i + 1, isPrimary: i === 0, isHovered: false, finished: false, atStart: false, finishTagAlpha: 1,
  }));
  const layPack = computeSmartTagLayout(packEntries, { tagMode: 'smart', visCount: 10, s: 1, lang: 'zh' });
  assert.equal(layPack.tags.length, 1);
  assert.equal(layPack.tags[0].packExtra, 3);
  assert.equal(layPack.tags[0].leader, false);

  // Focus mode keeps at most primary + Top 3
  const layFocus = computeSmartTagLayout(lateEntries, { tagMode: 'focus', visCount: 15, s: 1, startAnchor: { x: 0, y: 0 }, finishAnchor: { x: 1000, y: 0 }, lang: 'zh' });
  assert.equal(layFocus.tags.length, 0); // Top 3 all finished & faded out; finish cluster badge summarizes
  const focusActive = Array.from({ length: 10 }, (_, i) => ({
    r: { id: 'f' + i }, tag: '100' + i, color: '#2563eb', x: 100 + i * 160, y: 200,
    rank: i + 1, isPrimary: i === 7, isHovered: false, finished: false, atStart: false, finishTagAlpha: 1,
  }));
  const layFocusActive = computeSmartTagLayout(focusActive, { tagMode: 'focus', visCount: 10, s: 1, lang: 'zh' });
  assert.equal(layFocusActive.tags.length, 4); // Top 3 + primary (#8)
});

// 19. v1.5.1 Regression: truncated-cost DP snapping & DNF/missed-leg exclusion
test('v1.5.1 truncated-cost DP keeps valid punches & excludes missed legs from PK', () => {
  const controls = [
    { id: 'S', x: 0, y: 0 },
    { id: '1', x: 100, y: 0 },
    { id: '2', x: 200, y: 0 },
    { id: '3', x: 600, y: 0 }, // unvisited DNF control (400px away!)
    { id: '4', x: 700, y: 400 }, // unvisited DNF control (566px away!)
  ];
  const dnfTrack = [
    [0, 0, 0, 0, 3, 0, 0, 0, 0],
    [100, 0, 30, 100, 3, 0, 0, 0, 0],
    [200, 0, 60, 200, 3, 0, 0, 0, 0],
    [210, 10, 90, 214, 1, 0, 0, 0, 0],
    [205, 15, 120, 220, 1, 0, 0, 0, 0],
  ];
  const snap = snapControlsToTrackDP(controls, dnfTrack, { scalePxPerM: 1.0 });
  assert.equal(snap.missedCount, 2);
  assert.equal(snap.matchedControls[0].missed, false);
  assert.equal(snap.matchedControls[1].missed, false);
  assert.equal(snap.matchedControls[2].missed, false);
  assert.ok(snap.matchedControls[2].snapErrPx < 1.0, `Valid control 2 hijacked: ${snap.matchedControls[2].snapErrPx}px`);
  assert.equal(snap.matchedControls[3].missed, true);
  assert.equal(snap.matchedControls[4].missed, true);

  const dnfLegs = buildRunnerLegs(dnfTrack, snap.matchedControls, 1.0);
  assert.equal(dnfLegs[0].missed, false);
  assert.equal(dnfLegs[1].missed, false);
  assert.equal(dnfLegs[2].missed, true);
  assert.equal(dnfLegs[3].missed, true);

  const rOk = {
    id: 'ok', tag: 'OK', color: '#2563eb', visible: true,
    track: [[200, 0, 60, 200, 3, 0, 0, 0, 0], [600, 0, 360, 600, 3, 0, 0, 0, 0]],
    legs: [
      { id: 'S→1', dt: 30, detour: 0, missed: false },
      { id: '1→2', dt: 30, detour: 0, missed: false },
      { id: '2→3', i1: 0, i2: 1, t1: 60, t2: 360, dt: 300, detour: 0, missed: false },
      { id: '3→4', dt: 100, detour: 0, missed: false },
    ],
    meta: { total_time: 460, total_dist: 700 },
  };
  const rDnf = {
    id: 'dnf', tag: 'DNF', color: '#9333ea', visible: true,
    track: dnfTrack,
    legs: dnfLegs,
    meta: { total_time: 120, total_dist: 220 },
  };
  const cmp = buildPkComparison([rDnf, rOk]);
  const row23 = cmp.rows[2];
  assert.equal(row23.entries[0].missed, true);
  assert.equal(row23.entries[0].isBest, false);
  assert.equal(row23.entries[1].isBest, true);
  assert.equal(row23.entries[1].dt, 300);

  state.runners = [rOk, rDnf];
  state.primaryRunnerIdx = 0;
  const st = computeLivePkStandings([rDnf, rOk], 200, 2, 'leg', { scalePxPerM: 1.0, controls });
  assert.equal(st[0].r.id, 'ok');
  assert.equal(st[1].r.id, 'dnf');
  assert.equal(st[1].missed, true);
  assert.equal(st[1].badge, '--');
});

console.log(`\nALL ${passed} UNIT TESTS PASSED.`);
