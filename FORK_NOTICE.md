# MaoDieHH 分支说明 / Fork Notice

**MaoDieHH 1.1** 是基于 **MaaPetit** 的非官方修改分支（fork），并非 MaaPetit 官方发布版本。

- **原版项目地址（Upstream）**：<https://github.com/architect9331/MaaPetit>
- **原版项目作者**：MaaPetit contributors
- **MaoDieHH 分支地址**：<https://github.com/yizhixiaoxiao/MaoDieHH>
- **许可证（License）**：GNU Affero General Public License v3.0 only（AGPL-3.0-only），全文见本目录 `LICENSE`。
- **随附第三方许可**：见本目录 `THIRD_PARTY_NOTICES.md` 与 `licenses/` 目录；这些许可与版权声明均原样保留。

## 本分支的修改内容

1. 将产品名称调整为 **MaoDieHH**，替换安装包图标、程序图标与界面中的产品名称；每个版本使用独立版本号（当前 **1.1.0**）。
2. 对部分可执行文件、进程、窗口标题、管道/标识及用户目录命名进行了去特征化调整，并更新了相关构建/打包脚本。
3. 新增面向分支的自定义注入启动器：由 `injector.exe` 将 `fnhost.dll` 注入用户指定的 x64 宿主进程，`MaoDieHH.exe` 作为本地核心（`fncore.dll`）及 Web 面板提供控制与任务执行能力。
4. 修复注入版在游戏以高完整性级别运行时，子进程因完整性级别不匹配导致键鼠输入被 Windows UIPI 静默拦截的问题（启动脚本会为相关可执行文件设置 High 完整性级别）。
5. 同步上游 **MaaPetit v0.3.0-beta.6** 的新功能、资源与修复（对应上游提交 `32071e6d`），并保留本分支的去特征化与自定义注入托管能力。
6. 修复无头 / Web 模式下 QQ 机器人远程指令（`/菜单`、`/开始`、`/停止`、`/状态`、`/钓鱼` 等）无响应的问题；机器人指令与推送通知共用同一连接，并支持在网页端完成启动确认与钓鱼战报。

除上述修改外，本分支的功能逻辑、界面布局与任务资源仍源自上游项目。

## 分发与源代码

本项目按 AGPL-3.0-only 许可分发。分发本程序（包括修改版和注入版）时，请同时提供对应的完整源代码（本仓库的 `MaoDieHH-v1.1.0-source.zip` 或对应 Git 仓库）。本分支与原版项目作者、MaaFramework 及游戏官方运营团队均无隶属或背书关系。

---

**MaoDieHH 1.1** is an unofficial fork of **MaaPetit** (<https://github.com/architect9331/MaaPetit>) and is not an official MaaPetit release. It is licensed under AGPL-3.0-only; see `LICENSE`, `THIRD_PARTY_NOTICES.md` and `licenses/` for the retained upstream and third-party notices. See above for the list of modifications.
