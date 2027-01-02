# DSH v0.2.3-alpha.3 版本改动与实现状态

> Date: 2026-12-31 | Status: draft
> 来源：[DSH v0.2.3-alpha.3 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.3-alpha.3)；对比：[v0.2.3-alpha.2...v0.2.3-alpha.3](https://github.com/deepseek-ai/deepseek-harness/compare/dsh-v0.2.3-alpha.2...dsh-v0.2.3-alpha.3)；本系列上一版本：[dsh-v0.2.3-alpha.2.md](./dsh-v0.2.3-alpha.2.md)

---

## 结论与判定口径

`v0.2.3-alpha.3` 官方发布说明共 63 条（新增功能 5 条、体验优化 14 条、问题修复 21 条、其他变更 23 条），本文按官方顺序逐条核对，拆分混合条目后共 71 行。核对基于隔离安装的 `dsh-0.2.3-alpha.3` 包源码/README、本机 `dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev --dump-config` 输出和当前 TUI 代码。当前分支已完成 DSH 依赖与 Cordis 基线对齐、内置预设与 TUI bundle 组合迁移、README/功能目录/CI 版本同步，并通过隔离 alpha.3 的 contract 与 PTY smoke 验收；TUI 功能缺口仍需后续实现。

本版本升级的当前状态如下：

- **alpha.3 兼容性迁移已完成**：`package.json`/`package-lock.json` 全部 `@deepseek-ai/dsh-*` 已升级到 `0.2.3-alpha.3`，`@deepseek-ai/cordis` 4.2.1 与宿主一致；`presets/{standard,ptc,cordis}` 已移除 `tool-fs.applyPatch: false`（4.1）；`standard`/`ptc` 已迁移为挂载 `dsh-tool-document`，`cordis.patch.yml` 补齐 `office-kit`、`skill-office` 宿主行（4.12.1）；`ptc` 已迁移到 `dsh-tool-registry-ptc`（4.18、4.19）；`cordis.patch.yml` 已移除 alpha.3 删除的 `@deepseek-ai/dsh-tool-cordis/host` 行（4.8.1）。对应测试、README、功能目录与 CI smoke 已同步到 `0.2.3-alpha.3`。
- **TUI 不做项**：交付/重试/工具行统一显示与查看（2.6.1.2）、复制当前会话 ID 入口（2.10）、`@` 插件引用查找与展示（2.12）均按不做处理，保持现状。
- **部分完成 / 待运行态验收**：待办提醒宿主已支持但 TUI 无开启入口（2.9）；PTC 新交互未适配（2.7）；`apply_patch`、Office 文档工具与 PTC 新注册表已完成预设、组合与展示契约迁移，但未做真实模型/Office/PTC 会话运行验收（4.1、4.12.1、4.18）；若干宿主继承修复已核对源码但未做 alpha.3 实机验收（3.x、4.7、4.16 等）。
- **实验性与非 TUI 场景**：13 条实验性条目统一标 🧪 且 ⏸️（见下表）；Web/Desktop 专属 UI、SDK/Desktop 专属组合及可选能力未接入的条目按 ⏸️ 处理。

状态口径：

- ✅ 已完成：本项目代码/配置/测试/验收完成，或已核对宿主包提供该能力且 TUI 无需改动
- 🟨 部分完成：有部分实现/部分宿主继承，或实现已具备但缺少 alpha.3 运行态验收
- 🟥 未完成：存在明确的 TUI 行为、预设或集成缺口
- ⏸️ 不做：当前项目不实现该场景，本次不改动
- 🧪 实验性：DSH 官方发布说明标注为实验性的功能，或实现包/组合包明确以 `experimental` 提供（在本项目中统一标为 ⏸️ 不做）

> 章节表中的「序号」沿用官方发布说明的条目编号；未拆分条目保持裸官方编号，拆分行追加子序号（如 `1.1`、`1.2`），正文与一览表使用 `<章节>.<官方编号>.<子序号>` 三级引用。

---

## 版本基线（`0.2.3-alpha.3`）

| 改动项 | 状态 | 当前实际情况 |
|---|---|---|
| Node.js 要求 `^24.22.3 \|\| >=26.13.1` | ✅ | `package.json` 的 `engines.node`、README、CI 已满足；真实验证环境 Node `v24.22.3` |
| DSH 与 Cordis 依赖对齐 | ✅ | `package.json`/`package-lock.json` 的全部 `@deepseek-ai/dsh-*` 已精确对齐 `0.2.3-alpha.3`；`@deepseek-ai/cordis` 4.2.1 与隔离安装的 alpha.3 一致；运行时依赖精确为 `dsh-workspace`、`dsh-api-workspace-files`、`dsh-cordis-host-runner`、`dsh-office-kit`、`dsh-skill-office`，已移除 `dsh-tool-cordis` |
| 使用隔离安装的 `dsh-0.2.3-alpha.3` 核对 | ✅ | 已安装 `$HOME/.local/dsh/0.2.3-alpha.3`，`dsh-0.2.3-alpha.3 --version` 输出 `0.2.3-alpha.3`；以隔离 alpha.3 运行真实 contract 与 PTY smoke 测试（`DSH_TUI_REAL_DSH=1 npm run test:contract`、`DSH_TUI_PTY_SMOKE=1 npm run test:smoke`）均通过；`dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev --dump-config` 退出码 0，包含新组合行且无旧 inspect 行 |
| 预设与组合迁移 | ✅ | `presets/standard`、`presets/ptc` 已迁移为挂载 `tool-document`（`@deepseek-ai/dsh-tool-document`），`presets/ptc` 已迁移到 `tool-registry-ptc`（`@deepseek-ai/dsh-tool-registry-ptc`）；`presets/{standard,ptc,cordis}` 的 `tool-fs` 已移除 `applyPatch: false`；`cordis.patch.yml` 已移除 alpha.3 删除的 `@deepseek-ai/dsh-tool-cordis/host` 行，并补齐带条件禁用的 `office-kit`、`skill-office` 宿主行；预设来源注释已更新为 `0.2.3-alpha.3`，相关测试通过。见 4.1、4.8.1、4.12.1、4.18 |
| 文档 / README / CI 同步 DSH 版本 | ✅ | README、README.zh-CN、功能目录 14/15 中英文文档、CI（`.github/workflows/smoke.yml`）与测试中的 DSH 版本声明已同步到 `0.2.3-alpha.3`；隔离 alpha.3 contract/PTY smoke 已验证 |
| `alpha.3` 升级影响整体 | 🟨 | 官方 63 条已逐项核对并给出状态；依赖对齐、预设/组合迁移与文档/CI 同步已完成并通过 alpha.3 真实 contract/PTY smoke；TUI 不做项（2.6.1.2、2.10、2.12）及部分运行态验收（2.7、2.9、3.x、4.1、4.12.1、4.12.2、4.18 等）仍为后续工作 |

### 实验性功能一览

官方发布说明明确写有“实验性”的条目，以及发布说明未写“实验性”字样、但实现包/组合包/README 明确为 `experimental` 的条目（后者在“官方标注”列注明）：

| 所在章节 | 条目 | 官方标注 | 状态 |
|---|---|---|---|
| 1.1 | 语音输入 DeepSeek 云端识别 | 发布说明未写“实验性”；由 `@deepseek-ai/dsh-experimental-voice-input-bundle` 提供（`EXPERIMENTAL_BUNDLES`） | ⏸️ |
| 1.2 | 语音朗读插件 | 发布说明标注“实验性”；由 `dsh-read-aloud-bundle` 提供 | ⏸️ |
| 1.3 | Office 桌面原生预览插件 | 发布说明标注“实验性”；`dsh-office-frame-forwarding-bundle`（同时在 `DESKTOP_ONLY_BUNDLES`） | ⏸️ |
| 1.4 | IM 即时通讯插件 | 发布说明标注“实验性”；npm `dsh-im`/`dsh-im-bundle` 位于 `packages/experimental/` | ⏸️ |
| 1.5 | 插件页「连接器」标签 | 发布说明未写“实验性”；`dsh-client-ui-connectors` 位于 `packages/experimental/`，README 称列在 Experimental plugins | ⏸️ |
| 2.4 | 链接 Git 工作树的暂存/提交授权 | 发布说明未写“实验性”；实现 `dsh-sandbox-policy-git` 位于 `packages/experimental/`，由 `dsh-experimental-worktree` 挂载 | ⏸️ |
| 2.5 | 集中审阅 GitHub PR / GitLab MR | 发布说明未写“实验性”；由 `dsh-experimental-forge-bundle` / `dsh-experimental-client-ui-forge` 提供 | ⏸️ |
| 2.8 | 时间线报告摘要与子报告 | 发布说明标注“实验性”；`dsh-timeline` 位于 `packages/experimental/timeline` | ⏸️ |
| 3.18 | 实验性统计视图 | 发布说明标注“实验性”；由 `dsh-experimental-client-ui-stats` 提供 | ⏸️ |
| 3.21 | LiveShare 桌面端登录与重连 | 发布说明未写“实验性”；由 `dsh-experimental-liveshare` 提供 | ⏸️ |
| 4.5 | Computer Use 应用区分与权限 | 发布说明未写“实验性”；`dsh-cua-bundle` 等在 `EXPERIMENTAL_BUNDLES` 且位于 `packages/experimental/` | ⏸️ |
| 4.17 | 实验性执行环境接口 | 发布说明标注“实验性”；`dsh-environment*` 位于 `packages/experimental/` | ⏸️ |
| 4.23 | 侧栏对话插件 `/side` | 发布说明标注“实验性”；`dsh-client-ui-sidechat` 位于 `packages/experimental/`，需命令行另行安装 | ⏸️ |

---

## 1. 新增功能

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 🧪 添加语音输入 DeepSeek 云端识别能力 | ⏸️ | 由实验性 `dsh-experimental-voice-input-bundle`（`EXPERIMENTAL_BUNDLES`）组合 `dsh-speech-to-text-deepseek` 与浏览器录音插件 `dsh-experimental-client-ui-voice-input` 提供，经 DeepSeek `/v1/tools/asr` 识别；入口在 Web 输入框麦克风。TUI 没有录音/转写入口，也不加载该 bundle；发布说明未写“实验性”但实现包位于 `packages/experimental/` 且列入 `EXPERIMENTAL_BUNDLES`，按实验性处理 |
| 2 | 🧪 添加语音朗读插件（实验性），可用 DeepSeek 语音合成朗读已完成的助手回复 | ⏸️ | 由 `dsh-read-aloud-bundle`（`dsh-read-aloud` + `dsh-text-to-speech-deepseek` + `dsh-client-ui-read-aloud`）提供，Web 助手回复操作行增加朗读按钮，在浏览器播放 PCM 音频；TUI 无音频播放/朗读入口，未挂载该实验性 bundle |
| 3 | 🧪 添加 Office 桌面原生预览插件（实验性），可在侧栏或浮窗中预览文档、缩放和选取内容，也可全屏放映幻灯片 | ⏸️ | 由 `dsh-office-frame-forwarding-bundle` / `dsh-client-ui-office-frame-forwarding` 提供，位于 `packages/experimental/` 且列入 `DESKTOP_ONLY_BUNDLES`，仅在 Desktop 原生帧转发下渲染；TUI 无侧栏/浮窗 Office 预览与幻灯片界面（模型侧 Office 工具迁移另见 4.12.1） |
| 4 | 🧪 添加 IM 即时通讯插件（实验性），可在群聊和私聊中向智能体发起任务并接收回复 | ⏸️ | 官方明确实验性；`@deepseek-ai/dsh-im` / `@deepseek-ai/dsh-im-bundle@0.2.3-alpha.3` 位于 `packages/experimental/`，alpha.3 CLI 安装包未内置，需另行安装/组合（Feishu/Lark、QQ 适配器与共享会话）；TUI 没有 IM 接入、消息路由或账号管理界面 |
| 5 | 🧪 插件管理页新增「连接器」标签，可管理官方连接器、添加和测试自定义 MCP 服务器；官方连接器也可从推荐卡片安装 | ⏸️ | 由 `dsh-client-ui-connectors` 提供，位于 `packages/experimental/`、列入 `EXPERIMENTAL_BUNDLES`，README 明确显示在 Web/Desktop Plugins 页的 Experimental plugins 下；官方连接器目录为 `CONNECTOR_BUNDLES`（飞书、企业微信、钉钉、腾讯会议、Notion、腾讯文档、Linear）。TUI 没有插件管理页、连接器账号页或 MCP 服务器编辑/测试入口，也未挂载该实验性 bundle |

---

## 2. 体验优化

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1.1 | 对话按来源显示系统指令更新 | ✅ | 宿主按 `system/message` 来源发出的系统提示词更新已接入 TUI：`src/adapters/dsh/transcript-fold.ts` 将系统提示词更新折叠为 `systemPrompt` 条目，仅显示已保留非空提示词之后的会话内追加更新（初始完整系统提示词与 compaction 等 surface 替换不显示）；默认折叠，标题为本地化的 `System prompt update` 并附来源摘要（按变更顺序显示 1–2 个来源名，超过 2 个显示 `N sections`，无元数据时不显示）；鼠标左键点击标题行可展开/折叠，展开后显示 `reset` 提示（`Replaces all earlier instructions`）、顶层通知以及按来源的 Added/Updated/Cleared/Reordered/Removed/Unchanged 变更、来源通知与非空来源文本，无 section 元数据的旧式更新展开为完整提示词文本；折叠状态为会话内临时视图状态，视图重置后清空；该块在所有 steps view 下可见、不计入步骤数、不进入复制候选。`test/system-prompt-update.test.ts`（14 项测试）覆盖折叠/渲染/鼠标/i18n/宽度/隔离，`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check` 通过 |
| 1.2 | 轨迹按来源显示系统指令更新，还可查看当时生效的提示词和工具增删 | ⏸️ | 宿主 `dsh-client-ui-trajectory` 已显示系统提示词、按来源更新及 `tool-addition`/`tool-removal` 变更；TUI 没有 Trajectory/轨迹视图（也无对应入口与测试），按 Web/Desktop 视图处理为不做 |
| 2.1 | 完善子智能体的对话输入支持度，发送与停止入口与主会话保持一致 | ✅ | TUI 已支持可续聊子智能体的文本 follow-up、运行中发送/排队与 Stop：`session-adapter.ts` 通过 `subagent.prompt`/`subagent.interrupt` 路由，`session-host.ts` 的 `continueSubagent`/`interruptSubagent` 调用宿主子智能体服务，冷历史子智能体由 `subagent-history-adapter.ts` 支持只读/续聊；已有 `test/session-adapter.test.ts`、`test/subagent-history-adapter.test.ts` 覆盖 |
| 2.2 | 完善子智能体的对话输入支持度，支持切换模型和选择图片附件 | ✅ | TUI 已接入宿主 `subagents.selectModelByUser` 与 `subagents.prompt` 图片内容：live 与冷 continuable（可续聊）子智能体均可通过 `/model`、`/provider` 的 Choose model 与 `/effort` 经 `selectModelByUser` 切换子智能体模型/推理强度（仅作用于当前子智能体，不写入 DSH 全局默认模型），并随消息经 `subagents.prompt` 发送文本与按附件条顺序的 base64 图片（文字在前，由宿主完成图片准入与模型图片能力校验）；冷快照读取持久化 `model/selection` 并可切换（写回子智能体）；只读（`one-shot`/未知模式）子智能体拒绝输入与模型切换，不调用宿主；图片失败映射为既有模型不支持/附件被拒绝/附件不可用提示，失败保留草稿与待发送图片。TUI bundle `cordis.patch.yml` 条件挂载宿主 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 行（按宿主安装域解析，宿主缺少该 subpath 或已挂载官方行时自动禁用），使模型侧 `subagent` 工具的显式模型路由与 `list_subagent_models` 在 TUI-only profile 可用；`/settings` 提供 `subagent model selection` 开关（默认关闭，开启写入 `enabled: true`，`allowedModels` 为空时用当前模型目录全部路由填充，关闭保留路由，保存失败提示并保留原值）。自动化测试 `test/subagent-model-images.test.ts`、`test/runtime.test.ts`、`test/subagent-model-selection-settings.test.ts` 覆盖适配器/运行时/设置开关与应用路径，宿主源码已对齐；未做真实模型在线运行验收 |
| 3 | 工作区文件树可展开指向工作区外的目录链接并浏览其中的文件，写入权限不变 | ⏸️ | 宿主 `dsh-api-workspace-files` 的 `list` 已跟随根下目录 symlink 并允许列出解析到工作区外的链接目录，`search` 仍不跟随链接，写入权限仍由 sandbox policy 决定；TUI 没有工作区文件树界面，只有 `@` 路径补全调用 `files.list`/`files.search`。升级依赖后补全对尾 `/` 的目录列举可间接受益，但无文件树展开/浏览视图，不做该项 Web/Desktop 文件树交互 |
| 4 | 🧪 启用工作树支持后，以链接的 Git 工作树为根目录的会话可以在工作区写入模式下暂存并提交更改 | ⏸️ | 官方未写“实验性”，但授权实现 `dsh-sandbox-policy-git` 位于 `packages/experimental/`，由实验性 `dsh-experimental-worktree` 挂载，在 macOS/Linux 为链接 worktree 注册共享 Git 目录可写根；TUI profile 未启用实验性 worktree/forge 组合，也没有工作树 UI 或启用入口，按实验性不做（若混合 profile 启用该 bundle，宿主授权按 Session 继承，无 TUI 代码） |
| 5 | 🧪 集中审阅 GitHub PR 和 GitLab 合并请求，支持暂存、还原本地文件和查看其他工作树的改动 | ⏸️ | 由实验性 `dsh-experimental-forge-bundle` / `dsh-experimental-client-ui-forge` 提供（`EXPERIMENTAL_BUNDLES`），GitLab 提供方为 `dsh-forge-gitlab`；TUI 没有代码审阅页面、diff 视图、暂存/还原或其他 worktree 改动浏览入口 |
| 6.1.1 | 模型重试提示：将 `llm/retry-started` 折叠为 TUI 重试 notice | ✅ | TUI 已将宿主 `llm/retry-started` 事件折叠为 info 级别的 `notice.retryStarted` 行，文案为 `Retrying model request (attempt {retry})…`，`retry` 参数取自事件载荷；连续重试按顺序保留各自 notice，畸形载荷（缺少、非正、小数或非数字 `retry`）直接忽略且不抛错；原有 `assistant/attempt` / `llm/retry` 的 attempt 提示折叠逻辑保持不变；重试 notice 在助手回复成功与轮结束后仍保留。自动化证据：`test/transcript-retry.test.ts` 覆盖折叠、info 级别、参数与顺序、畸形载荷、attempt 折叠不受干扰、成功/轮结束后保留与宽度受限渲染。统一的重试卡片/Inspect 查看入口尚未实现，见 6.1.2 |
| 6.1.2 | 剩余的统一交付、重试行与工具行显示和查看入口 | ⏸️ | 仅 6.1.1 的模型重试提示已实现，其余统一交付/重试/工具行显示与查看按不做处理，TUI 行为保持现状：`presented` 独立文件块仍只支持点击复制路径；工具卡片仍只有 ctrl+o 展开；模型重试仅有 notice 提示，没有统一重试行/Inspect；TUI 不新增统一的交付卡片、重试行与工具行 Inspect/查看入口。宿主 Web 的 `MessageItem` retry inspect 与 `dsh-client-ui-tool` 的 Inspect 打开 Trajectory 不在 TUI 范围，未接入 TUI |
| 6.2 | 可从重试记录直接打开对应请求的轨迹 | ⏸️ | 该跳转依赖 Trajectory 视图和重试记录入口；TUI 既没有 Trajectory 视图也没有重试记录实体（只保留/删除 attempt 提示），按 Web/Desktop 轨迹功能处理为不做 |
| 7 | 优化会话视图 PTC 的交互形式 | 🟨 | TUI 已有 PTC 嵌套折叠基础：`transcript-fold.ts` 处理 `tool/ptc-dispatch-start`/`tool/ptc-dispatch` 生成 `subCalls` 树，`tool-card-view.ts` 在父卡片展开时递归渲染全部子调用。alpha.3 Web 交互新增 program call 折叠摘要（description + 子调用数）、运行中当前子调用预览、源码行、超过 24 个子调用先列 20 个并渐进展开等；TUI 均未适配。`presets/ptc` 已迁移到 `tool-registry-ptc`（见 4.18），但新 PTC 交互适配与真实 PTC 会话验收仍未完成 |
| 8 | 🧪 实验性时间线可显示更完整的报告摘要，点开卡片即可查看子报告；暂停或继续时会提示是否在等待确认 | ⏸️ | 由实验性 `dsh-timeline` 提供（位于 `packages/experimental/timeline`、`dsh.client.platform=web`、默认关闭）；TUI 未挂载，无 `/timeline`、任务树、进度条、报告摘要或暂停/继续确认提示 |
| 9 | 可开启待办提醒：任务清单仍有未完成项且连续多条助手消息未更新清单时，提醒智能体核对进度；默认关闭 | 🟨 | 宿主 `dsh-tool-todo` 已实现 `config.reminder.enabled`（默认 `false`）、`intervalSteps`（默认 64）、`maxReminderChars`，启用后按 `assistant/message` 间隔注入 `<system-reminder>`；TUI 三个内置 preset 都挂载 `dsh-tool-todo` 但只配置 `allowParallelInProgress: true`，`/settings` 只有 4 项视图设置，TUI 没有开启该策略的配置/UI 入口，用户无法在 TUI 中 opt-in；未做真实模型提醒验收 |
| 10 | 可从会话标题的「更多」菜单直接复制当前会话 ID | ⏸️ | 宿主 Web 侧在 `dsh-client-ui-workspace` 的 session header 菜单注册 `copy` 动作（Copy Session ID）；TUI 状态栏只显示标题，剪贴板写入仅用于消息标签和 presented 文件路径，没有会话标题「更多」菜单，也没有复制当前会话 ID 的命令/快捷键/弹窗入口；该项按不做处理，不新增复制动作 |
| 11 | macOS 桌面应用全屏时侧栏使用不透明背景，窗口模式保留毛玻璃效果 | ⏸️ | 由 `dsh-client-ui-layout` 的 `data-platform='darwin'`/`data-fullscreen` CSS 与 Desktop 窗口 vibrancy 实现；TUI 是终端全屏界面，没有 macOS 原生窗口、侧栏毛玻璃或 CSS 层，不适用 |
| 12 | 可在对话中用 `@` 查找并引用已安装的插件，让智能体获知插件的版本、安装位置和启用状态 | ⏸️ | 宿主 `dsh-plugin-manager` 的 `installPluginReference` 会在 `agent/pre-step` 展开 canonical `@[label](dsh-plugin:<pkg>)` 引用，Web 侧 `dsh-client-ui-plugin-manager` 提供 `@` 插件 source 与插件 chip 渲染；TUI 的 `@` 补全只有文件源（`TuiAutocompleteProvider` 把 `@` 交给 `FileCompletionProvider`，只调用 `files.list`/`files.search`），没有插件列举、mention 插入或 chip 渲染。若手工输入完整 canonical mention 文本，宿主展开可能生效，但 TUI 不新增插件补全源与渲染，`@` 插件引用查找与展示按不做处理 |
| 13 | 手动刷新插件列表时，刷新按钮会显示已检查更新的插件数量和总数 | ⏸️ | 由 `dsh-client-ui-plugin-manager` 的刷新按钮/`refreshProgress` 实现（如 `1/5`）；TUI 没有插件管理页、刷新按钮或插件版本检查 UI，只有 profile 初始化的 `dsh plugin add` 与模型侧 `plugin_manager` 工具，不适用 |
| 14.1 | 通用设置按用途分组 | ⏸️ | Web/Desktop 通用设置页按 Preferences/Chat experience/Interaction/Data/Notifications/Updates 等用途分组（`dsh-client-ui-settings-general`）；TUI `/settings` 只有 `stepsView`、`thinkingView`、`toolsView`、`sendWhileRunning` 四项扁平可搜索列表，没有通用设置页与分组场景，不做 |
| 14.2 | 模型设置支持拖动排序 | ⏸️ | Web/Desktop 模型设置支持浏览器拖拽排序（不支持键盘排序）；TUI 终端无拖拽交互，`/provider` 的模型编辑是多选勾选/手工逗号列表，没有拖动或键盘重排；按可选 Web 交互不做，若后续需要可另加键盘排序 |
| 14.3 | 模型设置可直接更换或清除 API 密钥 | ✅ | TUI 已实现：`src/core/provider/wizard.ts` 的 `editMenuItems` 提供 API key 项的 Keep / Replace / Remove，`provider-controller.ts`/`provider-modal.ts` 展示对应操作，共享凭据引用时禁止直接 Remove 并提示；`test/provider-app-edit.test.ts` 覆盖 Replace 等场景。与 Web 侧“可直接更换/清除密钥”一致，无需改动 |

---

## 3. 问题修复

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 修复步骤开始前非预期异常可能导致待处理消息丢失的问题 | 🟨 | 宿主 `dsh-agent-loop` 已修复：`agent.ts` 异常路径在写 `turn/end` 前调用 `inbox.returnClaims()`，`inbox.ts` 将未开启 step 的 pending claim 按顺序放回 `next-turn` 队头并发出 `agent/inbox/inserted`；TUI 没有独立 pending 队列，通过 `agent.followup`/`steer` 提交并由 `agent/inbox/*` 事件驱动本地 pending 展示，但“异常后重建 pending 行”依赖事件到达时 `agent.status`，未做 alpha.3 运行态验收 |
| 2 | 修复智能体思考下一步时工作步骤未显示已完成操作的问题 | ⏸️ | 修复位于 Web 客户端 `dsh-client-ui-chat` 的 `step-process.ts`/`ChatGroupSeat.tsx`，为分组标题补充已完成工作摘要；TUI 使用自有 `working-label.ts` 与 `step-view.ts`，不消费 Web Chat 分组标题，属于 Web Chat 展示修复，不适用 |
| 3 | 修复智能体正常等待子智能体、后台任务或用户回答时误触发重复工具调用提醒的问题 | 🟨 | 宿主 `dsh-repeat-tool-reminder` 新增 `restartCountAfter` 与 `exclude` 策略，alpha.3 `dsh-base` 配置 `restartCountAfter: [wait_agent, job_output, ask_user_question]`；TUI profile 基于 `dsh-base` 继承该配置，TUI 自身不实现重复检测，只渲染注入提醒。已在 alpha.3 `--dump-config` 核对 base 配置，但未做等待场景运行态验收 |
| 4 | 修复工具请求低于当前沙箱权限时被拒绝的问题：调用沿用当前权限，请求更高权限仍需审批 | 🟨 | 宿主 `dsh-sandbox` 的 `approveEscalation` 已改为请求当前或更弱模式时直接返回有效模式、不审批不拒绝，只有严格更宽模式进入审批；TUI 不实现权限判断，`approval-broker.ts` 只在严格更宽时透传审批请求的 `displayReason`/`reason`。未做真实工具调用与权限升级的运行态验收 |
| 5 | 修复会话持续输出时，统计和上下文用量面板偏离的问题 | ⏸️ | 修复位于 Web 客户端 CSS anchor 定位（`dsh-client-ui-chat` 的 `stat-dialog.module.css` 与 `dsh-client-ui-conversation` 的 `ContextMeter.module.css`）；TUI 没有 CSS 浮层/滚动补偿面板，状态栏上下文用量来自宿主 `tokenMeter.contextPressure` 投影并按事件刷新，不适用 |
| 6 | 修复查看子智能体会话时侧栏丢失选中状态的问题 | ⏸️ | 修复位于 Web 侧栏 `dsh-client-ui-workspace`（`currentRowSessionId()` 在子智能体视图回到最近非子智能体祖先行）；TUI 没有常驻侧栏，会话切换走 `/resume` 与 `/bg` 弹层，子智能体在独立 tab，不适用 |
| 7 | 修复部分 Linux 环境中 CLI 输出版本号后偶发卡住导致 SDK 启动预检超时的问题 | 🟨 | 宿主 `@deepseek-ai/dsh` 的 `args.ts`/`bin.ts` 已将 `--version`/`--help`/用法错误从 `process.exit` 改为返回 `{ mode: 'exit' }` 并设置 `process.exitCode`，避免与 Node/V8 GC 死锁；TUI 启动器通过 `dsh --profile` 启动会继承修复，TUI 自身 `--version` 已设置 `process.exitCode`。未在问题 Linux 环境复现并做运行态验收 |
| 8 | 修复远程 MCP 的流式 HTTP 会话失效后工具持续不可用的问题 | ⏸️ | 宿主 `dsh-mcp-client` 已识别过期 session 并按策略重连/重发；TUI 未挂载 `mcp-manager` 宿主行，也无 MCP 配置或管理入口，当前不做远程 MCP 场景 |
| 9 | 修复系统时间读数未标记为系统提醒的问题 | 🟨 | 宿主 `dsh-time-context` 已把模型可见时间读数包裹为 `<system-reminder>`；TUI 三个内置 preset 均挂载 `dsh-time-context`，TUI 只上报本地时区（`src/adapters/dsh/time-zone.ts`、`session-adapter.ts`），不自行拼接时间提醒。未做真实模型请求检查提醒标记的运行态验收 |
| 10 | 发送消息、搜索工作区文件等操作失败时返回包含具体原因的错误信息 | 🟨 | 宿主 alpha.3 在 `dsh-api-workspace-files/src/search.ts`、`dsh-api-session-controller/src/commands.ts` 等错误消息中补入具体原因；TUI 发送失败用 `error.submit` 带 `{reason: errorMessage(error)}`（`src/app/tui-app.ts`），文件补全搜索失败用 `completion.file.failed` 带 `{reason}`（`src/ui/file-completion.ts`），原本就会展示原因。`dsh-api-workspace-files` 已随基线升级到 `0.2.3-alpha.3`；未做失败场景运行态验收 |
| 11 | 修复插件更新因构建脚本被拦截而无法继续的问题，可在更新对话框中批准相关脚本并重试 | ⏸️ | 宿主 `dsh-plugin-manager` 的 `updateBundle` 支持 `approvedBuilds`/`pendingBuilds`，但批准并重试的交互位于 Web `dsh-client-ui-plugin-manager` 的更新对话框；TUI 没有插件管理页/更新对话框，模型侧 `plugin_manager` 工具也没有更新操作，不适用 |
| 12 | 修复从源码启动 Web 时扫码登录停在登录页的问题 | ⏸️ | 修复位于 Web 客户端 `dsh-client-remote-connection` 的浏览器登录页流程；TUI 无扫码登录页面，登录通过宿主授权流并在 TUI 展示 URL/验证码文本，不适用 |
| 13 | 修复通过 npm 安装 DSH 时重复安装 Zod 的问题，减少安装占用的磁盘空间 | ✅ | 宿主安装包依赖已去重：隔离安装的 alpha.3 安装树仅一个 `zod`（4.6.6），alpha.2 安装树有多份；TUI 已按 alpha.3 基线重新执行 `npm install` 生成 `package-lock.json`，`node_modules` 与锁文件中仅一个 `zod@4.6.6`，直接依赖不含 zod |
| 14 | 修复插件页失败提示中按钮文字溢出和错误重复的问题，并避免插件开关在操作后短暂回到可点击的旧状态 | ⏸️ | 修复位于 Web 插件管理页 `dsh-client-ui-plugin-manager` 的 `FailureNotice` 样式与 `manager-store` 的 `run()` 状态刷新；TUI 没有插件管理页与插件开关 UI，不适用 |
| 15 | 修复从会话标题打开菜单时，侧栏行误显示操作按钮并截断标题的问题 | ⏸️ | 修复位于 Web 侧栏 `dsh-client-ui-workspace` 的行菜单 opener 判定与样式；TUI 没有会话标题“更多”菜单与侧栏悬停操作条，会话列表是键盘弹层，不适用 |
| 16 | 修复手动排序时本页新建的分支会话落到列表底部的问题，分支会话会排在来源会话上方 | ⏸️ | 修复位于 Web `dsh-client-ui-workspace` 的浏览器本地手动顺序（`placeFork`/`placeForkOrder`/`reconcileManualOrder`）；TUI 没有手动排序模式，会话列表按 pinned → 工作区注册表 → createdAt 排序，fork 不改写顺序，不适用 |
| 17 | 修复对话中的气泡和连续预览图片间距，以及宽表格左侧空白和滚动条错位问题 | ⏸️ | 修复均为 Web/Desktop 聊天客户端 CSS（气泡间距、图片预览间距、Markdown 宽表格负 margin 与横向滚动条）；TUI 使用终端文本布局与整页 transcript 滚动列，没有 DOM 气泡/宽表格横向滚动条，不适用 |
| 18 | 🧪 修复实验性统计视图加载较早轮次时阅读位置跳动的问题，统计偏好会在浏览器内保留 | ⏸️ | 由实验性 `dsh-experimental-client-ui-stats` 提供，使用 `scrollHeight` 差值保持滚动锚点并用浏览器 store 持久化偏好；TUI 无统计视图，也未挂载该实验性包 |
| 19 | 修复 pi-ai 将无效工具参数误判为不可重试错误的问题 | ✅ | 宿主 `dsh-llm-pi-ai` 将无效工具参数错误码从 `MALFORMED_RESPONSE` 改为 `INVALID_TOOL_ARGUMENTS`，`dsh-llm` 的默认重试策略已把该码列入可重试列表；TUI 依赖 `dsh-base` 的 `llm-pi-ai`（dormant，由配置激活），自身只消费/渲染 `llm/retry` 事件，不做错误可重试分类。未用真实 pi-ai 提供商做无效参数重试端到端实测 |
| 20 | 修复仅使用 DeepSeek 账号重新登录时，新会话的默认模型和推理强度被重置的问题 | ✅ | 宿主 `dsh-api-session-controller` 的登录后默认模型初始化已保留已保存的 provider/model/reasoningEffort（仅当已保存模型仍在当前列表时才设置）；该远程方法只由 Web/Desktop 账号设置调用。TUI 不调用 `initializeDefaultModel`，登录只刷新模型目录与账号状态，默认模型仅在用户显式选择/设置时写入；`model-catalog-controller`/`session-host` 读取默认模型供新会话使用。未做真实 DeepSeek 账号重新登录端到端实测 |
| 21 | 🧪 修复 LiveShare 分享者在桌面端无法登录的问题；分享断线后，只要链接仍有效，就能用原链接重连 | ⏸️ | 由实验性 `dsh-experimental-liveshare`（`packages/experimental/liveshare`，默认 Web profile 不包含）提供：owner 登录改为 Host 轮询以兼容 Desktop 外链/拒绝弹窗，新增 `reconnect` 保留原链接重连；TUI 未挂载该实验性包，也无 LiveShare UI |

---

## 4. 其他变更

| 序号 | 官方条目 | 状态 | 当前实际情况 |
|---|---|---|---|
| 1 | 文件编辑模式切换为 `apply_patch` 工具 | 🟨 | 宿主 alpha.3 `dsh-tool-fs` 默认 `applyPatch` 取 `edit` 值（默认 true）并注册 `apply_patch`，其 presenter 返回 `diff` 卡片；TUI 展示层已支持 `diff` 卡（`src/adapters/dsh/tool-presenters.ts` 的 `CALL_CARDS`/`RESULT_CARDS`、`src/ui/tool-card-view.ts` 的 diff 渲染），并补充了 `apply_patch` presenter 形状与预设断言测试。TUI `presets/{standard,ptc,cordis}/agent.cordis.yml` 的 `tool-fs` 已移除 `applyPatch: false`，`presets/minimal` 的 `edit: false` 与上游一致；未做真实模型 `apply_patch` 运行验收 |
| 2 | Web 和桌面客户端升级至 React 19，开发者需适配相关依赖及类型变化 | ⏸️ | TUI 无 React 依赖或导入（`package.json` 仅 pi-tui/photon-node/DSH 包，`package-lock` 无 React 条目），不共享 Web/Desktop 客户端包，无需适配 |
| 3 | Web 插件支持按包启用实验性 JavaScript 与样式隔离，开发者需更新依赖旧插槽 DOM 层级的选择器，并适配全局 Hook 的变化 | ⏸️ | 该机制在 `dsh-client-modules`/`dsh-client-script-realm`/`dsh-client-script-realm-iframe`，仅浏览器模块系统消费；TUI 无 DOM、无 Web Client 插件依赖，不加载浏览器 bundle，不适用 |
| 4 | 调整依赖 ui-slots/ui-primitives/ui-dockkit 为插件包，并支持包内分片加载，开发者需关注适配指南 | ⏸️ | alpha.3 将 `dsh-client-ui-slots`/`dsh-client-ui-primitives`/`dsh-client-ui-dockkit` 拆为 Web 客户端插件包并增加 `require.async` 分片；TUI 不依赖任何 `@deepseek-ai/dsh-client-*`，不参与 Web client 模块图/分片加载，无需适配 |
| 5 | 🧪 Computer Use 可区分已安装和运行中的应用、请求启动新实例并按需读取界面变化；完善跨会话授权和权限提示 | ⏸️ | `dsh-cua`/`dsh-cua-bundle`/`dsh-cua-mcp` 位于 `packages/experimental/` 且列入 `EXPERIMENTAL_BUNDLES`，仅 macOS/Windows、由 Web/Desktop Plugins 启用；TUI profile 未挂载 CUA，无插件页/权限面板。若未来支持，需为 TUI 通用问题弹窗补充 `intent.display` 风险提示与本地化，当前按实验性不做 |
| 6 | 调整同名插件的加载规则：按 Bundle 配置声明的依赖路径加载，不再因插件引入同名包导致启动失败 | ✅ | 宿主 `dsh-app-boot` 已实现 runtime resolution 的 `bundlePlugins` 绑定（bundle 声明为 `dependencies`/`optionalDependencies` 的行按 bundle 自身依赖路径解析，不回退 profile 同名副本）；TUI 无 loader 代码，能力为宿主继承。TUI `package.json`/`package-lock.json` 已升级全部 `@deepseek-ai/dsh-*` 依赖到 `0.2.3-alpha.3`，运行时依赖与 `cordis.patch.yml` 插入行对齐，同步了 `test/bundle.test.ts` 断言；已在隔离 alpha.3 下通过 `--dump-config` 实测 TUI-only profile 的 bundle 行绑定与组合结果 |
| 7 | 调整 pi-ai 模型提供商配置，部署方可追加模型路由而不覆盖用户的配置，模型设置会同时列出两者 | 🟨 | 宿主 `dsh-llm-pi-ai` 新增 `@deepseek-ai/dsh-llm-pi-ai/provider` 行插件，目录同时暴露 dict 路由与 provider-row 路由；TUI 已通过 `listConfigurableProviders()` 合并目录与已注册路由（`joinProviderRoutes`/`mergeProviderSnapshot`），`/provider` 与 `/model` 能列出两者，用户新增走 `providers` dict 且不覆盖其他配置。缺口：TUI `isProfileRoute` 把 `settingsPath.length === 0` 一律当作 native 路由，导致 provider-row 路由（`settingsNs=rowId, settingsPath=[]`）在 TUI 只能操作凭据，不能编辑 models/baseURL/displayName/protocol 或删除；缺少 provider-row 用例与 alpha.3 实机验收 |
| 8.1 | 调整 SDK 默认组合，提供宿主检查工具 `cordis_inspect` | ✅ | 宿主 `dsh-sdk-app` 默认组合新增 `cordis-host-runner`/`tool-cordis`/`mcp-manager`；TUI 无 SDK profile，但 standard/cordis preset 已有 `tool-cordis`，TUI `cordis.patch.yml` 保留带条件禁用的 `cordis-host-runner` 行，并已移除 alpha.3 已删除的 `@deepseek-ai/dsh-tool-cordis/host` 行；`cordis_inspect` 能力在 TUI-only profile 由宿主 `cordis-host-runner` 继承，相关 `test/bundle.test.ts`/`test/pack-check.test.ts` 与真实 alpha.3 `--dump-config` 验证已更新并通过 |
| 8.2 | 支持连接已配置或由插件注册的 MCP 服务器；`sdk-minimal` 不变 | ⏸️ | `sdk-minimal` 仅将执行器行改名为 `tool-registry-native`，能力组合不变；TUI 无 SDK profile。TUI 未挂载 `mcp-manager` 宿主行，也无 MCP 管理界面与配置入口，不实现 MCP UI，当前不做 |
| 9 | 调整 OpenTelemetry 上报配置，支持按批发送 | ✅ | 宿主 `dsh-session-telemetry-otel` 新增 `recordFormat: 'per-event' \| 'per-batch'`（默认 per-event）、`maxBatchEvents`/`maxBatchBytes`/`batchDelayMillis`，并新增 `src/batch.ts`；TUI profile 由 `dsh-base` + `dsh-jing-tui` 组成，`--dump-config` 已确认 base 的 `otel`/`session-telemetry-otel` 行随 alpha.3 继承，TUI 无自有遥测逻辑，部署方可用 profile overlay 切到 per-batch，无需 TUI 代码改动；未做真实遥测上报运行验收 |
| 10 | 调整插件开发指引：用户等待或持续关注耗时操作时，界面需显示进度条 | ⏸️ | 指引位于 `dsh-agent-preset/skills/dsh-doc/references/practices.md` 的 Web 客户端 UI 段（React slot、iframe、主题 token 等），TUI preset 的 `skill-filesystem` 已指向同一 `dsh-agent-preset/skills`，模型能看到新指引；TUI 没有 Web 插件 UI 槽位/插件页面 API，不能贡献进度条组件，TUI 自身耗时态已有 spinner/working label，无 TUI 运行时改动 |
| 11 | 调整文件系统 API，新增 `writeBytes`，支持在本地、沙箱及 SSH 环境中原样写入字节 | ✅ | 宿主 `dsh-fs` 新增 `writeBytes` 抽象与 `FsWriteBytesOutcome`，为新增能力而非移除/改名；TUI 不调用 `ctx.fs`/`writeBytes`（只使用 Node `node:fs` 做偏好/剪贴板/预设读取，以及 `workspaceFiles` 的 list/search），无被移除 API 依赖，TUI 无需适配；依赖已随基线升级到 `0.2.3-alpha.3` |
| 12.1 | 调整 Office 工具命名为 `document_*` | 🟨 | alpha.3 已移除 `@deepseek-ai/dsh-tool-office`，改为 `dsh-tool-document`（`document_render`/`document_convert`/`document_recalculate`），且这些工具需挂载 `office-kit` 和 `skill-office`、加载 `office` 技能后才激活。TUI `presets/standard`/`presets/ptc` 已迁移为挂载 `tool-document`，TUI bundle `cordis.patch.yml` 已补齐 `office-kit`、`skill-office` 宿主行并声明对应依赖，预设与展示契约测试（`test/preset-data.test.ts`、`test/tool-presenters.test.ts`）已覆盖 `document_*`；未做真实 Office 文档运行验收 |
| 12.2 | PDF 渲染可指定后端并优先使用可用的 Poppler；Linux 平台使用原生二进制替换 WASM | 🟨 | 宿主 `dsh-office-kit`/`libreoffice-kit` 已实现 Poppler 优先渲染、`document_render` 的 `renderer` 参数以及 Linux 原生 `libreoffice-kit-linux-x64-glibc` 包；TUI 不直接配置渲染后端，已随 4.12.1 补齐 `office-kit` 宿主行，尚未做 Poppler/原生引擎运行验收 |
| 13 | 调整工作区改动记录的默认 Git 命令超时为 3 秒，减少工具调用等待；超时后会跳过本轮改动卡片 | ⏸️ | 宿主 `dsh-workspace-changes` 已将 `timeoutMs` 默认改为 `3000`，超时后放弃该 turn 的改动记录；改动卡片由 Web `dsh-web-app` 同时挂载 `ui-deliverables`/`workspace-changes` 呈现。TUI profile 未挂载 `workspace-changes`/`ui-deliverables`，TUI 只处理 `deliverables/presented` 并渲染 presented 文件块，不显示工作区改动卡片；该 3 秒默认值属宿主行为，TUI 无需适配 |
| 14 | 调整 MCP 服务器配置，支持按独立插件条目增删和启停服务器 | ⏸️ | 宿主 `dsh-mcp-manager` 新增独立 server row（`@deepseek-ai/dsh-mcp-manager/server`，支持 `insert`/按 id 覆盖/`disabled`）；TUI 未挂载 `mcp-manager` 宿主行，也无 MCP 管理 UI 或配置入口，当前不做 |
| 15 | 调整自动化任务接口，插件可向现有任务提交观测数据，与已保存的任务指令一起投递 | ⏸️ | 宿主 `dsh-schedule` 新增 `submit()`/`AutomationCandidate` 供插件提交观测；该服务由 Web/Desktop 的 `dsh-web-app` 挂载，TUI profile 未挂载 `schedule`（standard/ptc/cordis 虽列出 `tool-schedule`，缺 `ctx.schedule` 时保持 pending 不注册工具），TUI 无自动化任务界面与 `submit` 调用，当前不做 |
| 16 | 调整原生 DeepSeek 推理请求元数据，通过 HTTP 请求头标记子智能体及其直接父会话 | 🟨 | 宿主 `dsh-session-log-deepseek` 通过 `deepseekLlmApiExtensions` 注册子智能体请求头（`x-deepseek-harness-session-type: subagent` 与 `x-deepseek-harness-subagent-parent-session-id`），由 `dsh-llm-deepseek` 在 `/messages` 请求中展开；TUI profile 的 `--dump-config` 已包含 `session-log-deepseek`、`llm-deepseek-api-key`/`llm-deepseek-account`，TUI 不自行发起 DeepSeek HTTP 请求也不拼请求头。未做真实子智能体请求的抓包验收，需在 alpha.3 实机确认两个请求头 |
| 17 | 🧪 添加实验性执行环境接口，插件可逐次选择本地或 SSH 环境执行函数并回调，执行使用环境自身权限 | ⏸️ | 官方明确实验性，`dsh-environment`/`dsh-environment-ssh`/`dsh-environment-ssh-config` 位于 `packages/experimental/`（alpha.3 CLI 安装包未携带）；TUI profile 无 environment 相关行，TUI 无本地/SSH 执行环境选择或回调 UI，按实验性不做 |
| 18 | 调整工具扩展接口，原工具执行器改为可组合的 Native/PTC 注册表，自定义插件和配置需按新接口迁移 | 🟨 | 宿主 alpha.3 已移除 `dsh-tool-executor-ptc`/`dsh-tool-executor-native`，改为 `dsh-tool-registry-native`/`dsh-tool-registry-ptc`（base 挂载 native，ptc 默认 disabled，由 preset 声明）；`dsh-tool-registry-ptc` 仍产生同形状的 `tool/ptc-dispatch-start`/`tool/ptc-dispatch` 事件，TUI 的 `transcript-fold.ts` 事件类型与 `tool-presenters.ts` 接口可兼容。TUI `presets/ptc/agent.cordis.yml` 已迁移为挂载 `tool-registry-ptc`，`test/preset-data.test.ts` 断言已更新，`@deepseek-ai/dsh-tools` 依赖已升级到 `0.2.3-alpha.3`，`transcript-fold.ts` 注释已改指新包；未做真实 PTC 会话验收 |
| 19 | 调整 PTC 工具说明，明确直接 inspect 工具结果会显示该次调用返回的文本 | 🟨 | 宿主 `dsh-tool-registry-ptc` 生成的 TypeScript SDK 提示词已补充“直接 inspect 工具结果会显示该调用返回的文本”，README 也说明未修改对象/数组结果直接传给 `inspect` 显示最终纯文本输出；TUI 不维护 PTC 提示词，只消费宿主 prompt/事件，无需文案改动。TUI PTC preset 已迁移到 `dsh-tool-registry-ptc`（4.18），该说明随宿主新包生效；尚未做真实 PTC 会话验收 |
| 20 | 调整可选的 SQLite 会话存储，支持 SQL 事件查询、调用统计和闲置会话归档 | ⏸️ | 宿主 `dsh-session-persistence-sqlite` 已实现 SQL 视图（`session_summary`/`session_events`/`session_llm_calls`/`session_tools` 等）与 `coldAfterDays` 闲置归档，仍需显式配置替代 JSONL；alpha.1 曾标实验性，但 alpha.3 发布说明、包路径 `packages/session/session-persistence-sqlite`、README 与 package.json 均未标 experimental（README 中的 experimental 仅指 Node `node:sqlite` 自身警告），因此不再按 🧪 处理。TUI profile 仍使用 `session-persistence-jsonl`，`session-prune`/`session-reclaim` 只识别 JSONL 布局，未接入可选 SQLite 后端、SQL 查询或归档界面；按可选能力不做 |
| 21 | 调整源码启动诊断：主进程接近堆上限时保存堆快照，发生致命错误时保存诊断报告 | ⏸️ | 该变更位于仓库源码启动脚本（`package.json` 的 `dsh`/`start:web`/`dev:web` 加 `--heapsnapshot-near-heap-limit=1 --report-on-fatalerror`），不是已发布 `dsh` CLI 包内的逻辑；TUI 启动器通过已安装 `dsh` 或 `jing-tui` 启动，不设置这些 Node 参数，也不实现堆快照/致命错误报告，无 TUI 场景；如未来需要 TUI 启动器自带诊断需单独在 TUI 启动命令添加参数 |
| 22 | 调整桌面更新渠道默认配置 | ⏸️ | 变更位于 `apps/desktop` 发布/更新路径（桌面更新渠道默认 `stable`、设置迁移与 UI 锁定）；TUI 是独立终端前端，无 Desktop 更新器、桌面设置或更新渠道配置，不适用 |
| 23 | 🧪 添加侧栏对话插件（实验性），需使用命令行安装，可用 `/side` 从当前对话分支并在右侧栏续聊 | ⏸️ | 官方明确实验性且需命令行安装；npm `@deepseek-ai/dsh-client-ui-sidechat@0.2.3-alpha.3` 位于 `packages/experimental/client-ui-sidechat`，alpha.3 CLI 安装包未内置。TUI 没有右侧栏、`/side` 命令或 Web 侧栏对话插件接入；TUI 自有 `/fork`/会话树不是该插件，按实验性不做 |
