# MaoDieHH 分支说明 / Fork Notice

**MaoDieHH 1.2.6** 是基于 **MaaPetit** 的非官方修改分支（fork），并非 MaaPetit 官方发布版本。

- **原版项目地址（Upstream）**：<https://github.com/architect9331/MaaPetit>
- **原版项目作者**：MaaPetit contributors
- **MaoDieHH 分支地址**：<https://github.com/yizhixiaoxiao/MaoDieHH>
- **许可证（License）**：GNU Affero General Public License v3.0 only（AGPL-3.0-only），全文见本目录 `LICENSE`。
- **随附第三方许可**：见本目录 `THIRD_PARTY_NOTICES.md` 与 `licenses/` 目录；这些许可与版权声明均原样保留。

## 本分支的修改内容

1. 将产品名称调整为 **MaoDieHH**，替换安装包图标、程序图标与界面中的产品名称；每个版本使用独立版本号（当前 **1.2.6**）。
2. 对部分可执行文件、进程、窗口标题、管道/标识及用户目录命名进行了去特征化调整，并更新了相关构建/打包脚本。
3. 新增面向分支的自定义注入启动器：由 `injector.exe` 将 `fnhost.dll` 注入用户指定的 x64 宿主进程，`MaoDieHH.exe` 作为本地核心（`fncore.dll`）及 Web 面板提供控制与任务执行能力。
4. 修复注入版在游戏以高完整性级别运行时，子进程因完整性级别不匹配导致键鼠输入被 Windows UIPI 静默拦截的问题（启动脚本会为相关可执行文件设置 High 完整性级别）。
5. 同步上游 **MaaPetit v0.3.0-beta.6** 的新功能、资源与修复（对应上游提交 `32071e6d`），并保留本分支的去特征化与自定义注入托管能力。
6. 修复无头 / Web 模式下 QQ 机器人远程指令（`/菜单`、`/开始`、`/停止`、`/状态`、`/钓鱼` 等）无响应的问题；机器人指令与推送通知共用同一连接，并支持在网页端完成启动确认与钓鱼战报。
7. 整合 **星布谷地资源地图（扩展版）** 功能：新增「资源地图」页面，复用其离线地图渲染、抓取、图鉴/配方/商店/天气/成就等只读面板与导出能力；桌面版与注入版（Web 控制面板）共用同一套托管接口，注入版无需额外启动桌面窗口即可使用。相关代码位于 `resource/radar-map/` 与 `client/src/features/resourceMap/`，内嵌抓取服务以去特征化的 `maodiehh-helper.exe` 运行，接口协议与导出文件名统一使用 MaoDieHH 标识。资源地图模块来自 [Taumata-wwq/petitplanet-resource-map-extended](https://github.com/Taumata-wwq/petitplanet-resource-map-extended)（其上游为 [WeskNissenFOX/petitplanet-resource-map](https://github.com/WeskNissenFOX/petitplanet-resource-map)），该目录保留其原始 `LICENSE`（PolyForm Noncommercial License 1.0.0）、`ASSETS.md`、`THIRD_PARTY_NOTICES.md` 与 `UPSTREAM.md`，不适用本仓库根目录的 AGPL-3.0-only 许可。
8. 清理界面中残留的旧产品名 **FieldNotes**：通知报告落款、QQ 推送标题回退、浮窗/调试/小地图窗口标题、帮助提示与 MCP 提示统一改为 **MaoDieHH**；内部存储文件名、任务入口标识（`FieldNotes_*`）与配置键保持原名以兼容既有玩家数据。

9. 修复 1.2.2/1.2.3 资源地图「能出界面但抓取全失败」的问题：补齐缺失的 `build_terrain_height.py`（地形高程生成，缺它时 `/api/terrain` 恒 404）；控制面板发起的抓取、自动抓取、停止服务此前一律被本地服务以 `403 forbidden` 拒绝，原因是面板请求未带 `X-MaoDieHH-Action: 1`，现由 `fnagent-web` 的 HTTP 客户端对全部非 GET 请求自动补齐该头；资源地图版本号不再回退为 `0.0.0`；抓取临时文件在服务重启竞态下丢失目录时会自动重建。

10. 修复资源地图「万象收藏空白、生物看不到品质」的问题：补齐随上游分发的 11 个只读图鉴数据文件（`resource/radar-map/state/` 下的 `codex_catalog.json`、`quality_by_name.json`、`quality_by_config.json`、`recipe_catalog.json`、`collection_catalog.json`、`habitat_catalog.json`、`blueprint_catalog.json`、`gelian_prices.json`、`terrain_names.json`、`design_cards.json`、`museum_catalog.json`）；缺失时 `/api/codex-catalog`、`/api/quality` 等接口全部 404，收藏与品质因此为空。同时把果园挑选页面与资源地图页面的浏览器标签名从旧产品名改为 **MaoDieHH** / 「星布谷地 · 资源地图」。

11. 注入版补齐桌面悬浮窗：新增伴随悬浮层模式（`MaoDieHH.exe --overlay-companion`）。在注入版的 Web 控制面板里打开小地图、灵动岛或钓鱼悬浮窗时，控制面板会拉起本机伴随悬浮层（仅创建透明置顶浮窗，不启动第二套后端服务），并通过本地状态桥接同步开关、移动、缩放、编辑模式与设置；在悬浮窗上拖动或修改位置后也会自动回写到控制面板中的设置。任务暂停/停止或检测到核心退出时，伴随悬浮层自动隐藏，不留孤儿窗口。

12. 修复资源地图长时间挂机后抓取/快照失败的问题：快照采集会为游戏进程创建 PSS 快照，长时间运行后系统提交内存吃紧时创建会失败。现在会先检查提交内存余量（保留 1.5 GB 余量），余量不足时自动改用不复制进程的实时读取方式；读取 PSS 快照失败（错误 1450/1455）时也会自动回退，并清理之前遗留的无线程克隆进程，避免内存被反复占用。

13. 修复正常版启动后窗口不显示、系统托盘没有图标的问题：构建脚本中的后续 `cargo build` 不再额外编译并覆盖 `fncore`，避免把已内嵌前端（`custom-protocol`）的主程序替换成依赖本地开发服务器（`http://localhost:1420`）的开发模式版本。

14. 修复窗口与浏览器标签页标题仍显示旧产品名的问题：标题与托盘提示统一优先使用 `interface.json` 中的品牌 `label`（MaoDieHH）。

除上述修改外，本分支的功能逻辑、界面布局与任务资源仍源自上游项目。

## 分发与源代码

本项目按 AGPL-3.0-only 许可分发（`resource/radar-map/` 目录按其自带的 PolyForm Noncommercial License 1.0.0 分发）。分发本程序（包括修改版和注入版）时，请同时提供对应的完整源代码（本仓库的 `MaoDieHH-v1.2.6-source.zip` 或对应 Git 仓库）。本分支与原版项目作者、MaaFramework 及游戏官方运营团队均无隶属或背书关系。

---

**MaoDieHH 1.2.6** is an unofficial fork of **MaaPetit** (<https://github.com/architect9331/MaaPetit>) and is not an official MaaPetit release. It is licensed under AGPL-3.0-only, except the integrated Resource Map module under `resource/radar-map/`, which comes from [Taumata-wwq/petitplanet-resource-map-extended](https://github.com/Taumata-wwq/petitplanet-resource-map-extended) and keeps its own PolyForm Noncommercial License 1.0.0. See `LICENSE`, `THIRD_PARTY_NOTICES.md`, `licenses/` and `resource/radar-map/LICENSE` for the retained upstream and third-party notices. See above for the list of modifications.
