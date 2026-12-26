# 开发状态

## 当前版本

**[CyberGame 0.1.107](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.107)** 提供 Windows 11 x64 安装包、便携 ZIP 和 SHA-256 清单。主线分别接入 [PR #12](https://github.com/Yangzhou-Y/CyberGame/pull/12) 的硬件实验台和主题管理。在设置中可以切换液态玻璃、云端世博和午夜航线。在「硬件监控 → 处理器与内存」可以打开实验台。[发布复验](TEST_REPORT.md#01107-发布复验)

本版同时包含诊断进度与取消、游戏来源与记录保留期、临时设置恢复、优化保护项预览、启动快捷方式备份冲突检查和 Windows、NVIDIA 传感器分源刷新。0.1.100 至 0.1.106 的开发记录保留在[变更记录](CHANGELOG.md#01107)中。

0.1.106 性能诊断能在切换页面后继续显示实际进度，支持取消并阻止并发重复检测。[诊断进度验证](TEST_REPORT.md#01106-诊断进度与取消)

0.1.105 的游戏录制可以单独设置保留期，默认永久保留。旧库升级和重启后，5,000 次测试会话、12,500 条采样的内容摘要均未改变。[游戏记录验证](TEST_REPORT.md#01105-游戏记录保留期)

0.1.104 在小屏幕上按工作区调整初始窗口大小，避免底部内容被任务栏遮挡。[窗口验证](TEST_REPORT.md#01104-窗口与工作区)

0.1.103 的恢复中心可分别还原临时电源和后台进程设置，显示失败原因和可重试目标。[恢复与录制验证](TEST_REPORT.md#01103-恢复中心与后台录制)

0.1.102 在录制时保存匹配到的 Steam 或 Epic 游戏名、平台与应用编号。已用两个同名测试进程在 0.1.101 上复现历史记录难以区分的问题，并验证升级、录制、导出与重启。[同名进程验证](TEST_REPORT.md#01102-同名游戏进程)

0.1.100 提供诊断快照、容量对比和字标调整。0.1.101 提供 13 项优化规则、智能优化默认隔离、永久删除与结束进程的逐项核对。已在断网的 Windows 11 普通账户上复验 Boost 电源计划切换、保留用户另选的计划和异常退出后的手动恢复。[验证记录](TEST_REPORT.md#01101-本地候选版)

[0.1.99 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.99)。采用无色磨砂字标和三人横幅，窗口操作整合到顶栏。原横幅保存在 [fig/original](fig/original)。详见[窗口与字标验证](TEST_REPORT.md#0199-磨砂字标与窗口控件)。

[0.1.98 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.98)。修复旧版安装目录丢失后的交互升级，在复制前检查当前用户的安装登记权限。详见[安装验证](TEST_REPORT.md#0198-安装登记和升级向导)。

[0.1.97 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.97)。重新启动后可在「关于 CyberGame」核对此前 5 次运行的最后状态，并按需添加到反馈。记录不完整的原因仍需结合实际情况排查。详见[退出与升级验证](TEST_REPORT.md#0197-运行记录与退出验证)。

## 近期交付

[0.1.96 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.96)。修复长刷新周期下错过最小化暂停、恢复监控后等待过久的问题。Windows 11 26H2 上 20 次快速手动恢复后，新的 CPU 读数在 213–230 毫秒内可用。详见[测试与限制](TEST_REPORT.md#0196-最小化与恢复监控)。

[0.1.95 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.95)。游戏优化支持搜索和核对进程，首次使用默认深色。Windows 11 已检查新用户首屏、旧用户浅色偏好、记录中断恢复和便携版重启。详见[实测范围](TEST_REPORT.md#0195-游戏进程选择与主题保留)。

[0.1.94 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.94)。修复深色启动时先出现浅色总览的问题。Windows 11 普通账户已验证默认数据目录的覆盖升级，以及旧安装路径丢失后的重装和卸载保留。[测试报告](TEST_REPORT.md#0194-启动主题与升级保留)列出首屏检查、后台测量和仍待核实的退出问题。

[0.1.93 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.93)。简化切页动效，保留总览横幅、指标和图表动画。Windows 11 x64 同机快速切页三轮，主程序与 WebView2 的私有内存合计中位数较 0.1.92 下降约 21.6%。[测试条件与限制](TEST_REPORT.md#0193-快速切页内存对照)包括一次后台暂停期间额外写入采样的记录，后续需结合原生窗口状态继续排查。

[0.1.92 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.92)。游戏会话可按页回看所选进程的内存工作集曲线和峰值。Windows 11 x64 已验证真实进程采样、写入中断、暂停和长会话分页。ARM64 通过兼容层运行 x64 安装版。详见[验证报告](TEST_REPORT.md#0192-游戏会话内存工作集)。

## Windows 11 日常使用验收

按 Windows 11 日常使用要求，下一阶段预计还有两轮针对性验证。Windows 10 开发和测试继续暂停，以下涉及 Windows 10 的内容均为历史记录。

[0.1.107 发布复验](TEST_REPORT.md#01107-发布复验)覆盖 Windows 11 LTSC 2024 普通账户默认安装、从 0.1.99 升级、卸载保留数据、登录启动登记和托盘恢复。26H2 实机与 LTSC 虚拟机各通过 312 组布局检查。「午夜航线」深色已分别完成[一小时前台运行](TEST_REPORT.md#前台连续运行)和[一小时后台采样](TEST_REPORT.md#前台和后台运行)。

1. **安装与稳定性**　补测 Windows 11 26H2 普通账户的默认路径安装、升级、重启和卸载。核对设置、历史与恢复记录。当前 26H2 的桌面权限受限，默认路径安装结果来自 LTSC 普通账户。
2. **真实游戏流程**　在 Steam、Epic 各运行至少一款游戏，核对进程识别、录制、退出、历史回看和 Boost 恢复。检查异常中断后是否恢复原优先级，并保留用户另选的电源计划。现有测试使用独立测试进程。

如果这两轮暴露跨设备或权限差异，追加一轮兼容性回归，覆盖受影响的设备和账户。传感器缺失时应显示不可用和原因。以上估算针对日常使用，完整计划书的验收进度见下方分项记录。

## 实施顺序

Windows 11 普通账户已通过 [0.1.91 计划任务与资源管理器验证](TEST_REPORT.md#windows-11-计划任务与资源管理器)。在独立桌面核对了 37 项开机或登录任务，以及进程、启动项和软件安装位置对应的三个窗口路径。

Windows 11 Enterprise LTSC 2024 x64 普通用户已验证 0.1.91 默认安装、从 0.1.81 升级、原安装目录缺失时重装，以及三种情况下的卸载数据保留。重装前提和断网测试限制见[安装验证记录](TEST_REPORT.md#0191-在-windows-11-上安装升级与重装)。

[0.1.91 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.91)。减少工作区卡片的背景模糊，窗口销毁时停止监控循环。两版各启动 8 次，三轮快速切页后私有内存中位数下降约 104 MiB。Windows 10 升级保留、Windows 11 便携启动和窗口生命周期检查见[实测报告](TEST_REPORT.md)。

[0.1.90 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.90)。整合 [PR #9](https://github.com/Yangzhou-Y/CyberGame/pull/9) 的玻璃界面，增强浮层可读性，修复短暂停后总览曲线跨过中断连接的问题。Windows 10、11 各通过 104 种布局检查，公开包通过一键优化、Boost 恢复与 Windows 11 ARM 兼容运行验证。前台短测的结束私有内存较前版高约 77 MiB，详见[实测数据](TEST_REPORT.md)。

[0.1.89 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.89)。游戏会话加入 CPU 温度曲线、传感器来源和查询时间。修复恢复监控后复用暂停前 GPU 读数的问题。Windows 11 宿主和 Windows 10 标准账户虚拟机已验证暂停、恢复、历史导出和缺少 CPU 传感器时的处理。详见[测试报告](TEST_REPORT.md)。

[0.1.88 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.88)。软件管理分别显示 MSI 的安装范围和卸载登记位置。Windows 10 标准账户虚拟机复现并修复了用户安装被误标为系统安装的问题。Windows Server 2022 已复验系统级 MSI、一键优化和 Boost 中断恢复。详见[测试报告](TEST_REPORT.md)。

[0.1.87 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.87)。暂停监控时，手动诊断按需读取内存、提交量和系统盘容量。重启程序后仍能单独检测。新报告保存读取时间和原始容量，旧报告沿用历史数据。Windows 11 宿主已用独立负载复现旧版问题并验证修复，Windows 10 标准账户虚拟机已通过升级与卸载验证。详见[测试报告](TEST_REPORT.md)。

[0.1.86 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.86)。游戏优化页在切换页面后仍显示录制进程、PID 和开始时间。新会话分别保存进程 CPU、工作集和整机指标，暂停后重新建立 CPU 采样基准。Windows 11 已用独立负载进程交叉核对，Windows 10 LTSC 虚拟机已通过 0.1.85 到 0.1.86 升级及卸载保留检查。详见[测试报告](TEST_REPORT.md)。

[0.1.85 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.85)。游戏写入失败时缓存最多 30 条样本，写入恢复后按顺序补写。普通性能历史独立保存。Windows 11 宿主和 [Windows Server 2022 公开版](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48933063607)已实测缓存满、重试及重启后的完整导出。详见[测试报告](TEST_REPORT.md)。

Windows 10 LTSC x64 访客的非管理员账户已通过 0.1.84 到 0.1.85 默认安装路径升级、设置和诊断保留、卸载后数据库校验，并在 0.1.85 便携包内的程序中复验游戏写入中断恢复及深浅主题 104 种布局。

[0.1.84 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.84)。缩短性能历史保留期需要单独确认，游戏记录独立保存。Windows 11 上已复验取消、确认、重启和双主题布局。[公开版实测](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48921743454)覆盖安装卸载、总览一键优化、Boost 中断恢复及外部电源方案保留。

[0.1.83 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.83)。总览可按需查询 CPU 温度及 Windows 显示驱动传感器。Windows 11 宿主已在总览实测 RTX 5070 的 GPU 温度与显存时钟，CPU 温度接口缺失时显示提示。

[0.1.82 已发布](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.82)。硬件页加入按需 CPU 温度查询，已验证缺少接口时的提示。安装、便携启动、Boost 恢复和双主题布局见[测试报告](TEST_REPORT.md)。

1. 初始化 Tauri 2、验证 Windows 工具链和界面构建。
2. 接入实时采集、SQLite、主题和刷新设置。
3. 基于连续样本实现本地诊断、评分和建议。
4. 接入受控清理、启动项、进程、软件与系统工具。
5. 自动化验证、Windows 实机运行、安装和卸载验收。

当前设备为 Windows 11 26H2（26300），当前进程使用标准令牌。跨系统版本和硬件矩阵需要相应额外设备。

公开 0.1.81 已通过 [60 分钟前台和两段最小化长测](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48808597659)、[Boost 外部电源切换与重启恢复](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48800251156) 和 [Windows 11 ARM 上运行 x64 安装包的 13 页导航](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48799740594)。资源占用与测试限制见[实机验证报告](TEST_REPORT.md)。

0.1.81 整合 [PR #5](https://github.com/Yangzhou-Y/CyberGame/pull/5) 的网卡与内存采样改进及 [PR #6](https://github.com/Yangzhou-Y/CyberGame/pull/6) 的界面动效。Windows 11 x64 已核对网卡流量、图表绘制帧、减少动态效果偏好以及窗口缩放。实时指标仅首次显示时播放动画。[Windows 验收](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48796641402)

0.1.80 整合 [PR #7](https://github.com/Yangzhou-Y/CyberGame/pull/7) 的总览一键优化和 Boost 模式。永久删除、结束进程和切换电源均需主动勾选。临时 Boost 计划独立于系统原有计划，恢复时保留用户在外部切换的方案。

0.1.79 增加 Brave、Vivaldi 缓存，进程可见性受限时跳过依赖应用退出的清理和隔离。[公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.79)

0.1.78 接入 Windows WDDM GPU 温度与显存时钟。Windows 11 x64 硬件页识别一块实际 RTX 5070，温度与 NVIDIA 工具同期相差 0.2 °C。Windows Server 2022 x64 通过无传感器时的降级检查。支持 WDDM 读数的 AMD、Intel GPU 仍待实体设备验证。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.78)

0.1.77 缩短了设备总览首次显示 CPU 数值的时间。在 5 秒刷新设置下，Windows 11 x64 从 5.94 秒缩短到 1.25 秒，Windows Server 2022 x64 从 6.04 秒缩短到 1.19 秒。启动和恢复后的首条采样保持 CPU 和网卡速率未知，后续采样遵循设定间隔。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.77)

0.1.76 修复了 Windows PowerShell 5.1 读取非空回收站时的类型错误。Windows Server 2022 x64 核对了文件大小、原生删除、审计和卸载后的数据保留。Windows 11 x64 通过 13 页核心回归和带空格的 Unicode 路径便携版重启。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.76)

0.1.75 在游戏页提示 Windows 低完整性环境中的进程可见范围。Windows 11 x64 宿主通过独立令牌核对、13 页核心回归和便携版重启。公开安装包通过 Windows Server 2022 x64 的应用内更新查询，以及 Windows 11 ARM64 仿真下的 13 页导航、诊断和数据保留。三个公开文件通过匿名下载校验。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.75)

0.1.74 支持 Epic Games Launcher Preview 的安装记录，已在 Windows 11 x64 宿主识别《Death Stranding》的实际安装。Windows Server 2022 x64 通过两种 Epic 清单的精确匹配及会话记录验收，并用两个真实运行的测试进程验证 Steam 崩溃报告进程筛选。便携版通过 Windows 11 x64 的 13 页核心回归和 Unicode 路径重启。[Windows 实测日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47865221381) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.74)

0.1.73 的完整历史导出加入游戏会话和采样。Windows Server 2022 x64 安装版实测导出 415 条性能、诊断和操作记录、两次游戏会话及 2,166 个新旧格式采样。Windows 11 26H2 x64 宿主通过便携版 13 页核心回归和 Unicode 路径重启。Windows 11 ARM64 的 x64 仿真环境通过公开包默认安装、全部 13 页导航、实际诊断与 SQLite 保存、卸载数据保留。三个公开发行文件均通过匿名下载校验。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.73)

0.1.72 加入当前用户 Run 注册表启动项的禁用和恢复。Windows Server 2022 x64 运行器和 Windows 10 LTSC x64 访客均通过默认安装、启动、卸载，以及启动项确认、原值恢复、同名冲突保护和审计。Windows 10 访客使用非管理员账户。Windows 11 26H2 x64 宿主通过便携脚本启动与数据重读、13 页核心回归和 104 个主题与视口组合。三个公开发行文件均经匿名下载核对，应用内更新查询也通过了公开包复验。[Windows 实机验证报告](TEST_REPORT.md) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.72)

0.1.71 在垃圾清理汇总中显示失败数。Windows 11 x64 使用真实 NTFS 拒绝、授权恢复和重扫复验了混合批次及审计，并通过 13 页核心回归和便携版重启。Windows 10 LTSC x64 访客的非管理员账户通过默认安装、重启、卸载和便携版重启，Windows Server 2022 x64 通过默认安装、启动、重启、卸载和 60 分钟前台测量。三个公开发行文件均通过匿名下载校验。[公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.71) · [Windows 实机验证报告](TEST_REPORT.md)

0.1.70 的性能诊断增加独立只读临时文件检查，复用垃圾清理的候选筛选规则，报告数量、大小和扫描限制。Windows 10 LTSC x64 访客通过 13 页核心回归，并验证诊断历史、待确认批次及文件内容保护。Windows Server 2022 x64 通过默认安装与数据重读，Windows 10 LTSC x64 通过便携脚本与持久化验证。[构建及安装日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47488690545) · [公开发行包](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.70)

Windows 11 Enterprise LTSC 2024 x64 访客通过 0.1.70 默认安装、重启、卸载和数据保留。Windows 11 26H2 x64 宿主通过 0.1.70 实际素材和在线更新检查。默认安装复测返回 NSIS 退出码 2，低完整性探针无法写入默认安装父目录。工作区安装通过文件写入、图标一致性与卸载检查，Windows 卸载登记仍不可用。详见 [Windows 实机验证报告](TEST_REPORT.md)。

## Windows 11 功能完成清单

按计划书章节列出 0.1.107 的实现范围。表中标明版本的结果来自对应版本的实测。完整的环境、权限和复验步骤见[测试报告](TEST_REPORT.md)。部分硬件与真实游戏尚未验收。

| 计划书 | 已实现 | 实测依据与边界 |
| --- | --- | --- |
| 1–3 产品、架构与界面 | Tauri 2、Rust、React、TypeScript 和 SQLite。液态玻璃保留三人横幅和无色磨砂字标。云端世博、午夜航线各有专属横幅与字标。三套主题分别记住深色、浅色或跟随系统。 | [0.1.107 主题验证](TEST_REPORT.md#01107-主题与硬件实验台)覆盖 13 页、3 套主题、2 种明暗和 4 种窗口尺寸，共 312 组。总览、硬件监控和设置原有的 94 个控件位置与尺寸均一致。[原始横幅备份](fig/original) |
| 4.1 设备总览 | 显示设备和运行时间、资源曲线、各网卡速率与累计流量、主要进程、近期诊断与操作。可进入一键优化和 Boost。 | 0.1.106 复验网络读数、优化预览和取消。实际电源计划切换见 [0.1.101](TEST_REPORT.md#01101-本地候选版)。 |
| 4.2–4.3 性能诊断与评分 | 六步诊断，支持跨页、取消、历史趋势和报告对比。CPU、内存、磁盘、启动项、系统健康权重依次为 20%、25%、20%、15%、20%。未知项单列，按可用权重计算。 | [0.1.106 连续 60 次检测](TEST_REPORT.md#01106-诊断进度与取消)验证取消、重复请求和写入失败。持续负载判定需至少 30 秒连续样本。 |
| 4.4、5 智能优化与规则 | 13 项操作规则和 2 项保护规则，按低风险、需确认、高风险、禁止执行（BLOCKED）分级。智能优化默认隔离文件，永久删除与结束进程需单独核对。 | 0.1.107 在 Windows 11 普通账户下验证 5 次混合请求均在写入前被拒绝。预览后若测试进程重新打开，原清单无法执行。关闭进程并重新预览后可隔离和还原。 |
| 4.5 垃圾清理 | 用户和 Windows 临时目录、指定应用及浏览器缓存、旧日志、可识别的安装残留、回收站。支持实际扫描计数、选择、隔离及恢复。 | 0.1.106 复验 20,000 项上限和隔离恢复，核对还原文件摘要。受限桌面跳过部分真实缓存与日志删除。 |
| 4.6 启动项 | 支持当前用户 Run 项及启动快捷方式的禁用与还原。系统级注册表项、公共目录与登录任务只读，服务单列。 | [Windows 11 普通账户](TEST_REPORT.md#windows-11-计划任务与资源管理器)曾核对 37 项任务。本版受限桌面无法读取任务目录。 |
| 4.7 进程管理 | 提供 PID、CPU、内存、磁盘读写、账户、路径和签名核对。支持确认后结束符合条件的本用户非关键进程。 | 按进程显示 IPv4 和 IPv6 的 TCP、UDP 端点统计。流量速率按网卡统计。受访问权限限制的字段显示未知。 |
| 4.8 硬件监控 | CPU、GPU、内存、物理磁盘、分区、SMART 与按需温度查询。从「处理器与内存」进入硬件实验台，可查硬件档案、做性能快测、压测、屏幕和外设测试。 | 已实测两块 NVMe、NVIDIA 读数、CPU 微基准、64 MiB 内存自检和单线程压测停止。显卡压测仅核对确认与取消。CPU 温度缺少可用提供程序，AMD、Intel 显卡温度和频率待实体设备核对。 |
| 4.9 软件管理 | 读取用户和系统卸载登记，支持筛选、详情、打开安装位置和经核验的 MSI 卸载。 | 其他卸载交给 Windows「已安装的应用」。未实现通用 EXE 卸载和卸载残留处理。 |
| 4.10 游戏优化 | Steam、Epic 候选匹配，手动录制、采样、恢复临时设置、历史回放与保留期。 | [0.1.102 同名测试进程](TEST_REPORT.md#01102-同名游戏进程)、[0.1.103 恢复](TEST_REPORT.md#01103-恢复中心与后台录制)、[0.1.105 旧库迁移](TEST_REPORT.md#01105-游戏记录保留期)已有记录。实际商用游戏的完整流程仍待验证。 |
| 4.11 系统工具箱 | 提供 SFC、DISM、磁盘检查、网络与 DNS 工具、适配器信息、系统信息、电源与更新状态。 | 本版未在 Windows 11 重新运行需提升权限的维护命令。下文分别列出历史测试的系统与权限。 |
| 6–7 恢复与数据 | 恢复中心支持文件、启动项及临时电源与进程设置。SQLite 版本 14，支持历史分页、JSON 导出和分项保留期。 | 0.1.106 复验游戏记录和操作日志保留期及历史分页。永久删除文件和结束进程无法由恢复中心撤销。 |
| 8–10 性能、交互与设置 | 监控可暂停，支持刷新间隔、托盘行为、动画、通知、开机启动和更新检查。已确认取消的诊断不会保存报告。 | 0.1.107 在午夜航线深色下分别完成[一小时前台运行](TEST_REPORT.md#前台连续运行)和[一小时后台采样、暂停与恢复](TEST_REPORT.md#前台和后台运行)。一小时录制结果来自 0.1.103。高温提醒依赖 NVIDIA 读数，必要的风险确认不可关闭。 |
| 11–13、15 测试与交付 | [v0.1.107](https://github.com/Yangzhou-Y/CyberGame/releases/tag/v0.1.107) 提供 x64 NSIS 安装包、便携 ZIP 和校验文件。[安装与使用](README.md#安装与使用)包含升级说明。 | Windows 11 普通账户下，0.1.107 的 76 项 Rust 测试均通过。已从 0.1.99 升级并核对卸载后保留的数据。安装器和主程序未签名。 |

## 未完成与已知限制

- 硬件页和总览可按需查询 LibreHardwareMonitor 或 Open Hardware Monitor 的 CPU 温度。游戏会话可保存查询到的最高有效 CPU 温度。当前宿主未提供这两个 WMI 接口，数值和来源仍需与实体传感器核对。暂不支持 FPS。
- GPU 计数器、Windows WDDM 温度与显存时钟、NVIDIA 温度及图形频率在硬件页按需读取。AMD、Intel GPU 温度和显存时钟尚无实体设备验收，图形频率目前由 NVIDIA 工具提供。
- Windows 11 标准账户下已从两块本机 NVMe 盘读取 SMART 日志，并确认诊断保存了警告位证据。两块盘的 Windows Storage 可靠性计数器仍返回 CIM 访问错误。其他磁盘类型、驱动和权限组合待验证。
- 安装版和便携版均已读取本机两块 NVMe 盘与 C:、D: 的关联和各卷使用量，并与独立 Windows 分区查询核对。
- 0.1.91 在 Windows 10 标准账户虚拟机中核对了 NTFS、exFAT 和 FAT32 的容量，实测低空间提醒出现和消失，以及运行中移除、重新连接虚拟 USB 盘。Windows 11 宿主的双 NTFS 卷通过通知回归。[详细读数和硬件限制](TEST_REPORT.md#不同卷的容量提醒和热插拔)
- 总览与磁盘诊断共用 Windows API 确认的系统盘。总览展示系统盘已用、可用、总容量和读写速率，以及各网卡的上传、下载和累计流量。
- 总览展示 CPU 频率、可用与已提交内存、当前电源方案和最近的系统健康结果。GPU 支持按需读取 Windows 显卡数据与 NVIDIA 驱动传感器。
- 左上角侧栏使用独立的 CyberGame 字标。应用、安装器和卸载器使用原定图标，双主题背景按用户指定的图片切换。
- 诊断使用实际记录的 Windows 更新、SFC、DISM、Windows Storage 和启动项签名证据。持续磁盘告警已在本机 C: 卷通过只读负载验收，低吞吐分支有单元测试。公开 0.1.68 在独立 Windows Server 2022 x64 环境内以管理员令牌完成 SFC 和 DISM，诊断分别记录「警告」和「正常」。[运行日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47015946226)
- 新诊断报告的建议可打开对应页面。已验证内存排序和历史报告的工具箱入口。
- 启动项诊断使用 Windows 确认为启用的项目计分，已禁用和状态未知的项目单列。诊断会读取启动快捷方式的实际目标，缺少明确执行目标时可显示未知评分。
- 清理覆盖两个临时目录、VS Code/Edge/Chrome/Brave/Vivaldi 标准缓存、桌面版 Firefox 标准配置目录中的 HTTP 缓存条目、固定的 VS Code 旧日志和特定 NSIS 安装器残留。Windows 10 访客中的实际 Firefox ESR 配置已验证运行时保护、退出后按项删除、保留 Cookie 与设置及记录审计。公开 0.1.68 已在独立 Windows Server 2022 x64 环境通过非空回收站预览、取消、确认永久删除、重新扫描和成功审计。工作区隔离仍限制本机应用读取宿主回收站。删除前可通过 Windows 回收站恢复。[运行日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47018569703)
- 系统级 Run 项和计划任务为只读。可恢复修改覆盖当前用户 Run 项和当前用户启动文件夹的 `.lnk`。登录启动项显示本机 Explorer 记录的启用、禁用或未知状态，可核验可执行目标的本地签名并请求打开目标目录。本机隔离环境曾返回 Windows 任务目录错误 `0x80070003`。公开 0.1.68 在 Windows Server 2022 x64 原生读取 45 条任务。公开 0.1.69 在 Windows 10 x64 访客的标准令牌下读取 31 条，核对了 8 条禁用任务及 14 个可执行动作。访客的非管理员账户经 UAC 凭据批准打开了任务计划程序。[Windows Server 运行日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47018144601)
- 系统工具箱已实测读取六项 Windows 服务的状态和基本启动类型。此检查独立于登录启动项和计划任务清单。
- 网络诊断读取默认 IPv4 网关，并区分本机 IPv4、IPv6 回环和网关的检查结果。宿主的 ICMP 访问拒绝环境通过两种回环 TCP 检查。Windows 10 x64 访客的非管理员账户通过两种回环 ICMP 检查，工具箱在临时默认路由生效时显示网关收到回应，移除后恢复无网关提示。
- DNS 缓存清理已在独立 Windows Server 2022 x64 管理员环境实测成功，审计记录完整。相同环境完成只读 CHKDSK。Windows 10 x64 访客的非管理员账户完成了应用内取消、Windows 凭据提示拒绝和凭据批准三种路径。批准后命令退出码为 0，SQLite 记录成功，应用主进程保持未提升。
- 游戏记录由用户手动选择进程。已验证录制开关、异常中断前的样本保存和正常退出。游戏会话记录 Windows GPU 引擎占用率，以及 WDDM 和 NVIDIA 工具可读取的最高 GPU 温度。Steam 自动匹配通过真实的本机库读取和自建库的运行进程匹配。从 Steam 游戏库正常启动的《Outer Wilds》有 Windows 及 Steam 进程记录，隔离测试实例的进程列表仍无该 PID，实际游戏的匹配待继续验收。游戏配置支持资源通知、后台程序提示及电源计划提示。应用内命令输出流、系统信息与 Windows Update 状态已通过实机验收。
- Windows 10 x64 访客的非管理员账户通过 Windows 凭据提示完成 SFC 只读完整性检查、DISM `CheckHealth` 和只读 CHKDSK。三个独立控制台均返回退出码 0，界面显示及 SQLite 审计一致。CyberGame 主进程保留标准令牌。
- 公开 0.1.69 已在独立 Windows Server 2022 x64 环境验证了折叠区中的托盘登记、最小化及关闭到托盘、恢复窗口、隐藏时的采样策略和当前用户登录启动登记的写入与移除。Windows 11 工作区环境通过任务栏回退。[运行日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47055907209)
- Windows 11 LTSC 2024 x64 访客已用公开安装版验证登录启动。开启后注销并重新登录，Windows 自动打开设备总览并开始采样。关闭后再次登录，独立轮询 120 秒未发现安装版进程。
- 游戏会话历史每页 20 条，可翻阅早期会话，选中后单独读取曲线。所选进程退出后自动结束记录，暂停监控期间也能收尾。新版录制逐条保存采样，每页曲线最多加载 2,160 条，可翻阅较早的采样。
- 使用原生窗口状态暂停隐藏界面的周期刷新。便携版已实测最小化时开启与关闭后台采样的行为，以及恢复窗口后的刷新。
- 总览、性能历史和游戏曲线按各自采样间隔保留空白，总览的暂停与恢复已通过实机检查。
- 「关于」页支持 GitHub 正式版本查询和反馈入口、本地发行清单、发布包 SHA-256 校验、直接依赖许可证与反馈文本保存。发布包签名仍待交付。
- 公开安装包在 Windows Server 2022 x64、Windows 10 Enterprise LTSC 2021 x64 访客和 Windows 11 Enterprise LTSC 2024 x64 访客通过默认安装、首次启动、重新启动、卸载登记移除及默认数据库保留验证。本机 Windows 11 26H2 x64 工作区内的独立安装通过，默认路径复测仍返回 NSIS 退出码 2。Windows 11 ARM64 的 x64 仿真环境通过全部 13 页导航，页内操作按单项覆盖。Windows 10 物理设备仍待覆盖。[ARM64 全页导航日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47854824676)
- Windows 10 x64 访客内，公开便携版经随包脚本启动并复验了相邻数据库中的主题和历史。首次关窗后曾留下占用数据目录的进程，后续关闭复测通过。首次退出异常的触发条件仍待确定。标准权限下完成了 13 页核心自动化回归，覆盖界面、诊断、清理和恢复、启动项、进程和会话持久化。
- 在 Windows 11 实测同一数据目录只允许一个实例运行。不同数据目录可并行使用。首个实例正常关闭或被强制结束后，后续实例都能重新打开原目录。
- 清理与智能优化的文件审计显示扫描大小、已确认的文件变化及隔离记录的当前状态。旧记录保留原有内容。
- 优化历史支持当前页和完整导出。完整导出按同一个 SQLite 快照保存性能、诊断、操作记录和游戏会话及其采样。
- 隔离文件恢复前持久化操作意图。启动时用文件身份核对已移动、仍在隔离区和证据不足的恢复记录。
- 启动快捷方式的禁用与恢复记录经核对的移动前后路径。恢复遇到同名文件时保留备份并记录失败。
- 公开 0.1.87 便携版在 Windows 11 26H2 x64 和 [Windows Server 2022 x64](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48963724446) 各通过 60 分钟前台及 60 次页面响应检查，以及最小化后继续采样和暂停采样各 5 分钟。两套环境前台私有内存均有回落。0.1.88 在独立实例中另通过 480 轮连续页面切换。
- 软件管理按安装范围和卸载登记类型组合筛选，可按登记日期排序。0.1.88 在 Windows 10 标准账户虚拟机和 [Windows Server 2022](https://github.com/Yangzhou-Y/CyberGame/actions/runs/48965966447) 分别验证了用户级和系统级 MSI，覆盖取消、原生确认、文件与登记移除和结果审计。安装范围有歧义时禁止直接卸载。其他格式经由 Windows 设置卸载。多用户并存和组织策略托管的实际安装仍待验证。
- 进程详情的 Windows 账户和本地发布者签名已实测。逐进程网络活动显示 IPv4 和 IPv6 TCP 连接及 UDP 端点计数。公开 0.1.69 实测通过进程详情及启动项打开对应执行目录，并独立核对了资源管理器窗口路径。[运行日志](https://github.com/Yangzhou-Y/CyberGame/actions/runs/47057279055)
- Epic 候选以安装清单登记的启动文件为准。旧版和预览版均通过独立运行进程的界面匹配。预览版实测读取本机的真实安装记录。《Death Stranding》可从 Epic 正常启动，宿主隔离验收实例仍无法枚举这个真实进程。

## 计划书验收对照

| 门槛 | 当前证据 | 仍需完成 |
| --- | --- | --- |
| A 产品基础 | Windows 11 宿主的隔离目录安装、启动、导航、主题切换、持久化与 760 × 540 布局有实机记录。Windows Server 2022 x64 与 Windows 10、Windows 11 LTSC x64 访客通过默认安装、默认数据目录、重启和 Windows 卸载登记验证。Windows 10 访客已通过 13 页导航、主题和紧凑布局 | 本机 Windows 11 26H2 默认安装失败，Windows 10 物理设备仍待覆盖 |
| B 数据准确性 | Windows API、PDH 与驱动实际取样。受限的磁盘可靠性字段保留未知 | 其他硬件和权限组合的读取与降级 |
| C 核心功能 | 本机诊断、连续工作集证据、混合优化批次、清理、快捷方式和当前用户 Run 项的禁用恢复、签名核验、进程、软件清单与历史有端到端记录。Windows 10 标准账户经单次 UAC 完成 DNS 缓存清理、任务计划程序启动，以及 SFC、DISM 和只读 CHKDSK | 在更多实际浏览器配置上验证缓存兼容性 |
| D 安全性 | 验证文件替换保护、恢复中心的冲突提示和审计、放弃后的清理批次拒绝、启动项确认和系统 PID 保护 | 未实现操作的授权与回滚验收，扩展受限账户回归 |
| E 软件质量 | Rust 自动化、桌面端到端、0.1.87 在 Windows 11 和 Server 2022 各通过 60 分钟前台与两段最小化测试 | 更长时间和更多设备仍需验证。Windows 11 早期一次长测的进程退出未复现，原因尚未确定 |
| F 界面质量 | 13 页导航、深浅主题、缩放、恢复失败反馈和硬件错误状态有实机验证 | 未完成功能的界面交互及更广布局覆盖 |
