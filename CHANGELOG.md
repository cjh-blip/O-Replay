# Changelog

版本口径：`MAJOR`（大版本大功能）· `MINOR`（小版本小功能）· `PATCH`（第三位修 bug / debug）。

## v1.5.1 — 2026-12-28

**修复：未打卡/中途退赛（DNF）选手的 DP 错位吸附与假排名 bug**：
- **截断代价单调 DP**（`src/js/core/align.js`）：`snapControlsToTrackDP()` 对超出阈值 `rCap`（默认 `55m`，按 `scalePxPerM` 换算）的距离改用平坦尾代价，防止未去过的远端检查点拉偏前段已打卡点位，并输出 `missed` 与有效点 `rmsPx`。
- **缺段标记与全链路排除**（`src/js/core/metrics.js`、`src/js/core/state.js`、`src/js/core/camera.js`、`src/js/render/scene-renderer.js`、`src/js/export/video-export.js`、`src/js/ui/panels.js`、`src/css/app.css`）：
  - `buildRunnerLegs()` 自动标记未打卡相邻分段为 `missed: true`（保留晚开表的 `S→1` 起点宽容）；
  - 分段 PK 对比矩阵与实时榜排除缺段选手（置灰沉底显示 `--`，不再伪造假第一名）；
  - 分段起点对齐回放、镜头取景、时长计算与视频 HUD 均自动跳过 `missed` 选手，避免错位箭头停留在无关点标处。

## v1.5.0 — 2026-12-28

**科学防拥堵标签引擎（起终点聚合、到达渐隐、密集裁剪 `+N` 与悬停聚光灯）**：
- **4 档标签策略切换**（`src/index.html`、`src/js/core/state.js`、`src/js/ui/i18n.js`、`src/js/app.js`）：
  - 原 `代号` 复选框升级为下拉 `#selTagMode`：**智能去堵（默认）** / **仅前三+主** / **全部显示** / **隐藏**，同步刷新视频取景预览。
- **生命周期感知模型 `computeRunnerLifecycle()`**（`src/js/core/metrics.js`）：
  - 4 人以上同屏时自动识别出发聚集（`<25s` 且距起点 `<30m`）与到达状态；过点 `15s→35s` 标签渐隐、`10s→30s` 箭头柔和淡出至 `0.28` 并缩小至 `0.58×`，彻底清空起终点视觉堵塞。
- **优先级裁剪 + 零蜘蛛网排版 `computeSmartTagLayout()`**（`src/js/render/scene-renderer.js`）：
  - 起终点分别聚合为一枚紧凑徽章（`×N 出发`、`✓ N人到达`）；
  - 途中标签按「悬停 > 主选手 > 前三活跃 > 分叉孤立选手 > 排名」排序，只尝试紧邻两圈零重叠位（无远距离引线）；拥挤处自动裁剪并合并为 `+N` 标记；`全部显示` 模式保留多环引线排版。
- **榜单悬停聚光灯（Hover Spotlight）**（`src/js/ui/panels.js`、`src/js/render/scene-renderer.js`）：
  - 鼠标悬停在左侧实时榜或右侧选手列表任一行时，主图立即高亮该选手轨迹与箭头（其余退淡），快速定位 15–30 人中的任意一位。

## v1.4.0 — 2026-12-28

**多人大规模同屏 PK 升级（最多 30 人）：共享多 GPX 坐标原点、智能实时排行、二维标签避让与自适应导出**：
- **30 人同屏容量与高对比度色板**（`src/js/core/state.js`、`src/js/ui/importers.js`、`src/js/app.js`）：
  - 移除原 5 人硬上限，扩展 `MAX_RUNNERS = 30`；内置 20 色定向底图高对比度调色板 `RUNNER_PALETTE`，第 21–30 名按黄金角确定性生成 `#rrggbb` 唯一色。
- **多 GPX 共享 ENU 原点修复**（`src/js/core/parsers.js`、`src/js/ui/importers.js`）：
  - `parseGpxXml(xmlText, name, refOrigin)` 支持复用首条 GPX 的 `(lat0, lon0)` 原点，确保批量导入多条真实轨迹时只需对齐首条即可全部同步落位。
- **第一性原理实时 PK 排行榜**（`src/js/core/metrics.js`、`src/js/ui/panels.js`、`src/js/export/video-export.js`）：
  - 新增 `computeLivePkStandings()`：分段同步模式下已完成者优先按耗时升序、进行中者按距目标点直线剩余距离升序（避免绕路迷路选手误排前）；全程模式按已过点序及剩余距离排序；
  - 地图左上角实时榜支持可滚动列表与 6 人以上一键收起/展开（收起显示前 5 + 主选手）；导出视频 HUD 按人数自动切换 1–2 列紧凑布局并显示 `+N` 汇总。
- **二维标签防重叠与拥挤度缩放**（`src/js/render/scene-renderer.js`）：
  - 多人同屏（6+/10+）自动缩小箭头与收窄白边以保持等高线通透；所有选手姓名牌先画箭头再做多环 AABB 碰撞避让（主选手优先占位，外拉标签自动绘制细引线）。
- **可扩展 PK 管理面板与多行静态图例**（`src/index.html`、`src/css/app.css`、`src/js/ui/panels.js`、`src/js/export/static-export.js`）：
  - 新增 `可见/总数` 计数、`全选 / 前5名 / 仅主选手` 快捷筛选、行内 `<input type="color">` 改色、滚动选手列表及首列吸顶差值矩阵；
  - 静态高清 PNG 导出底栏支持多行自动换行图例并动态增高画布高度，15–30 人零裁切不压水印。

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
