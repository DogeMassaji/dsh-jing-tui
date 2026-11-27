# Pi TUI 设计方法与理念

> 日期：2026-11-27 | 状态：已验证
>
> 本文调研对象：`~/workspace/pi4study` 仓库中的 `packages/tui`（`@earendil-works/pi-tui`）以及 `packages/coding-agent/src/modes/interactive`（Pi 的交互式应用层）。
> 调研重点：**设计理念**（为什么这样设计），其次才是具体实现方法。

---

## 一、定位：一个"尊重终端"的极简框架

`@earendil-works/pi-tui` 的自我描述是：

> Minimal terminal UI framework with differential rendering and synchronized output for flicker-free interactive CLI applications.

它不是 React/Elm 式的声明式 UI 框架，也不是全功能 widget 库。它的核心只有一条主线：

1. 组件把状态渲染成 **一行一行带 ANSI 的字符串数组**；
2. 框架对这些字符串做 **差分（diff）**；
3. 只把 **变化的部分** 写回终端；
4. 所有更新包在 **同步输出（CSI 2026）** 里，保证不闪烁。

整条设计都围绕一个隐含信念：**终端是一个能力有限、行为差异巨大的设备，好的 TUI 必须精确地尊重它的边界，而不是假装它是普通 GUI 屏幕。**

---

## 二、核心设计理念

### 2.1 终端优先（terminal-first）：把终端当作合作者，而不是输出画布

这是整个框架最底层的理念。它体现在很多具体决策上：

- **regular 模式不抢终端的滚动缓冲（scrollback）**。`TuiMainScreen`（`mode = "regular"`）把内容追加进终端主屏幕，让终端自己维护历史。用户滚动、选择文本都交给终端原生能力，应用不接管。
- **fullscreen 模式才由应用拥有视口**。`TuiAltScreen`（`mode = "fullscreen"`）进入备用屏幕（`\x1b[?1049h`），此时应用拥有固定的 `rows × columns` 视口，自己实现滚动、鼠标选择、文本复制。
- 两种模式背后是同一个 `TUI` 接口，应用代码基本不感知差异（`isViewportTUI()` 做能力探测）。

> **术语**：`fullscreen` / `regular` 与终端窗口是否最大化**无关**，指的是两块屏幕缓冲区。`fullscreen` = **备用屏**（alt screen，`\x1b[?1049h`，`vim`/`less`/`htop` 那种接管）；`regular` = **主屏**（main screen，`cat`/`git log` 那种追加）。**默认是 `fullscreen`**（`settings-defaults.ts:67`）。

> **理念**：屏幕/滚动的 **所有权（ownership）** 必须清晰二选一。要么终端拥有（`regular`），要么应用拥有（`fullscreen`）。绝不在两种所有权之间含糊，这是 flicker 和竞态的根源。

### 2.2 最小抽象：一个 `Component` 接口打天下

```ts
interface Component {
  render(width: number): readonly string[];
  handleInput?(data: string): void;
  handleMouse?(event: TuiMouseEvent): TuiMouseEventResult | undefined;
  capturesViewportInput?: boolean;
  invalidate(): void;
}
```

全部组件（`Text`、`Editor`、`Markdown`、`Container`、甚至 `TUI` 本身）都实现这一个接口。没有生命周期钩子、没有 props/state 概念、没有虚拟 DOM。

- **渲染结果就是数据**：`string[]`，每行一个字符串，必须 `visibleWidth ≤ width`。
- **输入就是原始字节流**：`handleInput(data)` 收到的就是终端发来的原始转义序列，由 `matchesKey()` 统一解析。
- **缓存是组件自己的责任**：组件可以返回同一份缓存数组，框架只承诺不修改它。

> **理念**：框架不发明 UI 模型，只提供"从状态到字符串"这个最小契约。复杂度留在终端协议处理上，而不是留在抽象层次上。

### 2.3 差分渲染（differential rendering）：以"不变"为常态

两个渲染器的核心循环都是：**渲染整棵树 → 与上一帧逐行比较 → 只写变化的行**。

- `TuiMainScreen.doRender()`：逐行 diff `newLines[i] !== previousLines[i]`，找到 `firstChanged`/`lastChanged`，只重绘这一段。
- `TuiAltScreen.doRender()`：`screen.map((line, row) => line !== this.previousScreen[row])`，只对变化行做 `\x1b[row;1H\x1b[2K...`（定位 + 擦行 + 写行）。

