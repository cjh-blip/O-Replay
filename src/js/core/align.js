// Coordinate georeferencing (2-pt similarity / 3+ pt affine)
// + Monotonic Dynamic Programming control-point snapping (tap controls without scrubbing!).

export function solveLeastSquares(A, b) {
  const m = A[0].length, n = A.length;
  const M = Array.from({ length: m }, () => new Array(m + 1).fill(0));
  for (let i = 0; i < n; i++) {
    for (let r = 0; r < m; r++) {
      for (let c = 0; c < m; c++) M[r][c] += A[i][r] * A[i][c];
      M[r][m] += A[i][r] * b[i];
    }
  }
  for (let col = 0; col < m; col++) {
    let piv = col;
    for (let r = col + 1; r < m; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    }
    [M[col], M[piv]] = [M[piv], M[col]];
    const div = M[col][col];
    if (Math.abs(div) < 1e-12) return null;
    for (let c = col; c <= m; c++) M[col][c] /= div;
    for (let r = 0; r < m; r++) {
      if (r === col) continue;
      const f = M[r][col];
      for (let c = col; c <= m; c++) M[r][c] -= f * M[col][c];
    }
  }
  return M.map(row => row[m]);
}

export function fitTransform(anchors) {
  if (anchors.length >= 3) {
    const A = anchors.map(a => [a.e, a.n, 1]);
    const cx = solveLeastSquares(A, anchors.map(a => a.x));
    const cy = solveLeastSquares(A, anchors.map(a => a.y));
    if (cx && cy) {
      const scale = (Math.hypot(cx[0], cy[0]) + Math.hypot(cx[1], cy[1])) / 2;
      return {
        mode: 'affine',
        scale,
        map: (e, n) => [cx[0] * e + cx[1] * n + cx[2], cy[0] * e + cy[1] * n + cy[2]],
      };
    }
  }
  if (anchors.length >= 2) {
    const A = [], b = [];
    for (const a of anchors) {
      A.push([a.e, -a.n, 1, 0]); b.push(a.x);
      A.push([-a.n, -a.e, 0, 1]); b.push(a.y);
    }
    const p = solveLeastSquares(A, b);
    if (p) {
      const [ca, cb, tx, ty] = p;
      return {
        mode: 'similarity',
        scale: Math.hypot(ca, cb),
        map: (e, n) => [ca * e - cb * n + tx, -cb * e - ca * n + ty],
      };
    }
  }
  return null;
}

/**
 * Exact closed-form 2-point orientation-preserving similarity from ENU (e, n)
 * to image (x, y) — zero shear, zero flip, 0.0 px error at both pins.
 */
export function fitSimilarity2(a1, a2) {
  const u = a2.e - a1.e;
  const v = -(a2.n - a1.n);
  const d2 = u * u + v * v;
  if (d2 < 1e-6) {
    return {
      mode: 'translate',
      scale: 1,
      map: (e, n) => [a1.x + (e - a1.e), a1.y - (n - a1.n)],
    };
  }
  const dx = a2.x - a1.x;
  const dy = a2.y - a1.y;
  const ca = (dx * u + dy * v) / d2;
  const cb = (dy * u - dx * v) / d2;
  const scale = Math.hypot(ca, cb);
  return {
    mode: 'similarity',
    scale,
    map: (e, n) => {
      const du = e - a1.e;
      const dv = -(n - a1.n);
      return [
        a1.x + ca * du - cb * dv,
        a1.y + cb * du + ca * dv,
      ];
    },
  };
}

