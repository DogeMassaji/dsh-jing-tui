# 6. 术语、大小写与文案

[← 返回目录](README.md)

## 6.1 键盘提示

**规范写法**：

- 所有键位记号统一小写，包括修饰键、命名键和裸字母键；组合内不加空格，固定用 `+`。
- 修饰键组合：`ctrl+o`、`ctrl+t`、`ctrl+e`、`ctrl+l`、`ctrl+z`、`ctrl+c`、`ctrl+d`、`ctrl+v`、`ctrl+j`、`ctrl+x`、`ctrl+n`、`ctrl+r`、`ctrl+p`、`ctrl+u`、`ctrl+a`、`ctrl+k`、`ctrl+end`、`shift+tab`、`shift+enter`、`alt+h`、`alt+n`、`alt+d`、`alt+a`、`alt+v`。
- 命名键：`enter`、`esc`、`tab`、`space`、`backspace`、`delete`、`home`、`end`、`pgup`、`pgdn`。不使用 `escape`、`pageup`、`pagedown`、`return` 等全称。
- 方向键：`↑/↓`、`←/→`（不带空格）。
- 裸字母键同样小写，不加修饰符，如 `d`（删除）、`k`（kill）、`o`（打开 URL）；不再用大小写区分裸键与组合键。
- 键与动作之间用空格：`enter select`、`esc close`；多个「键 + 动作」用 ` · ` 分隔；同一动作多个键用 `/`：`backspace/delete remove`、`shift+tab/esc back`。
- 动作统一词表：`select`（列表光标移动）、`move`（树/滚动移动）、`change`（左右改值）、`apply`（立即生效并关闭）、`toggle`（勾选/开关）、`confirm`（确认对话/破坏性操作）、`save`（保存文本/持久化）、`next`（进入下一步）、`open`（打开会话/URL）、`back`（返回上一步）、`cancel`（取消流程）、`close`（关闭只读视图/模态）、`switch`（标签页切换可用 `switch`，但同一按钮不要再用 `change`）、`remove`（移除）、`kill`（停止后台作业，与 `stop` 区分见下）。
- **避免同义词混用**：
  - `/preset` 与 `/permission` 的 `enter` 一律写 `enter apply`（不再一处 `switch`、一处 `apply`）。
  - 删除确认一律 `enter confirm · esc cancel`。
  - 文本输入提交：重命名/路径用 `enter save` / `enter register`（按业务动词），API key 用 `enter save`；不要在同一场景混用 `submit` 与 `save`。
  - 返回上一步一律 `esc back`；取消整个流程一律 `esc cancel`；只读查看关闭一律 `esc close`。
  - 后台作业/子代理停止：提示文案与动作使用同一动词；`kill` 是绑定单行的键名，文本里优先用 `stop`（除非按键提示）。

所有键位提示中的键名统一小写（如 `ctrl+o`、`ctrl+t`、`ctrl+c`、`ctrl+d`、`backspace/delete`、`ctrl+x`、`o`），不混用大小写。

## 6.2 大小写与标点

- **sentence case**：模态标题、按钮、选项、标签页、字段名、通知首句、命令描述。例如 `Model and reasoning`、`Resume session`、`Reasoning effort`、`Allow once`、`New workspace`、`Background`；`Workspace`、`Jobs`、`Subagents`、`Team` 标签页也统一首字母大写。
- **小写固定词条**：状态词（`running`、`ok`、`failed`、`rejected`、`cancelled`、`pending`、`completed`、`interrupted`）、标签词（`[current]`、`[archived]`、`(default)`、`(untitled)`、`(unregistered)`）、`turn N` 中的 `turn`、密钥/路径/模型 id 等外部标识保持原样。`You` / `Assistant` 徽标固定首字母大写。
- **品牌与产品名**：`DSH`、`DeepSeek`、`DeepSeek Harness`、`dsh-jing-tui`、`pi-tui`、`Agent Teams` 按官方写法；命令名 `/new`、`/model` 等保持小写。
- **省略号**：界面截断与未完成/进行中文案统一用 `…`（`Thinking…`、`Loading…`、`Copy failed` 无省略号；`key=value…` 也用 `…`）。不再使用 ASCII `...`；唯一例外是用户输入或代码内容本身。
- **分隔符**：并列信息用 ` · `；主词条与描述用 ` — `；键值对用 `: `（`Tool: bash`、`label: value`）；快捷键提示中键与动作用空格；感叹号/问号后按英文句首规则。
- **引号**：名称引用用弯引号 `“…”`（`Session renamed to “x”.`）；代码/路径/按键不加引号，按键用行内代码式大写。
- **句号**：标题、按钮、选项、提示条、标签不带句号；完整通知/错误句带句号；错误句尾 `{reason}` 前保持冒号空格。
- **错误句式**：动作失败统一 `Could not <verb>: <reason>`（如 `Could not save the setting: …`、`Could not load sessions: …`）；状态结果仍用 `failed`（`Turn failed: …` 作为轮结果摘要时可保留）。不要同时出现 `X failed: reason`、`Failed to X: reason`、`Could not X: reason` 三种写法。