**更深的优化在于"身份复用"**：`renderChildLines()` 会比较子组件数组与每条线的 **数组身份（identity）**，未变化的子树直接复用上一帧的数组引用，整条祖先链都跳过拷贝。

> **理念**：终端 I/O 是瓶颈，不是 CPU。让"每一帧都从头渲染整个文档"变成"只有真正变化的部分才产生写操作"。而判断"没变"用**身份相等**（`===`），绝不用内容序列化比较——这是 `AGENTS.md` 里明确的一条工程戒律。

### 2.4 同步输出（CSI 2026）：原子帧

每次渲染都被包在：

```
\x1b[?2026h  ...  \x1b[?2026l
```

这是 2022 年加入终端标准的 Synchronized Output 特性：终端把两者之间的所有输出攒成一个原子帧再上屏，彻底消除中间态闪烁（尤其是 spinner 动画、滚动、图片重绘）。

> **理念**：先保证"不闪烁"，再谈"快"。差分渲染解决"少写"，同步输出解决"写的时候别让人看见中间态"。两者是正交的。

### 2.5 渐进增强（progressive enhancement）：键盘协议的协商链

键盘输入是最能体现"尊重终端差异"的地方。`ProcessTerminal.start()` 的协商顺序：

1. 主动请求 Kitty 键盘协议 flags（`\x1b[>7u`）并查询（`\x1b[?u`），尾部追加一个 **DA1 哨兵**（`\x1b[c`）。
2. 支持 Kitty 的终端会先回 flags；不支持的直接回 DA1——**不靠超时**就能判定，回退到 `modifyOtherKeys`（`\x1b[>4;2m`）。
3. 再不行，就接受传统转义序列。

`keys.ts` 同时支持 legacy 序列和 Kitty 协议，`Key` 提供类型安全的键标识符（`Key.ctrl("c")`、`Key.ctrlShift("p")`）。

> **理念**：**能力探测优先于版本判断，且永远留一条不依赖超时的降级路径。** 用协议本身的应答顺序做哨兵，比 `setTimeout` 猜测更可靠、更即时。

### 2.6 组合优于继承，布局只做"分配空间"

内置组件刻意保持小粒度，靠组合拼出复杂界面：

- 内容类：`Text`、`Markdown`、`Image`、`TruncatedText`；
- 布局类：`Container`、`Box`、`VStack`、`HStack`、`Spacer`、`ScrollView`；
- 交互类：`Input`、`Editor`、`SelectList`、`SettingsList`；
- 反馈类：`Loader`、`CancellableLoader`；
- 行为包装：`MouseRegion`（给任意组件加鼠标行为，不改变其渲染）。

布局系统（`layout.ts` + `components/stack.ts`）遵循一个克制原则：**布局只负责给子组件分配矩形区域（basis/grow/shrink/minSize），滚动状态归 `ScrollView`，渲染归组件自己。**

> **理念**：每一层只做一件事。`VStack` 不渲染内容、`ScrollView` 不产生内容、组件不知道自己在屏幕上的位置。这样每个概念都能独立测试、独立替换。

### 2.7 所有权与焦点的精确状态机

焦点（focus）和 overlay 是这个框架里最精细的状态机，核心思想是：

- 焦点是**单点**的：`TuiBase.focusedComponent`。
- overlay 入栈时记录 `preFocus`（展示前谁有焦点），弹出/隐藏时**恢复**，而不是重新计算。
- `focusOrder` 决定 overlay 的视觉 Z 序和焦点抢夺顺序。
- overlay 被覆盖、被隐藏、组件被卸载、终端 resize 导致 `visible()` 变假……都有一套 `overlayFocusRestore` 状态机（`inactive / eligible / blocked`）保证焦点总能回到正确的地方。

> **理念**：模态交互的难点不是画出来，而是**焦点在所有异常路径下都能正确恢复**。设计上显式建模"谁在阻塞谁、恢复到哪里"，而不是靠调用方自觉。

### 2.8 光标与 IME：用零宽标记传递元数据

输入法（CJK IME）候选窗口需要一个真实的硬件光标位置。框架的方案：

