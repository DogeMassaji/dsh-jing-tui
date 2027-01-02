# 5. 常驻区域

[← 返回目录](README.md)

## 5.1 Transcript

| 区域 | 样式 |
|---|---|
| 启动 banner | logo 蓝/黄取自 `accent`/`warning`；版本行正常色、介绍行弱色；每进程一次；窄屏隐藏 logo，文字占满宽 |
| 轮分隔线 | 整宽 `─` `border` 色，中间 `turn N` 弱色；极窄只留 `turn N`；轮号从 1 开始 |
| 用户消息 | 头行 ` You  时间 [copy]`：`You` 蓝底白粗体徽标，时间/提示弱色，`[copy]` 为 accent；正文用 `text`，1 列左缩进，无整宽背景、无左侧竖条 |
| 助手消息 | 有正文时头行 ` Assistant  时间 [copy]`：`Assistant` 黄底黑粗体徽标，时间弱色，`[copy]` accent；正文用 `text`（浅蓝 `#c0caf5`）；无正文不显示徽标 |
| 代码块复制提示 | 助手围栏代码块在起始围栏行语言标识后追加 ` [click below to copy]`（无语言标识的块在围栏后追加 ` [click below to copy]`）；方括号与提示文字使用 `accent`，前面留一个普通空格；未悬停时隐藏，鼠标移入整个代码块时显示，移出后保留约 2 秒再隐藏（`tmux` / `zellij` / `screen` 中常显），与正文 `[copy]` 同款悬停显隐逻辑；窄宽度下截断或省略，不折行、不增加行数；提示隐藏时仍可点击复制 |
| 思考 | 行首 1 空格 + 前缀（流式帧/静态 `•`），`thinking` 色；折叠行斜体 `Thinking…`，展开正文 `thinking` 色斜体、1 列缩进；标题行尾带弱色 ` · ctrl+t`（`always fold` 下进行中当前展示的思考块不显示）；无背景 |
| 工具卡 | 折叠一行：`前缀图标 + 粗体弱色标题 + 弱色参数/耗时/状态词`，根工具卡标题行尾带弱色 ` · ctrl+o`（`always fold` 下进行中当前展示的工具卡不显示）；展开：标题可换行，调用信息与输出 1 列缩进；正文默认弱色，错误正文 `error`，diff `+/-` 用 `diffAdd`/`diffDel`，文件/路径标题可用正常色区分；PTC 子调用用 ` │ ` 弱色竖线缩进且不带 `ctrl+o` 提示；无状态底色 |
| 中断标记 | `warning` 色 `interrupted`，位于助手正文之后 |
| Notice | info：弱色 `·` 标记 + 弱色正文；warn/error：`warning`/`error` `!` 标记 + 同色正文；首行标记列宽 4，续行缩进 4 格 |
| Todo 清单块 | 头部 ` ▾/▸ Todo · {done}/{total} done · ctrl+l`：折叠标记、进度、`·` 与 `ctrl+l` 提示 `muted`，标题 `bold(warning)`（黄色）；无背景、无边框。展开条目 `  ✓/●/○ 内容`：状态符号按语义色 `success`/`warning`/`muted`（唯一语义色），内容 `text`；长内容折行、续行缩进 4 格；每个调用过 `todo/write` 的轮次各保留一块，空快照仍显示 `0/0 done` 头部；不计入步骤 |
| Present 交付块 | 头部 ` ◆ Presented files (N) [click below to copy]`：`◆` 与标题 `bold(success)`（绿色），文件名 `accent`，计数 `muted`，复制提示 `accent`；未悬停时隐藏，鼠标移入整个交付块（标题行或任意文件行）时显示，移出后保留约 2 秒再隐藏（`tmux` / `zellij` / `screen` 中常显），与正文 `[copy]` 同款悬停显隐逻辑；隐藏时头部为 ` ◆ Presented files (N)`，文件行仍可点击复制完整路径；每文件一行 `  - name · path — description`：列表符 `-`、路径与说明 `muted`，无说明省略 ` — description`；显示路径把 `$HOME` 缩短为 `~`，超宽单行截断补 `…`；整行可点击复制完整路径；无背景、无边框 |
| 轮尾 | 弱色单行 `Completed in …` / `Stopped` / `Failed` |
| 步骤收起行 | `▸/▾ Show steps` 用强调色 `accent`，计数 `(N)` 与 `ctrl+e` 弱色；仅最近一个已结束轮显示 `ctrl+e`。无用户输入的轮显示在轮首第一条内容之前。展开后在展开内容末尾、轮尾行之前另有一行同款 ` ▴ Hide steps (N)`（倒三角朝上），同样可点击收起，`ctrl+e` 显隐规则与顶部行一致 |
| 跳转最新 / 复制反馈 | 均为居中的单行 overlay 徽标：整条 ` ↓ Jump to latest · ctrl+end ` 或 ` Copied ` / ` Copy failed ` 使用 `You` 同款蓝底白字徽标；仅合成徽标自身列，不遮挡同一行其余内容；超宽先截无样式文本再上色，保留 `…` 背景。跳转徽标在 transcript 底部行；复制徽标在其上方隔一个空行，跳转隐藏时落在 transcript 底部行 |
| 滚动条 | 轨道 `border`，滑块 `muted` |
| 复制按钮 | `[copy]` 用 `accent`；成功/失败反馈走临时浮层，不进入正文 |

