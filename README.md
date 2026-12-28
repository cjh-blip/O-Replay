# O-Replay

**100% client-side orienteering trajectory replay, head-to-head PK comparison, and tripod-locked MP4 video studio.**

[**Live Web App**](https://cjh-blip.github.io/O-Replay/) · [**Download Offline HTML**](https://github.com/cjh-blip/O-Replay/releases/latest) · [中文文档](./README.zh-CN.md) · [O-SIM Integration Guide](./docs/OSIM_INTEGRATION.md) · [MIT License](./LICENSE)

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Zero Backend](https://img.shields.io/badge/backend-zero%20(100%25%20local)-emerald.svg)
![Offline Single HTML](https://img.shields.io/badge/offline-single%20HTML-rose.svg)
![O-SIM Ready](https://img.shields.io/badge/O--SIM-native%20JSON-purple.svg)

O-Replay runs completely in the browser with **zero server uploads**. Drop in a real-race map image + `.gpx` watch track, **or** drop in an **O-SIM** course/replay `.json`, and export QuickRoute-style clean track maps and smooth **H.264 MP4** videos in minutes.

---

## Try It Now (Zero Install)

- **Online Web App (Recommended)**: Open **[https://cjh-blip.github.io/O-Replay/](https://cjh-blip.github.io/O-Replay/)** — loads the Qingshiling 2-runner PK demo automatically, or drop in your own map image + `.gpx` / O-SIM `.json` (100% local in your browser, nothing uploaded).
- **Offline Single-File HTML**: Download `O-Replay-Offline.html` from **[Releases](https://github.com/cjh-blip/O-Replay/releases/latest)** and double-click it in any modern browser — works completely offline with zero setup.

---

## Screenshots

| Head-to-Head PK Replay (`14→15` / `44→45` Split Sync) | Video Export Studio (`16:9` Viewfinder + Preview) |
| :---: | :---: |
| ![PK Replay](./docs/screenshots/ui_zh_pk_replay.png) | ![Video Studio](./docs/screenshots/ui_en_video_studio.png) |

| Exported PK MP4 Frame (`1280×720 H.264`) | Clean Static Track Map (`PNG` + External Footer) |
| :---: | :---: |
| ![PK Video Frame](./docs/screenshots/demo_video_frame_pk.jpg) | ![Clean Static Map](./docs/screenshots/demo_static_track_map.jpg) |

---

## Why O-Replay?

| Feature | **O-Replay** | QuickRoute | Livelox | OrientView |
|---|:---:|:---:|:---:|:---:|
| Zero install / browser-native | ✅ | Windows only | ✅ | Desktop + FFmpeg |
| 100% local (no upload / works offline) | ✅ | ✅ | ❌ Cloud upload | ✅ |
| Single-file offline HTML export | ✅ | ❌ | ❌ | ❌ |
| **Tripod-locked per-leg MP4 export** | ✅ | ❌ | Paid / Screen-rec | Manual setup |
| Tap-to-snap DP splits (no scrubbing) | ✅ | Manual | Course required | Manual |
| Multi-runner PK (up to 5 tracks) | ✅ | Limited | ✅ | Single focus |
| Native **O-SIM** JSON support | ✅ | ❌ | ❌ | ❌ |

---

## Key Features

- **Tripod-Locked Video Camera (Camera v2.1)**
  - `Per-Leg (Tripod)`: locks a static frame covering start, finish, and all visible runners' routes on each leg (`0 px` drift inside the leg), smoothly easing (`0.85s`) only when switching to the next control.
  - `Per-Leg + Approach`: holds the leg overview steady, then performs **at most one** smooth zoom-in (`0.90s`) when approaching the target control on long legs.
  - Also includes `Follow Arrow (Zoom)`, `Full Map Static`, and `Current Viewport`, plus a live Framing Preview window and toggleable main-map viewfinder rectangle.
- **Speed Multiplier Export**: choose `5×`–`200×` (or any custom multiplier) instead of awkward fixed durations, with live estimated video length.
- **Pure Client-Side H.264 MP4 Recording**: uses `canvas.captureStream()` + `MediaRecorder` (auto-falls back to WebM if needed), supporting `16:9` / `9:16`, `1080p` / `720p`, optional HUD (timer, pace, HR, live PK standings), and optional 2s ending full-map hold.
- **Georeferencing + Monotonic DP Control Snapping**: place ≥2 anchor points (similarity) or ≥3 anchors (6-DOF affine) to align multiple GPX tracks to any map photo/scan, then simply **tap `S → 1 → 2 → … → F` in order** (or import an O-SIM / `.ppen` / IOF XML 3.0 course) — O-Replay runs monotonic dynamic programming to snap split times automatically.
- **Multi-Runner Head-to-Head PK**: load up to 5 tracks simultaneously (GPX or O-SIM replay JSON) with `Mass Start` or `Align Leg Start` sync, live gap leaderboard, and split-by-split gap matrix.
- **Clean Static Track Maps**: one-click QuickRoute-style track map export with solid external dark footer bar (never covers map credits, pace colorbar shown in pace mode, auto-fitted PK legend badges).
- **Offline Single-File Packer**: re-bundle any loaded map, course, and tracks into a truly standalone `.html` file from either `dist/web/` or `dist/O-Replay-Offline.html`.
- **Hardened Local Security**: HTML/attribute escaping, CSS hex-color validation, `mapUrl` scheme filtering, and origin-validated `window.postMessage` bridge.
- **Bilingual UI**: instant `中文 / EN` toggle.

---

## Project Structure

O-Replay follows a zero-dependency layered ES module architecture under `src/js/`:

```text
O-Replay/
├── src/
│   ├── index.html                  # App shell
│   ├── css/app.css                 # Layout, dark/light panels & responsive rules
│   └── js/
│       ├── app.js                  # Thin orchestrator & event wiring
│       ├── core/                   # Pure logic (Node-testable, zero DOM)
│       │   ├── state.js            # Shared state, interpolation & formatting
│       │   ├── parsers.js          # GPX, O-SIM JSON, .ppen & IOF XML 3.0
│       │   ├── align.js            # Similarity/affine fit & monotonic DP snap
│       │   ├── metrics.js          # Leg stats, GPS-gap slow zones & PK matrix
│       │   └── camera.js           # Tripod-locked per-leg camera planner
│       ├── render/                 # Canvas drawing layer
│       │   ├── scene-renderer.js   # Map overprint, tracks, arrows & viewfinder
│       │   └── profile-renderer.js # Elevation / pace / HR timeline profile
│       ├── export/                 # Output generators
│       │   ├── video-export.js     # MediaRecorder MP4/WebM studio + preview
│       │   └── static-export.js    # Clean PNG footer & offline HTML packer
│       ├── ui/                     # View & interaction controllers
│       │   ├── i18n.js             # ZH/EN dictionary
│       │   ├── dom-utils.js        # XSS escaping, URL safety, modal & toast
│       │   ├── panels.js           # Header, HUD, tables, PK roster & tabs
│       │   ├── viewport.js         # Pan/zoom, pick modes & profile drag-seek
│       │   └── importers.js        # File loading, multi-GPX align & DP snap
│       └── integration/
│           └── osim-bridge.js      # Origin-validated postMessage & URL params
├── demo/
│   ├── qingshiling_base_2048.jpg   # Sample map image (see asset notice below)
│   ├── qingshiling_course.json     # Sample O-SIM.course JSON
│   └── qingshiling_demo_bundle.json# Pre-built bundle with synthetic PK tracks
├── scripts/
│   ├── build.py                    # Zero-dep bundler -> dist/web/ & offline HTML
│   └── generate_qingshiling_demo.py# Rebuilds demo bundle (--src-map optional)
├── tests/
│   ├── fixtures/                   # Synthetic JSON fixtures for portable tests
│   ├── test_parsers_and_dp.mjs     # 10 portable Node unit tests
│   └── test_e2e_browser.py         # Portable headless Chromium/Edge E2E + MP4
└── docs/
    ├── OSIM_INTEGRATION.md         # O-SIM JSON schemas & postMessage bridge
    └── screenshots/                # README screenshots
```

---

## O-SIM Collaboration & Asset Notice

- Built to interoperate natively with **O-SIM** (`orienteering-game`) — see [docs/OSIM_INTEGRATION.md](./docs/OSIM_INTEGRATION.md) for all three supported JSON schemas and the origin-validated `window.postMessage` bridge.
- Sample base map (`demo/qingshiling_base_2048.jpg`) and sample course (`demo/qingshiling_course.json`) are provided courtesy of **O-SIM** for demonstration. **Demo map and course assets remain the copyright of their respective creators and are excluded from the MIT source code license.**
- Both PK tracks (`RED` and `BLUE`) in `demo/qingshiling_demo_bundle.json` are **synthetically generated** for demonstration only. No real athlete GPX data or unauthorized competition maps are included.

---

## Quick Start

No `npm install` or bundler required — only **Python 3** (and optional **Node.js** for unit tests).

```bash
# 1. Run local dev server (native ES modules)
python -m http.server 8080 --directory src
# Open http://localhost:8080

# 2. Build both distributions
python scripts/build.py
# -> dist/web/                  (ready for GitHub Pages)
# -> dist/O-Replay-Offline.html (~1.7 MB self-contained offline file)

# 3. Run portable unit tests (Node.js)
node tests/test_parsers_and_dp.mjs

# 4. Run portable headless browser E2E + real H.264 MP4 recording
python tests/test_e2e_browser.py
# (Add --update-screenshots to refresh docs/screenshots/*)
```

---

## Roadmap

- Two-sided folded map (`Map A / Map B`) calibration UI
- Full georeferenced `.omap` / world-file course overlay
- Control-code-aware PK alignment across differing courses

---

## License

Source code and documentation are released under the [MIT License](./LICENSE).
Sample map and course files under `demo/` remain the copyright of their respective creators.
