# dsh-jing-tui

DSH 的终端前端：把 DSH Agent 的对话、工具调用、审批与提问收进一个 pi-tui 全屏界面。

- 只接 DSH 后端，模型与会话来自 DSH profile
- fullscreen 备用屏；退出、`SIGINT`、异常退出恢复终端
- 工具卡、审批 / 提问模态、会话工作台、`/model` 与推理强度、`@` 文件补全
- 右侧 Dock：工作区会话树、子代理、job、TODO
- 12 种语言语法高亮与 diff 着色
- 长会话增量渲染：10,000 事件后仍只重排尾部
- 英文界面；文案从第一天走 i18n 消息目录

## 环境

- Node `>=22.19`
- DSH `0.2.2-rc.5` 及以上
- 可交互 TTY

## 构建

```sh
npm install
npm run build
npm test
```

## 安装到独立 profile

推荐使用独立的 `dsh-jing-tui` profile，与 web 或现有 TUI 并行运行。先创建 profile 目录：

```sh
mkdir -p ~/.dsh/profiles/dsh-jing-tui
```

`~/.dsh/profiles/dsh-jing-tui/package.json` 至少包含：

```json
{
  "name": "dsh-profile-dsh-jing-tui",
  "private": true,
  "dependencies": {
    "dsh-jing-tui": "link:/absolute/path/to/dsh-jing-tui"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-jing-tui"
      ]
    }
  }
}
```

或者先 `npm pack`，再用 DSH 的插件管理器安装 tarball：

```sh
npm pack
dsh plugin --profile dsh-jing-tui add ./dsh-jing-tui-0.1.0-dev.1.tgz
```

安装后确认 `dsh.profile.bundles` 同时列了 `@deepseek-ai/dsh-base` 与 `dsh-jing-tui`。

### 模型配置

TUI 不写死 provider / model。模型路由由 profile 决定；例如：

`~/.dsh/profiles/dsh-jing-tui/cordis.patch.yml`

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

把 provider / model 换成你的 DSH 环境里可用的路由。凭据沿用 `$DSH_HOME/.credentials.yaml` 或环境变量，TUI 不另建登录。

TUI 软探测以下可选服务，缺失时对应能力降级为空态或诊断，不影响主对话：`workspaceFiles`（`@` 补全）、`subagents` / `jobs`（Dock 面板）、`sessionTitle`（`/rename`）、`llm`（`/model`）。

## 启动

```sh
dsh --profile dsh-jing-tui
```

进入项目目录后启动，新建会话的 `cwd` 就是当前目录。

fullscreen 期间宿主写入 stderr 的日志会改道到 `$DSH_HOME/logs/dsh-jing-tui.log`，避免撕裂画面。

### 快捷键

| 键 | 行为 |
|---|---|
| `Enter` | 发送 |
| `Ctrl+J` | 换行 |
| `↑` / `↓` | 历史 / 模态内选择 |
| `Ctrl+T` | 展开 / 折叠 thinking |
| `Ctrl+C` | 运行中中断；空闲时退出 |
| `Esc` | 关闭模态 |
| `PgUp` / `PgDn` | 滚动 transcript |
| `Ctrl+B` / `Ctrl+G` | 右侧 Dock：收起时展开并聚焦；已展开但焦点在聊天时聚焦；已在 Dock 时收起（`Ctrl+G` 为 tmux 冲突备用键） |
| `Alt+H` | `@` 补全时切换隐藏 / ignored 文件 |
| `Tab` / `Shift+Tab` | Dock 聚焦时循环四个子界面 |
| `←` / `→` | Dock 工作区折叠 / 展开工作区分组 |

### 命令

`/new`、`/resume`、`/model`、`/rename <title>`、`/compact`、`/help`、`/quit`。`/compact` 与未知命令交给 DSH 命令服务；本地命令优先。

### 右侧 Dock

- 宽终端首次启动收起，`Ctrl+B` 展开并聚焦；之后按上次展开状态恢复。窄终端默认收起，`Ctrl+B` 以覆盖层打开。
- `Tab` / `Shift+Tab` 在 `workspace → subagents → jobs → todo` 间循环；`Esc` 回聊天。
- `workspace` 只展示「工作区 → 会话」两级树，不做文件树；会话切换失败保留当前会话。
- 子代理、job 与 TODO 来自 DSH 服务或会话事件；服务缺失时显示空态，不影响其他面板。
- 宽度 24–60、展开状态与当前面板保存在 `$DSH_HOME/storages/dsh-jing-tui/ui.json`。

### `@` 文件补全

在 token 起始输入 `@`，继续输入作为查询；`↑/↓` 选择，`Tab` / `Enter` 接受，`Esc` 关闭。只插入相对路径，不读取文件内容；目录追加 `/` 后继续补全。默认遵守 ignore 且隐藏隐藏文件；`Alt+H` 切换为包含隐藏与 ignored 路径。目录列举本身不带 ignore 过滤，键入路径时按 ignore 搜索。

### 语法高亮

fenced code block 按语言高亮：TypeScript / JavaScript / JSON / Python / Go / Rust / Bash / SQL / Markdown / YAML / HTML / CSS，以及 diff。未知语言回退普通等宽文本；高亮只改颜色，不改变可见宽度。

## 卸载

从 profile 的依赖里移除 `dsh-jing-tui`，并从 `dsh.profile.bundles` 删除同名条目，然后删除该 profile 的 lock / `node_modules` 中对应包。TUI 不修改 DSH 源码，不留下 patch。

## 边界（v0.1.0-dev.1）

不做 regular / inline 模式、多窗口、多根会话并行、图片 / Mermaid / LaTeX、语音、删除 / 归档 / fork / rewind / export、Dock 内文件树、`!` shell、启动动画、第三方 TUI 插件 API、多后端登录。F14 运行态第二行、F15 `zh-CN`、F16 完成通知为 P1；F17 工具输出流式等待 DSH 进度契约。

## 手工验收清单

自动化测试覆盖 80×24 / 120×40 的渲染与 resize，但以下项需在真实终端执行并记录：

1. `tmux`：默认 `C-b` 是 tmux prefix，TUI 收不到；用 `Ctrl+G` 验证 Dock 开合，或 `set -g prefix C-a` 后重试 `Ctrl+B`。
2. `tmux` 内缩放：80×24 ↔ 120×40 各 10 次，确认 Dock 覆盖层/常驻切换、焦点与输入不丢。
3. 真实 IME：中文组合输入 `@文件` 与普通消息，确认不丢字、不误发送。
4. 2 小时 soak：3 个子代理 + 多次工具调用 + `/model` 切换，观察输入回显、RSS 与退出恢复。
5. 120×40 常驻 Dock 下滚动主 transcript，确认滚轮不链式滚动 Dock，反之亦然。

## 开发

```sh
npm run build
npm test
```

测试使用 fake Terminal 与 fake DSH 服务，不需要真实终端、真实模型或网络。
