# Pi TUI 布局分区设计

> 日期：2026-11-27 | 状态：已验证（Pi 布局调研），Dock 扩展设计为草稿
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

**① 组件拿不到高度。** Pi 的组件契约是 `render(width: number): readonly string[]`——只有宽度，没有高度。`TuiMainScreen.doRender()` 确实知道 `this.terminal.rows`，但只自己用来算视口窗口和光标定位，**从不传给组件**。想在主屏做“整列全高”，等于要给 `render()` 加一个 `height` 参数，改所有组件的签名。这是侧栏在主屏不可行的**根因**，其他都是附带现象。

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

## 八、右侧可收起/展开的 Dock 区（dsh 扩展设计）

> 本节是**新增设计**：在右侧增加一个全高、常驻、可收起/展开的 dock 区，承载多个侧边栏（工作目录、子代理、job/task）。设计基于 pi 现有机制（`setLayoutRoot` + `HStack`/`VStack` + `ScrollView` + `capturesViewportInput` + 键位注册表），不引入新的框架概念。
>
> **v0.1.0-dev.1 修订（2026-11-27）**：工作区不做文件浏览，改为会话管理；Dock 固定为四个子界面（workspace / subagents / jobs / todo）；`Ctrl+B` 展开即聚焦侧栏，`Esc` 回聊天但侧栏保持展开，`Ctrl+B` 收起；`Tab` / `Shift+Tab` 切换子界面。本节保留布局机制，键位与面板语义以 `docs/01-项目概述/02-功能设计_v0.1.0-dev.1.md` 的 F9 为准。

### 8.1 设计目标（v0.1.0-dev.1 修订）

1. 能用 `Ctrl+B` 打开侧栏，chat 让位，侧栏**全高**；
2. 打开后侧栏**常驻**；`Ctrl+B` 收起；`Esc` 把焦点交回聊天，侧栏保持展开；
3. 侧栏聚焦时**只响应侧栏导航键**，字符键不进入聊天输入框；回聊天后恢复正常输入；
4. 可用鼠标点击切换焦点；常驻模式下两侧组件都**可交互**；两侧边界可由鼠标**拖拽调整宽度**（鼠标为增强）。

外加约束：

5. 侧栏内可切换多个面板：工作区（会话管理）、子代理（subagents）、job/task、TODO；
6. 每个面板独立滚动，不与主 transcript 链式滚动；
7. 窄终端自动隐藏，变宽后自动恢复。

> **重要前置结论**：目标 1 + 4（全高 + 鼠标）要求应用拥有画布，而 pi 的组件契约 `render(width)` **不包含高度**——因此**该能力只存在于 fullscreen 模式**。regular 模式不提供侧栏（结论见 8.8），不做任何“自动升级”。

### 8.2 布局改造：顶层从 VStack 改为 HStack

现有顶层是 `VStack([transcript, dock])`。改造后把它整体视为"主列"，再包一层 `HStack`：

```ts
// chat-viewport.ts（改造后）
const mainColumn = new VStack([
  { component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
  { component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);

const rightDock = new RightDock(...);
const divider = new Divider(rightDock);
const sidebarVisible = (viewport) => rightDock.expanded && viewport.width >= 100;

root = new HStack([
  { component: mainColumn, basis: 0, grow: 1, shrink: 1, minSize: 20 },
  { component: divider, basis: 1, grow: 0, shrink: 0, minSize: 1, maxSize: 1,
    visible: sidebarVisible },
  { component: rightDock, basis: 0, grow: 0, shrink: 0, minSize: 20, maxSize: 60,
    visible: sidebarVisible },
]);
```

布局语义：

| 列 | basis | grow | shrink | 说明 |
|---|---|---|---|---|
| mainColumn | `0` | `1` | `1` | 主聊天列，继续吃掉剩余宽度 |
| divider | `1` | `0` | `0` | 1 列分割线，仅侧栏展开时可见，可拖拽 |
| rightDock | `0`（收起）/ `width`（展开） | `0` | `0` | 右侧 dock，固定宽度，不参与生长 |

