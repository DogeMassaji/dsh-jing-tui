# TUI 退出画面与完整对话导出备忘

> 日期：2026-11-29 | 状态：备忘，不进入当前版本范围

## 背景

用户反馈：退出 `dsh-jing-tui` 后，终端仍残留右侧 Dock 和 status bar；即使强制重绘，画面里也只有用户提问和侧栏，没有 assistant 回答。

当前修复（`a022eac`）选择**退出时不重绘 TUI**：

```ts
this.tui.stop({ preserveScreen: true })
```

只退出 alternate screen，恢复 shell 原有画面。这样不会残留侧栏，也不会打印一份残缺对话。

## 为什么默认 stop 的重绘内容不对

pi-tui 的 `TuiAltScreen.afterTerminalStop()` 在非 `preserveScreen` 分支会：

1. 发 `\x1b[?1049l` 退出 alternate screen；
2. 调用 `this.render(width)`；
3. 把结果逐行写到 shell 主屏。

问题在于 `this.render(width)` 只走：

```ts
layoutRoot.render(width)
```

而不是正常渲染帧的：

```ts
renderLayoutFrame(root, width, height)
```

因此它没有完整的视口高度、滚动位置、overlay 合成与 cursor 处理。`ScrollView` 只能给出当前状态下的残缺内容，assistant 回答很容易落在视口外；`DockView` 又按 `terminal.rows` 自己渲染，所以侧栏反而完整出现。

结论：**不能把 alt-screen 的最后一帧当作可靠 transcript 快照**，也不应该为了“保留对话”去修补这条兜底路径。

## 后续功能建议：显式的对话导出

如果以后需要“退出后保留完整对话”，应作为独立功能实现，而不是恢复 `stop()` 默认重绘。

建议方向：

- 增加 `TranscriptView` 的全量渲染接口，例如 `toLines(width)` / `renderPlain(width)`，直接遍历所有 block，不经过 `ScrollView` 视口。
- 在 `tui.stop()` **之前**生成快照，退出 alternate screen 后再写到 stdout，或写入文件 / 交给 pager。
- 入口优先做成显式命令，例如 `/export [path]` 或 `--print-transcript`，避免每次退出都污染 shell。
- 保留用户/assistant 顺序、工具卡、thinking 折叠状态、diff 与 ANSI 主题；无色模式也要可读。
- 大会话需要流式写入或分页，避免一次性占用过多内存。
- 测试覆盖 80/120 列、中文宽字符、长行、工具卡、thinking、多轮对话；不依赖真实终端、模型或网络。

## 待定问题

- 只在 `/quit` 导出，还是 `Ctrl+C` 退出也导出？
- 默认输出到 stdout、文件，还是打开 pager？
- 是否保留颜色？是否提供 Markdown / 纯文本两种格式？
- 导出是否应包含被折叠的 thinking 和完整工具输出？

## 相关文件

- `src/ui/app.ts`：`quit()` / `dispose()` 的 `tui.stop({ preserveScreen: true })`
- `src/ui/transcript-view.ts`：完整 transcript 渲染入口
- `node_modules/@earendil-works/pi-tui/dist/tui-alt-screen.js`：`afterTerminalStop()` 的默认重绘逻辑
- `docs/02-技术验证/工具输出流式能力备忘.md`：另一项暂不实现的输出能力