补充：轮内块之间以一个空行分隔；不要用背景色区分块。`turn N` 分隔线是视图 chrome，不属于会话记录。

## 5.2 Composer 与状态栏

- **Working 标签行**：空闲时仍占一行弱色快捷键提示（当前 `ctrl+c clear · ctrl+d quit`，子代理为 `ctrl+q parent · /parent`，小写规则见 §6.1；无状态标签时提示从最左开始；`ctrl+o` / `ctrl+t` 提示已移到对应工具卡与思考块标题行尾，`always fold` 下当前强制标题行不显示）。忙碌时左侧 `⠋ Working…` 保留 `success` 绿（已确认，不纠结颜色）；`Compacting context…` 保持 `accent` 蓝；启动/中断/失败/确认的瞬时提示可用 `warning` / `success`。快捷键提示紧随状态标签右侧并以弱色 ` · ` 分隔（不再右对齐）：运行中为 `esc interrupt`（子代理追加 `ctrl+q parent · /parent · `）；退出确认时替换为 `input present` / `agent working` 的再次按键提示；窄屏优先保留提示并截断标签、行尾补空格到 dock 宽度。
- **编辑器**：上下整宽 `─` 边框 `border` 色；输入文本使用 `text`（浅蓝 `#c0caf5`）；参数占位提示 `muted`，只在 `/cmd ` 后参数为空且不抢占输入时显示；失焦时移除 fake cursor。
- **补全菜单**：与模态列表同一选中规则——选中行整行（含 `❯`、主词条与描述）都是 `accent + bold`，不铺底色、不反色。斜杠命令主列与描述列对齐；`@` 文件补全不受 32 列主列上限限制。颜色关闭时只保留 `❯` 与普通文本。
- **附件条**：未选中时标题与文件详情弱色；聚焦时选中行整行（`❯`、编号、文件名、大小）统一 `accent + bold`；预览行由图片渲染器负责；提示行弱色。
- **状态栏**（固定两行，左右对齐，缺失值弱色 `--`）：
  - 第一行左：工作区名 `accent`（缺失 `muted` `--`）· 会话名 `text`（无名 `muted` `--`）· 分支 `muted`。
  - 第一行右：权限（普通 `muted`，`danger-full-access` `warning`）· preset `muted`。
  - 第二行左：`sessions(...) · subagents(...) · jobs(...)` 计数；组名/数字/分隔符弱色，状态点保留绿/黄/红语义色；空组隐藏。
  - 第二行右：模型名 `accent`（`next request` 用 `warning`）· effort `muted` · `ctx xx% (...)` `muted` · `xx tok/s` `muted`。
  - 窄屏裁剪：第一行左列按工作区名（从头缩短并保留末尾路径）→ 去掉工作区 → 会话名 → 分支 的顺序收缩，右列保留 permission/preset 直到最终对齐兜底（右列超过宽度上限时最多 55% 截断）；第二行右列仍按先截到最多 55%、去 rate → effort → ctx、最后截模型的顺序。
  - 上下文占用暂不设阈值颜色（始终 `muted`）；如后续要加，只在接近上限时用 `warning`，不要把常态用量染黄。
- **空输入快速切换**：输入框为空、无弹层且无待发送图片时，`tab` / `shift+tab` 按 `/resume` 固定顺序切换下一个 / 上一个会话（跳过当前会话并首尾回绕）；非空输入仍使用补全，有待发送图片时 `shift+tab` 仍进入附件条。

## 5.3 后台视图与模态外列表

- `/bg` 的 workspace 树：工作区父行可折叠（`▸/▾`），会话子行缩进 2 格；父行/子行前保留状态点列；未选中时主词条（标题）正常色，路径、时间、会话计数、`[current]`、`[archived]`、`(unregistered)` 等弱色，状态点按状态色；选中行整行统一 `accent + bold`（状态点保留语义色）。
- 列表类视图的标签、pager、空态、错误、提示全部按 §4.2。

---