收起时 `visible` 返回 false，`HStack` 直接把 divider 和 rightDock 从布局中剔除，主列自动回填全部宽度。

### 8.3 RightDock 组件结构

```
RightDock (VStack)
├── tabBar       # 侧边栏切换标签（workspace / subagents / jobs / todo）
└── body         # ScrollView，follow:"none"，primary:false，overscroll:"contain"
    └── activeSidebar  # 当前激活的侧边栏组件
```

- `tabBar`：横排标签，复用 `SelectList` 的选中/高亮语义，或自绘 `HStack` + `MouseRegion`。
- `body`：每个侧边栏独立一个 `ScrollView`，`overscroll: "contain"`（滚轮增量不外溢到主 transcript），`primary: false`（不抢全局 PageUp/PageDown）。
- `activeSidebar`：
  - `WorkspaceSidebar`：工作区与会话树（会话管理，不做文件树）；
  - `SubagentsSidebar`：子代理列表（状态、任务）；
  - `JobsSidebar`：job/task 队列（运行中/排队/完成）；
  - `TodoSidebar`：当前会话 TODO 列表。

### 8.4 状态模型与单焦点

`RightDock` 维护的持久状态：

```ts
interface RightDockState {
  expanded: boolean;                 // 是否展开（常驻）
  activeTab: "workspace" | "subagents" | "jobs" | "todo";
  width: number;                     // 展开宽度（列），默认 32
}
```

#### 焦点模型：两个参与者轮流持有

fullscreen 模式下焦点是**单点**的（`TuiBase.focusedComponent`），侧栏与主界面共用这一个焦点：

```ts
// 切到侧栏
tui.setFocus(this.rightDock);
// 切回主界面输入框
tui.setFocus(this.editor);
```

**关键实现点：侧栏必须在聚焦时声明 `capturesViewportInput = true`。**

`TuiAltScreen` 的视口键（PageUp/PageDown/halfPage/lineUp/previousPrompt…）默认都由 `handleViewportInput()` 消费并滚动**主 transcript**。它的放行条件是：

```ts
// tui-alt-screen.ts:692
private shouldDeferViewportInput(): boolean {
  if (this.getFocusedComponent()?.capturesViewportInput) return true;
  return this.isOverlayFocused() && this.activeSearch?.overlay?.isFocused() !== true;
}
```

因此侧栏根组件的实现必须是：

```ts
class RightDock extends Container {
  get capturesViewportInput(): boolean { return this.focused; }  // 聚焦时才拦截视口键
  focused = false;                                              // 由 TUI 写入
}
```

不声明它，PageUp 会永远滚 transcript，侧栏内容再多也滚不动。

#### 单焦点：侧栏只做导航

v0.1.0-dev.1 取消“两边都能打字”的双输入：

- 焦点仍是单点。侧栏聚焦时，键盘只执行侧栏导航；字符键丢弃，不转发编辑器，也不触发聊天快捷键。
- 侧栏内不放置文本输入控件；需要搜索会话时走 `/resume`，不在 Dock 里造第二套输入。
- 聊天输入框聚焦时，Dock 可以保持展开，但不接收键盘；`Ctrl+B` 收起 Dock。
- `Esc` 仅在侧栏聚焦时把焦点交回聊天，Dock 保持展开；`Tab` / `Shift+Tab` 也只在侧栏聚焦时切换子界面。
- 侧栏根组件在聚焦时拦截视口键（`capturesViewportInput`），避免 PageUp/PageDown 滚到主 transcript；未聚焦时放行。

#### 交互路径（键盘优先，鼠标等价）

