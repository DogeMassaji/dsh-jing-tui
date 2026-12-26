# 安装多个 DSH 版本

> 本文是 `SKILL.md` 的中文对照，仅供人阅读；`SKILL.md` 不引用本文件，DSH skill 加载时只读取 `SKILL.md`。

任务会提供目标版本号 `<version>`。将其安装到 `$HOME/.local/dsh/<version>`，并生成命令 `$HOME/.local/bin/dsh-<version>`；不要修改 `PATH` 中默认的 `dsh`，也不要修改 `$DSH_HOME` 下的 profile、会话或配置。

## 步骤

1. 检查 Node 是否满足版本要求：`npm view @deepseek-ai/dsh@<version> engines.node`。如果不满足，停下并报告；不要切换 Node。
2. 如果 `$HOME/.local/bin/dsh-<version>` 已存在且其 `--version` 等于 `<version>`，跳过安装；否则运行：
   ```sh
   npm install -g --prefix "$HOME/.local/dsh/<version>" "@deepseek-ai/dsh@<version>"
   ```
   如果默认 registry 缺少该版本，加上 `--registry=https://registry.npmjs.org/`。
3. 写入包装命令并赋予执行权限：
   ```sh
   cat > "$HOME/.local/bin/dsh-<version>" <<'EOF'
   #!/bin/sh
   exec "$HOME/.local/dsh/<version>/bin/dsh" "$@"
   EOF
   chmod +x "$HOME/.local/bin/dsh-<version>"
   ```
   确认 `$HOME/.local/bin` 在 `PATH` 中；如果不在，报告如何用绝对路径调用。
4. 验证并报告：
   - `dsh-<version> --version` 输出 `<version>`；
   - 默认 `dsh --version` 与安装前的值一致；
   - 前缀为 `$HOME/.local/dsh/<version>`，命令为 `$HOME/.local/bin/dsh-<version>`。
   如果任一验证失败，立即停止，报告原始错误和退出码，保留已安装内容，不要通过修改上游依赖版本来绕过失败。

## 规则

1. 不要触碰默认 `dsh`：不要修改全局 npm 安装或 `PATH` 顺序。
2. 一次只安装一个版本。
3. 不要修改 `$DSH_HOME` 或任何 profile；版本化命令默认与默认 `dsh` 共享 `$DSH_HOME`。
