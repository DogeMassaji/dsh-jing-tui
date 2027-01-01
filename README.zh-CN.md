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

- Node `^24.22.3 || >=26.13.1`
- DSH `0.2.3-alpha.3`
- 可交互 TTY

## 安装

当前验证的 DSH 版本为 `0.2.3-alpha.3`。为避免 DSH 意外升级导致宿主接口不匹配，安装时暂时固定该版本。

### 全局命令（推荐）

```sh
npm install -g @deepseek-ai/dsh@0.2.3-alpha.3 dsh-jing-tui
jing-tui
```

`jing-tui` 启动独立的 `dsh-jing-tui` profile，并把所有参数转发给 `dsh --profile dsh-jing-tui`。首次运行会自动通过 DSH 插件管理器执行 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 初始化 profile（需要 `dsh` 在 `PATH` 中，首次初始化需要 `pnpm`）；更新全局 `dsh-jing-tui` npm 包后，再次启动一次 `jing-tui` 就会自动把已有 profile 内的包同步到启动器版本，无需手动执行 `dsh plugin`，也不会改动 profile 的用户 `cordis.patch.yml`。不需要手动创建 profile 或编辑 profile 清单。`jing-tui --help` 和 `jing-tui --version` 只描述启动器本身。

### 手动安装 profile（可选）

只有不使用 `jing-tui` 启动器、直接运行 `dsh --profile dsh-jing-tui`，或自动初始化/更新失败时，才需要手动安装：

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

`dsh plugin` 首次使用会自动创建 profile，以 `@deepseek-ai/dsh-base` 为初始 bundle，并把声明了 `dsh.bundle` 的 `dsh-jing-tui` 追加到 `dsh.profile.bundles`。完成后 profile 清单应类似：

```json
"dsh": {
  "profile": {
    "bundles": ["@deepseek-ai/dsh-base", "dsh-jing-tui"]
  }
}
```

