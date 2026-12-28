# Changelog

版本口径：`MAJOR`（大版本大功能）· `MINOR`（小版本小功能）· `PATCH`（第三位修 bug / debug）。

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