| 操作 | 键盘 | 鼠标 |
|---|---|---|
| 开关 Dock | `Ctrl+B`：收起 → 展开+聚焦；展开 → 收起（无论焦点在侧栏还是聊天） | 点击折叠把手 / tab 条右端的箭头 |
| 焦点回聊天 | 侧栏聚焦时 `Esc`；Dock 保持展开 | 点击编辑器 |
| 切换子界面 | 侧栏聚焦时 `Tab` / `Shift+Tab`（workspace → subagents → jobs → todo 循环） | 点击 tab |
| 侧栏内移动 | `↑` / `↓` 移动；`←` / `→` 展开/折叠工作区分组 | 点击条目 |
| 侧栏内滚动 | 聚焦时 PageUp/PageDown（靠 `capturesViewportInput`） | 滚轮（按指针命中 `ScrollView`，与焦点无关） |
| 选中条目 | `Enter` | 点击条目 |
| 调整宽度 | `app.sidebar.wider` / `narrower`（`+` / `-`，每次 4 列） | 拖拽分割线（见 8.5） |

所有新键位进注册表（`TUI_KEYBINDINGS` / `APP_KEYBINDINGS`），符合 `AGENTS.md`"键位是数据"的戒律；鼠标路径是增强，**每条都必须有键盘等价路径**（docs/tui.md 的硬性要求）。v0.1.0-dev.1 不做 sidebar zoom。

### 8.5 收起/展开与分割线拖拽

#### 收起/展开

- **收起**：`state.expanded = false` → `rightDock.invalidate()` + `ui.requestRender()`。布局每帧重建，`visible` 回调返回 false 后 `HStack` 把它剔除，主列回填全部宽度。
- **展开**：`state.expanded = true`，`basis` 恢复为 `state.width`。
- **动画**（可选）：不直接切 basis，而用 `requestRender` 逐帧递减/递增宽度，利用 `ScrollView` 的内容复用做到低成本平滑收起。

#### 分割线拖拽（鼠标调整两侧大小）

分割线是主列与侧栏之间的**独立 1 列组件**，不是侧栏的一部分：

```ts
class Divider implements Component {
  private dragStart: { screenX: number; chatWidth: number } | undefined;

  constructor(
    private readonly dock: RightDock,
    private readonly getChatWidth: () => number,
  ) {}

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (event.type === "press" && event.button === "left") {
      // 记住按下时的几何。拖动期间分割线自己会移动，
      // 所以必须用“按下 → 当前”的绝对位移，而不是当前的本地 x。
      this.dragStart = { screenX: event.screenX, chatWidth: this.getChatWidth() };
      return { handled: true, capture: true }; // capture: 后续 drag/release 继续路由到这里
    }
    if (event.type === "drag" && this.dragStart) {
      const delta = event.screenX - this.dragStart.screenX;
      this.dock.setChatWidth(this.dragStart.chatWidth + delta);
      return { handled: true, render: true };
    }
    if (event.type === "release") {
      this.dragStart = undefined;
      return { handled: true };
    }
    return undefined;
  }

  render(width: number): readonly string[] {
    // 可选优化：在与侧栏水平分隔线对齐的行上画 `├`，其余画 `│`，
    // 让中缝与分隔线拼成一整块边框，而不是两条交叉的线。
    const glyph = this.dragStart ? "┃" : "│";
    return Array.from({ length: this.dock.height }, () => glyph);
  }
  invalidate(): void {}
}
```

要点：

- `capture: true` 是必须的——否则指针快速移出 1 列宽的分割线后，drag 事件会丢失。
- **用按下时的绝对位移，不要用拖动中的本地 `x`**：分割线自己会随拖动移动，`event.x` 会跟着变，用它算宽度会产生漂移。`event.screenX` 是终端绝对列，稳定；但最稳妥的是像 dsh-TUI 那样记住按下时的 `chatWidth` 再加位移差。
- 宽度由 `maxSize` / `minSize` 夹紧（`HStack` 的 `clampSize()` 会自动做）：侧栏 `minSize: 28, maxSize: 60`，主列 `minSize: 64`。
- 拖拽时要 `render: true`（鼠标 drag 默认不重绘），否则拖了没反应。
- 拖拽中不要改焦点，否则可能把 drag 序列丢给另一个组件。

### 8.6 响应式与窄屏

采用 dsh-TUI 的"从最小宽度推导"思路，而不是拍一个魔法数字：