- 组件（实现 `Focusable`）在渲染输出里埋一个零宽 APC 标记 `CURSOR_MARKER`（`\x1b_pi:c\x07`）；
- 光标字符用 `renderFakeCursor()` 包成反白（`\x1b[7m...\x1b[27m`）显示为"假光标"；
- TUI 扫描输出找到标记 → 剥离标记 → 把硬件光标定位到那里 → 默认隐藏硬件光标，假光标负责显示。

**容器必须手动把 `focused` 传播给内嵌的 `Input`/`Editor`**，否则 IME 候选窗口位置错乱（README 和 docs/tui.md 都反复强调）。

> **理念**：终端里"光标在哪"和"光标显示成什么样"是两件事。用**零宽控制序列作为带内元数据通道**，把"逻辑光标"和"视觉光标"解耦，是终端 TUI 处理 IME 的标准做法，但 pi 把它做成了显式契约（`Focusable` + 传播规则）。

### 2.9 每行强制 reset：样式不跨行

每个渲染行末尾都被追加 `\x1b[0m\x1b]8;;\x07`（完整 SGR reset + OSC 8 超链接 reset）。

> **理念**：把"样式泄漏"这个终端渲染最常见的 bug 从根源上消除。组件只保证自己一行内正确，框架保证行与行之间干净。这让 overlay 合成、行切片、差分比较都简单得多。

### 2.10 可测试性：`Terminal` 是唯一的外部依赖

`Terminal` 接口只有写、读尺寸、清屏、移光标等十几个方法。生产实现是 `ProcessTerminal`（stdin/stdout），测试实现是 `VirtualTerminal`（基于 `@xterm/headless`）。

所有渲染器、组件、布局都只依赖 `Terminal` 接口。测试可以断言"最终写进终端的 ANSI 流"。

> **理念**：终端 TUI 的难点是把"我们要什么"翻译成"终端收到的字节"。把这一层做成可注入接口，是保证 2 万行 TUI 代码可回归测试的前提。

---

## 三、架构分层与模块职责

```
packages/tui/src/
├── terminal.ts            # Terminal 接口 + ProcessTerminal（raw mode、协议协商、paste、进度、程序状态）
├── tui.ts                 # Component/TUI 接口 + TuiBase（焦点、overlay、调度、光标、终端颜色查询）
├── tui-main-screen.ts     # regular 模式渲染器（追加进终端 scrollback，差分重绘）
├── tui-alt-screen.ts      # fullscreen 模式渲染器（应用拥有视口，滚动/选择/搜索/图片裁剪）
├── layout.ts              # 约束布局帧：测量、分配、绘制、命中测试、滚动条
├── layout-node.ts         # 从组件提取布局语义（ScrollView / VStack / HStack 的 LAYOUT_NODE）
├── components/            # 内置组件
├── keys.ts                # 键盘解析（legacy + Kitty）
├── keybindings.ts         # 可配置键位注册表（KeybindingsManager）
├── colors.ts / oklab.ts   # Color 类型、OKLCH/OKHSL、混色、ANSI 256/真彩输出
├── terminal-colors.ts     # OSC 10/11/4 查询终端调色板
├── terminal-image.ts      # Kitty / iTerm2 图片协议
├── utils.ts               # visibleWidth / truncateToWidth / sliceByColumn / wrapTextWithAnsi
└── stdin-buffer.ts        # 输入分帧（把批处理输入切成单个序列）
```

应用层（`packages/coding-agent/src/modes/interactive/`）：

```
interactive-mode.ts        # 交互式会话的组合根（7200+ 行，但职责单一：把 Agent 事件翻译成组件）
tui-renderer.ts            # 创建/切换渲染器的组合根
chat-viewport.ts           # transcript ScrollView + 底部 dock VStack 的布局
theme/                     # 主题 token、OKLCH 解析、明暗切换
components/                # 消息、工具执行、选择器、对话框等几十个组件
```

---

## 四、关键设计决策剖析

### 4.1 为什么是两个渲染器而不是一个？

**问题**：终端既有"跟随历史滚动"的聊天流场景，又有"固定视口、应用自己滚动"的 fullscreen 场景。

**方案**：`TuiMainScreen` 与 `TuiAltScreen` 共享 `TUI` 接口，但语义完全不同。

- **MainScreen** 的三级策略：首帧直接输出（不清屏）→ 宽度变化或变化发生在视口上方则全清重绘 → 正常更新只移动光标到第一个变化行、`\x1b[2K` 擦行重写。
- **AltScreen** 固定 `height` 行，逐行定位擦写；退出时把完整文档写回主屏（`lastDocument`），保留 scrollback。

