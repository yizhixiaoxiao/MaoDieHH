MaoDieHH 1.2.6（注入版 / Inject Edition）
========================================

本包是 MaaPetit 的非官方修改分支，按 AGPL-3.0-only 分发。
原版项目地址：https://github.com/architect9331/MaaPetit
完整声明与修改说明见同目录 FORK_NOTICE.md、LICENSE、THIRD_PARTY_NOTICES.md。

文件说明
--------
MaoDieHH.exe              本地核心程序（fncore 无头核心，注入后可打开 Web 面板）
fncore.dll                注入后由 fnhost.dll 加载的核心库
fnhost.dll                注入到宿主进程的桥接 DLL
injector.exe              自定义注入启动器（支持 --launch 与 --attach）
Start-MaoDieHH.ps1        启动脚本（设置完整性级别、启动/附加注入、读取并显示配对码）
Start-MaoDieHH-Inject.bat 双击入口（调用上面的 PowerShell 脚本）
Start-MaoDieHH-Last.bat   双击入口：自动使用上次成功注入的宿主程序启动
runtime\                  便携运行时（内含 fnagent.exe；请保持目录结构完整）
resource\ tasks\ options\ 任务资源与清单
debug\                    首次启动后生成的日志与诊断目录（可删除）

使用方式（推荐）
----------------
1. 双击 Start-MaoDieHH-Inject.bat；脚本会请求管理员权限（UAC 提示请点“是”），以便以高完整性级别启动注入器与宿主。
2. 按提示输入/拖入一个 64 位（x64）宿主程序的完整路径，例如你平时运行的程序；
   如果该宿主已在运行，脚本会询问是否关闭后重新以注入方式启动。
   启动成功后会记住这个宿主路径（保存在 %LOCALAPPDATA%\MaoDieHH\last-inject-host.txt），
   以后直接双击 Start-MaoDieHH-Last.bat 即可自动选择上次注入的应用来启动，无需再次输入路径；
   原有的 Start-MaoDieHH-Inject.bat 也会优先使用已记住的宿主。
3. 脚本会自动将 injector.exe、runtime\bin\fnagent.exe 及宿主 exe 的完整性级别设为 High（优先调用 Win32 SetNamedSecurityInfo，不依赖 icacls），
  避免游戏以管理员权限运行时 Windows UIPI 拦截键鼠输入。
4. 启动成功后控制台会显示 Web 面板地址（默认 http://127.0.0.1:18731/）和一次性配对码
   （10 分钟有效，已自动复制到剪贴板），用浏览器打开地址并输入配对码即可。
5. 如果宿主已经在运行，也可以用附加模式：
   Start-MaoDieHH-Inject.bat -Attach -HostExe "C:\path\to\host.exe"
   或在交互提示中输入进程名。
6. 需要更换宿主时：运行 Start-MaoDieHH-Inject.bat -ChangeHost 重新输入路径
   （或删除 %LOCALAPPDATA%\MaoDieHH\last-inject-host.txt），成功启动后会自动更新记录。

悬浮窗（注入版）
----------------
- 浏览器控制面板中的「悬浮窗」设置现在可以正常使用：打开小地图、灵动岛或钓鱼悬浮窗时，
  面板会自动在本机拉起一个轻量的 MaoDieHH 伴随悬浮层（MaoDieHH.exe --overlay-companion），
  它只负责显示透明置顶窗口，不会启动第二套服务，也不需要重新注入。
- 在控制面板里开关悬浮窗、切换编辑模式、调整大小与透明度，以及直接在悬浮窗上拖动位置、
  编辑提示内容，都会同步回面板设置；下次打开面板时保持上次的位置。
- 如果提示「未检测到 MaoDieHH 悬浮层」，请确认控制面板使用的是本次更新后的程序，
  并允许其启动 MaoDieHH.exe。关闭或暂停游戏任务时，悬浮窗会自动隐藏。

常见问题
--------
- 注入仅支持 64 位（x64）宿主进程；32 位程序（例如 32 位 PotPlayer）无法注入。
- 注入/键鼠控制需要足够权限：直接双击脚本会自动请求管理员权限；若宿主以高权限运行，
  脚本会为相关可执行文件设置 High 完整性级别（优先 SetNamedSecurityInfo，icacls 作为回退）。
- 如果启动脚本窗口一闪而过，请改用 Start-MaoDieHH-Inject.bat（它会显示错误并暂停）。
- 配对码写在 debug\fncore.log 中（搜索 "MaoDieHH pairing code"），旧码用掉或过期后会自动生成新码。
- 如果系统安全软件拦截 ./runtime/bin/fnagent.exe 等子进程，请允许其运行。
- 端口冲突：默认 18731，同一时间只能运行一个实例；可关闭旧宿主后重试。
- 如果 Start-MaoDieHH-Last.bat 提示还没有记住的宿主，请先运行一次 Start-MaoDieHH-Inject.bat 并输入路径；
  如果提示上次的宿主 exe 已不存在，请用 Start-MaoDieHH-Inject.bat -ChangeHost 重新选择。

协议与来源
----------
MaoDieHH 1.2.6 是基于 MaaPetit（https://github.com/architect9331/MaaPetit）的分支修改版本，
并非原版官方发布；本项目不含游戏本体或官方素材，游戏相关权利归其权利人所有。
本项目遵循 AGPL-3.0-only，分发时请附带对应源代码（MaoDieHH-v1.2.6-source.zip）。