```ts
const CHAT_MIN_COLUMNS = 64;    // 主列最小宽度（保留两侧缩进 + 工具卡片可读）
const PANEL_MIN_COLUMNS = 28;   // 侧栏最小宽度（jobs/task 面板仍可读）
const DIVIDER_COLUMNS = 1;
const DEFAULT_RATIO = 0.68;     // 默认主列占比
const RESIZE_STEP_COLUMNS = 4;  // 键盘调宽步长

const canSplit = (columns: number) =>
  columns >= CHAT_MIN_COLUMNS + PANEL_MIN_COLUMNS + DIVIDER_COLUMNS; // = 93
```

- 分栏阈值 = `64 + 28 + 1 = 93` 列（与 dsh-TUI 一致），而不是"`width >= 80`"这种随手拍的值。
- 自动隐藏**不清除** `state.expanded` 与 `state.width`：终端变宽后侧栏自动回来，符合"常驻"语义。
- 主列 `minSize: 64`，`HStack` 的 shrink 分配会在空间不足时先收缩主列，而不是把侧栏挤到 0。
- 分栏几何用纯函数算（`resolveSplit(columns, ratio)`），可以直接写单元测试断言边界宽度。

### 8.7 与现有机制的衔接

| 机制 | 复用方式 |
|---|---|
| `setLayoutRoot` | 顶层换成 `HStack([mainColumn, divider, rightDock])`，仅 fullscreen 模式（见 8.8） |
| `ScrollView` | 每个侧边栏独立滚动，`overscroll:"contain"` 不链到主 transcript；`primary:false` 不抢全局滚动 |
| `capturesViewportInput` | 侧栏聚焦时置 true，让 PageUp/PageDown 滚侧栏而非 transcript |
| `SelectList` / 树形选择 | tab 内容复用现有选择列表组件 |
| `MouseRegion` / 自定义 `Divider` | 折叠把手、分割线拖拽（press 时 `capture:true`） |
| 键位注册表 | 新增 `app.sidebar.*` 键位，可配置、可冲突检测 |
| 焦点模型 | `ui.setFocus()` 在 `rightDock` 与 `editor` 之间切换；容器传播 `focused` 给内嵌 `Input` |
| overlay | 侧栏内的详情/确认弹窗复用 overlay 栈（注意：有 overlay 时不能切渲染器） |

### 8.8 regular 模式：不提供侧栏（已定）

#### 结论

**dsh-jing-tui 默认 `tuiMode = fullscreen`（备用屏），侧栏是 fullscreen 专属特性。regular 模式下侧栏不存在。**

```ts
const splitAvailable = () =>
  renderer.mode === "fullscreen" && canSplit(terminal.columns);
```

regular 模式下：`visible` 谓词恒为 false（分割线与侧栏都不进布局树），`app.sidebar.*` 键位直接返回 `false` 不消费以留给其他动作，不弹提示、不自动升级。

#### 为什么这是唯一自洽的选择（而非妥协）

根因是组件契约，不是外围能力：

```ts
type Component = { render(width: number): readonly string[] }
```

- “整列全高”的本质是「组件知道高度并铺满 `rows` 行」。
- regular 模式下 `TuiMainScreen` 知道 `terminal.rows`，但**不传给组件**。
- 因此在主屏做侧栏只有一条路：把 `render(width)` 改成 `render(width, height)`——**改框架核心签名，所有组件都要动**。这不是“新功能”，是打破 pi 最中心的那条抽象。

换句话说：**regular 模式没有“高度”这个概念在组件可见范围之内。侧栏需要高度。两者不在同一层。**

#### 三个附带原因（校因弱，但方向一致）

1. **滚动整屏联动**：`regular` 把文档行推进终端 scrollback，滚动由终端完成；右侧全高列会跟着滚走。
2. **没有鼠标**：`handleMouse` 在 `regular` 下不被调用——点击切焦点、拖分割线、滚轮全不可用。
3. **会抹掉 scrollback**：视口外内容一变就 `\x1b[2J\x1b[H\x1b[3J` 重印，与“侧栏只是局部刷新”的预期相冲。