export function applyGpxAlignment(gpx, anchors, imgW, imgH, dual = false, splitIdx = 0, opts = {}) {
  const ancA = anchors.filter(a => a.map !== 'B');
  const ancB = anchors.filter(a => a.map === 'B');

  // QuickRoute-style piecewise segment similarity:
  // exact 0.0 px error at EVERY pin along the track, zero global shear/distortion!
  const canPiecewise =
    opts.usePiecewise !== false &&
    !dual &&
    ancA.length >= 2 &&
    ancA.every(a =>
      Number.isInteger(a.idx) &&
      a.idx >= 0 &&
      a.idx < gpx.enu.length &&
      Math.hypot(gpx.enu[a.idx][0] - a.e, gpx.enu[a.idx][1] - a.n) < 1.0
    );

  if (canPiecewise) {
    const byIdx = new Map();
    for (const a of [...ancA].sort((p, q) => p.idx - q.idx)) {
      byIdx.set(a.idx, a);
    }
    const sorted = Array.from(byIdx.values());
    if (sorted.length >= 2) {
      const segs = [];
      for (let k = 0; k < sorted.length - 1; k++) {
        segs.push(fitSimilarity2(sorted[k], sorted[k + 1]));
      }
      const scales = segs.map(s => s.scale).filter(s => s > 0 && Number.isFinite(s)).sort((a, b) => a - b);
      const scalePxPerM = scales.length ? scales[Math.floor(scales.length / 2)] : 1.0;

      const track = [];
      let k = 0;
      for (let i = 0; i < gpx.enu.length; i++) {
        while (k < segs.length - 1 && i >= sorted[k + 1].idx) k++;
        const [e, n] = gpx.enu[i];
        const [mx, my] = segs[k].map(e, n);
        track.push([
          Math.round(mx * 10) / 10,
          Math.round(my * 10) / 10,
          Math.round(gpx.ts[i] * 10) / 10,
          Math.round(gpx.dist[i] * 10) / 10,
          Math.round(gpx.spd[i] * 100) / 100,
          Math.round(gpx.ele[i] * 10) / 10,
          gpx.hr[i],
          gpx.cad[i],
          0,
        ]);
      }
      return {
        track,
        scalePxPerM,
        mode: sorted.length >= 3 ? 'piecewise' : 'similarity',
        rmsPx: 0,
      };
    }
  }

  let tfA = fitTransform(ancA);
  let tfB = dual ? fitTransform(ancB) : null;

  if (!tfA) {
    let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
    for (const [e, n] of gpx.enu) {
      if (e < minE) minE = e; if (e > maxE) maxE = e;
      if (n < minN) minN = n; if (n > maxN) maxN = n;
    }
    const spanE = Math.max(10, maxE - minE), spanN = Math.max(10, maxN - minN);
    const sc = Math.min((imgW * 0.72) / spanE, (imgH * 0.72) / spanN);
    const cx = imgW / 2, cy = imgH / 2, midE = (minE + maxE) / 2, midN = (minN + maxN) / 2;
    tfA = {
      mode: 'preview',
      scale: sc,
      map: (e, n) => [cx + (e - midE) * sc, cy - (n - midN) * sc],
    };
  }
  if (dual && !tfB && ancB.length === 1) {
    const pOnA = tfA.map(ancB[0].e, ancB[0].n);
    const dx = ancB[0].x - pOnA[0], dy = ancB[0].y - pOnA[1];
    tfB = {
      mode: 'translate',
      scale: tfA.scale,
      map: (e, n) => { const p = tfA.map(e, n); return [p[0] + dx, p[1] + dy]; },
    };
  }

  const sI = dual ? (splitIdx || Math.floor(gpx.enu.length / 2)) : gpx.enu.length;
  const track = [];
  for (let i = 0; i < gpx.enu.length; i++) {
    const isB = dual && i > sI;
    const [e, n] = gpx.enu[i];
    const [mx, my] = (isB && tfB) ? tfB.map(e, n) : tfA.map(e, n);
    track.push([
      Math.round(mx * 10) / 10,
      Math.round(my * 10) / 10,
      Math.round(gpx.ts[i] * 10) / 10,
      Math.round(gpx.dist[i] * 10) / 10,
      Math.round(gpx.spd[i] * 100) / 100,
      Math.round(gpx.ele[i] * 10) / 10,
      gpx.hr[i],
      gpx.cad[i],
      isB ? 1 : 0,
    ]);
  }

  let rmsPx = 0;
  if (ancA.length >= 2) {
    const sq = ancA.reduce((s, a) => {
      const p = tfA.map(a.e, a.n);
      return s + (p[0] - a.x) ** 2 + (p[1] - a.y) ** 2;
    }, 0);
    rmsPx = Math.sqrt(sq / ancA.length);
  }
  return { track, scalePxPerM: tfA.scale, mode: tfA.mode, rmsPx };
}

