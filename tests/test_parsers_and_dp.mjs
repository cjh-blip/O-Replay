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
import { buildRunnerLegs, detectSlowZones, buildPkComparison } from '../src/js/core/metrics.js';
import { buildLegShotPlan, resolveLegShotAtTime } from '../src/js/core/camera.js';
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

console.log(`\nALL ${passed} UNIT TESTS PASSED.`);
