# O-SIM ↔ O-Replay Integration Guide

O-Replay natively speaks all three JSON schemas produced by **O-SIM** (`orienteering-game`) and also exposes a zero-backend `window.postMessage` bridge so O-SIM result/studio pages can launch trajectory replay and MP4 video export with a single click.

---

## 1. Supported O-SIM JSON Schemas

### A. O-SIM Course JSON (New Format: `O-SIM.course` / `O-SIM.<venue>`)

Origin: **North-West (top-left)**, `+x` East, `+y` South, unit: **meters**.

```json
{
  "format": "O-SIM.course",
  "version": 1,
  "coordinates": "NW:E,S:m",
  "name": "Qingshiling Middle 2",
  "sheet": { "scale": 10000, "full": true, "width": 210, "height": 297, "cx": 1000, "cy": 1000 },
  "points": [
    { "kind": "start", "x": 434.2, "y": 1859.9, "code": "S" },
    { "kind": "control", "x": 582.0, "y": 1756.8, "code": "31", "iof": { "D": "4.9" } },
    { "kind": "finish", "x": 193.8, "y": 1228.4, "code": "F" }
  ],
  "marked": [
    { "leg": -1, "via": [{ "x": 400.9, "y": 1990.8 }] }
  ]
}
```

### B. O-SIM Course JSON (Legacy v1)

Origin: **Map center**, `+x` East, `+z` South, unit: **meters**.

```json
{
  "version": 1,
  "area": "qingshiling",
  "group": "M",
  "title": "Middle Course",
  "scale": 10000,
  "start": { "x": -853.7, "z": -641.3, "code": "S" },
  "controls": [{ "x": -604.0, "z": -588.8, "code": "48", "kind": "boulder" }],
  "finish": { "x": 562.5, "z": 723.1, "code": "F" }
}
```

### C. O-SIM Run Replay JSON (Zero-Calibration Direct Load)

Exported by O-SIM after completing a run. O-Replay reads `timeline`, `trace`, `punches`, `splits`, `pulse`, `reading` (`movingSeconds` / `stoppedSeconds`), and `terrain` (`fightMeters`, `wetMeters`, `lowestEnergy`) directly—**no anchor alignment or manual splitting needed**.

---

## 2. One-Click `window.postMessage` Launch Bridge

O-Replay validates `event.origin` before accepting `O-REPLAY_LOAD` messages. By default, same-origin and local `http(s)://localhost` / `http(s)://127.0.0.1` origins are allowed. For cross-origin integrations (e.g. an O-SIM web deployment launching O-Replay on GitHub Pages), pass `?allowedOrigin=https://your-osim-host.example` in the URL or define `window.__OREPLAY_ALLOWED_ORIGINS__ = ['https://your-osim-host.example']`.

Image sources in `mapUrl` / `mapDataUrl` must use `https:`, localhost `http:`, a relative path, or `data:image/*;base64,`. Cross-origin `https:` map URLs are loaded with `crossOrigin = 'anonymous'` so PNG/MP4 canvas export works without tainting.

From an O-SIM results page, open O-Replay in a new tab/iframe and send:

```js
const targetOrigin = 'https://<host>';
const win = window.open(`${targetOrigin}/O-Replay/?allowedOrigin=${encodeURIComponent(window.location.origin)}`, '_blank');

// After child loads (or on retry until O-REPLAY_READY arrives):
win.postMessage({
  type: 'O-REPLAY_LOAD',
  mapUrl: 'https://<cdn>/qingshiling_base_2048.jpg', // or base64 mapDataUrl
  courseJson: osimCourseObj,                         // optional O-SIM course JSON
  replayJsons: [runnerAReplayObj, runnerBReplayObj], // 1..5 O-SIM replay JSON objects
}, targetOrigin);
```

O-Replay replies:

```json
{ "type": "O-REPLAY_READY", "ok": true }
```

## 3. URL Launch Parameters

- `?lang=en` / `?lang=zh` — Override initial UI language
- `?blank=1` — Open directly on the Import tab without loading the demo
- `?tab=pk` / `?tab=export` — Open a specific dock tab on startup