#### 与 dsh-TUI 一致

dsh-TUI 从不面对这个问题，因为它启动就进 `1049`（`<AlternateScreen>` 包裹整个 Chat）。它的侧栏门槛 `fullscreen && !editorOpen && splitEnabled && canSplit(columns)` 里的 `fullscreen` 指的是“整屏场景”，但底层同样是“始终拥有画布”。

#### 产品代价（唯一需要向用户交代的）

fullscreen 模式下，会话期间看不到终端启动前的输出（那条 `npm test` 不再可翻）。这是选 `fullscreen` 为默认值的代价，需在用户指南里写明；退出时可用 `fullscreenExitOutput: "transcript"` 把对话打回主屏。

### 8.9 代码骨架

```ts
const CHAT_MIN_COLUMNS = 64;
const SIDEBAR_MIN_COLUMNS = 28;
const SIDEBAR_MAX_COLUMNS = 60;
const DIVIDER_COLUMNS = 1;
const DEFAULT_RATIO = 0.68;     // 主列占比
const RESIZE_STEP_COLUMNS = 4;

class RightDock extends Container implements Focusable {
  focused = false;
  private expanded = false;
  private activeTab: SidebarId = "workspace";
  private ratio = DEFAULT_RATIO;
  private readonly body: ScrollView;

  constructor(private readonly sidebars: Record<SidebarId, Component>) {
    super();
    this.body = new ScrollView(sidebars.workspace, {
      follow: "none",
      primary: false,
      overscroll: "contain",
      scrollbar: "auto",
    });
    // tabBar + body 组成内部 VStack
  }

  /** 展开时固定宽度、不生长；收起时为 0，由 HStack 从布局中剔除。 */
  get basis(): number { return this.expanded ? this.width : 0; }
  /** 聚焦时拦截 PageUp/PageDown，让它们滚侧栏而不是 transcript。 */
  get capturesViewportInput(): boolean { return this.focused; }
  get minSize(): number { return SIDEBAR_MIN_COLUMNS; }
  get maxSize(): number { return SIDEBAR_MAX_COLUMNS; }

  get chatWidth(): number { return this.split.chat; }
  get panelWidth(): number { return this.split.panel; }

  /** 主列宽度以列数（而非比例）为真相，反推比例存起来。 */
  setChatWidth(chatColumns: number): void {
    this.ratio = clampRatio(this.columns, chatColumns / Math.max(1, this.columns));
    this.invalidate();
  }

  setExpanded(expanded: boolean): void {
    if (this.expanded === expanded) return;
    this.expanded = expanded;
    this.invalidate();
  }

  setActive(id: SidebarId): void {
    this.activeTab = id;
    this.body.replaceChild(this.sidebars[id]);   // 保持 sidebars 实例常驻，只换 body 内容
    this.invalidate();
  }

  render(width: number): readonly string[] {
    return this.stack.render(width);
  }
  invalidate(): void { this.stack.invalidate(); }
}
```

集成点（`interactive-mode.ts` 的 `init()`，替换现有的 `fullscreenLayoutRoot` 赋值）：

```ts
const viewport = createChatViewport({ ... });
this.rightDock = new RightDock({
  workspace: new WorkspaceSidebar(this.sessionManager),
  subagents: new SubagentsSidebar(this.session),
  jobs: new JobsSidebar(this.session),
  todo: new TodoSidebar(this.session),
});
this.divider = new Divider(this.rightDock, () => this.rightDock.chatWidth);
const canSplit = () => this.renderer.mode === "fullscreen" && this.rightDock.canSplit;

this.fullscreenLayoutRoot = new HStack([
  { component: viewport.root, basis: 0, grow: 1, shrink: 1, minSize: CHAT_MIN_COLUMNS },
  { component: this.divider, basis: DIVIDER_COLUMNS, grow: 0, shrink: 0,
    minSize: DIVIDER_COLUMNS, maxSize: DIVIDER_COLUMNS, visible: canSplit },
  { component: this.rightDock, basis: 0, grow: 0, shrink: 0,
    minSize: SIDEBAR_MIN_COLUMNS, maxSize: SIDEBAR_MAX_COLUMNS, visible: canSplit },
]);
```

