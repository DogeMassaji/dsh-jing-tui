# dsh-jing-tui

[English](README.md)

DSH 的终端前端：把 DSH Agent 的对话、工具调用、审批与提问收进一个 pi-tui 全屏界面。

- 只接 DSH 后端，模型与会话来自 DSH profile
- fullscreen 备用屏；正常退出与插件卸载时恢复终端（进程信号退出由宿主退出流程负责）
- 工具卡状态前缀、步骤三档显示、`/tree` 会话树、跳转最新、审批 / 提问模态、会话工作台、`/model` 与推理强度、`/bg` 后台视图与实时状态点、`/resume` 最近会话、`@` 文件补全
- Todo 清单块与 Present 交付块：Todo 标题为黄色，每个调用过 `todo/write` 的轮次按轮持久保留最新快照（空列表调用也保留头部），当前轮在轮尾原位更新、默认展开并支持点击单块标题或 `ctrl+l` 全部收起/展开；Present 标题为绿色，轮结束后在轮尾（Todo 之前）以 `-` 列表展示本轮交付文件并带 `click to copy` 提示，整行点击复制完整路径
- 命令选择器、审批与提问都在底部 dock 区以模态展开，不再使用居中弹框；`esc` / `ctrl+c` 取消
- Agent 预设切换：内置 Standard / PTC / Minimal / Creator，用户预设可同名覆盖
- 12 种语言语法高亮与 diff 着色
- 长会话增量渲染：10,000 事件后仍只重排尾部
- 英文界面；文案从第一天走 i18n 消息目录

## 环境

- Node `>=24.9.0`（验证环境 `v24.22.3`）
- DSH `0.2.2-rc.5`（已验证版本；升级后需按本文步骤复核预设与宿主接口）
- pi-tui `1.6.1`（固定版本；私有协议/方法集中在 `src/ui/runtime/pi-tui-compat.ts`，升级时复核该兼容层与宿主接口）
- 可交互 TTY

运行时只静态依赖 bundle 自身需要的包；DSH 运行时类型/辅助值不向 `dependencies` 追加第二份宿主包（`@deepseek-ai/dsh-session`、`@deepseek-ai/dsh-attachment` 等 type-only 依赖保持在 `devDependencies`，TUI 所需的少量纯语义在仓库内实现）。`dependencies` 中的 DSH 包仅允许 `cordis.patch.yml` 插入的 `@deepseek-ai/dsh-workspace` 与 `@deepseek-ai/dsh-api-workspace-files`；`preset-host` 的宿主解析是唯一动态例外，由 `pack:check` 白名单校验。`.npmrc` 同时用 `allow-scripts=esbuild` 批准 tsx 依赖的 esbuild postinstall（npm 12 默认阻止依赖安装脚本）；`overrides.undici=8.14.1` 修复 DSH `0.2.2-rc.5` 传递锁定的 `undici@8.11.2` 审计漏洞，不改变 DSH 包版本。

## 构建

```sh
npm install
npm run build
npm test
```

## 安装到独立 profile

推荐使用独立的 `dsh-jing-tui` profile，与 web 或现有 TUI 并行运行。

### 全局命令（推荐）

```sh
npm install -g @deepseek-ai/dsh dsh-jing-tui
jing-tui
```

`jing-tui` 启动独立 profile，并把所有参数原样转发给 `dsh --profile dsh-jing-tui`。首次运行若 profile 缺失或已安装的 bundle 不可读，会先通过 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 初始化 profile（首次安装需要 `pnpm`）。`jing-tui --help` 与 `jing-tui --version` 只描述启动器本身；其余选项和参数全部转发。

### 手动安装 profile

如需显式把 bundle 安装到 profile，先创建 profile 目录：

```sh
mkdir -p ~/.dsh/profiles/dsh-jing-tui
```

`~/.dsh/profiles/dsh-jing-tui/package.json` 至少包含：

```json
{
  "name": "dsh-profile-dsh-jing-tui",
  "private": true,
  "dependencies": {
    "dsh-jing-tui": "0.1.0"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-jing-tui"
      ]
    }
  }
}
```

或者用 DSH 的插件管理器安装 npm 上发布的包：

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

本地开发时可在 profile 清单里使用 `"dsh-jing-tui": "link:/absolute/path/to/dsh-jing-tui"`，或安装本地 tarball：

```sh
npm pack
dsh plugin --profile dsh-jing-tui add ./dsh-jing-tui-0.1.0.tgz
```

安装后确认 `dsh.profile.bundles` 同时列了 `@deepseek-ai/dsh-base` 与 `dsh-jing-tui`。

### 模型配置

TUI 不写死 provider / model。模型路由由 profile 决定；例如：

`~/.dsh/profiles/dsh-jing-tui/cordis.patch.yml`

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

把 provider / model 换成你的 DSH 环境里可用的路由。凭据沿用 `$DSH_HOME/.credentials.yaml` 或环境变量，TUI 不另建登录。