**为什么必要**：`regular` 模式下终端拥有 scrollback，任何"应用滚动"都会和终端原生行为打架；`fullscreen` 模式下应用必须拥有滚动，否则无法实现"流式输出时停在底部跟随、用户上滚时暂停跟随"。

**理念**：**先分清所有权，再选择渲染策略。** 这是两个不同的问题域，硬塞进一个渲染器只会让两者都变复杂。

### 4.2 为什么 `render()` 返回 readonly 且允许缓存？

**问题**：长聊天记录每一帧重渲染整棵树会 O(n²) 拷贝。

**方案**：契约规定渲染结果**只读**、可复用同一数组引用。`renderChildLines()` 用身份比较跳过未变子树。

**为什么必要**：终端 TUI 的文档可以很长（几千行消息），而每帧只有一行变化（比如 spinner）。没有身份复用，每一帧都要为每个嵌套层级拷贝整份文档。

**理念**：**用不可变 + 身份比较代替深比较**。代价是调用方必须守约（不能原地改），框架用文档和 `[...super.render(width)]` 提示把这个契约固化下来。

### 4.3 为什么宽度用 `visibleWidth` 而不是 `.length`？

终端列宽 ≠ JS 字符串长度：ANSI 转义占 0 列、CJK 宽字符占 2 列、emoji/组合字符/连字各有规则。`utils.ts` 用 `get-east-asian-width` 正确处理这些。

框架把"行超宽"当成**错误**（`Rendered line N exceeds terminal width`，停止并 dump 崩溃日志），而不是静默截断。

**理念**：**测量交给一处权威实现**，组件不得自己实现列宽逻辑；超宽是编程错误，要暴露而非吞掉。这保证了 overlay 合成、列切片、滚动条绘制在任意文本下都正确。

### 4.4 为什么颜色用 OKLCH / OKHSL？

**问题**：sRGB 里"等量加亮/混色"在感知上不均匀；调主题时颜色很难协调。

**方案**：`Color` 是 indexed / rgb / oklch 三选一，但**每种都能转 sRGB**，所以颜色运算（`mixColors`）永远成立。默认在 OKLCH 空间混色，感知均匀。OKHSL 的饱和度相对 sRGB 色域定义，保证任何值都在色域内、等饱和度看起来同等鲜艳。OKLCH 超色域时用**二分保持色相**做 gamut 映射。

**理念**：**颜色作为值类型统一到可感知的均匀空间**，主题作者写 `oklch(...)`，终端能力差异（真彩 vs 256 色）在输出端降级。README 还提醒：OKLCH 转换不缓存，热点路径应转成 sRGB 复用——性能意识贯穿到 API 文档里。

### 4.5 为什么查询终端颜色要拼一个 DA1 哨兵？

**问题**：查询终端默认前景/背景/16 色调色板（OSC 10/11/4），但不同终端可能不回答、乱序回答。

**方案**：一次发出 `OSC10 + OSC11 + OSC4×16 + DA1`。**每个终端都会回答 DA1，且按顺序回答**，所以 DA1 的回包就是"颜色回复到此为止"的标记。超时只是兜底，还能通过 `onLateReply` 收集迟到回复。

**理念**：**用协议自身保证的"每个终端都会做的事"作为同步点**，而不是依赖时钟。这与键盘协议协商（DA1 哨兵）是同一套思想。

### 4.6 为什么 `regular` 模式不处理鼠标？

`TuiMainScreen` 完全不捕获鼠标，因为终端拥有 scrollback——鼠标要留给终端做原生文本选择。

`TuiAltScreen` 才接管鼠标（SGR 编码），自己实现滚轮滚动、文本选择（双击选词/三击选行）、OSC 52 复制、滚动条拖拽、OSC 8 链接点击。

**理念**：**能力的边界就是所有权的边界。** 应用没有拥有的交互（终端 scrollback 里的文本选择）就不该假装能做；应用拥有的视口（fullscreen）就要把鼠标交互做完整——包括"键盘路径必须始终存在"（docs/tui.md：`Design every interaction with a keyboard path even when fullscreen mouse input is available`）。

### 4.7 渲染调度为什么分三档？

`TuiBase` 的调度：

