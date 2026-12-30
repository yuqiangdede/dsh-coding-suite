# 电脑操控三阶段实施与验收记录

2026-12-30。对应[开发计划](plan.md)的 Windows 本机、浏览器及独立虚拟机三阶段。

## 使用与边界

在本机回环连接的 DSH 中加载插件后，从「电脑操控」输入 1 至 5 个非敏感测试窗口的完整标题，每行一个。标题必须唯一。授权持续五分钟，仅本对话可用。系统绑定启动时的窗口对象，切换后旧请求失效。关闭再新开的同名窗口需要重新授权。

通过面板或 suite_desktop 工具观察控件、选择已授权目标、提出短文本替换或按钮调用。写入和点击均由面板逐次确认。工具结果可能进入对话记录。暂停、接管会清除待确认动作，恢复时重新读取。停止不撤销已发出的系统操作。Ctrl + Alt + F12 为全局停止快捷键。设置 DSH_SUITE_DESKTOP=off 后重载可禁用模块。权限控制仅覆盖本模块。

## 可选视觉服务

由宿主进程环境变量独立配置。DSH_SUITE_VISION_URL 为完整的 OpenAI 兼容聊天接口 URL，DSH_SUITE_VISION_MODEL 为模型名，DSH_SUITE_VISION_KEY 为可选凭据。默认不配置。仅允许 HTTPS 或本机回环 IP 的 HTTP，不跟随重定向。配置生效后授权界面显示接收端和模型。

观察时仅在无支持的 UIA 控件、未检测到密码控件或其他进程控件时，通过 PrintWindow 获取目标窗口图像。PNG 在内存中处理，发送图像消息，仅将模型描述返回面板与工具，不据此执行坐标点击。密码检测不能覆盖自绘界面中的敏感信息。不要授权含敏感数据的窗口。服务端留存取决于其自身政策。

## 验证

- 环境为 Windows 11 Pro 10.0.26300、dsh-coding-suite 0.2.6、PowerShell 7、Node 22.17.0、DSH Desktop 0.4.0-rc.1。项目 dsh-brand 声明在 0.2.x 基础上增加已验证的 0.4.0-rc.1。宿主原生 CUA 的 operation-prepare 监听器异常不能阻止执行，故当前模块使用独立 UI Automation 辅助进程。
- 在 PowerShell 中设置 $env:DSH_SUITE_TEST_UI='1' 和 $env:DSH_SUITE_TEST_HOST='1' 后运行 node --experimental-transform-types --test tests/computer-use.node.test.mjs。另设 DSH_SUITE_TEST_CHORD=1 开启前台临时窗体热键测试。仅在隔离进程内只读加载已安装的 Cordis 和 ToolsService，测试插件注册、入口标志、卸载撤销、工具与路由联动。HTTP 传输、系统提示服务和对话身份由测试替身提供。
- 两个独立 WinForms 进程验证读写、切换、越界拒绝、审批、过期凭据及目标变化。注册冲突测试通过。直接向测试工作线程投递 WM_HOTKEY，确认退出码 24。另在独立测试窗体持有前台且没有按下修饰键时，通过 SendKeys 发送 Ctrl + Alt + F12，验证已注册的系统热键停止待批任务，迟到批准被拒绝。
- 输入框和密码框未触发图片请求。自绘窗口触发 PNG 请求，模拟服务返回描述，停止时验证取消在途请求。没有发送到外部服务，未验证真实模型的识别精度。
- 专用空白记事本 Document 写入并回读 Hello DSH，定向全选及选中内容核对通过。未支持任意全局按键。对话入口通过已安装 ToolsService 注册的 suite_desktop 请求和实际控件回读验证。未向外部对话模型发送测试请求，未人工按键。
- 本地视觉可用 DSH_SUITE_VISION_MODEL=windows-ocr。已识别测试画布随机数字，切到同任务另一标签页，经授权填入并核对内容，提交次数为零。外部视觉仅通过模拟端点验证。

## 浏览器