启动硬门只有 `agents` 与 `agentLoop`；其余服务（`commands`、`sessionQuery`、`sessionProjectionCache`、`sessionTitle`、`agentDefaultModel`、`llm`、`tools`、`tokenMeter`、`workspaceFiles`、`workspaceRegistry`、`permissionPresets`、`jingTuiAgentPresets`、`attachments`、`jobs`、`subagents`、`agentTeams` 等）均为可选能力，缺失时对应功能降级为空态、诊断或明确提示，不阻塞启动与主对话。`workspaceFiles`（`@` 补全）由本 bundle 的 patch 挂载 `@deepseek-ai/dsh-api-workspace-files`。

## 启动

```sh
jing-tui
```

`jing-tui` 等价于 `dsh --profile dsh-jing-tui`，两者启动同一个 profile。进入项目目录后启动，启动创建的新会话 `cwd` 取启动时所在目录或配置的 `cwd`；之后 `/new` 继承当前会话 `cwd`（从其他工作区 resume 后仍留在该工作区），`/bg` 的 `ctrl+n` 使用显式选中的工作区，fork/resume 使用各自会话记录。

启动先进入 fullscreen 画出外壳（`DSH starting…`）再等待 `agents`/`agentLoop`，整个启动只有一个从进入插件起算的 10 秒预算；核心能力超时会清理资源、恢复终端与 stderr 后列出缺失项并以非零退出。启动未就绪时键入内容保留在编辑器作为预输入，但不会发送消息或执行命令，App 级快捷键也不生效；启动失败时状态行显示 `DSH failed to start`（不显示空闲快捷键），重试时重新显示 `DSH starting…`。

启动即创建并进入一个真实会话：状态栏、preset、技能目录与 `@` 补全都直接来自这个会话，不再有“无会话”的草稿态。若创建后没有发送任何消息就退出，或在 `/new`、`/resume`、`/bg` 新建/切换时被替换，这条未使用的会话会在句柄释放后自动删除（判据：零 turn、无消息、无标题，只含 permission/preset 等自动事件）；删除失败只记日志，不阻断退出。崩溃或强杀留下的残留不会自动扫描，继续用 `npm run prune` 清理。运行期间这条空会话对其他客户端（web / dsh-tui）可见，退出后消失。启动与新建的会话会在后台有界地 best-effort 登记到其 cwd 对应的已登记工作区（`attachSession`），不阻塞启动、切换和退出；本进程创建且未使用的会话被回收时同步移除登记（`detachSession`），避免工作区留下幽灵条目；工作区服务晚到或登记失败只提示，不影响会话可用。

fullscreen 期间宿主写入 stderr 的日志会改道到 `$DSH_HOME/logs/dsh-jing-tui.log`，避免撕裂画面；退出或卸载时只由仍持有 wrapper 的当前激活代次恢复 stderr/终端。

### 快捷键

| 键 | 行为 |
|---|---|
| `enter` | 发送 |
| `ctrl+j` | 换行 |
| `ctrl+v` | 读取系统剪贴板：图片进入待发送附件，文件路径 / 文本插入编辑器 |
| `tab` / `shift+tab` | 输入框为空、无弹层且无待发送图片时，按 `/resume` 固定顺序快速切换下一个 / 上一个会话（跳过当前会话并在首尾回绕）；非空输入时 `tab` 保留补全语义，有待发送图片时 `shift+tab` 进入附件条 |
| `shift+tab` | 有待发送图片时进入附件条；`↑` / `↓` 选择图片，`backspace` / `delete` 删除，`shift+tab` / `esc` 返回编辑器 |
| `ctrl+z` | 撤销最新一条尚未发送的插话 / 排队消息 |
| `↑` / `↓` | 历史 / 模态内选择 / 附件条内选择图片 |
| `ctrl+t` | 展开 / 折叠 thinking（同时写入设置） |
| `ctrl+o` | 展开 / 折叠工具输出（同时写入设置） |
| `ctrl+e` | 切换最近一轮的步骤收起 / 展开（编辑器为空时；不写入设置） |
| `ctrl+l` | 切换所有当前显示的 Todo 清单块收起 / 展开（编辑器为空时；不写入设置） |
| `ctrl+end` | 回到底部并恢复跟随；离开底部时在 transcript 底部行居中叠加整条 `You` 样式的 `↓ Jump to latest · ctrl+end` 徽标（只覆盖徽标自身列，其余内容保留） |
| `ctrl+c` | 模态打开时取消；主界面有文本时清空文本，无文本有待发送图片时清空图片；无文本/图片时进入退出流程（存在输入或工作中的 agent 时首次按下提示再按一次，2 秒内再按 `ctrl+c` 才退出） |
| `ctrl+q` | 主界面无弹层时：从已进入的子代理返回直接父 agent；根会话仅提示 |
| `ctrl+d` | 退出键；存在输入（文本/待发送图片）或当前/其他工作区有 agent 正在工作（含当前 running 子代理）时首次按下显示提示并需 2 秒内再按一次才退出，否则直接退出 |
| `esc` | 优先服务当前打开的弹层（含审批、提问）或 `/` / `@` 自动补全列表：关闭它们且不中断 agent；仅当无弹层、无补全列表且主界面编辑器中当前 agent 正在运行/取消/压缩时中断当前 agent（保留输入文本，适用于子代理）；空闲时保留双击分支语义 |
| `←` / `→` | `/tree` 内收起 / 展开步骤；`↑` / `↓` 移动，`enter` 跳转 |
| `pgup` / `pgdn` | 滚动 transcript |
| `alt+h` | `@` 补全时切换隐藏 / ignored 文件 |