1. **键盘输入 → `requestImmediateRender()`**：`process.nextTick` 立即渲染，绕过节流。注释说明理由："Keyboard input is latency-sensitive. Avoid the throttled timer path, where even setTimeout(0) can take a full 16 ms tick on Windows."
2. **普通状态变化 → `requestViewRender()`**：nextTick + `MIN_RENDER_INTERVAL_MS = 16ms` 节流，且**不标记 contentChanged**（允许渲染器复用上一帧输出，比如滚动位置变化）。
3. **强制 → `requestRender(true)`**：重置渲染状态全量重绘。

`contentChanged` 这个布尔非常关键：它区分"组件输出变了（要重跑 render）"和"只是视口滚动/光标动了（复用 renderCache，成本 O(viewport)）"。

**理念**：**延迟敏感与吞吐敏感分开调度；用显式标志区分"内容变了"和"视角变了"。** 后者（滚动）在 `renderLayoutFrame` 里通过 `reusableOutput` 复用上帧缓存，一帧只需 O(viewport)。

### 4.8 大输出的分块写入

`TuiMainScreen` 用 `BoundedTerminalWriter` 把渲染输出按 1 MiB 分块写入，并保证不拆散代理对（surrogate pair）。

**理念**：**单次 `write` 不能拼出一个超过 V8 字符串上限的巨型字符串**，且要保证每块都是合法 UTF-16。这是对"终端输出可能极大"这一事实的防御，不是过早优化。

---

## 五、渲染管线全景

### 5.1 MainScreen 一帧

```
render(width)                    // 递归渲染组件树 → newLines
→ resolveFakeCursors            // 假光标标记 → 反白 SGR
→ compositeOverlays             // overlay 合成进内容行
→ extractCursorPosition         // 找 CURSOR_MARKER 算硬件光标位置
→ applyLineResets               // 每行末尾 SGR reset + OSC8 reset
→ diff 上一帧
→ 首帧/宽度变化/变化在视口上方 → 全量重绘
→ 否则 → 定位 + 擦行 + 只写变化行（包在 CSI 2026 里）
→ positionHardwareCursor        // IME 定位
```

### 5.2 AltScreen 一帧

