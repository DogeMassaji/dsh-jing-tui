# 启动器自动更新 Profile 与宿主行守卫

## 目标

- `jing-tui` 全局 npm 包更新后，用户只需启动一次 `jing-tui`，启动器自动把 `dsh-jing-tui` profile 内的 `dsh-jing-tui` 包同步到当前 launcher 版本；不要求用户再次执行 `dsh plugin`，不触碰 profile 的 `cordis.patch.yml` 用户配置。
- TUI bundle 继续携带 `@deepseek-ai/dsh-tool-subagent/model-selection-settings` 可选宿主行，并带条件守卫：宿主缺少该 subpath 或混合 profile 已挂载官方行时自动禁用。
- 核对本地 `feat/*` 分支（重点 `feat/dsh-v0.2.3-alpha.2`、`feat/dsh-v0.2.3-alpha.3`）的 patch 行、运行时依赖和 lockfile 是否存在遗漏依赖；结论记录在 REVIEW。

## 方案与关键决策

- 启动器以自身包版本为权威版本。profile 已存在但已安装 `dsh-jing-tui` 的版本与 launcher 版本不一致（或无法读出）时，先调用与首次初始化相同的 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` 命令（保留 pnpm `-w` 重试），成功后再启动；失败则退出 1，不启动旧版本。
- 不根据 profile 用户 `cordis.patch.yml` 做版本判断，也不改写它；`dsh plugin add` 只更新 profile 依赖与 bundle 包。
- 不新增配置开关；不改变 dev profile（`dsh-jing-tui-dev`）和 `jing-tui-dev` 的行为。
- 更新命令成功但已安装版本仍不匹配时，按失败处理并给出明确诊断，避免静默启动旧包或错误报告成功。
- 宿主行守卫使用 loader 表达式求值时的 `ctx.baseUrl` 与 Node `createRequire`，由 DSH 的 profile 包解析拦截从宿主安装域解析 subpath；不新增 TUI 对 `@deepseek-ai/dsh-tool-subagent` 的重复依赖。
- 依赖核对以 `package.json` 的 `dependencies` 与 `cordis.patch.yml` 插入行、运行时导入、`package-lock.json` 为准；可选宿主行属于显式宿主提供白名单，不需要写进依赖。

## 共享契约

- 启动器公共入口仍为 `runLauncher(argv, deps)`；`LauncherDeps`/`ProcessRunner` 注入方式不变，测试通过 `DSH_HOME`、fake profile manifest、fake `run` 观察命令序列与输出。
- `dsh plugin` 调用参数固定为 `plugin --profile dsh-jing-tui add [-w] dsh-jing-tui@<launcher version>`，捕获模式；启动仍为 `dsh --profile dsh-jing-tui <argv...>`，继承模式。
- 已存在且版本一致时不调用 `dsh plugin`，不输出额外文本。
- 首次初始化与升级共用同一 pnpm `-w` 重试语义；差异只在用户可见动作词（setting up / updating）及失败诊断。
- 宿主行 id 为 `dsh-jing-tui-subagent-model-selection-settings`，位于 `preset-host` 之前；`pack-check` 的宿主提供行白名单只允许精确字符串 `@deepseek-ai/dsh-tool-subagent/model-selection-settings`。

## 阶段

### P1 启动器按版本自动同步 profile 包
- Outcome: 全局 `dsh-jing-tui` 更新后，已有 profile 在下次 `jing-tui` 启动时自动升级到 launcher 版本；用户配置不丢；失败清晰退出。
- Depends on: none
- Parallel: serial（修改共享启动器与 README）
- Test scope: `test/launcher.test.ts`
- Impl scope: `src/cli/launcher.ts`, `README.md`, `README.zh-CN.md`
- Test contract:
  - 既有 profile 的已安装版本等于 launcher 版本：直接启动，仅一次 `mode: 'inherit'` 的 `dsh --profile dsh-jing-tui ...` 调用，无额外输出，参数/退出码/信号保持原样。
  - 既有 profile 的已安装版本不同于 launcher 版本：先调用 `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>`（capture），输出包含 update/setting 动作的提示；命令成功后启动，且 profile 目录下用户 `cordis.patch.yml` 内容保持不变。
  - 版本不一致时的升级命令失败（非零退出、spawn error 等）：不启动 TUI，退出码 1，stderr 给出失败动作与手动重试命令；pnpm `ERR_PNPM_ADDING_TO_ROOT` 时与首次初始化一样重试 `-w`。
  - 首次初始化（profile 缺失）行为与现有调用序列一致；初始化或升级命令报告成功但安装清单仍缺失/版本不匹配时失败退出。
  - `--help`/`--version` 不触发 profile 读写或 dsh 调用；README 描述单次 npm 更新后自动同步 profile、保留用户配置。
- Inputs: 用户要求“只更新一次就自动完成”；`~/.dsh/AGENTS.md` 开发隔离约束；`src/cli/launcher.ts`；`test/launcher.test.ts`；`README.md`、`README.zh-CN.md` 安装/发布说明。
- Acceptance: 上述 Test contract 全部通过；全量 typecheck/test/lint/format/arch/pack 通过。

### P2 可选子智能体模型设置宿主行守卫与打包校验
- Outcome: bundle patch 挂载可选宿主行并在不兼容 profile 中自动禁用；打包校验显式允许该宿主提供行且仍拒绝未声明依赖；发布文档说明该行为。
- Depends on: none（与 P1 文件范围不重叠，但按串行集成提交）
- Parallel: serial
- Test scope: `test/bundle.test.ts`, `test/pack-check.test.ts`
- Impl scope: `cordis.patch.yml`, `scripts/pack-check.ts`, `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`
- Test contract:
  - `cordis.patch.yml` 恰有一行 id `dsh-jing-tui-subagent-model-selection-settings`、name `@deepseek-ai/dsh-tool-subagent/model-selection-settings`，位于 `preset-host` 之前；disabled 表达式在宿主可解析该 subpath 且没有活跃官方行时为 false，在 subpath 不可解析或已有活跃官方行时为 true；官方行存在但 disabled 时仍启用 TUI 行。
  - `validatePatchDependencies` 接受该宿主提供行的精确 name，且不要求 `package.json` 复制该依赖；仍需拒绝未知 DSH 行/未声明依赖，运行时 DSH 依赖仍精确为五个 allowlist 行。
  - 版本改动文档记录该条件挂载行为。
- Inputs: 用户要求“守卫你爱加就加”；`scripts/pack-check.ts` 允许清单与校验逻辑；`test/bundle.test.ts`、`test/pack-check.test.ts`；DSH alpha.3 宿主包 subpath 导出与运行时解析拦截。
- Acceptance: P2 Test contract 全部通过不过在 P2 实现前测试应为红；全量检查通过。

## 集成顺序与风险

1. P1 测试（红）→ P1 实现（绿）→ 提交；随后 P2 测试（红）→ P2 实现（绿）→ 提交；最后独立 REVIEW 与必要 FIX。
2. 风险：`runLauncher` 现有测试的 fixture 版本（`PACKAGE_VERSION`）与注入 `readVersion: '9.9.9'` 不一致，测试需显式对齐版本；升级命令后要验证安装版本而非只看 profile 清单存在；`link:` profile 若版本相同不强制迁移，以保持开发/冒烟隔离。
3. 依赖核对：对本地 `feat/*` 分支自动核对 `package.json`、lockfile、patch 插入行、运行时/脚本导入与预设宿主包；若发现遗漏在本任务补上或记录在 REVIEW。