`ctrl+v` 把剪贴板图片放进 editor 上方的待发送附件条（最多 4 张）；enter 时经 `ctx.attachments` 准入，作为 `ImageBlock` 直接随用户消息发送，模型不需要再调用 `read_image`。从文件管理器复制的图片文件也按同样方式处理，不会把原始路径写入编辑器；没有附件存储时复制到匿名临时路径 `jing-clipboard-<uuid>.<ext>`，非图片文件仍按每行一个路径插入。附件条每张图一行编号；按 `shift+tab` 进入附件条后可用 `↑` / `↓` 选择、`backspace` / `delete` 删除，`shift+tab` / `esc` 返回编辑器。Kitty 终端在附件条聚焦时显示每张图最大 20 列 × 3 行的缩略图，其他终端和图片读取失败时回退为编号文字列表。图片在支持 Kitty graphics 的终端（Ghostty、Kitty、WezTerm 等）内联显示，用户消息和工具结果都适用。`pi-tui` 在全屏模式下会主动关闭 iTerm2 图片，iTerm2、tmux、screen 与不支持内联图的终端回退为 `[Image: …]` 文本。

`ctrl+end` 的徽标与 `Jump to latest` 共用同一 `You` 标签背景，居中叠加在 transcript 底部行，仅替换徽标自身覆盖的列，行的其余部分继续显示背后的内容；超宽时在徽标内部截断并保留 `…` 的背景，颜色关闭时退化为普通文本。

transcript 区支持以下鼠标左键操作（不抢编辑器焦点，不写入会话 / 默认值）：

- 点击任意已结束轮的 `▸ Show steps (N)` / `▾ Hide steps (N)` 整行，展开 / 收起该轮步骤组（与 `ctrl+e`、`/tree` 共用 per-turn 临时状态，不写 `steps view`）。没有用户输入的轮（例如合成轮或恢复出的轮）同样在轮首显示这行收起行并支持点击。展开后，在展开内容末尾、轮尾行之前还会显示一行可点击的 `▴ Hide steps (N)`（三角形朝上；` · ctrl+e` 提示与顶部行同样只在最近一个已结束轮出现）。
- 点击思考块标题行或根工具卡标题行，临时切换该条正文的展开 / 收起；标题行尾分别带弱色 ` · ctrl+t` / ` · ctrl+o` 提示，PTC 子调用行不带 `ctrl+o` 提示；`always fold` 下进行中的当前展示步骤因强制只显示标题行而不显示这两个提示（`esc interrupt` 仍可中断）。单条点击 override 优先于全局 `thinking view` / `tools view`，全局 `ctrl+t` / `ctrl+o`、`/settings` 修改或切换会话 / `/new` 时清空。`fold` 模式下进行中的当前步骤仍强制只显示标题，点击不会绕过。
- 普通终端中，鼠标移入 `You` / `Assistant` 对应的整块文本内容时，标签行才显示 `[copy]` 且在该块内移动不会闪烁；点击 `[copy]` 复制该标签对应的纯文本正文（Assistant 连续正文按空行连接；不含 thinking / 工具输出 / notice / 时间 / 标签，也不复制图片二进制）；成功 / 失败在 transcript 底部居中显示 `Copied` / `Copy failed` 徽标（仅覆盖徽标自身列；离开底部显示 `Jump to latest` 时位于其上方并隔一个空行）；拖选文字自动复制也使用同一样式并统一显示 `Copied`。鼠标离开文本 / transcript 后保留 2 秒再隐藏；`tmux` / `zellij` / `screen` 没有悬停移动事件，`[copy]` 在这些环境回退为常显。
- Todo 标题为黄色；点击某个 Todo 清单块标题行整行只切换该块的折叠 / 展开；编辑器为空时按 `ctrl+l` 在全部收起 / 全部展开间切换所有当前显示的 Todo 块。所有块默认展开，折叠状态是当前会话的临时视图状态，不写入设置或会话，切换会话 / `/new` 后恢复默认展开，清单条目本身不可点击。
- Present 交付块标题显示 `◆ Presented files (N) · click to copy`（`◆` 与标题为绿色、复制提示走 i18n），文件以 `-` 列表显示且文件名为强调色；点击任意文件行整行（含 `-` 前缀），复制该文件的完整绝对路径（不是显示用的 `~` 缩短路径）；成功 / 失败沿用 `Copied` / `Copy failed` 瞬时反馈，不抢编辑器焦点，也不写会话或设置；块标题与其他行不触发复制。
- 点击正文 / 输出 / 空白处不触发折叠，拖选、双击选词、滚轮和滚动条保持原有行为；终端不支持鼠标时仍可使用 `ctrl+e` / `ctrl+l` / `ctrl+o` / `ctrl+t` 与 `/tree`。

如果当前 profile 没有挂载 attachment store，粘贴图片会回退到 pi 的临时路径方案：写入 `os.tmpdir()/jing-clipboard-*.png` 并插入路径，由模型调用 `read_image`。

