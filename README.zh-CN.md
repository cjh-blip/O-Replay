# O-Replay

**纯前端、零上传、可离线运行的定向越野轨迹复盘、多人 PK 对比与分段运镜 MP4 视频工坊。**

[**在线直接使用**](https://cjh-blip.github.io/O-Replay/) · [**下载离线单文件**](https://github.com/cjh-blip/O-Replay/releases/latest) · [English README](./README.md) · [O-SIM 对接协议](./docs/OSIM_INTEGRATION.md) · [MIT 协议](./LICENSE)

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Zero Backend](https://img.shields.io/badge/backend-zero%20(100%25%20local)-emerald.svg)
![Offline Single HTML](https://img.shields.io/badge/offline-single%20HTML-rose.svg)
![O-SIM Ready](https://img.shields.io/badge/O--SIM-native%20JSON-purple.svg)

O-Replay 完全在浏览器本地运行，**不上传任何地图与轨迹文件**。你可以拖入真实比赛地图 + `.gpx` 手表轨迹，也可以直接拖入 **O-SIM** 导出的路线或实跑回放 `.json`，一键生成 QuickRoute 风格纯净静态轨迹图与丝滑零晃动的 **H.264 MP4** 视频。

---

## 立即试用 / 使用（零安装）

- **在线打开即用（推荐）**：访问 **[https://cjh-blip.github.io/O-Replay/](https://cjh-blip.github.io/O-Replay/)** — 默认加载青石岭双人 PK 演示，也可直接拖入自己的比赛底图 + `.gpx` 或 O-SIM `.json`（100% 浏览器本地运行，不上传任何文件）。
- **离线单文件（赛场无网可用）**：前往 **[Releases](https://github.com/cjh-blip/O-Replay/releases/latest)** 下载 `O-Replay-Offline.html`，双击用现代浏览器打开即可使用。

---

## 效果预览

| 多人同屏 PK 复盘（`14→15` / `44→45` 分段起点对齐） | 视频导出工坊（`16:9` 取景框 + 实时预览） |
| :---: | :---: |
| ![PK 复盘](./docs/screenshots/ui_zh_pk_replay.png) | ![视频导出工坊](./docs/screenshots/ui_en_video_studio.png) |

| 导出 PK 视频关键帧（`1280×720 H.264`） | 纯净静态轨迹图（`PNG` + 外置底栏图例） |
| :---: | :---: |
| ![PK 视频关键帧](./docs/screenshots/demo_video_frame_pk.jpg) | ![纯净静态轨迹图](./docs/screenshots/demo_static_track_map.jpg) |

---

## 核心特性

- **三脚架级分段定机位运镜（Camera v2.1 · 零晃动）**
  - `分段定机位（过点切换）`：每一段锁死在覆盖起点、终点与全部可见选手实跑轨迹的静态机位，**段内 0 像素晃动**；到达检查点切入下一段时以 `0.85s` 三次缓动切换。
  - `分段定机位 + 入点放大`：前半段稳稳锁死概览，长分段接近目标检查点时**至多单次**平滑推进（`0.90s`）至固定入点近景并锁死直至打卡。
  - 同时保留 `箭头紧跟（可控倍率）`、`全景固定`、`当前视角`；支持 `1.0×~6.0×` 倍率滑块、「取当前地图大小」、始终可见的实时取景预览窗，以及主图可开关的玫红色相机取景框。
- **按倍速导出 + 实时估算时长**：支持 `5×`–`200×` 常用档位与自定义倍速，实时显示预计成片时长（超 3 分钟轻量提醒但不拦截）。
- **纯前端离线 H.264 MP4 录制**：基于 `captureStream()` + `MediaRecorder`（不支持 MP4 时自动降级 WebM），支持 `16:9` / `9:16`、`1080p` / `720p`、可开关 HUD（计时 / 配速心率 / PK 实时排名）以及默认关闭的「结尾拉远定格全景 2 秒」。
- **多条 GPX 对齐 + 单调 DP 自动吸点分段**：真实 GPX 只需 2~3 个锚点对齐（2 点相似变换、≥3 点仿射变换，支持多条 GPX 共享锚点同步对齐），之后只需**按顺序点图 `S → 1 → 2 → … → F`**（或直接导入 O-SIM / `.ppen` / IOF XML 3.0 路线），点击「自动吸点分段」即可免拖时间轴自动匹配打卡时刻。
- **多人同屏 PK（最多 5 条轨迹）**：支持「同枪起跑」与「分段起点对齐」，自动生成分段差值矩阵（相对最快选手 `+Ns`，四舍五入持平不显示 `+0s`）与实时排名角标。
- **QuickRoute 风格纯净静态轨迹图导出**：一键隐藏气泡与失误圈，扩展外置深色底栏（不遮盖底图制图署名），单人配速模式自动绘制配速色条，多人模式自动缩放徽章不遮挡水印。
- **单文件离线 HTML 打包**：从 `dist/web/` 或 `dist/O-Replay-Offline.html` 均可将当前新地图、路线与轨迹内联打包进一个真正可离线打开的独立 `.html`。
- **本地安全加固**：全面转义 `innerHTML` 与属性值、校验 CSS 十六进制颜色与 `mapUrl` 协议、`postMessage` 来源白名单校验。
- **中英双语一键切换**，时间轴与高程/配速/心率剖面图均支持点击及拖动跳转。

---

## 项目目录与分层架构

采用零构建依赖的分层 ES Modules 结构，便于后续独立迭代与单元测试：

```text
O-Replay/
├── src/
│   ├── index.html                  # 主界面骨架
│   ├── css/app.css                 # 样式与响应式布局
│   └── js/
│       ├── app.js                  # 瘦身入口编排与事件绑定
│       ├── core/                   # 纯逻辑层（无 DOM，可直接 Node 单测）
│       │   ├── state.js            # 全局状态、插值与格式化
│       │   ├── parsers.js          # GPX、O-SIM JSON、.ppen 与 IOF XML 3.0
│       │   ├── align.js            # 相似/仿射配准与单调 DP 吸点
│       │   ├── metrics.js          # 分段指标、断流保护慢速圈与 PK 矩阵
│       │   └── camera.js           # 分段定机位/入点放大运镜规划器
│       ├── render/                 # Canvas 渲染层
│       │   ├── scene-renderer.js   # 紫线套印、轨迹、箭头与取景框
│       │   └── profile-renderer.js # 高程 / 配速 / 心率剖面图
│       ├── export/                 # 导出引擎层
│       │   ├── video-export.js     # MediaRecorder MP4/WebM 录制与预览
│       │   └── static-export.js    # 纯净静态 PNG 与单文件离线 HTML 打包
│       ├── ui/                     # 视图与交互层
│       │   ├── i18n.js             # 中英文词典
│       │   ├── dom-utils.js        # XSS 转义、URL 校验、弹窗与提示
│       │   ├── panels.js           # 顶栏、HUD、表格、PK 列表与标签页
│       │   ├── viewport.js         # 平移缩放、拾取模式与剖面拖动跳转
│       │   └── importers.js        # 地图/轨迹/路线导入与多 GPX 对齐
│       └── integration/
│           └── osim-bridge.js      # 带来源校验的 postMessage 与启动参数
├── demo/
│   ├── qingshiling_base_2048.jpg   # 示范底图（版权见下方说明）
│   ├── qingshiling_course.json     # 示范 O-SIM.course 路线 JSON
│   └── qingshiling_demo_bundle.json# 含程序合成 PK 轨迹的演示数据包
├── scripts/
│   ├── build.py                    # 零依赖打包器 -> dist/web/ 与单文件 HTML
│   └── generate_qingshiling_demo.py# 重建演示数据包（可选 --src-map 参数）
├── tests/
│   ├── fixtures/                   # 纯合成测试 JSON 夹具
│   ├── test_parsers_and_dp.mjs     # 10 项可移植 Node 单元测试
│   └── test_e2e_browser.py         # 可移植无头 Chromium/Edge E2E 与 MP4 录制
└── docs/
    ├── OSIM_INTEGRATION.md         # O-SIM 协议与 postMessage 桥接文档
    └── screenshots/                # README 展示截图
```

---

## O-SIM 合作与素材版权说明

- 本项目原生支持 **O-SIM**（`orienteering-game`）三类 JSON 协议（新版 `O-SIM.course`、旧版 `v1` 中心原点路线、实跑回放 JSON），并预留带来源校验的 `window.postMessage` 一键唤起接口，详见 [docs/OSIM_INTEGRATION.md](./docs/OSIM_INTEGRATION.md)。
- 演示用青石岭底图（`demo/qingshiling_base_2048.jpg`）与示范路线（`demo/qingshiling_course.json`）由 **O-SIM** 合作提供。**`demo/` 中的地图与路线素材版权归原作者所有，不适用代码仓库的 MIT 许可协议。**
- `demo/qingshiling_demo_bundle.json` 中的红/蓝两条 PK 轨迹为**程序合成演示数据**，本仓库不包含任何未授权真实比赛底图或个人真实 GPS 轨迹。

---

## 本地开发与构建

零 npm 依赖，只需 **Python 3**（运行单元测试需要 **Node.js**）。

```bash
# 1. 启动本地开发预览（原生 ES Modules）
python -m http.server 8080 --directory src
# 浏览器打开 http://localhost:8080

# 2. 构建双分发产物
python scripts/build.py
# -> dist/web/                  （可直接部署 GitHub Pages）
# -> dist/O-Replay-Offline.html （约 1.7 MB 纯离线单文件）

# 3. 运行可移植单元测试
node tests/test_parsers_and_dp.mjs

# 4. 运行可移植无头浏览器 E2E + 真实 H.264 MP4 录制验证
python tests/test_e2e_browser.py
# （加 --update-screenshots 可刷新 docs/screenshots/*）
```

---

## 路线图（Roadmap）

- 双面折图（`Map A / Map B`）分面配准交互界面
- `.omap` / 地理配准世界文件原生路线叠加
- 跨不同路线检查点编号自动对齐的 PK 对比矩阵

---

## 开源协议

源代码与文档遵循 [MIT License](./LICENSE)。`demo/` 目录下的示范底图与路线素材版权归原作者所有。