可选 playwright-core 1.60.0（Apache-2.0）。默认使用已安装的 Edge，DSH_SUITE_BROWSER_PATH 可指定兼容的 Chromium 可执行文件。面板输入同源测试 URL，每行一个。使用临时浏览器上下文，不共享个人登录。不要授权不可信站点或敏感数据。

隔离 DSH Web 实例实际加载插件，经过面板授权、替换、提交、结果检查、插入对话草稿、停止。测试覆盖失败、通过、无法验证，另测重复审批、超时、登录过期、跨站重定向和弹窗。运行时验证需另行授权。收起面板后对话栏仅查询状态和最近步骤，面板重开后可继续审批。渲染测试验证编码、排查、修复和健康验收流程单独打开授权面板。未修改日常用户配置，未重载个人桌面客户端。

## NOCA Lite

WSL2 Ubuntu，NVIDIA NOCA 0.0.2 Linux amd64（Apache-2.0，独立 CLI，不随插件分发）。可用 DSH_SUITE_NOCA_DISTRO 指定发行版，DSH_SUITE_NOCA_PATH 指向 Linux 内的可执行文件。打开「电脑操控」中的「使用 NOCA 虚拟机」，检查 CLI、网关、VM 和 Lite 绑定。初始环境没有网关或测试机。经授权安装 Docker 与 QEMU 后，已实测返回 bound。

仅接受使用明确 IP 地址注册的独立 VM，拒绝主机名、回环地址和 Windows 本机网卡地址。此过滤无法证明 NAT 后的目标身份，仍需管理员确认隔离。只允许专用 Lite 沙箱，目标为 noca://沙箱ID/虚拟机ID。使用语义快照，不调用保存截图的 task view。NOCA 可能保留请求正文。只用非敏感数据。CLI 的终止命令只能指定沙箱，核对会话与终止之间仍有竞争窗口，禁止共享测试沙箱。模拟测试覆盖改绑、外来会话、断连、恢复、超时、重复确认及远端停止未知。待核对状态仅保存在进程内，重启前必须核查远端。

实机测试使用 $env:DSH_SUITE_NOCA_PATH="/home/dell/dsh-noca-control/noca"。设置 DSH_SUITE_TEST_VM 为专用目标后运行 node --test tests/computer-noca.node.test.mjs。默认仅观察并结束会话。另设 DSH_SUITE_TEST_VM_FIXTURE=desktop 时需预先打开仅含名为 DSH fixture desktop 的空白可写文本框的测试窗口。设为 web 时将同目录 vm-fixture.html 放在测试机 127.0.0.1:18480 网站根目录作为 index.html。两种模式均会写入临时测试文本，网页模式还会提交本地表单。测试每 20 毫秒抽查 Windows 前台窗口，期间请勿人工切换。桌面和网页实测均未发现本机前台切换。

## 2026-12-30 专用测试环境

