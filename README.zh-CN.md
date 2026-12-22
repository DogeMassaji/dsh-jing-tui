# dsh-jing-tui

[English](README.md)

DeepSeek Harness 的终端界面。

DSH 的全屏终端前端：对话、工具调用、审批与提问、会话、Provider、预设与后台任务都在一个终端界面内完成。只接 DSH 后端，使用独立 profile 运行，可与 DSH Web 及其他客户端并行工作。

## 功能

- 全屏界面：工具卡、思考块、Todo/Present 块与跳转最新提示
- 会话管理：`/new`、`/resume`、`/tree`、`/fork`，以及 `/bg`、`/jobs`、`/subagents`、`/team` 后台视图
- 模型与 Provider：`/model`、`/effort`、`/provider`、`/login`、`/logout`
- Agent 预设（Standard / PTC / Minimal / Creator）与权限预设
- `@` 文件补全、剪贴板图片附件、12 种语言语法高亮与 diff 着色
- 英文界面，文案走 i18n 消息目录

## 环境

- Node `>=24.9.0`
- DSH `0.2.2-rc.5`
- 可交互 TTY

## 安装

### 全局命令（推荐）

```sh
npm install -g @deepseek-ai/dsh dsh-jing-tui
jing-tui
```

`jing-tui` 启动独立的 `dsh-jing-tui` profile，并把所有参数转发给 `dsh --profile dsh-jing-tui`。首次运行会通过 DSH 插件管理器初始化 profile（需要 `pnpm`）。`jing-tui --help` 和 `jing-tui --version` 只描述启动器本身。

### 手动安装 profile

```sh
mkdir -p ~/.dsh/profiles/dsh-jing-tui
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

确保 profile 清单同时列出两个 bundle：

```json
"dsh": {
  "profile": {
    "bundles": ["@deepseek-ai/dsh-base", "dsh-jing-tui"]
  }
}
```

本地开发时可在 profile 依赖里使用 `"dsh-jing-tui": "link:/absolute/path/to/dsh-jing-tui"`。

### 模型配置

模型路由由 profile 决定。例如在 `~/.dsh/profiles/dsh-jing-tui/cordis.patch.yml` 中：

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

把 provider 和 model 换成你的 DSH 环境里可用的路由。凭据仍使用 `$DSH_HOME/.credentials.yaml` 或环境变量。

## 使用

```sh
jing-tui
```

等价于 `dsh --profile dsh-jing-tui`。在要工作的项目目录下启动。预设、权限与界面设置的全局默认值保存在 `$DSH_HOME/dsh-jing-tui.defaults.json`；模型默认值使用 DSH 的全局默认模型设置。完整快捷键参考可运行 `/help`。

### 常用快捷键

| 按键 | 行为 |
|---|---|
| `enter` | 发送 |
| `ctrl+j` | 换行 |
| `ctrl+v` | 粘贴剪贴板图片、文件路径或文本 |
| `tab` / `shift+tab` | 编辑器为空时切换会话；否则用于补全或附件导航 |
| `ctrl+t` / `ctrl+o` | 展开 / 收起思考 / 工具输出 |
| `ctrl+e` / `ctrl+l` | 展开 / 收起当前轮步骤 / 当前所有 Todo 块 |
| `ctrl+end` | 跳到最新并恢复跟随 |
| `esc` | 关闭弹层或补全；中断运行中的回答；空闲时双击从历史分支 |
| `ctrl+c` | 取消/清空，或进入退出流程 |
| `ctrl+d` | 退出（有输入或任务时需连续按两次） |
| `pgup` / `pgdn` | 滚动对话记录 |
| `alt+h` | `@` 补全时包含隐藏和 ignored 文件 |

终端支持鼠标时，可点击步骤标题、思考/工具标题、Todo 标题与 Present 文件行。

### 命令

`/new`、`/resume`、`/model`、`/provider`、`/effort`、`/bg`、`/tree`、`/jobs`、`/team`、`/subagents`、`/parent`、`/permission`、`/preset`、`/settings`、`/rename <title>`、`/compact`、`/help`、`/quit`。

本地未处理的 `/` 命令会转交给 DSH；`/dev`、`/rush` 等技能调用按普通消息发送。`/permission`、`/preset`、`/model`、`/provider`、`/settings` 会打开底部列表，可直接输入过滤，`enter` 应用。

### 预设、补全与高亮

- 内置 Agent 预设：`standard`、`ptc`、`minimal`、`cordis`；自定义预设位于 `$DSH_HOME/.agent-presets/<id>/`。
- 输入 `@` 触发文件补全；`alt+h` 切换是否包含隐藏和 ignored 路径。
- 代码块支持 TypeScript、JavaScript、JSON、Python、Go、Rust、Bash、SQL、Markdown、YAML、HTML、CSS 以及 diff 高亮。

## 卸载

```sh
npm uninstall -g dsh-jing-tui
```

同时从 profile 依赖和 `dsh.profile.bundles` 中移除 `dsh-jing-tui`。TUI 不修改 DSH 源码，也不留下 patch。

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

默认测试离线运行，使用 fake terminal 与 fake DSH 服务。真实 DSH 契约与 PTY 冒烟通过 `npm run test:contract`、`npm run test:smoke` 按需开启。

完整行为基线：[功能目录](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md) · [视觉样式规范](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/zh-CN/README.md) · [English docs](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md)

## License

[MIT](LICENSE)