/**
 * Monotonic Dynamic Programming control-point snapper.
 * Given an aligned track and ordered control positions [{id, code, x, y, map}],
 * finds strictly increasing track indices idx_0 < idx_1 < ... < idx_{K-1} minimizing total Euclidean error.
 * Runs subsampled DP (<=500 states) then locally refines each match +-15 points.
 */
export function snapControlsToTrackDP(controls, track, opts = {}) {
  const K = controls ? controls.length : 0;
  const N = track ? track.length : 0;
  if (K < 2 || N < K) throw new Error('Need at least 2 controls and enough track points');

  // Truncated quadratic cost (Huber-like flat tail beyond rCap) so an unvisited/DNF
  // control 200-500px away can never hijack earlier valid punches.
  const rCap = Number.isFinite(opts.maxSnapPx)
    ? Math.max(10, opts.maxSnapPx)
    : 55 * Math.max(0.5, opts.scalePxPerM || 1.0);
  const cap2 = rCap * rCap;
  const snapCost = d => (d <= rCap ? d * d : cap2 + 0.01 * (d - rCap));

  // Downsample track indices to at most 480 candidates for fast O(K * M) DP
  const stride = Math.max(1, Math.ceil(N / 420));
  const candIdx = [];
  for (let i = 0; i < N; i += stride) candIdx.push(i);
  if (candIdx[candIdx.length - 1] !== N - 1) candIdx.push(N - 1);
  const M = candIdx.length;

  const INF = 1e18;
  const dp = Array.from({ length: K }, () => new Float64Array(M).fill(INF));
  const parent = Array.from({ length: K }, () => new Int32Array(M).fill(-1));

  // Cost for control 0
  for (let j = 0; j < M; j++) {
    const p = track[candIdx[j]];
    const d = Math.hypot(p[0] - controls[0].x, p[1] - controls[0].y);
    dp[0][j] = snapCost(d);
  }

  for (let k = 1; k < K; k++) {
    const c = controls[k];
    // Running prefix minimum for O(K * M) transition!
    let bestPrev = INF;
    let bestPrevJ = -1;
    for (let j = 1; j < M; j++) {
      if (dp[k - 1][j - 1] < bestPrev) {
        bestPrev = dp[k - 1][j - 1];
        bestPrevJ = j - 1;
      }
      if (bestPrev < INF) {
        const p = track[candIdx[j]];
        const d = Math.hypot(p[0] - c.x, p[1] - c.y);
        dp[k][j] = bestPrev + snapCost(d);
        parent[k][j] = bestPrevJ;
      }
    }
  }

  // Backtrack from best ending index
  let endJ = 0;
  for (let j = 1; j < M; j++) {
    if (dp[K - 1][j] < dp[K - 1][endJ]) endJ = j;
  }
  const coarseIdx = new Array(K);
  let curJ = endJ;
  for (let k = K - 1; k >= 0; k--) {
    coarseIdx[k] = candIdx[curJ];
    curJ = parent[k][curJ];
    if (curJ < 0 && k > 0) curJ = Math.max(0, k - 1);
  }

  // Local fine refinement +- stride*2 + 12 points while preserving strict monotonicity
  const win = Math.max(15, stride * 2 + 8);
  const refined = new Array(K);
  for (let k = 0; k < K; k++) {
    const loBound = k === 0 ? 0 : refined[k - 1] + 1;
    const hiBound = k === K - 1 ? N - 1 : Math.min(N - (K - k), coarseIdx[k + 1] - 1);
    const lo = Math.max(loBound, coarseIdx[k] - win);
    const hi = Math.min(hiBound, coarseIdx[k] + win);
    let bestI = Math.max(loBound, Math.min(hiBound, coarseIdx[k]));
    let bestD = Infinity;
    for (let i = lo; i <= hi; i++) {
      const p = track[i];
      const d = Math.hypot(p[0] - controls[k].x, p[1] - controls[k].y);
      if (d < bestD) { bestD = d; bestI = i; }
    }
    refined[k] = bestI;
  }

  let validSqSum = 0;
  let validCount = 0;
  let allSqSum = 0;
  let missedCount = 0;
  const matched = controls.map((c, k) => {
    const idx = refined[k];
    const p = track[idx];
    const err = Math.hypot(p[0] - c.x, p[1] - c.y);
    const missed = err > rCap;
    allSqSum += err * err;
    if (missed) {
      missedCount++;
    } else {
      validSqSum += err * err;
      validCount++;
    }
    return {
      ...c,
      id: c.id || (k === 0 ? 'S' : (k === K - 1 ? 'F' : String(k))),
      code: c.code || c.id || String(k),
      map: c.map || 'A',
      idx,
      t: Math.round(p[2] * 10) / 10,
      snapErrPx: Math.round(err * 10) / 10,
      missed,
    };
  });
  const rmsPx = validCount > 0
    ? Math.sqrt(validSqSum / validCount)
    : Math.sqrt(allSqSum / K);
  return {
    matchedControls: matched,
    rmsPx: Math.round(rmsPx * 100) / 100,
    missedCount,
  };
}

