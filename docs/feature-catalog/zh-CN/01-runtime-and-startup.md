# 1. 运行形态与启动

[← 返回目录](README.md)

## 1.1 接入方式

- 以 DSH bundle / Cordis 插件形式接入 profile，通过 DSH 启动；推荐使用独立的 `dsh-jing-tui` profile，与 DSH Web 或其他 TUI 同时使用。
- 提供全局 `jing-tui` 命令（`package.json` 的 `bin`），等价于 `dsh --profile dsh-jing-tui`；除启动器自身的 `--help` / `--version` 外，所有参数原样转发给 `dsh --profile dsh-jing-tui`。首次运行若专用 profile 缺失或不完整，会先通过 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 初始化（需要 `pnpm`）再启动。后续启动若已安装的 `dsh-jing-tui` 版本与启动器版本不一致或不可读，会在启动前执行同一插件管理器命令同步 profile 包，并保留 profile 的用户 `cordis.patch.yml`；版本一致时直接启动，不调用插件管理器。`--help` / `--version` 只描述启动器，不初始化也不启动。
- 模型路由、会话存储、凭据和工作区数据都沿用 DSH profile；TUI 自身只保存少量界面偏好与预设/权限默认值。
- 界面文案统一为英文，全部可见文案来自 i18n 消息目录。
- 启动需要可交互 TTY；非 TTY 环境会直接报告错误并退出，而不是进入空白界面。

## 1.2 启动流程

1. 先进入 fullscreen 备用屏并画出界面外壳；输入框暂时禁用提交，编辑器上方的状态行显示 `DSH starting…`。
2. 等待 DSH 运行所需的核心能力（`agents`、`agentLoop`）全部就绪，并打开初始会话；这期间按键仍进入并保留在编辑器（预输入），但不会发送消息或执行命令，App 级快捷键也不生效；启动预算从进入插件起算只有一个 10 秒期限。
3. 就绪后开放输入，状态行显示 `DSH started.`，固定显示约 2 秒后消失。
4. 启动失败时状态行显示 `DSH failed to start` 且不显示空闲快捷键；在 App 可重试的路径中，重试开始时重新显示 `DSH starting…`。
5. 如果核心能力在 10 秒内没有就绪，会列出缺失项并以非零退出码结束；不会留下半可用的输入界面。
6. 正常退出、确认后的 `Ctrl+C` / `Ctrl+D` 退出或插件卸载时，都会恢复主屏幕、光标和终端状态。进程级信号（`SIGINT`/`SIGTERM`）与异常退出由 DSH 宿主 effect/退出流程触发卸载，pi-tui 自身另有 `exit` 兜底；当前默认测试与 PTY 冒烟只实测了终端 `Ctrl+C`，OS 信号路径尚未单独验证，不在此宣称保证。
7. fullscreen 期间，宿主写入 stderr 的日志会改道写入 `$DSH_HOME/logs/dsh-jing-tui.log`（默认 `~/.dsh/logs/dsh-jing-tui.log`），避免日志撕裂画面；日志文件按大小滚动并限制权限。

## 1.3 启动会话与启动参数

- 启动后立即创建并进入一个真实会话；初始会话的 `cwd` 默认取启动时所在目录，也可以由配置指定 `cwd`。
- `jing-tui` 将全部应用参数原样转发给 `dsh --profile dsh-jing-tui`，因此 profile 启动参数与配置语义和直接用 `dsh` 启动该 profile 相同。
- 配置提供 `sessionId` 时，启动会接入正在运行的该会话或恢复磁盘上的该会话。
- 初始会话的状态栏、Agent 预设、技能目录、`@` 文件补全都以这个真实会话为准，不存在“未创建会话的草稿页”。
- 新建或启动的会话会尽量登记到其 `cwd` 对应的已登记工作区；工作区服务晚到时会补登记；登记失败只显示 warning notice，不影响会话可用。

## 1.4 启动 Banner

- 每个进程只在 transcript 顶部显示一次启动 banner，`/new`、`/resume` 和切换会话都不会重复显示。
- 左侧是 13×3 的双色像素风 Jing logo（只在宽度足够时显示），右侧依次为：
  - `dsh-jing-tui v{本包版本} · DSH v{宿主版本}`（宿主版本读不到时显示 `DSH --`）
  - `Terminal UI for DeepSeek Harness.`
- 宽度不足以并排显示 logo 时，隐藏 logo，版本与介绍独占整行并按可用宽度折行；banner 不写入会话记录。

## 1.5 终端呈现基础

- 界面采用深色配色主题，按终端能力使用 truecolor 或 256 色。
- 以 80×24 为最低可用尺寸，120×40 为常用尺寸；终端 resize 时全部区域重新排版，保持焦点与输入内容。
- 宽度计算按终端显示列而非字符数：CJK、emoji、组合字符、宽字符都能正确折行与截断，超宽文本以 `…` 收尾，任何行都不超过终端宽度。
- 外部文本（会话标题、工具输出、错误信息、工作区名、路径、模型名等）在显示前都会清除换行、制表符和会干扰终端的控制序列，只保留正常的 SGR 样式与受信任的内联图片行。

---