`/bg` 的 `Workspace` 标签是一棵单列可折叠树：工作区是父行（`▸` / `▾`），会话缩进为子行；`←` / `→` 收起 / 展开（`→` 在已展开工作区上进入第一个会话，`←` 在会话行上回到父工作区），`↑` / `↓` 移动，`enter` 只在会话行打开会话，`ctrl+n` 在光标所在工作区（或会话所属工作区）新建会话，`ctrl+r` 按行类型重命名工作区 / 会话（会话行只对当前会话生效），`ctrl+d` 归档 / 取消归档会话，`ctrl+p` 置顶 / 取消置顶，`alt+n` 登记新工作区，`alt+d` 移除工作区登记，`alt+a` 显示 / 隐藏归档会话，`tab` / `shift+tab` 仍切换 `Workspace` / `Jobs` / `Subagents` / `Team` 标签，标签栏紧贴 `Background` 标题右侧并以竖线 `│` 分隔；底部提示始终显示（`f1` 不再隐藏提示）。检索仅匹配会话标题（不区分大小写），不匹配工作区标题 / 路径或会话 id；打开标签时自动展开当前工作区并选中当前会话。当前工作区与会话在标题后用 `[current]` 标记（窄屏不会被长路径截掉）；未登记目录用 `(unregistered)`。

### 命令

`/new`、`/resume`、`/model`、`/provider`、`/effort`、`/bg`、`/tree`、`/jobs`、`/team`、`/subagents`、`/parent`、`/permission`、`/preset`、`/settings`、`/rename <title>`、`/compact`、`/help`、`/quit`。`/help` 打开可滚动的快捷键帮助弹层，按场景分区列出全部键盘快捷键（不列命令、技能或鼠标操作），`↑`/`↓` 滚动、`PgUp`/`PgDn` 翻页、`esc` 关闭。`/compact` 与已注册的 DSH 远端命令交给 DSH 命令服务；本地命令优先。`/compact` 压缩期间状态行显示 `Compacting context… · esc interrupt`，按 `esc` 可取消压缩。不匹配本地命令或远端命令的 `/` 行会作为普通消息发给 Agent，而不是报「未知命令」——用户调用技能（`~/.dsh/skills/` 等技能根目录中的 `SKILL.md`）就是靠这条通道：`/dev`、`/rush` 这类行由 `dsh-tool-skill` 的用户手势注入技能，并非 DSH 命令。`/new` 会立即创建下一条会话并把当前会话按需 park 或释放（运行中的 turn、job 或 subagent 都会让旧会话驻留；不驻留的切换 / 退出会先 drain 子代理树，drain 失败只记日志、不阻断切换 / 退出），新会话重置为全局默认。`/` 补全会列出 agent 作用域的 user-invocable 技能（`ctx.skills`，含 `~/.dsh/skills/`、项目 `.dsh/skills/` 与内置技能），以 `/name` 形式补全；会话启动后立即可用，技能发现失败时静默保留上一份列表，不影响命令补全。`/permission` 与 `/preset` 无参时打开 dock 列表，输入可过滤，方向键选择、enter 应用到当前会话、esc 取消；带参时直接切换。`/settings` 打开设置列表：输入检索，`↑`/`↓` 选项，`←`/`→` 直接改 `steps view` / `thinking view` / `tools view` / `send while running` 并立即持久化，提示区解释当前项与取值；`ctrl+t` / `ctrl+o` 的会话内切换也会写入同一份设置。`steps view` 支持 `after turn`（默认，轮结束收起）、`always fold`（进行中只留一行）与 `always show`（始终逐条显示）。`send while running` 默认 `interject`：运行中的输入在下一个步骤边界插话；切到 `queue` 则排到下一轮。待发送消息会在 transcript 中显示 `Interjection` / `Queued · pending` 状态条，按 `ctrl+z` 撤销最新一条；消息被 DSH 消费后状态条消失。

`/provider` 先选 provider、再选该 provider 下的模型与 effort，选择结果同时写入全局默认（编辑 Base URL 保留原始 query，手工模型输入与发现模型共用 256 字符/1000 条上限，多 flow 删除清理该 route 全部 OAuth 记录）；`/logout` 在 flow 登录中时先取消并等待收敛再删记录，超时不删除并提示；`/effort` 只改当前模型的推理强度，并持久化为全局默认。`/bg` 打开后台视图（workspace 可写，jobs / team 只读，subagents 可进入子代理）：workspace 标签是单列可折叠树，接入 DSH 原生工作区注册表（与 web 共用同一份数据），支持工作区重命名、登记已有目录、移除登记，以及会话打开、在光标所在工作区新建会话、归档 / 取消归档、置顶 / 取消置顶；检索仅覆盖会话名（不区分大小写），不匹配工作区名 / 路径或会话 id，打开时自动展开当前工作区并选中当前会话；`/jobs`、`/team` 与 `/subagents` 复用同一视图并直接落在对应标签。归档只把会话从列表隐藏，不删除日志；物理删除会话与跨工作区移动会话不提供。