本地开发使用独立的链接 profile，见[开发版与发布版 profile](#开发版与发布版-profile)。

### Profile 说明

DSH profile 是 `$DSH_HOME/profiles/<name>/` 下的目录（`$DSH_HOME` 默认为 `~/.dsh`），包含 `package.json`（`dsh.profile.bundles` 及 bundle 依赖）、`node_modules` 与 `cordis.patch.yml`（profile 独立配置）。`dsh --profile <name>` 启动该 profile，`dsh plugin --profile <name> add <package>` 创建或更新它。会话、工作区、凭据与 TUI UI 默认值位于 `$DSH_HOME` 下，由所有 profile 共享；各 profile 的 `cordis.patch.yml` 相互独立。

本项目使用两个 profile：`dsh-jing-tui`（npm 发布版，由 `jing-tui` 启动）与 `dsh-jing-tui-dev`（链接本地 checkout，由 `dsh --profile dsh-jing-tui-dev` 或 `jing-tui-dev` 启动）。

### 模型配置

`dsh-base` 提供默认模型路由 `deepseek-official / deepseek-flash`，使用 `DEEPSEEK_API_KEY`（环境变量或 `$DSH_HOME/.credentials.yaml` 中的凭据）。安装和启动本身不需要手动编辑模型配置；配置好凭据即可直接使用。

如果要使用 DeepSeek 账号登录（`deepseek-account`）、第三方 provider 或自定义网关，可以进入 TUI 后通过 `/provider` 配置 provider 与凭据，再用 `/model` 选择模型和推理强度；选择会由 DSH 写入当前 profile 的 `$DSH_HOME/profiles/<profile>/cordis.patch.yml`（`dsh-jing-tui` 或 `dsh-jing-tui-dev`），作为新会话的默认模型。也可以在启动前手动编辑该文件，例如：

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

把 provider 和 model 换成你的 DSH 环境里可用的路由。凭据仍使用 `$DSH_HOME/.credentials.yaml` 或环境变量。

`jing-tui` 使用独立 profile：Web profile 里的模型、provider 和界面设置不会自动继承；`$DSH_HOME/.credentials.yaml`、环境变量、会话与工作区是共享的。需要让所有 profile 共用某项配置时，可以写入 home 级 `$DSH_HOME/cordis.patch.yml`。

## 使用

```sh
jing-tui
```

等价于 `dsh --profile dsh-jing-tui`。在要工作的项目目录下启动。预设、权限与界面设置的全局默认值保存在 `$DSH_HOME/dsh-jing-tui.defaults.json`；模型默认值由当前 profile 的 DSH 默认模型设置决定。完整快捷键参考可运行 `/help`。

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
| `esc` | 关闭弹层或补全；优先取消最新一条待发送消息；中断运行中的回答；空闲时双击从历史分支 |
| `ctrl+c` | 取消/清空，或进入退出流程 |
| `ctrl+d` | 退出（有输入或任务时需连续按两次） |
| `pgup` / `pgdn` | 滚动对话记录 |
| `alt+h` | `@` 补全时包含隐藏和 ignored 文件 |

终端支持鼠标时，可点击步骤标题、思考/工具标题、Todo 标题与 Present 文件行。

### 命令

`/new`、`/resume`、`/model`、`/provider`、`/effort`、`/bg`、`/tree`、`/jobs`、`/team`、`/subagents`、`/parent`、`/permission`、`/preset`、`/settings`、`/rename <title>`、`/compact`、`/help`、`/quit`。

本地未处理的 `/` 行会转交给 DSH，作为普通消息发送，以 `/技能名` 形式输入的技能调用也一样。`/permission`、`/preset`、`/model`、`/provider`、`/settings` 会打开底部列表，可直接输入过滤，`enter` 应用。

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

### 开发版与发布版 profile

开发版 profile 可独立配置，不依赖发布版。前置要求：Node `^24.22.3 || >=26.13.1`，且 `dsh` `0.2.3-alpha.3` 与 `pnpm` 在 `PATH` 中（如未安装可执行 `npm install -g @deepseek-ai/dsh@0.2.3-alpha.3 pnpm`）。在仓库根目录执行以下命令。

#### 开发版 profile

```sh
npm ci
npm run build
dsh plugin --profile dsh-jing-tui-dev add "$PWD"
cp examples/dev-profile.cordis.patch.yml "${DSH_HOME:-$HOME/.dsh}/profiles/dsh-jing-tui-dev/cordis.patch.yml"
```

模板会为新会话设置默认模型路由。按你的 DSH 环境修改复制后的 `cordis.patch.yml`，或在 TUI 内用 `/provider`、`/model` 配置（见[模型配置](#模型配置)）。

直接启动开发版：

```sh
dsh --profile dsh-jing-tui-dev
```

或安装一次 `jing-tui-dev` 包装命令（要求 `$HOME/.local/bin` 在 `PATH` 中）：

```sh
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/jing-tui-dev" <<'EOF'
#!/bin/sh
exec dsh --profile dsh-jing-tui-dev "$@"
EOF
chmod +x "$HOME/.local/bin/jing-tui-dev"
jing-tui-dev
```

修改源码后重新运行 `npm run build`，链接的 profile 会加载 `dist/`。开发版 profile 与其他 profile 共享 `$DSH_HOME` 下的会话、工作区、凭据与 UI 默认值，`cordis.patch.yml` 相互独立。

#### 发布版 profile（可选）

要与开发版并行运行 npm 发布版，执行：

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

全局 `jing-tui` 首次运行会自动初始化该 profile；更新全局 npm 包后，下次启动会自动把已有 profile 内的包同步到启动器版本，不会改动 profile 的用户 `cordis.patch.yml`。手动执行 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 仅为可选，仅用于故障恢复或不使用启动器时安装。

完整行为基线：[功能目录](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/zh-CN/README.md) · [视觉样式规范](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/zh-CN/README.md) · [English docs](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md)

## License

[MITNC-1.0 (MIT + NO CLAUDE)](LICENSE)
