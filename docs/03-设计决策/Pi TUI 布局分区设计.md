# Pi TUI 布局分区设计

> 日期：2026-11-27 | 状态：已验证（Pi 布局调研）
>
> 调研对象：`~/workspace/pi4study/packages/coding-agent/src/modes/interactive/`（Pi 交互模式的应用层布局）。
> 本文记录 Pi 交互界面的**分区（region）划分**，即屏幕被切成了哪几个区域、各区域职责、以及分区之间的空间分配策略。

---

## 一、结论先行

> **术语约定**（先读这段，否则容易误读本文）
>
> Pi 的 `tuiMode` 的 `fullscreen` / `regular` **与终端窗口是否最大化无关**，两者都跑在窗口模式下。它们指的是终端的两块**屏幕缓冲区**：
>
> - `fullscreen` = **备用屏**（alt screen）：发 `\x1b[?1049h` 进入，程序拥有一块完整画布；退出时 `\x1b[?1049l` 恢复原屏幕。`vim` / `less` / `htop` 就是这个行为。
> - `regular` = **主屏**（main screen）：程序只能向下追加行，往上翻是**终端自己的 scrollback**。`cat` / `git log` 就是这个行为。
>
> 本文下方沿用 Pi 的原文术语 `fullscreen` / `regular`，但含义一律按上面解释。
>
> **默认值是 `fullscreen`**（`settings-defaults.ts:67` → `tuiMode: "fullscreen"`），主屏是需要主动选的（`--tui-mode regular` 或 `/settings`）。

Pi 的交互界面布局分两种模式，分区语义完全不同：

| 模式 | 渲染器 | 分区方式 |
|---|---|---|
| **`fullscreen`**（默认） | `TuiAltScreen` | **2 个顶层区**（滚动区 + 底部码头），摊开为 **9 个固定槽位** |
| **`regular`** | `TuiMainScreen` | **无显式分区**，7 个容器纵向拼成一条连续流 |

fullscreen 模式的 2 个顶层区：

1. **transcript（滚动区）**：应用拥有的 `ScrollView`，吃掉所有剩余高度；
2. **dock（底部码头）**：固定自然高度的 `VStack`，容纳输入相关的内容。

---

## 二、fullscreen 模式：2 个顶层区

组装点在 `chat-viewport.ts` 的 `createChatViewport()`，由 `interactive-mode.ts` 的 `init()` 调用：

```ts
// chat-viewport.ts
export function createChatViewport(options: ChatViewportOptions): ChatViewport {
  const transcript = new ScrollView(options.document, {
    follow: "end",
    primary: true,
    overscroll: "chain",
    scrollbar: options.scrollbar ?? "auto",
    ...
  });
  const dock = new VStack([
    { component: options.pendingMessages, shrink: 1, minSize: 0 },
    { component: options.status, shrink: 1, minSize: 0 },
    ...(options.widgetsAbove ? [{ component: options.widgetsAbove, shrink: 1, minSize: 0 }] : []),
    { component: options.editor, shrink: 1, minSize: 3 },
    ...(options.widgetsBelow ? [{ component: options.widgetsBelow, shrink: 1, minSize: 0 }] : []),
    { component: options.footer, shrink: 1, minSize: 0 },
  ]);
  return {
    transcript,
    root: new VStack([
      { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
    ]),
  };
}
```

顶层 `VStack` 只有两项，对应屏幕的上下两个大区：

```
┌──────────────────────────────────────────┐
│                                          │
│   transcript（滚动区）                    │
│   ScrollView，basis:0 grow:1             │
│   吃掉所有剩余高度，跟随输出到底部          │
│                                          │
├──────────────────────────────────────────┤
│   dock（底部码头）                         │
│   VStack，basis:"auto" grow:0             │
│   按内容自然高度，固定不生长                │
└──────────────────────────────────────────┘
```

### 2.1 空间分配策略

| 区 | basis | grow | shrink | minSize | 含义 |
|---|---|---|---|---|---|
| transcript | `0` | `1` | `1` | `1` | 弹性生长，拿光剩余空间 |
| dock | `"auto"` | `0` | `1` | `1` | 按自然高度，不参与生长 |

这体现了我此前文档中记录的核心理念：**布局只负责分配空间，滚动与输入天然分离。** 上半区是"应用拥有的滚动"，下半区是"固定的输入码头"。

---

## 三、滚动区（transcript）内部：3 段文档

`transcript` 是 `ScrollView`，包裹的 `document` 是 `documentContainer`，纵向三段（`interactive-mode.ts` 构造函数约 749 行）：

```ts
this.documentContainer = new Container();
this.documentContainer.addChild(this.headerContainer);          // 段① 启动头部
this.documentContainer.addChild(this.loadedResourcesContainer); // 段② 已加载资源
this.documentContainer.addChild(this.chatContainer);            // 段③ 消息历史
```