`jobs` 与 `team` 是两个不同来源：`jobs` 合并 DSH 的内存 registry 与当前会话 append-only 日志里的 `job/registered` / `job/settled`。live 行以 `ctx.jobs.list(sessionId)` 的状态与 progress 为准；registry 在 owner dispose 时丢弃的已结束行从日志恢复，所以切走再切回、或退出后用 `/resume` 回到同一会话，仍能看到这些历史行。日志只保留 `owner` 等于当前会话的事件，fork 复制来的父会话 job 不显示，同一 jobId 只显示一行。普通前台 bash 调用会被 DSH 临时注册为 job，但 dock 与 `/bg` 历史都会按 tool result 过滤掉；只有 `run_in_background` 或超时转后台（promoted）的 bash 才显示。行内显示 id、状态、label、progress / detail，行尾弱色显示时间：running 显示已运行时长，已结束行显示完成时间，只有 registered、没有 settled 的记录显示 `interrupted`（红点），不会伪装成 running。`/jobs` 不显示 job 输出；列表不设条数上限，用 `↑` / `↓`、`pgup` / `pgdn` 与 `(n/N)` pager 浏览，检索同时匹配 id、label 与时间文本。`team` 读取 Agent Teams 的任务板，只有该会话启用 Team 模式后才有数据。`subagents` 读取当前会话的持久子代理目录，显示全部后代与 durable 的 completed / failed 结果；dock 只用本进程观察到的状态，不合并这份 durable 历史。列表本身只读，但选中 `child` 行按 `enter`（提示为小写 `enter open`）可进入子代理会话：运行中/驻留子代理只借用宿主 live Agent；冷子代理通过只读历史快照打开，不调用通用 `agents.resume` 或创建新 Agent。进入后主界面显示子代理路径（如 `reviewer/checker`），底部提示 `ctrl+q parent · /parent`（运行中为 `ctrl+q parent · /parent · esc interrupt`，按 `esc` 中断当前子代理并保留草稿）：无弹层时按 `ctrl+q` 或随时输入 `/parent` 返回直接父 agent；嵌套子代理按目录血缘逐层返回，普通会话切换（`/new`、`/resume`、`/fork`、`/bg` workspace 打开会话等）成功后清空返回链。`one-shot` 与未知模式只读：可查看完整历史，但发送被拦截并保留草稿，不触发任何 Agent/子代理写入或中断接口；`continuable` 子代理允许发送文本，经 DSH 子代理续聊入口投递（`interject` 映射为 `steer`，`queue` 映射为 `queue`），冷子代理首次续聊被接受后重绑 live 视图；子代理续聊暂不支持图片/文件附件，会给出明确提示。进入/退出子代理沿用普通会话切换的 park、交互归属与失败回滚语义：父会话挂起的 approval/question 不会带到子代理界面，父会话仍有运行中子代理时保持驻留，退出只 detach 借用的子代理、不 dispose/drain 子代理树。

`/resume` 列出**成功访问过**的会话（最多保留 20 条，访问历史持久化在 jing-tui defaults，重启后保留），跨工作区；展示顺序固定：工作区按显示名升序（忽略大小写，同名按 cwd 路径），同一工作区内按创建时间倒序（新→旧），当前会话保留 `[current]` 标记但不置顶。不会列出从未访问过的会话；已归档会话不出现在列表与快速切换中（当前会话除外），取消归档后恢复显示且访问历史保留。输入框为空、无弹层且无待发送图片时，`tab` / `shift+tab` 按这套固定顺序快速切换下一个 / 上一个会话（跳过当前会话并在首尾回绕），走与 `/resume` 相同的切换事务。

`/bg` 四标签的每一行前置静态状态点（`/resume` 的会话行沿用同一套绿 / 黄 / 红）：绿色 = 最后一次 turn 正常 `completed`；黄色 = 正在工作（session / job running、Team `in_progress`、subagent running）或排队 / 未开始（如 Team `pending`）；红色 = 被取消 / 打断 / 报错等非正常结束（含 `blocked`、`max-tokens`，job 的 `killed` / `failed` / `interrupted`）；空列 = 从未运行、没有结果或不在本进程内的冷会话。所有黄点都不闪烁。`/bg` 的 workspace 点取子会话的最坏状态（红 > 黄 > 绿）。dock 第二行的 `jobs(...)` 统计当前进程 registry 里的 job：completed 绿、running / stopping 黄、failed / killed 红；registry 被 owner dispose 或进程重启后为空，历史只留在 `/bg`，不点亮 dock。`subagents(...)` 同样使用本进程 `SessionStatusStore` 的结果：completed / failed 在会话存活期间保留绿 / 红，重启后冷子代理没有状态，组隐藏。dock 在 job 的 registered / stopping / settled / removed 事件后重算，不依赖 turn 状态迁移，也不因 output / progress 事件重算。会话状态由进程内 `agent/status` 与 `session/event` 实时推送；jobs / subagents / team 在存在运行中行时每秒重读当前标签，结束后停表。其它 DSH 进程里的会话不会显示实时状态。

`/tree` 打开当前会话树：默认只显示用户输入与模型输出，`→` 展开该轮的思考 / 工具 / notice，`←` 收起；`enter` 跳到 transcript，目标被步骤组、工具正文或思考正文折叠时会先展开。树是打开时的快照，不做实时刷新，也不显示 fork/分支。