> 注意：`basis` 是 `StackEntry` 的静态字段，不会随 `RightDock` 状态自动变化。因此"展开宽度"必须通过重新计算 entry（或在 `setChatWidth` 里直接改 entry）来实现，或者把宽度写进 `visible` 之外的 `basis` 并在变更时重建根节点。实现时用一个小 `setLayoutRoot()` 重设即可，成本很低。

### 8.10 设计原则对照

| pi 理念 | 本设计如何遵守 |
|---|---|
| 所有权清晰 | 侧栏滚动归自己的 `ScrollView`（`overscroll:"contain"`、`primary:false`），不抢主 transcript 的滚动 |
| 布局只分配空间 | 顶层 `HStack` 只分左右宽度，`transcript` 仍 `grow:1` 吃掉剩余 |
| 状态独立、布局每帧重建 | `expanded/activeTab/ratio` 是 `RightDock` 持久状态，`renderLayoutFrame` 每帧重建几何 |
| 键位是数据 | `app.sidebar.*` 进注册表，不硬编码 `matchesKey` |
| 键盘优先、鼠标可选 | 展开/切换焦点/滚动/调宽都有键盘等价路径，鼠标是同等的增强而非唯一路径 |
| 焦点是单点、可显式恢复 | 只有 `focusedComponent` 收键盘；切换靠 `setFocus`，不靠事件冒泡 |
| 尊重能力边界 | regular 模式没有“高度”在 `render(width)` 契约里，侧栏需要高度 → 主屏不提供侧栏，而不是假装能做到 |
| 渐进降级 | 窄终端（<93 列）自动隐藏侧栏，但保留 `expanded/ratio` 状态，变宽后自动恢复 |

---

## 九、参考实现：dsh-TUI 的侧栏是怎么做的

> 调研对象：`~/workspace/dsh-TUI`（包名 `@deepseek-harness-tui/dsh-tui`）。

### 9.1 第一个事实：它不是 pi-tui

dsh-TUI 用的是 **Ink（React for CLI）的自带分支**（`src/ink/`，含 Yoga 布局引擎、`reconciler.ts`、`renderer.ts`、`hit-test.ts`、`events/drag-event.ts`），不是 `@earendil-works/pi-tui`。因此**不能直接照搬代码**，但它的**结构与决策可以照搬**。

### 9.2 第二个事实：它始终拥有视口

`Chat` 的返回值：

```tsx
return withTitle(fullscreen ? node : <AlternateScreen>{node}</AlternateScreen>)
```

无论 `fullscreen` 真假，最终都在 `<AlternateScreen>` 里（`src/ink/components/AlternateScreen.tsx` 进入 `\x1b[?1049h` 并开启鼠标追踪）。

> **所以 dsh-TUI 根本不存在 pi 的“regular 模式”问题**：它启动就进 `1049`，从不把 scrollback 交给终端。它侧栏门槛里的 `fullscreen` 指的是“整屏场景/路由”，**不是**“是否拥有 alt screen”——底层它始终拥有画布。这是它能把侧栏做成纯布局问题的根本原因。

### 9.3 它怎么做的：五个层次

| 层 | 文件 | 职责 |
|---|---|---|
| 几何（纯函数） | `sidePanel/dimensions.ts` | `CHAT_MIN_COLUMNS=64`、`PANEL_MIN_COLUMNS=28`、`DIVIDER_COLUMNS=1`、`DEFAULT_RATIO=0.68`、`canSplit()`、`resolveSplit()`、`clampRatio()`、`nudgeRatio()` |
| 控制器（hook） | `sidePanel/useSidePanel.ts` | `open/zoom/ratio/focus/activePanelId` 状态机；`splitAvailable = fullscreen && !editorOpen && splitEnabled && canSplit(columns)` |
| 布局（两列一行） | `sidePanel/SidePanelLayout.tsx` | `Box flexDirection="row"` + 每列数值宽度 + `overflow="hidden"` + 1 列分割线 |
| 列（ tab + host + hint） | `sidePanel/SidePanelColumn.tsx` | `PanelBar` / `Rule` / `PanelHost` / 底部键位提示 |
| 面板注册与输入 | `PanelStore.ts`、`PanelHost.tsx`、`usePanelInput.ts` | 面板自注册（id/icon/badge/hint/capabilities），宿主分发按键 |

