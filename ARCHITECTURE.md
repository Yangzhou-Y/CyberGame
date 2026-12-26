# 架构

## CyberGame 界面

应用、安装器和卸载器采用用户提供的图标。侧栏左上角使用与图标匹配的 CyberGame 字标。总览横幅按主题加载 `fig/background-light.png` 或 `fig/background-dark.png`，并在文字所在的左侧使用半透明渐变。浅色以奶油白和薰衣草紫为基底，深色使用葡萄紫与淡紫文字。珊瑚粉、青绿和琥珀色辅助区分硬件指标与状态。窄窗口折叠导航文字，保留图标的可访问名称。

### 主题和明暗模式

`src/themes.ts` 定义「液态玻璃」「云端世博」「午夜航线」以及各自的明暗选项。主题选择器复用设置中的主题行。液态玻璃沿用原来的 `settings.theme` 和横幅。两套复古主题的字标、横幅、仪表和控件样式集中在 `src/themes`。切换主题不会替换业务页面，也不会改动侧栏入口。

SQLite 将主题选择和两套复古主题的明暗偏好写入 `appearance_settings`，与 `application_settings` 同事务提交。旧版仍能读取和更新原有设置。缺少新表记录或该记录格式损坏时，程序回到液态玻璃，继续沿用原来的明暗模式。

总览、游戏与历史共用按需加载的图表模块。页面在加载期间预留图表高度。React 的布局副作用先将主题和明暗模式写入根元素，再由图表读取并缓存颜色。主题或系统明暗模式发生变化时重新取色，实时采样不重复读取 CSS。

### 硬件实验台

实验台从「硬件监控」打开。硬件档案按需读取 Windows CIM 快照，传感器仍由硬件监控按需读取。性能快测、限时压测、屏幕和外设测试使用各自的标签。实验台不修改监控偏好。

CPU 压测在 Rust 侧校验确认标记、时长和窗口可见性。每次启动生成独立标识，前端按该标识串行轮询，旧的停止请求不会影响新一轮。离开压测页时前端请求停止。窗口隐藏、最小化或销毁时，原生端也会请求停止，无需等待 WebView 恢复。提前结束后冻结已用时长，正常到时的记录不会被随后到达的窗口事件改写。

使用率曲线根据各来源的采样间隔识别时间缺口，并用空值中断绘制。总览各点保留接收时的间隔阈值，修改刷新频率时沿用此前点的阈值。空值只用于绘图。

界面通过 React 上下文向图表传递动画偏好，应用设置和系统减少动态效果开关共同决定是否启用。实时曲线只在入场时播放动画，普通数据更新直接重绘。ResizeObserver 仅在尺寸或设备像素比变化时通知 ECharts，避免首次回调提前结束动画。

采样线程读取 Windows 窗口的隐藏与最小化状态，仅在变化时通知界面。界面暂停周期查询并在恢复时刷新。后台记录继续遵循原生采样设置。

历史以 SQLite 主键作为翻页位置。性能和诊断使用时间戳，操作记录使用 ID，因此同一毫秒生成的多条记录也可以跨页读取。当前页导出复用界面数据。完整导出在独立的只读连接中按批读取同一快照，完成写入后将临时文件改为最终 JSON 文件名。

迁移 012 为 `gaming_sessions` 增加可空的 `catalog_game` 列。开始录制时，后端对选定进程重新匹配安装清单，随后按 PID 和进程创建时间打开进程。Steam 与 Epic 同时匹配时优先采用 Steam，与选择器一致。会话保存当时的游戏名、平台和字符串形式的应用编号。此字段不写入可执行文件路径。旧记录留空，显示历史时无需再扫描安装目录。标签缺失或 JSON 损坏时仍可打开和导出原有进程名与采样。

诊断规则随建议保存可选的页面标识。界面只处理已识别的本地页面标识，并把内存建议映射到按内存排序的进程页。旧报告沿用原文本。