`/model` 同时选择模型与推理强度（effort）；有推理等级的模型必须选一个具体 effort，不再提供 `default` 选项。model 的全局默认**没有初始值**：首次使用时仍按部署默认模型运行，选择一次 model+effort 后才写入全局默认并标记 `(default)`。状态栏第一行左侧是 `workspace · session · git branch`（工作区使用主题蓝色），右侧是 `permission · preset`，第二行是 `model · effort · ctx · tok/s`；`ctx` 显示上下文占用，`tok/s` 在流式输出时按最近 2 秒窗口实时估算；同一会话内一旦产生速率就保留最后一次有效值（暂停、换轮都不清零），切换或重新进入会话后重置为 `-- tok/s`。effort 显示实际生效值（用户未固定时取模型 adapter 的默认值，仅用于显示，不写成默认）。

### 全局默认

`preset`、`permission`、`model+effort` 都有全局默认，新会话按默认值创建：

- `/preset` 与 `/permission` 列表里，`[current]` 表示当前会话值，`(default)` 表示全局默认；enter 应用到当前会话，shift+enter 把它设为全局默认（不改变当前会话）。
- 初始默认是 preset `standard`、permission `workspace-write`；两者持久化在 `$DSH_HOME/dsh-jing-tui.defaults.json`（默认 `~/.dsh/dsh-jing-tui.defaults.json`）。多进程共享该文件：写入经跨进程文件锁重读并按字段合并（保留未知顶层与 `settings` 嵌套字段），唯一临时文件原子替换；不同字段并发均保留，同字段并发后获取锁者胜，锁超时/陈旧锁可恢复，写入失败只提示。
- `steps view` / `thinking view` / `tools view` 存在同一文件的 `settings` 字段：`steps view` 初始 `afterTurn`，两个 view 初始 `fold`；`/settings`、`ctrl+e`（临时）、`ctrl+t` / `ctrl+o` 与鼠标点击标题行产生的临时 override 共用这套显示状态；单条点击 override 不持久化，全局设置变化或切换会话时清空。
- `send while running` 存在同一 `settings` 字段，初始 `interject`；可选 `queue`。它只影响 Agent 运行中的提交，空闲时仍按普通轮发送。
- `model+effort` 走 DSH 的全局默认模型设置，但没有初始默认；选择模型时强制选 effort，所选即默认，之后模型列表与 effort 步骤会标 `(default)`。

### 权限预设

`/permission` 打开权限列表：主词条后带 `[current]`，全局默认项带 `(default)`；enter 应用、shift+enter 设默认。仅实验性的 `auto` 会再弹一次风险确认，且不能设为默认（它只对当前会话生效）；`danger-full-access` 直接生效。`/permission <预设>` 直接切换，不再确认。权限预设由部署配置（sandbox 模式 + approval 策略成组），jing-tui 只读取 DSH 权限服务发布的目录；服务缺席时回退到远程 `/permission` 命令。

### Agent 预设

内置四套 DSH 官方预设：Standard（`standard`）、PTC（`ptc`）、Minimal（`minimal`）、Creator（`cordis`）。新会话按全局默认（初始 `standard`）装配；`/preset` 打开列表，当前组合预设后带 `[current]`、全局默认带 `(default)`；enter 切换当前会话，shift+enter 设默认；装配失败的预设光标可停留、原因显示在底部提示条，但不能回车切换。切换只允许在会话首个 turn 开始前进行，已经对话后列表仍可查看但不可选，仍可用 shift+enter 修改默认，先 `/new` 应用到当前会话。

#### 自定义预设

用户预设放在 `$DSH_HOME/.agent-presets/<id>/`（默认 `~/.dsh/.agent-presets/<id>/`），id 只能用小写字母、数字和连字符：

```
~/.dsh/.agent-presets/my-mode/
├── preset.yml          # 展示元数据
└── agent.cordis.yml    # Cordis 入口列表（顶层数组）
```

`preset.yml` 可省略字段，但至少推荐 `name`：

```yaml
name: My mode
description: What this mode is for.
order: 10
```

`agent.cordis.yml` 是 Cordis 入口列表，不是 patch；每行是一个插件声明，允许 `!!js` 表达式：

```yaml
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: You are a coding agent.
- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'
```

与内置预设同 id 时用户目录优先（例如 `~/.dsh/.agent-presets/standard/` 覆盖内置 Standard）。预设行从宿主 DSH 安装目录解析，`name` 直接写 `@deepseek-ai/*` 包名即可；jing-tui 不安装第二份 DSH 包。用户目录里的 `!!js` 表达式会被执行，等同本地配置信任模型，只放自己信任的文件。

#### 与上游预设数据同步

`presets/<id>/agent.cordis.yml` 从本机 DSH 安装的 `dsh-web-app/presets/<id>.patch.yml` 的 `config.plugins` 原样抽取（当前目标 DSH `0.2.2-rc.5`）。升级 DSH 后按下面步骤重新生成并核对 diff：