关键代码（`useSidePanel.ts`）：

```ts
const splitAvailable = fullscreen && !editorOpen && splitEnabled && canSplit(columns)
const open = openSetting && splitAvailable
const geometry = resolveSidePanelGeometry({ columns, open, zoom, ratio })
```

即：**侧栏是 fullscreen 的门控特性，不是 regular 模式的特性。**

### 9.4 四个值得抄的具体做法

#### ① 几何是纯函数，阈值从最小宽度推导

```ts
export const CHAT_MIN_COLUMNS = 64
export const PANEL_MIN_COLUMNS = 28
export const DIVIDER_COLUMNS = 1
export function canSplit(columns: number): boolean {
  return columns >= CHAT_MIN_COLUMNS + PANEL_MIN_COLUMNS + DIVIDER_COLUMNS // 93
}
```

注释里明说："everything is derived from those minimums — never a hard-coded 'columns < 100' style threshold"。
对应到我上一版的 `width >= 80`、`minSize: 20, maxSize: 60`，全是拍脑袋的数字，应该换成这套。

#### ② 拖动用“按下时的几何 + 绝对位移”，不用当前本地坐标

```tsx
startChatColumns.current = chatColumns   // 按下时记下
const resize = (event) => {
  resizeHandler.current?.(startChatColumns.current + event.col - event.startCol)
}
```

注释："Keep the press geometry for the entire captured gesture: the divider moves on every frame and localCol moves with it."
**这正是我上一版 `event.screenX + 1` 的隐患**（虽然绝对坐标碰巧能工作，但依赖了“刚好是绝对坐标”这个巧合）。

#### ③ 收起时保持树位置稳定，只改 props

`SidePanelLayout.tsx` 的注释记录了一次真实崩溃（React error #185）：

> The collapsed state used to render bare `children`, which made split↔collapsed a tree-SHAPE change: React unmounted the whole chat column and mounted a fresh one on every Ctrl+B / editor-open / resize-across-the-threshold… Keeping the chat column at a stable tree position turns every geometry change into a prop update.

**对 pi-tui 的启示**：pi 没有 unmount 概念（组件实例永远在树上，`render(width)` 拉取），所以这类崩溃**不会发生**——这是 pi 相对 Ink 的一个真实优势。但同类教训仍适用：切换时不要重建 `layoutRoot` 里的组件实例，只改 `StackEntry` 的宽度/`visible`。

#### ④ 焦点三态开关 + 每列点击激活

```ts
/** Ctrl+B smart three-state: closed → open+focus; chat → panel; panel → close. */
toggleSmart: () => void
```

加上 `SidePanelLayout` 里的 `onClick={onActivateChat}` / `onClick={onActivatePanel}`——**点击任意列就聚焦该列**，完全对应你的需求 ④。

### 9.5 它还多做了两件我漏掉的

| 功能 | 做法 | 价值 |
|---|---|---|
| **zoom** | `ZOOM_TARGET_RATIO = 0.20`，`resolveZoom()`：侧栏接管主区，主列保留最小宽度 | 窄屏下看长列表/长 diff，不用开新窗口 |
| **中缝 junction 字形** | 与侧栏水平分隔线对齐的行画 `├`，其余 `│` | 中缝与分隔线拼成一整块边框，不是两条交叉的线 |

### 9.6 它的键盘优先级契约（值得直接抄）

`useSidePanel.ts` 文件头把契约写死：

