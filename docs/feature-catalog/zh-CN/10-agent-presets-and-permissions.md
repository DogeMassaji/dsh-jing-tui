# 10. Agent 预设与权限

[← 返回目录](README.md)

## 10.1 `/preset`：Agent 预设

- 内置四套 DSH 预设：
  - `standard` — Standard mode（通用编码、文件与搜索、终端、工具调用）；
  - `ptc` — PTC mode（在 Standard 能力上强调批量工具调用并过滤/整理结果）；
  - `minimal` — Minimal mode（仅终端、图片读取与上下文压缩，便于测试和比较基础表现）；
  - `cordis` — Creator mode（通过对话定制 DSH，编写插件或组合工具与提示）。
- 新会话使用全局默认预设，初始默认是 `standard`；可在 `/preset` 列表中用 `Shift+Enter` 把某预设设为全局默认（写入 `$DSH_HOME/dsh-jing-tui.defaults.json`），不改变当前会话。
- `/preset` 无参数打开 `Agent preset` 列表：
  - 支持输入过滤；每行显示 `id — 名称`；当前会话正在使用的预设标 `[current]`，全局默认项标 `(default)`；
  - `↑` / `↓` / `PgUp` / `PgDn` 选择，`Enter` 切换当前会话，`Shift+Enter` 设为默认，`Esc` 取消；
  - 装配失败的预设仍可被光标停留，原因显示在底部提示区，但 `Enter` 不可确认切换；
  - 无法解析的预设目录以 `skipped: <id>` 诊断行列出并附原因，不可选；
  - 列表为空或预设服务不可用时给出提示。
- 切换限制：只有会话首个 turn 开始前才能切换当前会话预设；已经开始对话后列表仍可查看，光标可移动，`Shift+Enter` 仍可修改默认，但 `Enter` 切换会被拒绝并提示 `This session has already started; run /new before switching presets.`。先 `/new` 再切换即可应用。
- `/preset <id>` 带参数直接按 id 切换当前会话，仍受“首个 turn 之前”限制；未知 id 会列出可用 id。
- 用户自定义预设：
  - 放在 `$DSH_HOME/.agent-presets/<id>/`（默认 `~/.dsh/.agent-presets/<id>/`），`id` 只能使用小写字母、数字与连字符；
  - 目录下需要 `preset.yml`（展示元数据，可含 `name` / `description` / `order`）与 `agent.cordis.yml`（顶层 Cordis 插件入口列表，每行声明一个插件，可以使用宿主支持的 YAML 表达式如 `!!js`）；
  - 用户目录与内置预设同 id 时用户版本覆盖内置版本（例如可覆盖 `standard`）；
  - 缺失文件、非法 id、非法 YAML、非列表的 `agent.cordis.yml` 等会在列表中以诊断行提示，不影响其他预设；
  - 用户预设中的表达式会按本地配置信任模型执行，只应放入可信文件。
- 启动或恢复会话时，优先按会话记录的 Agent 预设装配；若记录的预设不可用，回退到当前默认并给出 fallback 提示；保存的默认预设不可用时回退到部署默认。状态栏第一行右侧 `permission · preset` 中显示当前会话实际装配的预设 id。

## 10.2 `/permission`：权限预设

- 权限预设目录由 DSH 权限服务发布，每个预设是一组 sandbox 模式与审批策略的命名组合；TUI 只读取并切换，不硬编码目录。
- `/permission` 无参数打开 `Permission preset` 列表：
  - 支持输入过滤；每行显示预设 id（名称不同时 `id — 名称`）及可选描述；
  - 当前会话值标 `[current]`，全局默认项标 `(default)`；初始默认是 `workspace-write`；
  - `↑` / `↓` / `PgUp` / `PgDn` 选择，`Enter` 应用，`Shift+Enter` 设为全局默认（不改变当前会话），`Esc` 取消；
  - 设为默认会写入 `$DSH_HOME/dsh-jing-tui.defaults.json`，新会话自动应用该默认权限。
- 选择实验性的 `auto` 时需要额外风险确认弹层，说明：
  - 无 sandbox 运行，每次工具调用前由同一模型审查是否允许；
  - 被拒绝的调用仍会询问用户；
  - 属于实验性能力，可能误放行或误拒绝，并消耗额外 token；
  - 只有选择 `Enable auto review` 才应用，选择取消或 `Esc` 不生效。
- `auto` 只能用于当前会话，不能设为全局默认；尝试用 `Shift+Enter` 设为默认时提示 `Auto review is current-session only; it cannot be the default.`。
- `danger-full-access` 应用时不弹风险确认（列表与状态栏会用警告色提示全权）。
- `/permission <id>` 带参数直接切换并应用，不再做列表内确认；未知 id 会列出可用预设。
- 权限服务或权限目录缺失时，`/permission` 回退把请求交给 DSH 的远端 `/permission` 命令，保持与部署一致的可用性；切换失败显示错误 notice，不改动当前权限。

## 10.3 全局默认值

- 具有全局默认的三类选择：
  - **Agent 预设**：初始 `standard`；`/preset` 列表 `Shift+Enter` 修改；新会话按默认装配；
  - **权限预设**：初始 `workspace-write`；`/permission` 列表 `Shift+Enter` 修改；新会话按默认应用；
  - **模型 + effort**：没有初始默认；首次在 `/model`、`/provider` 的“选择模型”或 `/effort` 中选定后写入 DSH 全局默认模型，之后的模型选择器与 effort 步骤会显示 `(default)`；之后可再次选择覆盖。
- 列表中的标记含义：`[current]` 表示当前会话当前生效值，`(default)` 表示全局默认值，`·` 只作分隔符；两者可以不同。
- 预设与权限默认值、界面设置与 `/resume` 历史都保存在同一份 `$DSH_HOME/dsh-jing-tui.defaults.json`（默认 `~/.dsh/dsh-jing-tui.defaults.json`）；文件缺失、损坏或字段非法时逐项回退到初始值，不会阻塞启动；写入会保留文件中未知顶层字段与 `settings` 内未知子字段。
- 该文件由多个 TUI 进程共享：写入经跨进程文件锁在锁内重新读取并按字段合并，再以唯一临时文件原子替换；不同字段并发写都会保留，同一字段并发写按后获取锁者胜收敛；锁超时/陈旧锁（含崩溃残留）有界恢复，不会永久卡死；写入失败只提示或记录，不阻断会话或退出。

---