```
renderLayoutFrame(root, width, height)   // 布局：测量→分配→绘制→滚动条→缓存
→ resolveFakeCursors
→ applySearchHighlights                   // 搜索高亮
→ compositeScrollToEndIndicator           // "跳到底部"悬浮标签
→ compositeOverlays                       // overlay
→ applySelection                          // 文本选择反白
→ compositeFlashes                        // 短暂 flash 动画
→ extractCursorPosition
→ applyLineResets
→ 逐行 diff → 只对变化行 `\x1b[row;1H\x1b[2K...`
→ Kitty 图片特殊处理（先擦文本、后画图片，避免被文本覆盖）
→ 光标定位（按需显示硬件光标）
→ 全包在 CSI 2026
```

> 注意 AltScreen 的图片处理分支：因为有些终端把 Kitty 图片存在单元格里（WezTerm、Orca 的 xterm.js image addon），清行/写文本会擦掉图片，所以"图片要最后画"（`drawKittyImagesLast`）。**这是典型的"按终端实际行为分支"而非按协议文档分支。**

---

## 六、输入处理

- `StdinBuffer` 把批处理输入切成单个序列（带可配 ESC 超时，SSH 下更长）。
- bracketed paste：粘贴内容用 `\x1b[200~...\x1b[201~` 包裹，大粘贴（>10 行）在 editor 里折叠成 `[paste #1 +50 lines]` 标记。
- 键释放事件（Kitty 协议）默认被过滤，只有 `wantsKeyRelease` 的组件才收到。
- 全局 input listener 链可以先消费/改写输入；`onDebug`（Shift+Ctrl+D）在派发给焦点组件前触发。
- `KeybindingsManager` 支持用户覆盖键位、冲突检测；`AGENTS.md` 明确规定**不得硬编码键位**，必须进 `TUI_KEYBINDINGS` / `APP_KEYBINDINGS` 注册表。

**理念**：**键位是数据，不是代码**；输入是"终端原始序列 → 规范化键标识符"的单一管道，组件只认键标识符。

---

## 七、布局与滚动

- `VStack`/`HStack` 的 `StackEntry` 支持 `basis`（`0` 或 `"auto"`）、`grow`、`shrink`、`minSize`、`maxSize`、响应式 `visible`。
- `ScrollView` 拥有滚动状态：`follow: "end"`（流式跟随到底部）、`primary`（接收全局滚轮/键盘滚动）、`overscroll: "chain"`（滚轮增量向父级链式传递）。
- 滚动条：`hidden/auto/always`，hover 展开、拖拽 thumb、点击轨道跳转。
- 语义提示跳转：利用 OSC 133 标记在 prompt 之间跳转（`ctrl+shift+up/down`）。
- `renderLayoutFrame` 的 `reusableOutput` 让"只滚动"的帧复用上帧的组件输出缓存，只重新布局+绘制 O(viewport)。

**理念**：**布局几何每帧重建（便宜），组件渲染缓存复用（昂贵）**。滚动状态是 `ScrollView` 的持久状态，布局只是把它翻译成屏幕矩形。

---

## 八、颜色与主题

- 底层：`Color`（indexed/rgb/oklch）+ `foregroundAnsi/backgroundAnsi` + `styleText`。
- 终端能力：`getTerminalColorMode()` 返回 `truecolor` 或 `256color`，输出时降级（256 色用 CUBE + 灰度最近邻）。
- 应用层：`theme.ts` 定义语义 token（`accent`、`muted`、`success`、`userMessageBg`…），token 只在其自己的 slot 接受（`fg`/`bg` 语义分离），终端默认色用 `""` 表示。
- 主题只在切换时解析成具体颜色；渲染路径直接用预计算的 ANSI 码（`styleTextWithAnsi`）。
- 内置明暗主题 + 系统主题（`terminalAppearance`）+ 用户自定义 JSON 主题（带 schema 校验，可选 typebox）。

**理念**：**语义 token 与物理颜色分离**；终端默认色是"没有颜色"而非"黑/白"；解析一次、渲染复用。

---

## 九、终端协议集成清单

框架对终端协议的利用非常全面，且每个都有明确的能力探测和降级：

| 协议 | 用途 | 降级/探测 |
|---|---|---|
| CSI 2026 | 同步输出、无闪烁 | 不支持则只是退化为普通写 |
| Kitty 键盘协议 | 修饰键/释放/重复事件 | DA1 哨兵 → modifyOtherKeys → legacy |
| Bracketed paste | 正确处理粘贴 | 标准 `?2004` |
| OSC 8 | 可点击超链接 | 每行 reset 防止泄漏 |
| OSC 52 | fullscreen 文本选择复制 | 可注入 `copySelection` |
| Kitty / iTerm2 图片 | 内联图片 | 不支持回退文本占位；iTerm2 在 fullscreen 下无法裁剪/删除故回退文本 |
| OSC 133 | 语义 prompt 导航 | 只读标记，可忽略 |
| OSC 9;4 | 不确定进度条 | keepalive 重发 |
| OSC 7501 | 程序状态（busy/question/…） | DA1 哨兵探测支持 |
| OSC 7577 | 程序恢复命令 | 应用层使用 |
| OSC 10/11/4 | 查询终端调色板 | DA1 哨兵 + 超时 |
| CSI 16 t | 单元格像素尺寸 | 仅当支持图片时查询 |
| CSI 2031 | 明暗主题切换通知 | 可选开启 |

> **理念**：**协议是"能拿到的额外能力"，不是"必须满足的依赖"。** 每一个都用 DA1 哨兵、超时、或行为探测来优雅降级，确保在 dumb 终端上仍可用。

---

## 十、应用层实践（coding-agent）

`interactive-mode.ts` 是交互模式的组合根，理念与库层一致：

- **业务与表现分离**：`interactive-mode.ts` 监听 `AgentSession` 事件，把每个事件翻译成组件（`AssistantMessageComponent`、`ToolExecutionComponent`、`UserMessageComponent`…），自己不做 Agent 逻辑。
- **组合根明确**：`tui-renderer.ts` 的 `createInteractiveTui()` 根据 `tuiMode` 返回 `TuiAltScreen` 或 `TuiMainScreen`，注入主题、剪贴板、打开 URL 等策略。
- **渲染器可热切换**：`createInteractiveTuiReference()` 用 `Proxy` 返回一个稳定引用，`InteractiveMode` 在 regular/fullscreen 切换时替换真实渲染器，组件持有的引用不失效。
- **布局即组合**：`chat-viewport.ts` 用 `VStack([ScrollView(transcript), VStack(dock)])` 表达"滚动聊天区 + 固定输入码头"。
- **主题经 token 注入**：所有组件拿到 `theme` 而非裸色值。

**理念**：库提供"机制"，应用提供"策略"（颜色、键位、剪贴板、URL 打开器、布局）。扩展开发者拿到的是 `ctx.ui` 和 `theme`/`keybindings`，而不是自己去 new 一个渲染器（docs/tui.md 明确禁止扩展创建第二个渲染器）。

---

## 十一、设计原则清单（浓缩）

1. **尊重终端**：不假装它是 GUI，不抢它拥有的东西，精确遵守协议差异。
2. **所有权清晰**：屏幕、滚动、焦点、鼠标——每时每刻只有一方拥有。
3. **最小抽象**：一个 `Component` 接口，渲染结果是 `string[]`，不做框架层 UI 模型。
4. **差分 + 同步输出**：只写变化的，写的时候原子。
5. **身份复用而非内容比较**：缓存按 `===` 判断，契约是 readonly。
6. **渐进增强、优雅降级**：所有终端能力都可探测、可回退、可忽略。
7. **组合优先**：小而专注的组件 + 明确的分层（内容/布局/交互/行为）。
8. **宽度是权威测量**：`visibleWidth` 一处实现，超宽是错误。
9. **样式隔离**：每行强制 reset，样式不跨行。
10. **键位是数据**：可配置、可冲突检测，不硬编码。
11. **焦点是状态机**：显式建模恢复路径，不靠调用方自觉。
12. **性能分档调度**：延迟敏感（键盘）与吞吐敏感（普通更新）分开；内容变 vs 视角变分开。
13. **可测试**：`Terminal` 是唯一外部依赖，输出流可断言。
14. **失败可诊断**：崩溃 dump、`PI_TUI_WRITE_LOG` ANSI 日志、`PI_TUI_DEBUG` 重绘日志。
15. **机制与策略分离**：库提供机制，应用注入策略。

---

## 十二、源码索引

| 主题 | 文件 |
|---|---|
| Component/TUI 接口、焦点、overlay、调度 | `packages/tui/src/tui.ts` |
| regular 模式差分渲染 | `packages/tui/src/tui-main-screen.ts` |
| fullscreen 模式渲染/选择/搜索/图片 | `packages/tui/src/tui-alt-screen.ts` |
| 约束布局、滚动条、命中测试 | `packages/tui/src/layout.ts` |
| 布局节点语义提取 | `packages/tui/src/layout-node.ts` |
| 滚动视图 | `packages/tui/src/components/scroll-view.ts` |
| 终端抽象、协议协商 | `packages/tui/src/terminal.ts` |
| 键盘解析（legacy + Kitty） | `packages/tui/src/keys.ts` |
| 键位注册表 | `packages/tui/src/keybindings.ts` |
| 颜色/混色/OKLCH/OKHSL | `packages/tui/src/colors.ts`、`oklab.ts` |
| 终端调色板查询 | `packages/tui/src/terminal-colors.ts` |
| 图片协议 | `packages/tui/src/terminal-image.ts` |
| 宽度/截断/换行工具 | `packages/tui/src/utils.ts` |
| 输入分帧 | `packages/tui/src/stdin-buffer.ts` |
| 应用组合根 | `packages/coding-agent/src/modes/interactive/interactive-mode.ts` |
| 渲染器工厂/热切换 | `packages/coding-agent/src/modes/interactive/tui-renderer.ts` |
| 聊天布局 | `packages/coding-agent/src/modes/interactive/chat-viewport.ts` |
| 主题 token | `packages/coding-agent/src/modes/interactive/theme/theme.ts` |
| 官方 TUI 扩展文档 | `docs/tui.md`（pi 安装目录） |
| 工程戒律（含键位、身份比较） | 仓库根 `AGENTS.md` |

---

## 结语

Pi 的 TUI 之所以克制而可靠，根本原因在于它把"终端到底给了我们什么"想清楚了：终端给的是**一个带 ANSI 的单元格网格、有限的协议能力、以及"谁拥有屏幕/滚动/鼠标"的所有权模型**。框架的全部设计——双渲染器、差分渲染、同步输出、渐进增强的协议协商、身份复用缓存、焦点状态机、OKLCH 颜色、可注入的 `Terminal`——都是对这几个事实的忠实回应，而不是对 GUI 框架的模仿。