```
documentContainer（滚动文档）
├── headerContainer          # 启动 logo + 快捷键提示 + changelog
├── loadedResourcesContainer # 加载的资源 / 模型范围提示
└── chatContainer            # 真正的对话消息历史
```

| 段 | 容器 | 职责 | 是否随滚动 |
|---|---|---|---|
| header | `headerContainer` | 启动 logo、版本号、快捷键提示、changelog | 是，属于文档顶部 |
| loaded resources | `loadedResourcesContainer` | 启动时加载的资源、模型范围提示 | 是 |
| chat | `chatContainer` | 用户消息、助手消息、工具执行等 | 是 |

> 说明：这三段都放在 `ScrollView` 的文档里，因此**一起参与滚动**，滚动到底部时它们会滚出视口。启动头部在 `quietStartup` 时会退化为空 `Text`。

---

## 四、底部码头（dock）内部：6 个槽位

`dock` 是 `VStack`，从上到下 6 个子槽位：

```
dock（VStack，固定底部）
├── pendingMessages   # ① 待发送 / 队列中的消息
├── status            # ② 状态指示（working / idle / retry / compaction …）
├── widgetsAbove      # ③ 扩展挂件插槽（编辑器上方，可选）
├── editor            # ④ 输入编辑器（主体，minSize: 3）
├── widgetsBelow      # ⑤ 扩展挂件插槽（编辑器下方，可选）
└── footer            # ⑥ 页脚（token、模型、分支等）
```

对应构造函数中的容器（`interactive-mode.ts` 约 753 行起）：

```ts
this.pendingMessagesContainer = new Container();
this.statusContainer = new Container();
this.widgetContainerAbove = new Container();
this.widgetContainerBelow = new Container();
this.editorContainer = new Container();
this.footerContainer = new Container();
```

各槽位职责：

| 槽位 | 容器 | 职责 | 是否固定 |
|---|---|---|---|
| pendingMessages | `pendingMessagesContainer` | 队列中待发送的消息 | 是 |
| status | `statusContainer` | 状态指示器（`StatusIndicator` 系列） | 是 |
| widgetsAbove | `widgetContainerAbove` | 扩展 `setWidget` 挂件（编辑器上方） | 扩展插槽，默认 spacer |
| editor | `editorContainer` | 主输入编辑器（默认 `CustomEditor`） | 是，`minSize: 3` |
| widgetsBelow | `widgetContainerBelow` | 扩展 `setWidget` 挂件（编辑器下方） | 扩展插槽，默认 spacer |
| footer | `footerContainer` | 页脚（token 用量、模型、git 分支、扩展状态） | 是 |

其中 `widgetsAbove` / `widgetsBelow` 由扩展通过 `ctx.ui.setWidget()` 注入，无扩展时是默认 spacer 占位（`renderWidgets()` 初始化）。

---

## 五、regular 模式：无分区，一条连续流

regular 模式**不调用 `setLayoutRoot()`**。`mountInteractiveTui()` 把 7 个容器直接 `addChild` 到 TUI 上（TUI 本身是 `Container`），靠纵向拼接形成一条连续文档：

```ts
// interactive-mode.ts: mountInteractiveTui()
for (const component of components) tui.addChild(component);
// 仅当 isViewportTUI(tui) 时才 setLayoutRoot
```

7 个组件的挂载顺序：

```
documentContainer          # header + loadedResources + chat
→ pendingMessagesContainer
→ statusContainer
→ widgetContainerAbove
→ editorContainer
→ widgetContainerBelow
→ footerContainer
```

此时终端拥有 scrollback，整屏就是“一个区”，滚动、文本选择交给终端原生行为，应用不接管。

#### regular 模式的三个硬事实

**① 组件拿不到高度。** Pi 的组件契约是 `render(width: number): readonly string[]`——只有宽度，没有高度。`TuiMainScreen.doRender()` 确实知道 `this.terminal.rows`，但只自己用来算视口窗口和光标定位，**从不传给组件**。想在主屏做“整列全高”，等于要给 `render()` 加一个 `height` 参数，改所有组件的签名。这是主屏无法提供全高分区的**根因**，其他都是附带现象。

**② 差分重写只能碰到视口内的行。** 源码注释原文：

```ts
// Differential rendering can only touch what was actually visible.
// If the first changed line is above the previous viewport, we need a full redraw.
if (firstChanged < prevViewportTop) { fullRender(true); return; }
```

而 `fullRender(true)` 写的是 `\x1b[2J\x1b[H\x1b[3J`——清屏 **+ 清 scrollback**。所以终端 resize、折叠一条历史消息、宽度变化导致重排，都会把整个 scrollback 抹掉重印。