```sh
INST="$(npm root -g)/@deepseek-ai/dsh" node --input-type=module -e '
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
const require = createRequire(process.env.INST + "/package.json")
const yaml = await import(require.resolve("js-yaml"))
const { entryListSchema } = await import(require.resolve("@deepseek-ai/cordis-plugin-include"))
const id = process.argv[1]
const patch = yaml.load(readFileSync(`${process.env.INST}/node_modules/@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`, "utf8"), { schema: entryListSchema })
process.stdout.write(yaml.dump(patch[0].insert[0].config.plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 }))
' standard
```

把输出覆盖到 `presets/standard/agent.cordis.yml`（保留文件头的来源注释），再对 `ptc` / `minimal` / `cordis` 重复。`preset.yml` 的英文名与描述取自 `dsh-client-ui-agent-preset/src/client/locales.ts` 的 `presetStandardName` 等条目。核对后跑 `npm run typecheck && npm test`。

### `@` 文件补全

在 token 起始输入 `@`，继续输入作为查询；`↑/↓` 选择，`tab` / `enter` 接受，`esc` 关闭。只插入相对路径，不读取文件内容；文件接受后自动补一个空格，目录追加 `/` 并立即展开下一级，也可在 `@` token 上按 `tab` 重新触发补全。列表返回当前目录或搜索的全部匹配（受 DSH 服务上限约束），超出可见行时用 `↑` / `↓` 滚动。默认遵守 ignore 且隐藏隐藏文件；`alt+h` 切换为包含隐藏与 ignored 路径。目录列举本身不带 ignore 过滤，键入路径时按 ignore 搜索。`@ ` 这类纯空白 token 按普通文本处理，不触发搜索。数据来自本 bundle 挂载的 `workspaceFiles` 服务（`@deepseek-ai/dsh-api-workspace-files`）；混合 profile 已挂载官方 `workspace-files` 行时复用该行。服务晚于 App 构造就绪时，补全会在服务可用后自动恢复，不会整个会话保持降级。

### 语法高亮

fenced code block 按语言高亮：TypeScript / JavaScript / JSON / Python / Go / Rust / Bash / SQL / Markdown / YAML / HTML / CSS，以及 diff。未知语言回退普通等宽文本；高亮只改颜色，不改变可见宽度。

## 卸载

从 profile 的依赖里移除 `dsh-jing-tui`，并从 `dsh.profile.bundles` 删除同名条目，然后删除该 profile 的 lock / `node_modules` 中对应包。若安装过全局启动命令，另用 `npm uninstall -g dsh-jing-tui` 卸载。TUI 不修改 DSH 源码，不留下 patch。

## 边界

不做 regular / inline 模式、多窗口、多根会话并行、Mermaid / LaTeX、语音、物理删除会话与跨工作区移动会话、rewind / export、`!` shell、启动动画、第三方 TUI 插件 API、多后端登录。完整行为基线与架构摘要见 [`docs/feature-catalog/`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md)，视觉样式规范见 [`docs/visual-style-guide/`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/zh-CN/README.md)。

## 质量基线（P0，2026-12-19）