在 WSL2 Ubuntu 26.04 安装 Docker 29.1.3、QEMU 10.2.1 和 Cosign 3.1.7，为 dell 增加 kvm 组。安装期间临时增加的 WSL docker 组成员资格和套接字 ACL 已撤销，安装代理隧道均已关闭。WSL 镜像网络下 OpenShell 启动失败，符合 [上游问题 3842](https://github.com/ai-openshell/openshell/issues/3842)。保留现有网络模式和 seccomp 检查，停止 WSL 中的网关，在独立管理机运行 Docker 和 OpenShell 0.1.4。镜像经 Cosign 验证，控制服务经 NOCA 签名验证。缓存位于 D:\Cache，两个写入层均依赖 noble-server-cloudimg-amd64.img，使用期间不要删除或覆盖该文件。

- 管理机 192.168.246.6，5 GiB。测试桌面 192.168.246.2，4 GiB。均为 Ubuntu 24.04 QEMU/KVM，独立 TAP 网段，无默认路由。只允许管理机向测试机发起 SSH 和 8000 至 8002 端口连接。测试机使用 XFCE 虚拟显示器、GTK 测试窗口及 Chromium。测试机自动登录，管理机使用专用 Secret Service。仅限非敏感测试。专用密钥和密码位于隔离环境，不随插件分发。
- 已自动识别 /home/dell/dsh-noca-control/noca，无需设置环境变量。显式 DSH_SUITE_NOCA_PATH 和 PATH 中的 noca 优先。这个 WSL 包装器通过固定主机密钥的 SSH 调用管理机 NOCA。面板选择 noca://dsh-lite/dsh-test 操作当前 VM 窗口。测试网页可输入 noca://dsh-lite/dsh-test?web=http://127.0.0.1:18480/ 。只支持专用可信回环测试页面，NOCA 浏览器实例可共享配置，不能据此保证任意网页与个人数据隔离。浏览器状态可能附带截图，插件不显示、不写盘、不发送给模型。输入框通过 aria-label 识别，审批后再次检查标签页、网址和元素列表。该接口没有原子锁，禁止并发手工操作。
- GTK 输入框通过 AT-SPI Text 而非 Value 回读，修正后实测成功。浏览器经独立会话验证输入回显、点击、仅提交一次及结果检查，约 105 秒。两种实测都验证重复批准被拒，浏览器会话先清理再终止 Lite。没有用断电或拔网线方式制造故障。
- WSL 内管理脚本 /usr/local/sbin/dsh-noca-start 可用于恢复 TAP 和启动两台机器。启动前确认同名网段及设备未被其他程序占用。冷启动后仍须重新检查凭据、网关、沙箱、服务和前台窗口。未做 WSL 全局重启。

## NOCA 开关和依赖安装

默认关闭，当前宿主的所有对话共享一个开关。设置保存在 DSH_HOME 下的 coding-suite/desktop-mode.json，未设置 DSH_HOME 时使用用户目录下的 .dsh。切换时清除未授权的旧目标。运行、审批、停止或远端未确认终止期间锁定切换。关闭仅允许本机 UIA 和 Playwright，不会关闭或删除测试机。开启后连接失败也不会派发给本机引擎。项目外的编辑器、终端和其他插件不受此开关约束。

开启或手动「重新检查并修复」时，先复用已绑定的环境。在默认 Ubuntu x64 WSL2 内，必要时使用 root 安装 Docker、curl、SSH、Cosign，已配置管理机时补齐 QEMU 和 genisoimage，普通用户安装 NOCA 0.0.2。优先复用 D:\Cache 的缓存并核验 SHA256。已有专用管理机通过受信任的 dsh-noca-start 脚本恢复。外部自定义 CLI 不会触发对其他机器的安装。首次启用 Windows 虚拟化、WSL2、Ubuntu 用户初始化、第三方凭据和新虚拟机绑定仍须由管理员完成。

实测在临时 HOME 从已验证的本地压缩包安装 CLI 并检查版本，已装系统依赖重复检查通过。未在干净 Windows 重新安装整套系统。独立 DSH Web 宿主在未设置 NOCA 路径的情况下，切换到虚拟机、收起再展开、连接、锁定切换并停止，再切回本机完成表单测试。切换持久化、安装失败、重试、越界目标和模型请求通过单元测试。

## 回归与回退

构建、两个客户端校验和执行引擎严格类型检查通过。启用 UI、HOST、WEB、BROWSER、NOCA 的串行全量回归 161 项通过，0 项跳过，1 项失败。Spring7 三个基线文件为工作树 CRLF，转 LF 后哈希均匹配，未改动基线。以 git archive 导出 HEAD 的原始 LF 文件到本任务 tmp，原测试独立运行通过。打包预检含全部 10 个执行端文件，不含测试临时目录。全量运行选用 desktop，另以 web 模式单跑真实表单成功。对真实 Lite 会话模拟传输中断后，核对与取消成功。关闭安装代理后，网关 connected，沙箱 ready，三个服务均就绪，最后一次会话状态 interrupted。隔离 Web 测试目录 tmp 已忽略，未清理，不应分发。

停止并核对任务后设置 DSH_SUITE_WINDOWS、DSH_SUITE_BROWSER 或 DSH_SUITE_NOCA 为 off，重载宿主分别禁用各引擎。DSH_SUITE_DESKTOP=off 禁用整个模块。浏览器与虚拟机仍需 Windows 辅助进程注册紧急停止键。