**③ 没有鼠标。** `ENABLE_*_MOUSE` 序列只在 `tui-alt-screen.ts:67-68` 出现；`TuiMainScreen` 从不发送鼠标追踪序列，`handleMouse` 在主屏是死代码。

> 对比要点：同样的 7 个容器，在 fullscreen 模式下被 `setLayoutRoot` 重组为“滚动区 + 码头”两区；在 regular 模式下就是一条平铺的纵向流。**分区是渲染器（alt screen）强加的结构，而不是组件树固有的结构。**

---

## 六、分区总数汇总

fullscreen 模式按"叶子槽位"统计：

| 层级 | 分区 | 数量 |
|---|---|---|
| 顶层 | transcript + dock | 2 |
| transcript 内 | header / loadedResources / chat | 3 |
| dock 内 | pendingMessages / status / widgetsAbove / editor / widgetsBelow / footer | 6 |
| **合计** | | **11 个槽位（含 2 个可选扩展插槽）** |

若只算固定槽位（去掉 2 个可选扩展插槽），为 **9 个固定区**。

---

## 七、深入内部结构

前面是"分区"的骨架，这一节深入每个槽位内部的组件结构与渲染逻辑。

### 7.1 footer（页脚）内部

`FooterComponent`（`components/footer.ts`）渲染 **2 行（有扩展状态时为 3 行）**：

```
第 1 行：pwd 行     ~/workspace/dsh-jing-tui (main) • session-name
第 2 行：stats 行   ↑12.3k ↓5.1k R2.0k W0.5k CH81.2% $0.042 12.3%/64k(auto)   claude-… • thinking
第 3 行：扩展状态行（可选）
```

| 行 | 内容 | 细节 |
|---|---|---|
| pwd 行 | 工作目录 + git 分支 + 会话名 | `formatCwdForFooter()` 把 home 缩成 `~`；分支来自 `FooterDataProvider` |
| stats 行 | 左：token/成本/上下文；右：模型名 | `↑输入 ↓输出 R缓存读 W缓存写 CH命中率 $成本 上下文%/窗口(auto)`，右对齐放模型名 + thinking level + 路由到的模型 |
| 扩展状态行 | 各扩展 `setStatus()` 文本 | 按 key 字母序拼成一行 |

关键实现细节：

- **缓存**：`getSessionStats()` 用 `session/sessionId/leafId/entryCount/limitsModel` 五元组做缓存，因为 usage 统计要扫全会话，而 footer 每帧都渲染——身份比较避免每帧重算。
- **上下文颜色**：`>90%` 用 `theme.fg("error")`，`>70%` 用 `theme.fg("warning")`。
- **宽度策略**：左边 stats 先截断、右边模型名再截断，保证单行不超宽。

### 7.2 status（状态槽）内部

`statusContainer` 里放的是 `StatusIndicator` 系列（`components/status-indicator.ts`），全部继承自 `Loader`（spinner + message）：

| 类 | kind | 视觉 | 说明 |
|---|---|---|---|
| `WorkingStatusIndicator` | `working` | accent 色 spinner | 模型流式输出中 |
| `RetryStatusIndicator` | `retry` | warning 色 spinner | 带 `CountdownTimer` 倒计时 |
| `CompactionStatusIndicator` | `compaction` | accent spinner | 区分 manual / threshold / overflow 三种原因 |
| `BranchSummaryStatusIndicator` | `branchSummary` | accent spinner | 分支总结中 |
| `IdleStatus` | — | 2 行空行 | 空闲占位，保持 dock 高度稳定 |

关键点：`StatusIndicator` 额外提供 `renderInBorder()` / `renderSpinnerInBorder()`，把状态**嵌入编辑器的上边框**（见 7.3），而不是单独占一行。

### 7.3 editor（编辑器）内部

编辑器槽位放的是 `CustomEditor extends Editor`（`components/custom-editor.ts`），继承自 `@earendil-works/pi-tui` 的 `Editor`：

```
CustomEditor (extends Editor)
├── 多行编辑 + 自动换行 + 假光标 + Focusable/IME
├── 自动补全：斜杠命令（/）+ 文件路径（Tab）
├── 大粘贴折叠：[paste #1 +50 lines]
├── embedWorkingStatus：把 StatusIndicator 画进上边框（renderTopBorder）
└── actionHandlers：AppKeybinding → 回调的注册表
```

`handleInput()` 的**优先级顺序**（这是理解输入路由的关键）：

1. 扩展注册的快捷键（`onExtensionShortcut`）；
2. 补全菜单打开时的 PageUp/PageDown（让列表滚动）；
3. 剪贴板粘贴图片键位（`app.clipboard.pasteImage`）；
4. 中断（`app.interrupt`，仅当补全未打开）；
5. 退出（`app.exit`，仅当编辑器为空时才触发 Ctrl+D）；
6. 显式历史键位（`tui.editor.historyPrevious/Next`）；
7. 其余 app 动作（`actionHandlers` 遍历）；
8. 最后落到父类 `Editor.handleInput()`。

