# Changelog

版本口径：`MAJOR`（大版本大功能）· `MINOR`（小版本小功能）· `PATCH`（第三位修 bug / debug）。

## v1.3.0 — 2026-12-28

**第一性原理对抗性审计与重构：多模型 AI 识图、播放/导出能力彻底对齐与三项深层 bug 修复**：
- **播放与导出完全对齐**（`src/index.html`、`src/js/app.js`、`src/js/ui/viewport.js`）：
  - 底部播放倍速改为下拉 `1×–200×` + **任意自定义倍速**（`0.5×–1000×`），与导出视频同规格；
  - 实时播放 `分段定机位` / `分段+入点` 共享导出放大上限 `liveZoomMax`，不受高倍速影响；手动缩放立即取消平滑过渡，绝不抢镜头；导出区新增「沿用播放设置」一键同步当前视角与倍速。
- **多模型 AI 视觉识图**（`src/js/ui/receipt-ocr.js`、`src/index.html`、`src/js/app.js`）：
  - 兼容 OpenAI-compatible 视觉接口与 Google Gemini 原生，内置一键预设：**智谱 GLM-4V**（免费额度）、**通义千问 Qwen-VL**、**硅基流动 SiliconFlow**、**OpenAI / 兼容中转**、**OpenRouter**、**Google Gemini**、**本地 Ollama / LM Studio** 及自定义 Base URL。
- **人性化时间同步与实时预览**（`src/js/ui/importers.js`、`src/js/render/scene-renderer.js`）：
  - 移除 `Δt` / 空状态 `无绝对时间` 等晦涩术语，改为「手表比打起点早按/晚按 N 秒」；微调偏移时地图实时渲染青色预览珠。
- **对抗性审计修复 3 项真实 bug**：
  - **安全**：`buildOfflineHtmlString()` 导出离线单文件时强制清空 `#inpGeminiKey` 与成绩条文本、隐藏配置面板，杜绝 API Key 误随 `.html` 分享泄露；
  - **精度**：`buildRunnerLegs()` 优先采用官方成绩条 `receiptCumSec`，消除稀疏 GPS 采样造成的分段秒差；
  - **数据完整性**：`realignAllGpxRunners()` 保留 `r._trimRange`，成绩条裁剪后再拖动图钉微调不会回弹复原多余轨迹。

## v1.2.0 — 2026-12-28

**终点成绩条识图（OCR）、多口径 GPS 时间偏移统一与一键全点钉死**：
- **纯前端成绩条解析与双引擎 OCR**（`src/js/core/splits-receipt.js`、`src/js/ui/receipt-ocr.js`）：
  - 支持 SI / 华瑞 / 乐嘉 / 东方道尔热敏成绩条常见格式：双列 `(累计, 单段)` / `(单段, 累计)`、单列累计/单段、绝对钟表时刻列、以及常见 OCR 字符误读（`O→0`、`l/I→1`、中文冒号与小数点）；
  - 提供免费零 Key 本地识图（Canvas 热敏对比度增强 + 动态加载 `Tesseract.js`）、可选自填 Key 的 Gemini 视觉识图（Key 仅存本地 `localStorage`，经请求头 `x-goog-api-key` 发送）与可编辑校对表（异常非单调行标黄提示）。
- **个人手表 / 官方赛事 GPS 时间口径统一**（`src/js/core/splits-receipt.js`、`src/js/core/parsers.js`、`src/js/ui/importers.js`）：
  - 保留 GPX 首点绝对时间戳 `startTimeMs`，按 $t_{\text{GPX}} = t_{\text{成绩条}} + \Delta t$ 自动计算起跑偏移（支持跨午夜）；
  - 无绝对钟表时支持结合地图点标 coarse-to-fine 自动反推 $\Delta t$，并支持 `-10s / -1s / +1s / +10s` 微调与自动裁剪起跑前/终点后多余轨迹（非破坏性，保留原始 `_gpxRaw`）。