## 6.3 术语表

| 采用 | 含义 / 英文界面 | 不要混用 | 备注 |
|---|---|---|---|
| session | 会话 | conversation、chat | `Untitled session` 只在完整句/标题用，列表占位用 `(untitled)` |
| workspace | 工作区 | project、folder、目录 | 未登记目录用 `(unregistered)`，不要叫"临时工作区" |
| provider | Provider 配置/提供方 | route（UI 文案） | route 只作为标识符/内部字段；界面标题用 `Provider`，行内 `route — Display name` |
| model | 模型 | — | `provider/model` 是 id 形式，保留斜杠 |
| reasoning effort | 推理强度；标题 `Reasoning effort` | effort 可作提示/状态栏短标签 | 弹窗标题、说明用全称；键位提示/状态栏字段可缩写为 `effort` |
| preset | Agent 预设/组合预设 | mode | 歧义处写 `Agent preset` 或 `Permission preset`；不要单独用 `preset` 同时指两种 |
| permission preset | 权限预设 | permission mode | 标题 `Permission preset`；状态栏字段值是 id（如 `workspace-write`） |
| turn | 轮 | round、step | 界面 `turn N`、`after turn` |
| step | 步骤（工具调用或思考块） | — | 步骤组收起行 `Show steps` / `Hide steps` |
| tool / tool card | 工具 / 工具卡 | action | 工具状态词保持小写 |
| thinking | 思考（块） | reasoning（界面标题） | 界面标签 `Thinking…`，文档可称思考块 |
| notice | 通知/提示行 | toast、log | 会话内可追溯记录；一次性浮出反馈不写入会话 |
| transcript | 对话转录区 | conversation、log | 文档术语，不一定要出现在 UI |
| dock / composer | 底部输入区（Working + 附件 + 编辑器 + 状态栏） | footer | modal 打开时替换 composer |
| modal | 模态（dock 内） | dialog、popup、window | 小确认也归 modal；实现上无边框盒 |
| hint | 提示条/操作提示 | helper | 弱色，位于模态底部或 Working 行右侧 |
| status bar | 状态栏 | footer | 两行，显示 currently active 状态，不放快捷键 |
| background view | 后台视图 | tasks、task board | 标签 `Workspace` / `Jobs` / `Subagents` / `Team` |
| background job | 后台作业 | task | `jobs` 标签；`team` 是 Agent Teams 任务，分开叫 |
| subagent | 子代理 | sub-agent | 状态点与列表一致 |
| current | 当前会话生效值 | active、selected | 标签 `[current]`；"活动 provider" 用 `active`，不要和 current 混用 |
| default | 全局持久化默认 | default value（泛称） | 标签 `(default)` |
| selected / focus | 光标所在项 | active、current | 只用 selected 样式，不写进文案 |
| pending / queued | 待处理 / 排队 | waiting | 运行中提交用 `Interjection` / `Queued` 标签，状态词 `pending` |
| failed / rejected / cancelled / interrupted | 失败 / 拒绝 / 取消 / 中断 | stopped（仅轮尾） | 工具状态与轮尾各自保持一致 |
| archive / unpin / pin | 归档 / 取消置顶 / 置顶 | delete | 归档只隐藏会话，不删日志；界面上不要写 delete |

---