/**
 * Create two default alignment pins (A = start, B = farthest point from start)
 * using the same north-up 72%-centered preview transform as applyGpxAlignment.
 */
export function createDefaultAlignPins(gpx, imgW, imgH) {
  if (!gpx || !gpx.enu || gpx.enu.length < 2) return [];
  const iw = imgW || 2048;
  const ih = imgH || 2048;
  let minE = Infinity, maxE = -Infinity, minN = Infinity, maxN = -Infinity;
  for (const [e, n] of gpx.enu) {
    if (e < minE) minE = e; if (e > maxE) maxE = e;
    if (n < minN) minN = n; if (n > maxN) maxN = n;
  }
  const spanE = Math.max(10, maxE - minE), spanN = Math.max(10, maxN - minN);
  const sc = Math.min((iw * 0.72) / spanE, (ih * 0.72) / spanN);
  const cx = iw / 2, cy = ih / 2, midE = (minE + maxE) / 2, midN = (minN + maxN) / 2;
  const mapPt = (e, n) => [
    Math.round((cx + (e - midE) * sc) * 10) / 10,
    Math.round((cy - (n - midN) * sc) * 10) / 10,
  ];

  const [e0, n0] = gpx.enu[0];
  let farIdx = gpx.enu.length - 1;
  let maxDist = -1;
  for (let i = 1; i < gpx.enu.length; i++) {
    const d = Math.hypot(gpx.enu[i][0] - e0, gpx.enu[i][1] - n0);
    if (d > maxDist) { maxDist = d; farIdx = i; }
  }
  const [ef, nf] = gpx.enu[farIdx];
  const [ax, ay] = mapPt(e0, n0);
  const [bx, by] = mapPt(ef, nf);
  return [
    { map: 'A', id: 'A', x: ax, y: ay, e: e0, n: n0, idx: 0, t: gpx.ts[0] || 0 },
    { map: 'A', id: 'B', x: bx, y: by, e: ef, n: nf, idx: farIdx, t: gpx.ts[farIdx] || 0 },
  ];
}

/**
 * Translate, rotate, and/or scale all alignment anchors around their centroid.
 */
export function transformAnchors(anchors, { dx = 0, dy = 0, rotateDeg = 0, scaleFactor = 1 } = {}) {
  if (!anchors || !anchors.length) return [];
  const cx = anchors.reduce((s, a) => s + a.x, 0) / anchors.length;
  const cy = anchors.reduce((s, a) => s + a.y, 0) / anchors.length;
  const rad = (rotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return anchors.map(a => {
    const vx = (a.x - cx) * scaleFactor;
    const vy = (a.y - cy) * scaleFactor;
    return {
      ...a,
      x: cx + vx * cos - vy * sin + dx,
      y: cy + vx * sin + vy * cos + dy,
    };
  });
}

/**
 * Find the nearest track point within maxWorldDist.
 */
export function findNearestTrackPoint(track, wx, wy, maxWorldDist) {
  if (!track || !track.length) return null;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < track.length; i++) {
    const p = track[i];
    const d = Math.hypot(p[0] - wx, p[1] - wy);
    if (d < bestDist) { bestDist = d; bestIdx = i; }
  }
  if (bestIdx >= 0 && bestDist <= maxWorldDist) {
    return { idx: bestIdx, dist: bestDist, x: track[bestIdx][0], y: track[bestIdx][1] };
  }
  return null;
}