- **一键「按成绩条钉齐轨迹（全点 0px）」**（`src/js/ui/importers.js`）：
  - 把 `S → 1 → … → F` 全部点标与精准打卡时刻一次性转为 QuickRoute 分段图钉，对齐与官方精准分段一步到位。
- **地图通透度与单人视觉减负**（`src/js/core/state.js`、`src/js/render/scene-renderer.js`、`src/js/ui/importers.js`）：
  - 默认线宽调整为 `4.2px`、白边减薄并新增「轨迹透明度」滑块（默认 `85%`），等高线与小径清晰透出；
  - 导入单条真实 GPX 时默认隐藏巨型姓名牌与满屏黑底打卡气泡（多人 PK 自动开启姓名牌，均可随时勾选恢复）。

## v1.1.0 — 2026-12-28

**QuickRoute 风格分段弹性对齐、实时播放三脚架运镜与真实比赛图防双圈升级**（`v1.0.0..HEAD`，12 个源码与测试文件）：
- **QuickRoute 分段弹性对齐与「点拉纠偏」**（`src/js/core/align.js`、`src/js/ui/viewport.js`、`src/js/render/scene-renderer.js`）：
  - 引入 `fitSimilarity2()` 分段保角相似变换（零剪切、零翻转，每枚图钉误差严格 `0.0 px`，调整后段不牵动已对齐前段）；
  - 导入真实 GPX 自动放置 `A（起点）` + `B（最远点）` 两枚半透明十字图钉（不遮挡底图特征，避开起终点同场地力臂退化）；
  - 底部悬浮对齐栏支持 `✋ 整体平移` / `📌 点拉纠偏`（按住轨迹任意歪点一拖即钉住，右键删多余图钉）以及旋转/缩放微调与重置。
- **全局拖放上传与无底图轨迹渲染**（`src/js/app.js`、`src/js/ui/importers.js`、`src/js/ui/viewport.js`）：
  - 窗口任意位置支持拖入地图图片 + `.gpx` / O-SIM `.json` / `.ppen` / IOF XML；
  - 未上传底图时铺白底浅网格直接展示轨迹并提供「上传地图图片」快捷入口，传图后自动按实图尺寸重放图钉进入对齐模式；修复 `resetToBlank()` 残留选手代号与比赛标题。
- **实时播放接入全部 Camera v2.1 运镜 & 修复跟随缩放**（`src/js/app.js`、`src/js/ui/viewport.js`、`src/index.html`）：
  - 顶栏新增「分段定机位」与「分段+入点」，平时回放与 MP4 导出共用同一套零晃动运镜引擎；
  - 修复「跟随」模式下 `+` / `−` / 滚轮缩放被 `tick()` 每帧覆盖弹回的问题。
- **防双紫圈与显示细节修复**（`src/js/ui/importers.js`、`src/js/ui/panels.js`、`src/js/render/scene-renderer.js`）：
  - 导入真实 GPX 或 DP 吸点后自动关闭叠加「紫线」避免与印刷比赛图双圈重叠；新增「紫圈大小」滑块（`0.40×–2.00×`）；
  - 左上角角标按数据来源动态显示 `GPX` / `O-SIM` / `MAP`；顶栏新增由 `CHANGELOG.md` 单源注入的版本号徽章。

## v1.0.0 — 2026-12-28

**初始公开发版**（tag `v1.0.0` @ `e7841ea`）：
- 零依赖 ES Modules 架构：GPX / O-SIM JSON / `.ppen` / IOF XML 3.0 解析、单调 DP 吸点分段、多人 PK 同屏对比、Camera v2.1 三脚架 MP4 导出工坊、QuickRoute 风格纯净静态 PNG 导出与单文件离线 HTML 打包。
- 接入 GitHub Pages 自动部署（`https://cjh-blip.github.io/O-Replay/`）与离线单文件发布。
