# CyberGame

CyberGame 是一款 Windows 桌面性能管理工具。实时采样、诊断规则、设置和运行记录均在本机处理。

**[CyberGame 0.1.107](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.107) · Windows 11 x64**　[安装包](https://github.com/Yangzhou-Y/CyberGame/releases/download/v0.1.107/CyberGame-0.1.107-x64-setup.exe) · [便携 ZIP](https://github.com/Yangzhou-Y/CyberGame/releases/download/v0.1.107/CyberGame-0.1.107-portable-x64.zip) · [SHA-256 清单](https://github.com/Yangzhou-Y/CyberGame/releases/download/v0.1.107/CyberGame-0.1.107-release.json)

从 0.1.99 升级可直接使用安装包。便携版请解压到可写目录，双击 `Start-CyberGame-Portable.cmd`，升级时保留原来的 `data` 目录。安装程序和主程序未签名，可用 `Get-FileHash -Algorithm SHA256` 核对下载文件和本版清单。

本版加入可切换的主题和硬件实验台。诊断可以查看进度、取消和对比历史，游戏记录可设置保留期。优化预览会列出受保护的目标和原因。更多改动见[变更记录](CHANGELOG.md#01107)，实测范围见[验证报告](TEST_REPORT.md#01107-发布复验)。

首次使用默认「液态玻璃」深色。升级后保留原有深色、浅色或跟随系统设置。在「设置 → 外观与监控 → 主题」点击当前主题名，可切换「液态玻璃」「云端世博」「午夜航线」。每套主题独立记住明暗模式。云端世博默认浅色，午夜航线默认深色。

在「硬件监控」的「处理器与内存」卡片打开「硬件实验台」，可查看只读硬件档案、快测 CPU 和内存、运行限时压测，以及测试屏幕和键鼠。压测会增加功耗与温度，确认后才开始。CPU 默认单线程、15 秒，切换测试标签、离开页面或最小化都会停止。即使开启了后台监控，隐藏窗口也会停止 CPU 压测。按 Esc 退出屏幕、鼠标或显卡测试，按 Shift + Esc 退出键盘测试。

屏幕巡检时可用左右方向键翻页。按 Tab 或 Shift + Tab 在测试按钮间切换，按 Enter 或空格执行选中的操作。退出后焦点回到入口。键盘测试保留 Tab 和 Esc 供检测。

窗口最小化或隐藏时，界面暂停周期刷新。开启「后台运行」会保持采样和记录的原有节奏。关闭后，窗口隐藏期间暂停采样，还原时重新读取 CPU 和网络计数器，曲线在中断处留空。

总览、性能历史和游戏曲线在缺少可显示采样的时段留空。

优化历史中的性能、诊断和操作记录可分别翻页。诊断记录可查看本页评分趋势，并展开当时保存的报告。「导出当前页 JSON」保存三个区域正在显示的数据。

「导出全部历史 JSON」将当前保留的性能、诊断、操作记录和游戏会话（含采样）保存到应用数据目录，并在界面显示文件路径。

从总览选择「运行诊断」，或在「性能诊断」选择「开始检测」。界面依次显示系统健康、电源方案、临时文件、启动项、资源负载和保存报告。切换页面不会中断任务。检测期间可以从总览选择「查看诊断进度」，也可以直接返回「性能诊断」。

报告开始保存前可选择「取消诊断」。应用会等待当前 Windows 查询返回，确认取消后不会写入本次报告，也不会清除已有的报告或垃圾清理预览。保存期间请等待完成。完成后可通过诊断建议打开相应页面，查看数据或确认操作。

暂停监控后仍可手动运行诊断。系统会单次读取内存、提交量和系统盘容量，后台采样保持暂停。报告显示读取时间。恢复监控后，整机 CPU 评分需要至少 30 秒连续采样。点击「评分计算和操作风险」可查看未知项的处理方式。

文件清理记录包含扫描时的文件大小，以及已确认的删除或隔离结果。隔离记录的当前状态可在优化历史和恢复中心查看。

恢复隔离文件期间程序退出时，重新启动会核对隔离副本及原路径。确认文件已回到原路径后会补记结果。证据不足的操作留在历史中供核对。

当前用户启动快捷方式的历史显示经核验的移动前后路径。恢复遇到同名文件时会提示冲突并保留备份。

此前发布的名称为 NEXUS Optimize。CyberGame 沿用原应用数据目录和数据库，已有主题设置随数据保留。两个名称对应不同的 Windows 安装登记。安装 CyberGame 后，如需移除旧版，请保留原应用数据目录。

## 安装与使用

安装版面向当前用户。安装版和便携版都需要 Microsoft Edge WebView2 Runtime。

从 0.1.99 升级前，请完全退出 CyberGame。如果设置了关闭到托盘，确认程序已从通知区域退出。备份时请复制整个数据目录，保留可能存在的 `nexus.sqlite-wal` 文件，最近提交的记录可能还在里面。安装版默认使用 `%LOCALAPPDATA%\com.nexus.optimize`，便携版使用程序旁的 `data`。

在「设置 → 关于 CyberGame」选择发行清单后，可以校验不超过 128 MiB 的本地安装包或便携包。校验结果显示文件是否与所选清单一致。

升级时，如果旧版安装目录已经丢失，且当前用户的产品、发布者、安装位置和卸载路径登记均与旧版匹配，向导会默认选择「不卸载」，直接重建原目录。仍可在向导中更改选项。目录存在或无法访问时不会自动切换选项。

静默安装返回 0 表示程序文件和安装登记均已核对。返回 6 表示在复制前检查安装或卸载登记权限失败，可改用便携版。返回 2 表示无法打开安装目录，返回 4 表示无法创建临时文件，返回 5 表示主程序或卸载器缺失。返回 3 表示程序已复制，但安装路径、版本或卸载登记不匹配。此时可从安装目录运行 `uninstall.exe` 移除程序。

便携版解压到可写目录后运行 `Start-CyberGame-Portable.cmd`。便携版的数据库、恢复备份和 WebView2 数据保存在解压目录下的 `data` 文件夹。高级用法可用 `cybergame.exe --data-dir "C:\path\to\data"` 显式指定数据目录。

直接启动时如果无法打开默认数据库，CyberGame 显示错误和两个目录的位置。选择使用程序旁的 `data` 后，该目录单独保存设置与历史。显式指定的目录发生错误时，应用会提示并退出。

同一数据目录一次只能由一个 CyberGame 实例使用。重复启动时会显示占用的目录。关闭原实例后即可使用原目录重新启动。

| 页面 | 操作 |
| --- | --- |
| 总览、硬件监控 | 查看 CPU、内存、逻辑卷容量与活动、网卡统计，按需读取物理磁盘健康和支持的 CPU、GPU 传感器 |
| 性能诊断、智能优化 | 查看连续资源证据和系统健康结果，预览、确认单项或多项操作并查看逐项结果 |
| 垃圾清理 | 扫描临时文件、已知缓存、旧会话日志和安装器临时文件。可隔离、删除和恢复符合规则的文件，或预览 Windows 回收站 |
| 恢复中心 | 还原隔离文件和已禁用的启动快捷方式，查看恢复结果，或放弃待确认的垃圾清理扫描 |
| 启动项管理 | 查看注册来源、计划任务状态、文件目标和发布者签名，打开已核验登录启动项的目标目录，禁用或还原当前用户的启动快捷方式及受支持的注册表登录启动项 |
| 进程管理 | 按资源或磁盘读写排序，按名称、PID 或路径搜索，按路径可读性筛选。展开进程可查看 Windows 账户、文件路径和本地签名发布者，或请求打开文件目录 |
| 软件管理 | 按安装范围和卸载登记类型筛选，查看详情，打开登记的本地安装目录。可在确认后启动受支持的 MSI 卸载，也可转到 Windows 应用设置 |
| 游戏优化 | 搜索并选择运行中的进程，记录进程 CPU、工作集和整机指标，按会话回看曲线 |
| 系统工具箱 | 检查本机 IPv4、IPv6 回环和默认 IPv4 网关，运行 Windows 维护工具，或打开 Windows 更新设置 |
| 优化历史、设置 | 浏览本地记录、导出近期数据，设置主题、刷新频率和保留期 |

## 权限与恢复

在总览的 CPU 使用率卡片或「硬件监控」点击「读取 CPU 温度」，查看本次查询的来源、读取时间和传感器名称。该功能依赖本机正在运行且提供 WMI 数据的 LibreHardwareMonitor 或 Open Hardware Monitor。CyberGame 不会安装或启动这些程序。只显示明确归属 CPU 且大于 0、最高 150 °C 的温度值。监控程序自身的数据更新时间可能早于查询时间。

总览的「读取 GPU 数据」会按物理适配器列出 Windows 显示驱动提供的 GPU 温度与显存时钟。NVIDIA 工具的图形时钟单独显示。未返回的传感器值标为不可用。总览只在点击时查询这些传感器。

比较两组显卡温度时，在「硬件监控」点击「同时读取 Windows 和 NVIDIA」。两个来源各自显示本次读取完成的时间。单独刷新其中一组时，另一组仍显示上次的时间和数值。短时间内温度可能变化，请先核对型号和时间。未安装 NVIDIA 驱动工具时仍可读取 Windows 支持的数据。

- 总览每次采样都会读取网卡累计流量。地址通常每 10 秒更新一次。首次启动、恢复采样、网卡变更或计数器重置后，速率要等到取得可比较的两个样本才会显示。
- 在「设置」关闭「界面动画」可停用页面、按钮、指标和图表动效。系统启用减少动态效果时，应用会同时关闭这些动效。
- 通常以当前用户权限运行。SFC、DISM、CHKDSK 和清除 DNS 缓存可为当前操作单独申请 Windows 管理员权限。清除缓存前会提示后续连接需要重新查询 DNS。工具箱会展示命令返回结果。
- 临时文件扫描限定在用户及 Windows 的 Temp 目录顶层，候选文件须为至少 48 小时未修改的普通 `.tmp` 文件。删除前需要确认，已删除的文件无法通过此应用恢复。
- 垃圾清理扫描显示已处理目录、检查项和候选文件的数量。取消扫描会丢弃本次预览，重新扫描后即可选择文件。
- 清理预览同时显示当前筛选的文件总大小和已选文件的预计可清理大小。目录超过 20,000 项时会提示该目录的预览不完整。
- 缓存扫描只检查标准目录中至少 48 小时未修改的已知独立缓存文件。Edge 和 Chrome 支持 `Default` 与 `Profile N`。桌面版 Firefox 支持本地标准配置目录的 `cache2/entries`。清理会跳过仍在运行的应用对应缓存。
- 已知日志和安装器残留规则涵盖 VS Code 标准会话目录中的固定日志名，以及用户 Temp 中已知 NSIS 插件临时目录内的两个插件名。最短保留时间为 7 天。
- 回收站预览使用 Windows Shell，最多展示 100 项。恢复和清空全部项目可在打开的 Windows 回收站中完成。
- 文件隔离使用同卷移动，文件保存在应用数据目录的 `quarantine` 子目录，恢复记录保存在 SQLite。隔离后仍占用磁盘空间。原路径已有文件时恢复会保留两份文件，永久清除需要另行确认。
- 持续资源诊断需要至少 30 秒的连续采样。运行系统工具箱的 SFC、DISM 或硬件页的磁盘健康检查后，再运行诊断可引用最近 24 小时的结果。读取本地更新状态只查询 Windows 本机缓存。
- 性能诊断会只读检查用户和 Windows 临时目录，记录符合清理规则的文件数、大小和扫描限制。可从诊断建议进入垃圾清理页复核文件并确认清理。
- 硬件页的磁盘健康检查可从支持的 NVMe 驱动读取 SMART 温度、寿命使用百分比、通电时间、介质错误数和警告位。Windows Storage 可靠性计数单独显示，读取失败时保留未知状态与错误原因。
- 物理磁盘表显示总线类型和可明确关联的盘符卷。各卷已用量由卷容量减可用空间得到，范围为表中列出的盘符卷。
- 磁盘持续活动诊断从最近连续达到 90% 的样本段计时。连续达到 30 秒时报告警告，活动降到阈值以下或采样中断时结束该证据段。
- CPU 诊断要求最近连续至少 30 秒达到 85%。整机评分使用整机占用率，进程提示按单个逻辑核心的时间衡量。占用回落或采样中断时重新计时。
- 启动项禁用会把快捷方式移至应用数据目录。恢复时发现同名文件，Windows 会拒绝覆盖。
- 当前用户的注册表登录启动项使用 Windows 注册表事务保存原始值并移除登记。恢复中心会拒绝覆盖相同名称的现有值，并保留备份等待处理。系统范围注册表项和计划任务仅供查看。
- 进程详情按需读取目标 Windows 令牌及磁盘上可执行文件的本地签名。Windows 拒绝访问或无法解析时，详情会标为未知。在「进程管理」页结束进程时，需确认并核验目标为当前用户目录内的同所有者非关键进程。总览使用下述独立候选规则。
- 软件详情中的「启动 MSI 卸载」适用于 Windows 明确标记、允许卸载且可唯一识别的 MSI 产品。确认后由 Windows Installer 处理权限和卸载，退出结果写入操作记录。需要重启时由用户手动执行。其他软件可从 Windows 已安装的应用管理。
- 部分当前用户 MSI 的卸载信息登记在系统注册表 HKLM。筛选时查看「安装范围」，展开详情可单独核对「卸载登记位置」。范围未核实的产品请通过 Windows 设置管理。
- 展开进程详情时，每 3 秒刷新该 PID 的 IPv4 和 IPv6 TCP 已建立连接、侦听及 UDP 端点数。网络数据以端点计数呈现。暂停监控会停止定时刷新。
- 登录启动项可按 Windows 记录的启用、禁用或未知状态筛选。已知状态只读取本机 Explorer 的 StartupApproved 记录。没有匹配记录或格式无法识别时显示未知。
- 「检查目标和发布者」读取快捷方式中保存的目标，检查本地文件内签名与 Windows 目录签名。状态以本机信任库为准。
- 「检查计划任务」显示当前账户可读取的开机及登录任务。分别呈现任务和触发器的启用状态。展开执行动作可查看目标、工作目录和签名证据。COM 动作显示类标识。
- 启动项页可直接请求打开 Windows 任务计划程序。此入口要求确认，随后由 Windows 处理控制台的管理员授权。
- 「设置 → 常规」可为当前程序登记登录启动，并选择窗口最小化或关闭时是否保留在 Windows 通知区域。托盘菜单可以打开窗口或退出应用。关闭「后台运行」后，窗口隐藏或最小化期间暂停采样。
- 当 Windows 通知区域不可用时，最小化保留在任务栏，关闭窗口退出应用。Windows 启动应用设置仍可控制登录时是否运行已登记的程序。
- 在「游戏优化」按游戏名、进程名或路径搜索。输入纯数字时按完整 PID 匹配。选中后核对 PID 和程序路径，再点「开始记录」。如果目标被筛掉，清空搜索后需重新选择。进程列表刷新中或读取失败时，不能开始新记录。
- 「设置 → 外观与监控 → 记录游戏会话」控制能否新建游戏记录。关闭会保存并结束当前会话。异常退出后，可以在游戏优化的会话历史看到标为「记录中断」的会话及最近已保存的样本。
- 如果写入失败，游戏页显示等待写入的样本数。程序按游戏采样间隔重试，缓存满 30 条后暂停新增，直到成功写入。曲线会断开以标记缺失时段。请检查磁盘剩余空间和目录写入权限，等提示消失后再退出。未写入的样本无法导出，退出时仍未写入的部分会丢失。
- 开始录制后，游戏页显示进程名、PID 和本次录制的开始时间。切换页面后仍可核对录制对象。进程 CPU 表示该进程占整机逻辑处理器总容量的比例，内存工作集按字节保存。两项读数只覆盖选中的进程，不合并子进程。
- 在「游戏优化 → 会话历史」选择记录，展开「进程内存工作集」查看内存曲线、当前采样页的峰值、首次达到峰值的时间和有效读数数量。每页最多 2,160 条，跨页时分别计算。缺失值和监控暂停处断开曲线，旧记录没有工作集时显示说明。折叠后释放该图表。
- 游戏会话图表区分进程 CPU 与整机 CPU，还显示整机内存、Windows 最繁忙 GPU 引擎占用率和可用的 CPU、GPU 温度。GPU 取 Windows 显示驱动与 NVIDIA 工具返回的最高有效整数温度，记录对应设备。暂停监控会中断曲线，恢复后重新查询传感器，从第二次有效取样开始计算进程 CPU。旧会话保留原有数据。
- 游戏录制时约每 10 秒查询一次 CPU 温度，取本次查询到的最高有效值，记录处理器标识、传感器、数据来源和查询时间。15 秒内的读数可用于多条样本。无法读取时显示原因，约 60 秒后重试。该项代表整机传感器读数，不能归因于某个游戏进程。暂不支持 FPS 采集。
- 打开游戏页或选择「刷新进程」时，应用会读取本机 Steam、旧版 Epic 和 Epic Games Launcher Preview 的安装记录。Steam 候选按安装目录匹配，Unity 崩溃报告进程保留在手动分组。Epic 候选按清单登记的启动文件路径匹配。选择进程后由用户开始记录。
- 录制时识别到游戏后，会话历史显示当时的游戏名、平台和进程名。将鼠标停在平台名称上可查看应用编号。导出 JSON 也包含这些信息，分享前请核对内容。旧会话及未匹配的进程沿用原有文件名。
- 游戏页检测到 Windows 低完整性令牌时，会提示自动匹配和手动列表只包含当前可读取的进程。
- 在游戏页选中可读取可执行路径的进程后，可保存该程序的专属配置。下一次会话使用该配置的 CPU 和内存记录频率。资源通知、其他高占用进程和活动电源计划在游戏页显示。
- 「设置 → 通知」可独立控制低磁盘空间、高 CPU 或内存占用，以及 NVIDIA GPU 高温提醒。提醒在应用右上角查看。低磁盘提醒默认开启，高占用与高温提醒由用户开启。
- 「设置 → 外观与监控」中的性能历史默认保留 30 天。缩短前可以先到「优化历史」导出备份。确认后立即永久清除早于新期限的 CPU 和内存样本，删除数量可在操作记录中查看。延长期限无法找回已经清除的样本。游戏会话、诊断和操作日志分别保存。
- 「设置 → 外观与监控 → 游戏记录保留期」默认永久保留，升级时保持这一默认值。也可以选择 30、90 或 365 天。缩短前会预览本次清除的会话和采样数量。确认后，应用按录制结束时间清理过期记录，之后每次启动和运行期间每小时检查一次。暂停实时监控不会停止清理，改回「永久」即可停用。正在录制和中断的会话始终保留。
- 游戏记录清除后无法在应用内恢复。如需留档，请先在「优化历史」中选择「导出全部历史 JSON」。清理后的数据库空间可供后续写入复用，文件大小可能不会立刻缩小。
- 「设置 → 安全」可调整操作日志保留期，默认永久保留。缩短时需要确认并记录清理结果。待核对日志、文件隔离和恢复数据独立保留。
- 「设置 → 关于 CyberGame」可在线查询最新正式版本、打开 GitHub 下载页，或通过 `CyberGame-版本-release.json` 离线比较版本和校验发布包。同页可查看直接依赖的许可证文本，在 GitHub 提交反馈，或将草稿保存到当前应用数据目录。
- 如果程序意外关闭，重新打开后可在「设置 → 关于 CyberGame → 查看运行记录」查看同一数据目录此前 5 次启动的状态。从 0.1.97 开始记录。强制结束、断电或写入失败都可能导致退出记录不完整，最后记录时间不一定是退出时间。点击「添加到反馈」可将单条记录追加到草稿，核对后再自行保存或提交。
- 工具箱可以为一次只读 SFC、DISM 或 CHKDSK 检查申请管理员权限。确认后由 Windows 处理授权。独立控制台显示命令输出，应用记录退出状态。CHKDSK 检查 Windows 所在卷。
- 在系统工具箱中可直接查看系统信息和 Windows 本机更新状态。应用内执行的命令会显示实时输出和退出结果。
- 「系统工具箱 → Windows 服务诊断」可只读查询事件日志、任务计划程序、Windows 更新、DNS 客户端、Windows Installer 和 Windows 搜索的当前状态与基本启动类型。无法读取时显示 Windows 返回的原因。
- 「垃圾清理 → Windows 回收站」可预览并选择有完整文件信息的项目。确认后由 Windows Shell 永久删除所选文件，界面逐项显示结果。恢复可通过「打开 Windows 回收站」操作。
- 性能历史、设置、诊断、审计和快捷方式备份位于 `%LOCALAPPDATA%\com.nexus.optimize`。历史导出可能包含本机文件路径、进程名和系统操作内容。
- 智能优化的「选择全部安全检查」勾选三项只读检查。禁用启动快捷方式和清理文件需要手动选择。智能优化默认隔离文件，可在恢复中心还原。
- 智能优化、总览一键优化和 Boost 模式都可展开「查看操作规则与恢复方法」。永久删除文件或结束进程前，需单独勾选确认。更换目标或切换模式后请重新核对。永久删除无法还原，结束进程可能丢失未保存的内容。
- 智能优化和一键优化会列出「已保护」项目。应用仍在运行或无法核实退出状态时，关联缓存和日志不计入可清理数量和大小。完全退出对应应用后可重新检查。智能优化还会标明同名备份冲突，遇到此提示请在恢复中心核对备份和当前快捷方式。禁止执行的项目无法通过额外确认加入批次。
- 总览的「一键优化」可清理勾选的临时文件、缓存和应用日志，并列出 Program Files 中无窗口且空闲的后台程序。压制模式默认勾选名称匹配的更新器与助手类进程，切换到结束模式会清空选择。执行前请核对路径和 PID。
- 「压制」会将优先级降至空闲，并尝试启用效率模式。可从总览或恢复中心还原。正常退出时会尝试自动还原，意外退出后会在下次启动时重试。选择「结束」的程序需要手动重新打开。
- 「Boost 模式」只结束手动勾选的空闲后台程序。可选的临时高性能计划会将接电时的处理器最低状态设为 100%，可能增加功耗和发热。请在总览或「恢复中心 → 临时电源与进程设置」手动恢复，再卸载或移除便携版。意外退出后，请用原数据目录重新启动并恢复。在 Windows 中另选的电源计划会保留。
- 在恢复中心可核对原电源计划编号、待恢复的进程名和 PID，以及最近 50 条相关操作。若恢复失败，请查看对应记录的原因。遇到恢复文件损坏提示时请保留原文件，避免丢失原设置。
- 批量优化执行期间可选择「取消剩余优化」。当前项目完成后停止，其余项目计入取消数量。已执行项目的结果和审计记录可继续查看。
- 在 Windows 的“已安装的应用”中选择 **CyberGame → 卸载**。卸载前可还原需要保留的启动项和隔离文件。确认备份无用后，可手动清除上述应用数据目录。

## 开发与复验

在 Windows 11 上用 PowerShell 7 运行下列命令，逐项比较三个主题的控件位置，检查升级、回退和重启后的设置，再打开硬件实验台的五个标签。将路径换成从同一功能基线构建的新旧程序，旧程序应为引入主题选择器前的版本。省略 `-PreviousExecutable` 时，脚本在当前程序内对比三套主题。

```powershell
pwsh -NoProfile -File scripts/verify-lab-themes.ps1 -Executable .\current\cybergame.exe -PreviousExecutable .\before\cybergame.exe
```

脚本使用独立数据目录，默认只检查压测确认框并取消。加 `-QuickChecks` 可实跑 CPU 微基准和 64 MiB 内存校验。加 `-VerifyCpuStop` 会短暂启动单线程压测三次，分别验证按钮、切换标签和最小化能否结束原生工作线程。请在散热和供电正常时启用这两项。

加 `-ForegroundSeconds 3600` 可在午夜航线深色下检查一小时前台运行，支持 60 至 3600 秒，需要 Node.js 24。请保持测试窗口可见。脚本每 30 秒核对窗口状态和 SQLite 采样，每分钟从总览切到硬件监控并返回。测试目录里的 `foreground.csv` 只统计应用主进程的资源占用，切页耗时包含自动化等待。此项不会启动压测。

手动运行 GitHub 的 Windows 安装验证时，可留空 `release_tag`，勾选 `native_window_smoke` 并填写 `foreground_soak_seconds`，用当次安装的程序做同样的测试。指定公开标签时，测量对象仍是对应发行版的便携包。

标准构建需要 Node.js、Rust 稳定版、Windows C++ 工具链和 WebView2。Windows x64 GNU 工具链也可使用，需将对应的 GCC 与 binutils 加入 PATH。

提交 PR 或推送至主线时，GitHub Actions 在 Windows Server 2022 上执行前端构建、桌面验证脚本语法检查、Rust 格式检查、Clippy 检查和单元测试。可用 `npm run typecheck` 单独检查 TypeScript。以下命令中，Rust 检查和测试需要先生成前端资源。

```powershell
npm ci
npm run build
cargo fmt --check --manifest-path src-tauri/Cargo.toml
npm run lint
npm test
npm run tauri -- build --bundles nsis
```

使用 GNU 工具链时，可通过 `npm run tauri -- build --bundles nsis --target x86_64-pc-windows-gnu` 显式指定目标。若直接使用 Rust GNU 工具链的 `bin` 目录，将 MinGW 的 `bin` 放在它前面，避免资源编译器加载 Rust 随附的同名运行库。本机 MinGW GCC 使用 `CFLAGS=-pipe` 处理编译器的临时文件问题。

GNU 发布构建完成后，运行 `pwsh -File scripts/package-release.ps1` 更新 `release` 目录中的安装包、便携 ZIP、发行清单与 SHA-256 清单。更新 npm 或 Cargo 依赖后，可运行 `node scripts/collect-license-notices.mjs` 刷新随应用交付的许可证文本。

```powershell
pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe
```

复验脚本启动带本机调试端口的测试实例，使用临时文件、快捷方式和测试进程验证操作。关闭已有 CyberGame 实例后运行。若执行环境限制标准用户数据目录，可加 `-Isolated`。日常启动没有调试参数。

加 `-WindowLayouts` 可用独立配置复验 13 个页面、四种 WebView2 视口和两种明暗模式。支持主题选择器的版本会逐套检查三种主题，还会核对复古横幅、字标、系统明暗切换时的图表颜色和小窗口中的实验台标签。请在含 `fig` 与 `src/themes` 原始资源的项目目录运行。

加 `-WindowControls` 会在启动和最大化还原后读取 Windows 客户区坐标，并与所在显示器扣除任务栏后的工作区比较。测试时请让窗口保留在初始位置。

在安装了 Microsoft Edge 的 Windows 11 普通测试账户下，可单独加 `-EdgeCache`。请使用没有运行中 Edge 进程的独立测试桌面，安装 Node.js 24 和 PowerShell 7。脚本在测试输出目录创建两个全新配置，通过本机回环地址加载测试脚本。它只调整含随机标记的缓存条目的时间，验证新文件排除、运行中跳过、退出后隔离与还原，并比对文件摘要。配置保留在本次测试目录内。

游戏识别测试每次选一种模式，使用独立的 CyberGame 数据目录。运行中的游戏由测试人员从启动器正常打开。

- `-SteamCatalog` 读取本机 Steam 库并测试手动记录。要验证指定游戏，改用 `-ExpectedSteamPid <进程号> -ExpectedSteamAppId <应用编号>`。
- `-ExpectedEpicPreviewCount <安装数量>` 核对当前用户 Epic 预览版清单和界面。数量按已完成的 Windows 安装去除重复启动路径后计算，至少为 1。测试进程使用独立的 ProgramData 目录排除旧版清单。可另加 `-ExpectedEpicPid <进程号>` 核对正在运行的游戏。不传进程号时，脚本只报告清单与当前可见匹配结果。
- `-EpicDetection` 和 `-EpicPreviewDetection` 用独立的测试进程验证旧版和预览版匹配。已登记预览版安装日志的账户应使用真实清单检查，模拟预览版检查请用未登记日志的测试账户。无需更改启动器设置。

加 `-Notifications` 可用独立配置核对 Windows 本地固定盘、已就绪的可移动盘和硬件页的卷清单，检查低空间提醒是否只列出可用空间低于 10% 的卷，并复验通知开关在重启后的状态。此命令只读取现有磁盘用量，不会向卷中填充测试数据。

加 `-Walkthrough` 可在 Windows 上生成一份离线实机演示。用 Node.js 24 和 PowerShell 7 在项目根目录运行，将程序路径换成解压后的便携版或安装版主程序。

```powershell
pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -Walkthrough -Artifacts .\verification-local\walkthrough
```

脚本使用独立数据目录，预览并取消一键优化和 Boost，运行只读诊断，创建、隔离并恢复一个 512 字节的测试文件。核对文件内容和审计状态后，脚本输出一个包含七张实机截图的 HTML 文件。可用方向键回看，点击截图放大。演示文件可能包含计算机名、进程名和本地路径，分享前请先检查。默认的 `verification-local` 目录不提交到 Git。

运行以下命令可复验发行 ZIP 的便携启动脚本、程序旁的数据目录和重启后的设置、诊断及审计记录。

```powershell
pwsh -File scripts/verify-portable-launcher.ps1 -Package .\release\CyberGame-0.1.107-portable-x64.zip
```

`scripts/verify-installer.ps1 -Installer <安装包路径>` 在无既有安装的用户下验证安装、运行与卸载。加 `-UseDefaultInstallPath` 让安装器自行选择默认目录，再核对该目录和 Windows 卸载登记。使用 `-Isolated` 时，验证目录位于工作区，且单独报告 Windows 卸载注册结果。

加 `-InstallerOnly` 可只运行安装器、卸载器和登记检查。在新建的 Windows 用户环境中，加 `-UseDefaultInstallPath -DefaultProfileSmoke` 可进一步验证应用的默认数据目录、重启后读回记录及卸载保留数据库。再加 `-OnlineReleaseSmoke` 可验证安装版在 WebView2 中查询 GitHub、显示版本与校验值，以及连接错误后的重试。仓库的 `Windows default installer verification` 工作流可手动选择构建 NSIS 安装包或验证已公开的发行版本，并可选择 Windows Server 2022 x64 或 Windows 11 ARM64 复测。

在有管理员令牌的临时 Windows 主机上，可在默认数据目录测试中再加 `-AdminMaintenanceSmoke`。它通过工具箱确认执行 SFC、DISM、只读 CHKDSK 和 DNS 缓存清理，并检查诊断结果和审计记录。GitHub Actions 中对应 `admin_maintenance_smoke` 输入。

在有 Explorer 的临时桌面上，可加 `-DesktopLifecycleSmoke`，验证当前用户登录启动登记、托盘恢复、隐藏后的采样，以及资源管理器是否打开软件、启动项和进程的正确目录。GitHub Actions 中对应 `desktop_lifecycle_smoke` 输入。要复测一次既有工作流保留的安装器，可指定 `installer_run_id`。

同一临时环境也可加 `-ScheduledStartupSmoke`，注册三个临时任务，验证启动项页面的开机与登录任务、签名、启用状态和只读行为。测试退出时清除临时任务。GitHub Actions 中对应 `scheduled_startup_smoke` 输入。

临时测试账户可加 `-StartupRegistrySmoke`，验证当前用户注册表启动项的确认、过期数据拒绝、备份、同名冲突与恢复，并核对原始类型和审计。GitHub Actions 中对应 `startup_registry_smoke` 输入。

Windows Server x64 验证环境装有 WiX 3.14 时，可再加 `-MsiUninstallSmoke`。它构建并安装一个临时系统级 MSI，经应用和 Windows Installer 两次确认后核对文件、卸载登记和审计。GitHub Actions 中对应 `msi_uninstall_smoke` 输入。

当前用户 MSI 的回归测试在一次性英文 Windows 虚拟机中运行。用 Windows CPython 3.10–3.12 执行 `python scripts/create-user-msi-fixture.py fixture`，将新生成的 fixture 目录、scripts 和解压后的便携版复制到测试机。用标准用户运行 `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File scripts/verify-user-msi.ps1 -Executable portable/cybergame.exe -FixtureDirectory fixture`。测试需要 Node.js 24 和 WebView2，会安装一个仅含文本文件的测试 MSI，并确认卸载该产品。测试结束后丢弃虚拟机快照。

加上 `-PreviousInstaller <旧版安装包路径>` 可复验覆盖安装。脚本用旧版保存完整诊断报告和非默认设置，覆盖安装后用新版重新读取，再核对卸载前后的测试数据库。

验证默认数据目录的升级时，在一次性 Windows 11 普通账户中运行以下命令。测试前必须没有 CyberGame 安装、安装路径登记或默认数据。脚本会安装旧版、记录当前测试进程、保存设置和诊断，随后升级、核对历史并卸载。测试数据保留在该账户中。

```powershell
pwsh -File scripts/verify-installer.ps1 -Installer release/CyberGame-0.1.98-x64-setup.exe -PreviousInstaller release/CyberGame-0.1.97-x64-setup.exe -InstallerOnly -UpgradeDefaultProfileSmoke -UseDefaultInstallPath -VerifyBrandIcons
```

验证旧目录丢失后的静默恢复时，把 `-UseDefaultInstallPath` 换成 `-MissingInstallDirectorySmoke`。在具有交互桌面的测试账户中追加 `-WizardRepairSmoke`，还可检查向导的默认选项并完成重装。这些测试均使用默认数据目录。数据检查阶段等待程序正常退出的默认时限是 8 秒，慢速虚拟机可用 `-DataPhaseExitTimeoutSeconds 60` 延长。超时和非零退出码都会使检查失败。

在有资源管理器桌面的全新 Windows 11 测试账户中，运行 `pwsh -File scripts/verify-installer.ps1 -Installer <安装包路径> -ShellIntegrationSmoke -VerifyBrandIcons`。脚本安装到带空格的临时路径，使用独立配置核对开机和登录任务，并在请求提权前取消。测试期间会临时创建一个登录快捷方式和一个本机回环测试进程，分别检查资源管理器打开的进程目录、启动项目标目录和本次安装目录。结束时移除测试快捷方式、停止测试进程并卸载应用。任务目录读取不完整时，这项检查会失败。

在一次性 Windows 11 测试账户下，同时传入 `-PreviousInstaller <旧版安装包路径>` 和 `-MissingInstallDirectorySmoke -InstallerOnly -VerifyBrandIcons` 可测试原安装目录丢失后的重装。账户中不能有 CyberGame 安装登记、已保存的安装路径或默认安装目录。脚本将本轮新装的旧版目录改名留存，保留登记，随后不给新版指定安装路径。它会核对重建的路径、版本和数据，卸载新版，并保留旧版目录和测试数据供检查。

使用 `-VerifyBrandIcons` 可核对安装器、主程序和卸载器由 Windows 提取的图标。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -DashboardNetwork` 可用独立配置验证总览网络卡片。脚本读取 Windows 接口清单，在暂停采样后对照网卡明细、速率和累计流量。若 Windows 仅报告回环接口，则要求上下行显示 `N/A`、网卡数为零且列表显示「暂无网卡数据」。断开互联网仍可能保留网卡，不能用来模拟无网卡环境。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -SamplingMotion` 可用独立配置复核 Windows 网卡计数与速率、图表实际绘制帧、窗口缩放，以及系统和应用的动画偏好。测试期间请保持网络接口和窗口状态稳定。

在 `verify-windows.ps1` 中指定 `-StartupSampling` 可检查 5 秒刷新周期下的首个 CPU 读数、最小化暂停、还原后的曲线中断、快速手动恢复和后台采样间隔。

在 `verify-windows.ps1` 中指定 `-Isolated -MeasureSeconds 600` 可运行十分钟前台测量。脚本定期记录主进程和 WebView2 子进程的私有内存与累计 CPU 时间，每分钟复验原生采样和页面切换。测量期间需保持测试窗口展开。如果原生窗口取样发现已最小化或隐藏，脚本记录中断并停止前台测试。使用 `-BackgroundSoak -MeasureSeconds 90` 可分别测量最小化窗口在开启和关闭后台监控时的资源占用，并验证恢复窗口后继续采样。

前台测试期间请保持窗口展开。后台测试由脚本最小化和还原当前测试实例，测量期间约每 200 毫秒核对一次原生窗口。若观察到窗口离开最小化状态，脚本会在 `background-measurement.csv` 中记录首次变化的时间和状态，并判定该轮测量中断。

公开便携包也可在独立运行器复验。在 Windows 安装验证工作流中指定 `release_tag` 和 `foreground_soak_seconds`，可测量 60 到 3600 秒前台运行，再分别测量两种最小化采样模式。前台记录包含每次采样时的 Windows 原生窗口状态。

指定 `-DiskSpd <diskspd.exe 路径>` 可复验持续磁盘诊断。脚本在测量目录创建一个 64 MiB 临时文件，用 Microsoft DiskSpd 在目标卷产生 50 秒只读负载，随后移除临时文件。[Microsoft DiskSpd 发布页](https://github.com/microsoft/diskspd/releases)

运行 `pwsh -File scripts/verify-quarantine-restart.ps1 -Executable .\path\to\cybergame.exe` 可用隔离测试文件复验退出和重新启动后的数据恢复。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -DesktopLifecycle` 可复验常规设置和 Windows 窗口行为。脚本使用独立的数据目录，并在现有开机启动登记为空时测试登记和清理。

如要检查 0.1.99 起的自绘顶栏，运行以下命令。脚本用独立配置点击窗口按钮，向 Windows 核对最大化、还原、最小化、隐藏和退出状态，并复查后台采样策略。这个模式不会更改登录启动登记。

```powershell
pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -WindowControls
```

通知区域不可用时，测试要求窗口能从任务栏恢复，点击关闭后进程正常退出。在有 Explorer 的独立桌面追加 `-RequireDesktopShell`，可要求验证托盘登记、隐藏和恢复。托盘不可用时这项严格检查会失败。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -GameRestart` 可在独立的数据目录复验游戏会话设置、切页后录制对象、工作集、写入故障恢复、暂停和重启持久化。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -DiagnosticProgress` 可在独立目录验证诊断进度、切页、取消、并发请求、清理预览保留、报告写入失败和重试。脚本在专用的临时目录创建并移除测试文件。

将上面的开关换为 `-OptimizationProtection` 可在临时目录验证缓存保护、快捷方式同名备份、拒绝混合提交和重新预览。测试以同名回环进程模拟应用运行状态，使用专门创建的文件。换成 `-GpuSensors` 可验证传感器面板、两组读数时间及设备不支持时的提示。在有 NVIDIA 温度读数的设备上，可设置环境变量 `CYBERGAME_TEST_REQUIRE_GPU=1` 强制要求两种来源配对成功。

运行 `pwsh -File scripts/verify-windows.ps1 -Executable .\path\to\cybergame.exe -AuditRetention` 可复验操作日志保留期确认、清理边界与重启后的自动清理。把开关替换为 `-GameRetention` 可在独立测试数据库复验游戏记录预览、取消、清理、导出与暂停监控时重启。

`-AuditRetention` 和 `-GameRestart` 都可附加 `-MinimizeBeforeClose`。界面检查期间请保持测试窗口展开。每次正常关闭前，脚本会最小化当前测试实例并核对窗口状态，再向该进程的 CyberGame 主窗口发送关闭请求，检查 8 秒内正常退出。模拟游戏录制中断的阶段仍会强制结束测试进程。

给 `verify-windows.ps1` 加 `-RecycleReadOnly` 可仅用当前 Windows 用户上下文验证回收站读数和界面。

在一次性 Windows 环境中，可用 `verify-installer.ps1` 的 `-UseDefaultInstallPath -DefaultProfileSmoke -RecycleSmoke` 验证非空回收站和审计。测试将自行生成的文件移入回收站，然后通过界面取消一次并确认删除。GitHub Actions 中对应 `recycle_smoke` 输入。

给 `verify-windows.ps1` 加 `-ProcessEvidence` 可用逐步增长的独立测试进程验证真实工作集告警。

按计划书核对[功能完成清单](PROJECT_STATUS.md#windows-11-功能完成清单)、[已知限制](PROJECT_STATUS.md#未完成与已知限制)和[Windows 实测结果](TEST_REPORT.md)。数据来源与模块边界见[架构说明](ARCHITECTURE.md)。