动态钩子：`onEscape` / `onCtrlD` / `onPasteImage` / `onExtensionShortcut` 可被 `interactive-mode.ts` 随时替换。

### 7.4 header（启动头部）内部

`BuiltInHeader extends ExpandableText extends ThemedText`（`interactive-mode.ts` 约 249/271 行）：

- `ExpandableText`：折叠/展开两份文本，`setExpanded()` 切换并 `invalidate()`。
- `BuiltInHeader`：
  - 折叠态：logo + 版本号 + 一行紧凑快捷键；
  - 展开态：完整快捷键清单（interrupt / clear / exit / suspend / thinking / model / tools / external editor / bash / clipboard …）；
  - `handleMouse()`：点击 logo 前两行触发 3D 彩蛋（`playPiLogo3d`）。
- `quietStartup` 时退化为空 `Text`。
- 模型范围提示（`getModelScopeNotice`）也追加进 `headerContainer`。

### 7.5 loadedResources（已加载资源）内部

`loadedResourcesContainer` 在启动后 `clear()` 再按节重建（`interactive-mode.ts` 约 1981 行起）：

- 每节用 `ExpandableText`，折叠态 `[name]`，展开态 `[name]\n正文`；
- 内容来自 `ResourceDiagnostic`（MCP server、skills、extensions、工具等加载结果）；
- 节之间用 `Spacer(1)` 分隔。

### 7.6 chat（消息历史）内部

`chatContainer` 的子组件是**消息组件**（每个 `AgentSessionEvent` 翻译成一个组件，`addMessageToChat()` / `renderSessionItems()` 完成映射）：

| 组件 | 对应内容 |
|---|---|
| `UserMessageComponent` | 用户消息 |
| `AssistantMessageComponent` | 助手消息（Markdown + 语法高亮 + 思考块） |
| `ToolExecutionComponent` | 工具调用（并行工具、展开/折叠） |
| `BashExecutionComponent` | bash 执行（含输出流） |
| `BranchSummaryMessageComponent` | 分支总结 |
| `CompactionSummaryMessageComponent` | 压缩总结 |
| `SkillInvocationMessageComponent` | skill 调用 |
| `CustomMessageComponent` / `CustomEntryComponent` | 扩展自定义消息/条目 |

消息之间用 `DynamicBorder` 分隔；changelog 用 `Markdown` 渲染进 `chatContainer`。

> 理念：`interactive-mode.ts` 是"组合根"，只负责把 Agent 事件翻译成组件；每个组件的内部渲染逻辑都留在自己的文件里。

### 7.7 widgets（扩展挂件）内部

`widgetsAbove` / `widgetsBelow` 由 `renderWidgets()` → `renderWidgetContainer()` 填充（`interactive-mode.ts` 约 2721 行）：

- 扩展通过 `ctx.ui.setWidget(placement, component)` 注册（above/below 两个 placement）；
- 无挂件时放默认 spacer 占位，保持 dock 高度稳定；
- 挂件是普通 `Component`，随 dock 一起参与布局。

---

## 八、源码索引

| 主题 | 文件 / 位置 |
|---|---|
| 顶层两区 + dock 六槽位组装 | `chat-viewport.ts` → `createChatViewport()` |
| document 三段、各容器构造 | `interactive-mode.ts` 构造函数约 746-773 行 |
| 挂载与 `setLayoutRoot` | `interactive-mode.ts` → `mountInteractiveTui()`（约 1005 行） |
| 布局组装调用点 | `interactive-mode.ts` → `init()`（约 1094 行） |
| 扩展挂件渲染 | `interactive-mode.ts` → `renderWidgets()`（约 2721 行） |
| 编辑器槽位替换 | `interactive-mode.ts` → `editorContainer.clear()/addChild()`（约 2946、3084、5182 等多处） |
| 布局机制（VStack/ScrollView/basis/grow） | `packages/tui/src/layout.ts`、`components/stack.ts`、`components/scroll-view.ts` |
| footer 内部 | `components/footer.ts` → `FooterComponent` |
| status 内部 | `components/status-indicator.ts` → `StatusIndicator` 系列 |
| editor 内部 | `components/custom-editor.ts` → `CustomEditor`、`packages/tui/src/components/editor.ts` |
| header 内部 | `interactive-mode.ts` 约 249/271 行 → `ExpandableText` / `BuiltInHeader` |
| loadedResources 内部 | `interactive-mode.ts` 约 1981 行起 → 节重建 |
| chat 内部 | `interactive-mode.ts` → `addMessageToChat()` / `renderSessionItems()`、`components/*-message.ts` |
| 扩展挂件 | `interactive-mode.ts` → `renderWidgets()`（约 2721 行） |