应用根组件通过 `useDiagnosticRun` 管理本次请求和最近一次界面检测结果，页面切换不会重新提交。Rust 的 `diagnostics::progress::Coordinator` 为每次检测分配编号并拒绝并发检测。进度事件只传输编号、阶段和扫描计数。临时目录扫描沿用清理引擎的进度回调，独立于清理批次和清理取消标记。

取消请求只匹配当前编号，取消与开始保存共用同一把锁。进入保存阶段后拒绝取消。检查阶段在系统查询之间及逐项遍历时检查取消状态，已取消的请求返回空结果。后台任务在正常返回、取消和错误路径均释放运行标记。最终报告仅在保存成功后展示。

手动诊断在扫描结束时调用 GlobalMemoryStatusEx、GetPerformanceInfo 和 GetDiskFreeSpaceExW，使用当前用户可用的系统盘容量。原始字节数与读取时间保存在报告的 capacity 字段。查询失败的项目留空，不回退到总览缓存。诊断读取不会产生定期监控样本。整机 CPU 最新一帧超过 7 秒或晚于诊断时间时，该维度不计分。

清理和智能优化在执行前把扫描大小写入审计记录。成功删除或隔离时写入具体结果，隔离审计通过记录 ID 读取当前恢复状态。旧记录未保存过的字段保持为空。

启动快捷方式移动后，后端核对目标的文件身份、大小和更新时间，再将移动前后的实际路径写入审计。目标路径冲突保留原文件和备份。

恢复隔离文件在移动前保存意图和审计编号。完成时，在一个 SQLite 事务中更新隔离状态、操作结果和意图。启动时只读取文件证据并保存可证实的结果。仅当原路径的文件身份与保存值一致且隔离副本缺失时确认恢复，已验证的隔离副本仍在时保留其恢复入口。

垃圾清理的扫描在后台线程执行。界面显示扫描器报告的目录完成数、已检查项和候选数。扫描取消后丢弃候选清单。取消扫描与取消清理使用独立的状态。

恢复中心读取当前用户启动项备份、SQLite 隔离记录、临时电源和后台进程设置，以及最近 50 条相关操作。待确认的清理扫描使用进程内递增编号和 15 分钟有效期。在恢复中心放弃扫描时，后端复核编号并清除快照，文件保留原状。

迁移 013 将已有的电源切换、还原及进程压制操作关联到 `recovery_records`，并登记 `process.restore`。关联使用原操作 ID，历史状态和错误详情沿用原审计项。待恢复设置来自数据目录的 `boost-power.json` 与 `background-suppression.json`。后端分别检查两份记录，恢复前将磁盘内容与内存快照比对，拒绝使用已改变或无法解析的记录。

Boost 由用户手动恢复。临时计划仍在使用时才切回原计划。进程设置在手动恢复、正常退出或启动重试时逐项审计。还原前核对 PID、创建时间、路径、属主和当前优先级。无法确认进程是否已退出时保留记录，确认进程已退出或 PID 已复用后停止重试。

CPU 诊断从最新样本回溯连续高负载区间。低于阈值、缺失或跨越采样间隔的读数结束该区间。整机评分使用整机占用率，单进程提示使用进程占用的逻辑核心时间并按 PID 和创建时间匹配进程。