1. Chat 的模态守卫（审批 / 提问 / 对话框 / 整屏场景）先行；
2. 控制器全局快捷键（`sidePanel` / `sidePanelZoom`，**两种焦点下都生效**）；
3. 焦点在右栏时，活动面板自己的业务键（`runtime.dispatchKey`）先吃；
4. 面板没吃，才轮到宿主回退键（←/→ 切面板、`z` zoom、`+`/`-` 调宽、`Esc` 回聊天、数字直选）；
5. 普通 Ctrl 组合**放行给 Chat**，所以 interrupt / exit / redraw 在侧栏聚焦时仍然可用；
6. 侧栏聚焦时其余普通键全部吞掉（右栏拥有键盘）。

这套顺序是 dsh-TUI 的契约，直接回答了“焦点切换”的边界问题。**v0.1.0-dev.1 不采用第 5 条**：侧栏聚焦时普通 Ctrl 组合不自动放行，字符键丢弃；`Ctrl+B` / `Esc` 是显式例外。

### 9.7 参考：dsh-TUI 不允许双输入共存（v0.1.0-dev.1 已放弃双输入）

```ts
the fullscreen draft editor covers the whole page: force collapsed
```

`editorOpen` 直接让分栏塌掉。也就是说 dsh-TUI **不支持**“侧栏常驻 + 同时打字”的极端形态——它在“编辑器展开”时选择让位。

早期需求曾要求两边都能输入；v0.1.0-dev.1 已放弃该方向，改为单焦点：侧栏只做导航，`Esc` 回聊天后才恢复输入。

### 9.8 该抄 / 不该抄 汇总

| 该抄 | 不该抄（Ink 特有） |
|---|---|
| 几何纯函数 + 从最小宽度推导阈值（64/28/1/0.68） | `Box`/`flexGrow`/`flexShrink` 的 flexbox 写法 |
| 拖动用按下几何 + 绝对位移 | `TerminalSizeContext.Provider` 每列重提供（pi 的 `render(width)` 已天然做到） |
| 三态开关 + 每列点击聚焦 | `useSyncExternalStore` 的 live store |
| 键盘优先级六层契约 | 用 `React.useId()` 做 selection pane |
| zoom 模式 | 树形状稳定性 hack（pi 无 unmount，不需要） |
| junction 字形、底部 hint 行、tab badge | Panel `capabilities.fullscreen` 之类应用层抽象（可按需借鉴，非必需） |

---

## 十、源码索引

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
| 右侧 dock（新设计） | 本文档第 8 节，暂无源码 |

## 十一、dsh-TUI 参考实现源码索引

路径均相对于 `~/workspace/dsh-TUI`。

| 主题 | 文件 |
|---|---|
| 侧栏几何（纯函数、阈值） | `src/components/sidePanel/dimensions.ts` |
| 侧栏控制器（状态/焦点/键盘契约） | `src/components/sidePanel/useSidePanel.ts` |
| 两列一行 + 分割线拖拽 | `src/components/sidePanel/SidePanelLayout.tsx` |
| 右列（tab / rule / host / hint） | `src/components/sidePanel/SidePanelColumn.tsx` |
| 面板宿主与错误边界 | `src/components/sidePanel/PanelHost.tsx`、`PanelErrorBoundary.tsx` |
| 面板注册表 | `src/components/sidePanel/PanelStore.ts`、`panelBridge.ts` |
| 面板输入分发 | `src/components/sidePanel/usePanelInput.ts`、`SidePanelRuntimeContext.tsx` |
| 面板类型/capabilities | `src/components/sidePanel/types.ts` |
| 内置面板 | `src/components/sidePanel/builtinPanels.tsx`、`WorkspacePanel.tsx`、`TrajectoryPanel.tsx` |
| alt screen 与鼠标追踪 | `src/ink/components/AlternateScreen.tsx` |
| Yoga 布局与命中测试 | `src/ink/renderer.ts`、`hit-test.ts`、`events/drag-event.ts` |
| 配置项与行为说明 | `docs/configuration.md`（`sidePanel.*`）、`docs/interaction.md`（`Ctrl+B`） |
