# TUI 渲染陷阱与回归清单

> 日期：2026-12-05 | 状态：已验证

---

## 一、概述

`dsh-jing-tui` 的 transcript 与 dock 都直接输出 ANSI 字符串，再由 pi-tui 的 `TuiAltScreen` 逐行合成终端画面。这一层没有组件边界兜底，任何“一行里出现了不该有的字节”“按错误的单位折叠”“背景被内层重置”都会直接变成可见的错屏，而且往往只在滚动、贴边、长输出时暴露。

本文只记机制与规则：终端逐行合成为什么会让某些写法出错、写渲染代码时必须保持的不变式、以及守护这些不变式的测试。具体 bug 的现象、复现与修复过程记录在 `docs/04-问题记录/缺陷记录.md`，两处互相引用，不重复维护。

---

## 二、终端合成机制

理解下面三点，上面的 bug 基本都能提前避免。

1. **帧是逐行绝对定位写入的**：每帧对每个变化的行写 `\x1b[<row>;1H\x1b[2K<line>`（`@earendil-works/pi-tui/dist/tui-alt-screen.js`）。行号由布局给出，不是靠 `\n` 换行。
2. **只重绘内容变化的行**：`changedRows` 按字符串比较，未变化的行整帧跳过。dock（Working 标签、编辑器、状态栏）在滚动 transcript 时通常不变，因此**不会被重绘**。
3. **SGR 状态会跨行延续**：背景/前景只有遇到对应 reset 才结束。清屏（`\x1b[2J`）、光标移动（`\x1b[1A`）、回车（`\r`）这些“非 SGR”控制序列执行的是真实终端动作，不受行号约束。

于是：**渲染行里任何会移动光标或擦除屏幕的字节，都会写到别的行上；如果那行恰好是本帧被跳过的 dock 行，残影就永久留下了。** 背景同理：行内出现 `\x1b[0m` 之后，整行刷上去的背景色就断了。

---

## 三、不变式

写任何直接输出 ANSI 行的渲染器（工具卡、notice、状态栏、modal、hint）时，按下表自检。

### 3.1 一行必须只是一个终端行

- 渲染出的字符串里禁止出现 `\n`、`\r`、`\t`；需要换行就返回多行数组，需要制表就按 3 空格展开（pi-tui 的 `visibleWidth` 就是这么算的）。
- 其它 C0/C1 控制字符一律替换为空格。
- 转义序列只保留 SGR（`…m`）：`\x1b[2J`、`\x1b[1A`、`\x1b[K`、OSC/APC 等一律丢弃。
- 统一入口：`src/ui/sanitize.ts` 的 `sanitizeLine()` / `sanitizeLines()`；不要各自手写正则。

### 3.2 背景带要在内层 SGR 重置后重新开启

- 卡片背景不是“设置一次就够”，行内 `\x1b[0m` 之后必须重新发背景开启序列。
- 现成实现：`src/ui/tool-card-view.ts:315` 的 `bandRow()`；`bandOpen()`（`:305`）从状态画笔推导开启序列，`color=false` 时为空、行为不变。
- 只要行内可能有第三方文本（工具输出、截断省略号），就必须用这个函数刷底，不要直接 `bgFn(line)`。

### 3.3 折叠的计量单位是“渲染行”

- 用户看到的是终端行，不是数据行。折叠预算按渲染行算，按源行算会在长行上失效。
- 现成实现：`collapsedPreview()`（`src/ui/tool-card-view.ts:287`），预算常量 `COLLAPSED_PREVIEW_LINES`（`:20`）。
- 展开态可以全量输出；折叠态必须能在任意输入下保持固定高度上限。

### 3.4 间距规则只给用户消息开例外

- 背景带自带 padding，但 padding 是**着色的**：两个相邻背景带如果都没有通用空行，就会连成一块。
- 只有用户消息可以省掉通用空行（它的 padding 足够分隔，pi 的 `UserMessage` 也没有 Spacer）。
- 工具卡、assistant、notice 之间保留通用空行。现成实现：`noSeparatorBefore()`（`src/ui/transcript-view.ts:40`）。

### 3.5 宽度只信 `visibleWidth` / `padToWidth`

- 不要用 `String.length` 或字符数判断宽度；CJK、emoji、ANSI 都会失真。
- 截断用 `truncateToWidth`，补齐用 `padToWidth`；截断后记得回到 4.2 重开背景。

### 3.6 缓存块也要清洗

- 块缓存（`TranscriptView` 的 `WeakMap`）缓存的是最终行，因此清洗必须发生在**写缓存之前**（`src/ui/transcript-view.ts:240`、`:276`），否则脏行会被长期复用。
- 单一收口比每个渲染器各自清洗更可靠：新增 entry 类型时不需要记得加清洗。

---

## 四、回归测试索引

| 不变式 | 测试 |
|---|---|
| 3.1 控制字节清洗 | `test/sanitize.test.ts`；`test/transcript-view.test.ts`「never lets a rendered row emit cursor-moving bytes」；`test/tool-presenters.test.ts`「never emits terminal control characters that would overflow the band」 |
| 3.2 重置后背景 | `test/tool-presenters.test.ts`「keeps the band colour on the ellipsis and the padding after it」「keeps the band colour on a truncated preview hint row」 |
| 3.3 折叠按渲染行 | `test/tool-presenters.test.ts`「bounds a collapsed preview by rendered rows even for one endless line」 |
| 3.4 间距 | `test/transcript-view.test.ts`「puts no separator row directly above a user band」「separates consecutive tool cards with one uncoloured row」「separates a tool card from the assistant text after it」 |
| 3.5 宽度 | `test/transcript-view.test.ts`「stays width-bounded at 80 and 120 columns with wide characters」；`test/tool-presenters.test.ts`「stays width-bounded at 80 and 120 columns with long arguments and output」 |

`npm test` 会先 `tsc` 构建再跑全部测试；只靠手工看一眼终端不算验收。

---

## 五、排查手法

1. **先看渲染函数输出，不要先怀疑布局**：直接调用 `renderToolCard(...)` / `TranscriptView.render(width)`，逐行打印 `JSON.stringify(line)`。凡是行里出现 `\n`、`\r`、非 SGR 转义，就是本文第 3.1、3.2 类问题。
2. **逻辑屏幕对不代表终端对**：`TuiAltScreen.getScreenLines()` 是帧缓冲区，物理残影来自实际写入的字节。把 `terminal.writes` 按帧导出，用 tmux 回放（`tmux new-session -d -x 80 -y 24 "cat frame.bin; sleep 60"`）再 `tmux capture-pane -p` 才是真机行为；帧里已含 `\x1b[?7l`（关闭自动换行），回放即可复现。
3. **只在滚动时出现**：注意“被跳过的行不会被重绘”。定位时看被污染的行在上一帧是否变化；dock 行是最典型的受害者。
4. **只在贴边时出现**：检查该行是否正好是让内容越过视口底部的那一行；`paintBox` 会裁剪到视口，但裁剪不了字节。

---

## 结论

这类 bug 的共同点不是某个组件写错，而是“字符串直接变成终端动作”。守住四条即可：**行内只留 SGR、重置后重开背景、折叠按渲染行、背景带之间留默认底色间隔**。新增渲染器时先对照第三节，再补一条第四节式的测试；测试没有覆盖到的渲染路径，视为未完成。