物理磁盘到盘符的关联使用 Windows Storage 返回的唯一设备标识和总线类型。仅在明确匹配的直接连接磁盘上查询该盘的分区与卷，显示有盘符且有容量读数的卷。卷已用量使用该卷容量与可用字节数计算。[Get-Volume](https://learn.microsoft.com/en-us/powershell/module/storage/get-volume?view=windowsserver2025-ps)

发布脚本根据安装包和便携包生成包含 SHA-256 与字节数的发行清单。「关于」页检查用户选择的清单，并通过 WebView2 本地计算所选包的 SHA-256。旧清单继续使用原校验字段。第三方许可证文本由构建所用的直接依赖生成。反馈由 Windows 后端写入当前应用数据目录，文本含应用版本和用户自行填写的内容。

NSIS 安装钩子在复制前打开目标目录并创建临时文件，在复制后核对主程序、卸载器以及当前用户的卸载登记。目录打开失败返回 2，登记核对失败返回 3，创建临时文件失败返回 4，主程序或卸载器缺失返回 5。WebView2 加载器由 Tauri 按编译目标提供。交互式安装同时显示原生错误提示。[Tauri 安装钩子](https://v2.tauri.app/reference/config/#installerhooks) · [NSIS 脚本指令](https://nsis.sourceforge.io/Docs/Chapter4.html)

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 界面 | `src/App.tsx`、`src/Pages.tsx`、`src/Dashboard.tsx`、`src/Charts.tsx` | React 导航与状态、Radix 确认框、ECharts 图表 |
| 应用 | `src/api.ts`、`src-tauri/src/lib.rs` | 类型化 Tauri IPC、后台任务、审计调用、取消标记 |
| 规则 | `src-tauri/src/diagnostics.rs` | CPU 连续采样校验、内存与磁盘阈值、部分启动项路径、有效权重归一化 |
| Windows | `src-tauri/src/monitor.rs`、`src-tauri/src/windows.rs` | sysinfo、Windows 注册表、Win32 句柄、固定参数系统工具 |
| 磁盘性能计数器 | `src-tauri/src/disk_io.rs` | 一组可复用的本机 PDH 句柄，读取逻辑卷空闲率和读写速率 |
| 持续诊断与健康结果 | `src-tauri/src/evidence.rs`、`src-tauri/src/health.rs` | 磁盘与进程连续证据，Windows 检查结果判读和过期处理 |
| 启动项证据 | `src-tauri/src/startup_evidence.rs` | 解析本地命令和保存的快捷方式目标，使用本机信任库核验两种 Authenticode 签名 |
| 优化批次 | `src-tauri/src/optimization.rs` | 服务端保存一次性预览、核验选择、逐项执行、发送进度并写入审计 |
| 文件隔离 | `src-tauri/src/quarantine.rs`、`src-tauri/migrations/002_quarantine.sql` | 持久化原路径和文件身份、同卷移动、冲突保护、恢复和永久清除 |
| 清理与持久化 | `src-tauri/src/cleaner.rs`、`src-tauri/src/storage.rs` | 临时目录约束、文件身份复核、SQLite 迁移、采样留存与操作历史 |

后台采样线程刷新常用指标。低成本 IPC 返回当前快照，磁盘容量与 CPU 频率按较低频率刷新。物理内存优先读取 Win32 GlobalMemoryStatusEx，失败后使用 sysinfo。提交量来自 Win32 GetPerformanceInfo。GPU 型号来自 Windows CIM，显存和最繁忙引擎使用可用的 Windows GPU 性能计数器，按需读取。前端保留有限长度的实时曲线，SQLite 每 10 秒写入性能样本，依据设置删除过期性能数据。

打开 SQLite 和 WebView2 之前，应用以独占共享模式持有数据目录内的文件句柄。进程结束释放句柄，后续实例复用锁文件。目录已占用时中止启动，其他默认目录错误仍可经确认选择便携数据目录。

总览按采样间隔调用 Windows GetIfTable2，使用接口别名匹配 sysinfo 的网卡清单，并检查连续样本的接口索引。累计字节直接取自本次读取，速率按单调时钟的实际间隔计算。缺少基线、接口索引变更或某方向的计数器回退时，相应速率为空。常规地址枚举间隔为 10 秒，暂停后重建清单和基线。如果网卡表缺少已知接口，会提前刷新清单。

网络连通性检查只在工具箱请求时执行。Windows IP Helper 从当前路由选取默认 IPv4 网关，分别对 IPv4、IPv6 回环及该网关发送一次 ICMP 请求。回环 ICMP 被拒绝时，工具在相同回环地址的临时端口建立 TCP 连接并报告独立结果。界面保留 ICMP 状态码。[IPv4 ICMP](https://learn.microsoft.com/en-us/windows/win32/api/icmpapi/nf-icmpapi-icmpsendecho) · [IPv6 ICMP](https://learn.microsoft.com/en-us/windows/win32/api/icmpapi/nf-icmpapi-icmp6sendecho2) · [Windows 路由查询](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getbestroute)

优化预览保存 15 分钟，以同一应用进程内的递增编号区分。前端提交批次编号、项目编号和确认后，后端独占该批次，根据预览时的文件信息验证目标。每个动作先写审计再执行，其余项目继续执行并各自记录结果。可恢复快捷方式通过 Win32 打开句柄后移动，目的地已有文件时拒绝覆盖。

清理目录来自固定来源。扫描边界为各来源目录的直接子文件，删除前持有祖先目录句柄并拒绝重解析点，文件本身按句柄核验身份、修改时间、大小与单硬链接。应用和浏览器缓存有独立分类，包含 Chromium 独立缓存数据文件，排除共享块文件和索引。删除前通过本机 Toolhelp 进程快照核对对应应用是否已退出。[Chromium 磁盘缓存实现](https://chromium.googlesource.com/chromium/src/+/c91a342966a233079ce225c7ae9eab765f055218/net/disk_cache/blockfile/backend_impl.cc)

桌面版 Firefox 的规则只在本地标准配置目录下的 `cache2/entries` 匹配由 40 位大写十六进制字符命名的独立 HTTP 缓存条目。[Mozilla HTTP 缓存文件格式](https://firefox-source-docs.mozilla.org/networking/cache2/doc.html)

隔离操作先写入 SQLite 恢复记录，再按 Windows 文件句柄重命名到同卷隔离目录。恢复和永久清除前重新校验隔离文件身份。恢复也重新校验原路径是否属于当前允许范围，目标已有文件时拒绝覆盖。记录与文件状态无法核对时界面禁用操作。

VS Code 日志扫描限定到标准会话目录和已知日志名。NSIS 安装器残留限定到用户 Temp 下符合安装器命名的临时目录及固定插件文件。两类都复用文件校验和可恢复同卷移动。回收站使用 Shell32 读取当前数量与大小，通过 Windows Shell 读出项目预览。应用不写入回收站索引。[NSIS 临时文件命名实现](https://github.com/NSIS-Dev/nsis/blob/master/Source/exehead/util.c) · [Windows 回收站查询接口](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shqueryrecyclebinw)

逻辑卷吞吐和活动率随常规采样刷新。PDH 需要连续采样建立基线，暂停、重新建立查询或读取失败时将相关值标记为未知。物理磁盘设备健康和可靠性信息来自 Windows Storage，界面分别呈现设备状态与可靠性读取结果。NVIDIA 温度、时钟、利用率和显存由固定参数调用 Windows 系统目录下的驱动工具，按需读取。

未知诊断维度以空值返回。评分为各已知维度得分乘权重之和除以有效权重之和。CPU 高负载需要至少 30 秒连续证据。内存评分采用物理内存与提交率的较高读数，磁盘采用系统卷空闲比例。

每约 5 秒记录工作集与 CPU 读数，进程身份使用 PID 和创建时间。连续样本告警核验跨度、间隔和净增量。逻辑卷持续高活动使用 PDH 读取，低吞吐的判断只提供 I/O 排查线索。SFC、DISM、Windows Storage、电源和更新结果按工具存储于 SQLite，诊断引用最近 24 小时的结果。Windows Update 查询设置为离线并独立读取待重启状态。[Windows Update Agent 离线搜索设置](https://learn.microsoft.com/en-us/windows/win32/api/wuapi/nf-wuapi-iupdatesearcher-put_online) · [待重启状态接口](https://learn.microsoft.com/en-us/windows/win32/api/wuapi/nf-wuapi-isysteminformation-get_rebootrequired)

启动证据查询读取本地固定磁盘的普通文件。快捷方式通过 Shell Link 获取保存的原始路径，不调用自动查找目标。签名使用 WinTrust 的本地缓存模式，文件内签名缺失时读取本机注册的目录签名。证书主题、验证结果和签名来源分别呈现，避免从文件名推断发布者。[Windows WINTRUST_DATA](https://learn.microsoft.com/windows/win32/api/wintrust/ns-wintrust-wintrust_data)

打开登录启动项目录时，后端按来源和名称重新读取当前条目，确认本地执行文件路径与界面证据一致，然后只向系统资源管理器传递父目录。

计划任务使用 Windows ScheduledTasks CIM 提供程序，枚举失败时改用 Task Scheduler COM。任务和触发器的启用状态来自各自的 Windows 属性。执行动作使用结构化目标路径，签名检查复用启动项证据逻辑。相对目标、COM 类和脚本解释器参数对应的文件留待核对。[TaskSettings.Enabled](https://learn.microsoft.com/en-us/windows/win32/taskschd/tasksettings-enabled) · [ExecAction.Path](https://learn.microsoft.com/en-us/windows/win32/taskschd/execaction-path)

前端只能调用固定 IPC 请求。Windows 工具经枚举映射到固定执行文件与参数，应用清单交由 Windows 设置执行卸载。清理操作从后端预览编号选取候选，打开 Windows 文件句柄复核属性、时间、大小、硬链接数量和文件身份，再在该句柄上提交删除。启动项通过禁止覆盖的本地快捷方式移动实现恢复。结束进程使用同一个 Windows 句柄核验所有者、可执行路径、关键标记和创建时间。

`src-tauri/src/optimization/rules.rs` 为智能优化、一键优化和 Boost 提供 13 项执行规则和 2 项保护规则。前端展示规则并让用户核对高风险目标。确认只适用于当前选择。后端从预览中重新计算需要永久删除的文件编号及需要结束的 PID，逐项核对确认清单。遗漏、重复、替换或多余的授权均在消耗预览、写入审计和执行前被拒绝。执行时仍需核验实际文件或进程身份。

智能优化与一键优化在单次预览内按来源复用进程状态检查。应用正在运行或无法确认已退出时，相关缓存和日志按来源合并到 `cleanup.protected`。智能优化将同名备份或无法核验的快捷方式列入 `startup.protected`。这两种 `BLOCKED` 项目仅保存解释与计数，和可选项在同一批次内使用互不重复的编号。前端单独展示，后端拒绝含保护项的整批请求。新预览可重新判断适用性。已获准的目标在操作前仍逐项核验。

总览和硬件页分别记录 Windows 显示驱动与 NVIDIA 驱动查询完成的时间。合并读取同时发起两个独立请求，单个来源缺失不影响另一个来源的结果。以单独查询结束时的本地时钟记录时间，不推算设备内部传感器的采样时刻。

系统修改前写入待核对的审计项，完成后写入结果。若进程在两者间中断，可从操作历史检查待核对记录。迁移 011 从 `optimization_logs` 补齐清理、恢复和启动项备份记录，后续由触发器维护关联。`optimization_rules` 仅提供审计说明，修改表内容无法启用新操作。

`system_snapshots` 由诊断记录生成。历史页读取对应快照和上一时间点的快照，比较可用内存、已提交内存与系统盘剩余容量。缺失值保留为空。删除诊断时同步删除关联快照。

软件管理先从 Windows 卸载注册表读取产品资料。MSI 卸载入口还用 Windows Installer 核对产品代码、唯一安装范围、名称和版本，确认后重新校验。后端只向系统目录中的 `msiexec.exe` 传入核验的产品代码和固定参数，记录实际退出结果。其他产品由 Windows 应用设置管理。[Windows Installer 产品枚举](https://learn.microsoft.com/en-us/windows/win32/api/msi/nf-msi-msienumproductsexw) · [Windows Installer 命令行选项](https://learn.microsoft.com/en-us/windows/win32/msi/standard-installer-command-line-options)

清单使用登记中的 Windows Installer 标记区分 MSI。其他条目按是否登记卸载命令显示类型，命令内容仅用于判断字段是否存在。MSI 安装登记日期可能由后续修复或补丁更新。[Windows 卸载注册表属性](https://learn.microsoft.com/en-us/windows/win32/msi/uninstall-registry-key)

清单中的 registry_source 保存卸载登记所在的注册表视图。MSI 的 source 按当前用户及计算机的原生产品枚举结果确定。当前用户产品可能在 HKLM 下登记。机器级产品只有 HKCU 条目、同一代码存在多个安装实例或枚举失败时，范围标为未核实。确认前后的检查同时比对两个字段，按产品代码单独枚举并核对已安装产品的名称和版本。

桌面生命周期使用 Tauri 托盘菜单和窗口事件。只有 Windows 能定位托盘图标时，启用的托盘行为才会隐藏窗口。关闭后台采样时，采样线程独立判断窗口可见性和最小化状态，并在暂停后重建连续采样基线。登录启动只登记当前用户的固定 Run 值，使用当前程序的完整引用路径。注销登录启动或正常卸载时按相应范围清除登记。[Tauri 托盘](https://v2.tauri.app/learn/system-tray/) · [Windows Run 键](https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys)

性能历史每次写入时，在事务内重读已保存的保留期。无法解析设置时继续写入，跳过删除。缩短期限需要确认原有天数和目标天数，后端在同一事务内核对、删除严格早于截止时间的记录、更新设置并记录删除条数。操作日志使用单独的确认参数。

游戏记录使用独立的 `game_retention` 表。迁移 014 将保留期初始化为永久，不更改旧会话。普通设置保存无法修改这张表。预览固定截止时间，后端保留一个有效期为 5 分钟的批次。确认时在 SQLite 即时事务中重新核对原保留期、会话编号、进程、游戏来源、时间和两种格式的采样数量。取消、复用批次或核对不一致都不会删除记录。

清理只处理结束时间严格早于截止时间且时间有效的完整会话，跳过旧采样不是合法 JSON 数组的记录。先删除分行采样，再删除含旧采样的会话。保留期、已删除的最大会话编号和操作日志随清理一同提交。新录制使用更大的编号，防止旧页面读到另一款游戏。后台线程在启动和每小时检查保留期，独立于实时监控开关。

游戏记录按游戏配置的间隔采集。录制开始时核对进程创建时间，保留该进程的句柄。用同一句柄读取内核和用户时间增量、工作集大小及退出状态。进程 CPU 占比按单调时钟的时间差和逻辑处理器数归一化。首次采样、监控恢复首样本和读取失败时，该占比留空。进程名、PID 和会话开始时间由后端返回，不依赖页面的选择框。

游戏样本与性能历史分别提交，任一表写入失败都不会回滚另一表。游戏写入失败时暂存最早的 30 条未提交样本，在下一次游戏采样时整批重试。缓存满后暂停新增，恢复后在下一条新样本上记录 `gap_before`，图表据此断开曲线。导出只包含已提交的数据。

关闭录制时，设置更新、剩余样本写入和会话结束一起提交。正常退出尝试结束会话，进程中断留下已持久化样本及未结束标记。每页最多展示 2160 个样本，更早的记录可翻页查看。游戏会话独立保存，不随性能历史到期删除。

游戏会话在允许采样时通过有界通道触发 GPU 读取。独立线程复用硬件页的 Windows GPU 引擎计数器查询和 NVIDIA 驱动查询，避免等待 GPU 时阻塞 CPU 与内存采样。保存时要求读数属于同一会话且距性能样本时间不超过 15 秒。NVIDIA 温度按可用设备取最高值，缺失或过期读数在 JSON 中保留空值。旧会话的 JSON 可直接读取。[Windows GPU 计数器](https://learn.microsoft.com/en-us/windows/win32/direct3dtools/pix/articles/timing-captures/pix-timing-captures) · [NVIDIA SMI](https://docs.nvidia.com/deploy/nvidia-smi/)

游戏进程候选使用注册表中的 Steam 安装路径，读取固定磁盘上各库的 `libraryfolders.vdf` 和 `appmanifest_*.acf`。匹配要求可执行路径位于安装目录边界内，并校验目录重解析点。进程列表使用 Windows 可查询的路径和创建时间。硬件录制由用户选择进程后手动开始。[Steam 库安装位置](https://help.steampowered.com/en/faqs/view/4BD4-4528-6B2E-8327)

Epic 旧版使用 `.item` 清单。Epic Games Launcher Preview 优先使用启动器登记的用户数据目录读取 `installations.jsonl`，按安装编号取最后一条记录，仅匹配已完成的 Windows 安装中登记的可执行文件。没有显示名时使用安装目录名称。两个来源登记同一可执行文件时保留旧清单的显示名。[Epic 启动器预览版说明](https://www.epicgames.com/help/c-32735058/a12104725)

游戏配置使用 SQLite 第四次迁移的独立表，按 Windows 可执行路径保存。会话启动时获取配置副本。采样循环分别检查整机历史和游戏记录的写入周期，两者同时到期时共同提交。提示栏仅查询进程读数及 Windows 活动电源计划。

录制期间，CPU 温度查询与 GPU 查询使用独立工作线程。每个线程最多处理一个未完成的请求。会话 ID 和采样阶段编号共同标识读数，暂停后递增阶段编号，避免沿用暂停前的响应。CPU 查询复用硬件页的 WMI 过滤逻辑，将最高温度和来源保存到游戏样本的 `cpu_sensor` 字段。有效温度最多沿用 15 秒，查询失败或无传感器时仅保留状态与时间，重试间隔延长至 60 秒。历史样本允许缺少该字段。

全局通知随常规采样更新。CPU 与内存告警分别要求连续 10 秒达到 90%，数据间隔过长或暂停会重置计时。低磁盘提醒在有效容量下比较剩余比例。启用全局高温提醒且没有活动游戏会话时，硬件读取线程仅查询 Windows 显示驱动与 NVIDIA 驱动的 GPU 温度。超过 15 秒的温度失效，界面只对有效读数显示高温提醒。

操作日志的保留策略默认永久。SQLite 事务读取当前已保存策略，在缩短时校验确认，将设置、清理结果及策略审计一起提交。程序启动和运行期间定时读取最新配置，清理严格早于截止时间的成功、失败与跳过记录。待核对日志及恢复表独立保留。

工具箱通过 Windows 进程令牌读取是否已提升。普通令牌直接执行管理员检查或清除 DNS 缓存时返回权限错误。按次授权要求用户确认，仅从 Windows API 返回的系统目录启动对应的固定命令。独立控制台输出保留在 Windows，CyberGame 按真实进程退出码记审计。诊断仍依据可读取且可解析的工具输出评分。[Windows 令牌提升状态](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-token_elevation) · [Windows ShellExecuteEx](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shellexecuteexw) · [Windows ipconfig](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/ipconfig)

应用内命令按请求编号发送输出事件。两个管道并行读取，限制缓存并节流，避免输出互相阻塞。最终响应仍包含退出结果和有限的原始文本。系统信息复用本机采样，Windows 更新状态复用原有的离线 Windows Update Agent 查询。

启动和登录任务优先通过 Windows Task Scheduler COM 接口枚举。原生任务目录不可读时使用 Windows PowerShell 现有查询，失败时同时报告两个来源的错误。单独打开任务计划程序时，用户先确认，由 Windows 对系统目录中的 MMC 控制台处理授权。[ITaskFolder::GetTasks](https://learn.microsoft.com/en-us/windows/win32/api/taskschd/nf-taskschd-itaskfolder-gettasks)

Windows 服务诊断单独使用服务控制管理器的只读接口。每个服务独立申请状态查询和配置查询权限。界面保留任一成功字段，按字段报告 Windows 的错误原因。[QueryServiceStatusEx](https://learn.microsoft.com/en-us/windows/win32/api/winsvc/nf-winsvc-queryservicestatusex) · [QueryServiceConfigW](https://learn.microsoft.com/en-us/windows/win32/api/winsvc/nf-winsvc-queryserviceconfigw)

回收站清理采用 Windows Shell 原生枚举。应用只接受一次性扫描批次及文件序号，重新枚举匹配 Shell 身份、删除时间、原目录及大小。仅对身份唯一且可核验的普通文件调用 IFileOperation，核对 Windows 操作状态与删除后的枚举，逐项写入审计。[Windows IFileOperation.DeleteItem](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nf-shobjidl_core-ifileoperation-deleteitem)
