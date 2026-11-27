# dsh-jing-tui

DSH 的终端前端：把 DSH Agent 的对话、工具调用、审批与提问收进一个 pi-tui 全屏界面。

- 只接 DSH 后端，模型与会话来自 DSH profile
- fullscreen 备用屏；退出、`SIGINT`、异常退出恢复终端
- 工具卡、审批 / 提问模态、`/new`、`/resume`、`/compact`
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
dsh plugin --profile dsh-jing-tui add ./dsh-jing-tui-0.1.0-dev.0.tgz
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

### 命令

`/new`、`/resume`、`/compact`、`/help`、`/quit`。`/compact` 与未知命令交给 DSH 命令服务；本地命令优先。

## 卸载

从 profile 的依赖里移除 `dsh-jing-tui`，并从 `dsh.profile.bundles` 删除同名条目，然后删除该 profile 的 lock / `node_modules` 中对应包。TUI 不修改 DSH 源码，不留下 patch。

## 首版边界

不做 regular / inline 模式、鼠标拖拽划选、图片 / Mermaid / LaTeX、fork / export、第三方 TUI 插件 API、`/model`、`@` 文件补全、`!` shell、启动动画、右侧 Dock、语法高亮。英文以外语言不在首版范围。

## 开发

```sh
npm run build
npm test
```

测试使用 fake Terminal 与 fake DSH 服务，不需要真实终端、真实模型或网络。