- 基线起点：初始 HEAD `ae8c2a2`（P0 实施前；SPEC 提交为 `7cb6d5a`）；验证环境 Node `v24.22.3`、npm `12.2.3`、DSH `0.2.2-rc.5`、pi-tui `1.6.1`。
- P0 前：`npm run typecheck` 仅覆盖 `src`；`npm test` 1,106 用例（1,105 pass / 1 skip），带 7 条 YAML `!!js` 告警与 1 条 `MaxListenersExceededWarning`；测试/脚本严格类型检查 140 个错误（36 个测试文件）；`dist` 含陈旧 `ui/hint-bar`，且 `dist/dsh/runtime.js` 运行时依赖未声明的宿主包；lockfile 指向镜像源；无 lint/format/CI。
- P0 后：`npm run typecheck` 覆盖 `src`、`test`、`scripts` 全绿；`npm test` 1,125 用例全绿（0 fail / 0 skip / 无未预期告警）；`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全绿（tarball 解包后最小依赖解析通过）；`npm ci` 可从官方源复现；`dist/**/*.js` 无静态宿主包 import；支持矩阵统一为 Node `>=24.9.0` 与已验证 DSH `0.2.2-rc.5`。
## 质量基线（P1，2026-12-19）

- P1 后：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全绿；`npm test` 1,206 用例（1,206 pass / 0 fail / 0 skip，约 8.4 秒），无未预期告警。
- 可靠性新增：外壳先行+从 apply 起算的单一 10 秒启动预算、仅 `agents`/`agentLoop` 硬门与可选能力降级矩阵、激活代次与终端/stderr 所有权租约、统一 App teardown 与幂等 shutdown、jobs 异常保守驻留、公共弹层外部文本清洗、Provider/凭证边界快修、defaults 跨进程锁内合并、五入口新会话 cwd 纯决策、启动预输入保留且禁提交、preset-host 取消与 fiber 清理、剪贴板后端可注入契约测试。

- Biome 规则按范围豁免：`test/**` 关闭 `noNonNullAssertion`（存量测试断言）、`noAdjacentSpacesInRegex`（测试对对齐空格的断言）；`src/**` 与 `test/**` 关闭 `noControlCharactersInRegex`（终端控制序列解析与 ANSI 断言领域）；`scripts/**` 不受这些豁免影响。

## 质量基线（P5，2026-12-20）

- P5 后：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check` 全部退出码 0；`npm test` 1,491 用例全部通过（0 fail / 0 skip / 0 cancel / 0 todo，约 7.4 秒），无未预期告警。验证环境 Node `v24.22.3`、npm `12.2.3`、DSH `0.2.2-rc.5`、pi-tui `1.6.1`。
- 测试组织：无头 e2e 按域拆为 `app-e2e-core/models/background/media`（共 62 个旅程）并共享 `test/harness/app-harness.ts`；L6 基准测试移至 `test/l6/`（`npm run test:bench`），默认测试不包含 live/L6/bench、网络、真实终端或本机绝对路径依赖。
- pi-tui 私有协议/方法集中在 `src/ui/runtime/pi-tui-compat.ts`（能力探测+诊断降级），并由 `npm run arch:check` 静态守卫；架构与所有权摘要见 [`功能目录`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md) §15。
- opt-in 实测：`DSH_TUI_REAL_DSH=1 npm run test:contract` 与 `DSH_TUI_PTY_SMOKE=1 npm run test:smoke` 在本机通过（隔离 `DSH_HOME`、临时 profile、tmux 3.8），未在远程 GitHub Actions 执行；Provider live 联网测试保持 opt-in 且本轮未运行。`.github/workflows/smoke.yml` 已在 push/pull_request 与手动触发上执行这两个入口。

## 质量基线（2026-12-21 架构审查修复）

- 默认门禁全绿：`typecheck`、`lint`、`format:check`、`arch:check`、`pack:check` 退出码 0；`npm test` 1,564 用例全部通过（0 fail / 0 skip / 无未预期告警），真实 DSH contract 与 profile/PTY 冒烟本机各 1 项通过。
- 修复覆盖外部剪贴板/弹层 marker 安全边界、Provider 回滚 CAS/已知 secret 集合脱敏/实时登出、borrowed 会话与重叠激活/迟到句柄所有权、workspace attach 后台化、水合分块让出、Windows 回收 fail-closed、平台锁/隔离区、打包动态白名单与 CI 门禁。

## 手工验收清单

自动化测试覆盖 80×24 / 120×40 的渲染与 resize，但以下项需在真实终端执行并记录：

1. `tmux` 内缩放：80×24 ↔ 120×40 各 10 次，确认焦点与输入不丢。
2. 真实 IME：中文组合输入 `@文件` 与普通消息，确认不丢字、不误发送。
3. 2 小时 soak：3 个子代理 + 多次工具调用 + `/model` 切换，观察输入回显、RSS 与退出恢复。

## 开发

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run lint
npm run format:check
npm run arch:check
npm run pack:check
```

项目总览、完整行为基线与架构摘要见 [`功能目录`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md)，视觉样式规范见 [`视觉样式规范`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/zh-CN/README.md)。

`npm run clean` 清空 `dist`；`npm run prepack` 在打包前自动 clean+build；`npm run pack:check` 校验 `dist` 外部 import 分类、tarball 文件列表与陈旧产物，并解包 tarball 在最小依赖环境中解析全部运行时 import。`npm test` 默认离线且拒绝未预期的运行时告警（listener 泄漏、YAML 解析告警等）。

测试使用 fake Terminal 与 fake DSH 服务，不需要真实终端、真实模型或网络。默认 `npm test` 只发现顶层 `test/*.test.ts`，不包含 `test/live/**`、`test/l6/**` 与 bench 脚本。按需的独立入口：

```sh
# L6 墙钟/内存趋势（不是默认门禁）
npm run test:bench
npx tsx scripts/bench-resume.ts --synthetic 1000

# opt-in 真实 DSH host 契约（需已安装 dsh 0.2.2-rc.5 并先构建）
DSH_TUI_REAL_DSH=1 npm run test:contract

# opt-in 真实 profile/PTY 启动退出冒烟（需 dsh、tmux 与构建产物；使用隔离 DSH_HOME）
DSH_TUI_PTY_SMOKE=1 npm run test:smoke

# 需要联网验证 Provider 端点时显式运行（30 秒超时，opt-in 未开启或 key 为空不发请求）
DSH_TUI_PROVIDER_LIVE=1 DEEPSEEK_API_KEY=... npm run test:live
```

`test:contract`/`test:smoke` 未开启对应环境变量时显式跳过、不联网、不启动真实终端或 profile；开启后缺少前置工具会明确失败。已验证 Node/DSH/pi-tui 组合与升级核对项见 [`功能目录`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md) §15.4。

### 清理历史空会话

旧版本在启动与 `/new` 时会立即落盘一个零 turn 会话。需要清理时运行（默认 dry-run，只列不删）：

```sh
npm run prune -- --dry-run
npm run prune -- --yes
```

`--cwd <path>` 指定 workspace（默认当前目录），`--all` 扫描全部 workspace。已命名、有消息/轮次、子代理、目录含额外文件、写锁被占用或无法确认的会话都会跳过；脚本只随仓库提供，不随 npm 包发布。

## License

[MIT](LICENSE)
