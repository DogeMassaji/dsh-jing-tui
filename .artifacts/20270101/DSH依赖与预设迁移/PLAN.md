# PLAN — DSH 依赖对齐、预设与组合迁移

> 日期：2027-01-01 | 依据：用户请求 `实现版本基线中DSH 与 Cordis 依赖对齐 和 预设与组合迁移，并修改jing-tui-dev对应的版本`；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的「版本基线」及 4.1、4.6、4.8、4.12、4.14、4.18 条

## 1. 目标、范围与假设

将仓库 DSH 版本基线从 `0.2.3-alpha.2` 升级到 `0.2.3-alpha.3`，完成该版本要求的内置预设与 TUI bundle 组合迁移，并把本机 `jing-tui-dev` 开发入口切换到 `dsh-0.2.3-alpha.3`。

### 验收基线

- **A1（依赖对齐）**：`package.json` / `package-lock.json` 中全部 `@deepseek-ai/dsh-*` 精确对齐 `0.2.3-alpha.3`；`@deepseek-ai/cordis` 保持 `4.2.1`；运行时依赖与 `cordis.patch.yml` 插入行一一对应，host 依赖 allowlist 同步。
- **A2（预设与组合迁移）**：四个内置预设的 `agent.cordis.yml` / `preset.yml` 与 `0.2.3-alpha.3` 上游 `dsh-web-app/presets/*.patch.yml` 对齐：移除 `applyPatch: false`，`tool-office` 改为 `tool-document`，`tool-executor-ptc` 改为 `tool-registry-ptc`；TUI bundle 组合移除已删除的 `@deepseek-ai/dsh-tool-cordis/host` 行，并补齐 `office-kit`、`skill-office`、`mcp-manager` 组合行及其条件禁用表达式。
- **A3（jing-tui-dev 版本）**：本机 `jing-tui-dev` 包装命令改用 `dsh-0.2.3-alpha.3`，`dsh-jing-tui-dev` profile 仍链接本地 checkout，不触碰发布版 profile。
- **A4（验证）**：离线门禁（typecheck、默认测试、lint、format、arch、pack）通过；使用隔离 `dsh-0.2.3-alpha.3` 的真实 contract / PTY smoke 与 `--dump-config` 验证通过。
- **A5（文档与 CI 同步）**：`.github/workflows/smoke.yml`、README 与功能目录 14/15 中英文文档的 DSH 版本声明同步到 `0.2.3-alpha.3`。
- **A6（版本状态表）**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的结论、版本基线与受影响条目状态表按本次实际实现与验证证据改写，不把未完成项标为完成。

### 范围边界与假设

- 同步「文档 / README / CI 同步 DSH 版本」中与目标基线相关的版本声明：`README.md`、`README.zh-CN.md`、`docs/feature-catalog/14-compatibility-and-maintenance.md`、`docs/feature-catalog/zh-CN/14-compatibility-and-maintenance.md`、`docs/feature-catalog/15-architecture-and-maintenance-summary.md`、`docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md`，以及 `.github/workflows/smoke.yml` 与其契约测试。
- 改写 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 中与本次迁移直接相关的结论、版本基线状态和 4.1/4.6/4.8/4.12/4.18/4.19 状态说明；未实施或未做运行态验收的 TUI 缺口保持原状态或如实标注剩余验收项，不扩展实现这些缺口。
- `mcp-manager` 仅作为宿主组合行补齐（与 `dsh-web-app` 对齐、带条件禁用），**不**实现 TUI 的 MCP 管理界面或配置入口（4.14 仍按「不做」处理）。
- 不实现其他 🟥 TUI 功能缺口（系统指令更新、子智能体图片/模型切换、统一 Inspect、复制会话 ID、`@` 插件引用等）。
- 文档版本声明同步只覆盖上述产品文档与功能目录中的 DSH/Node 版本声明，不改写视觉规范或历史版本文档。
- 预设只迁移 `config.plugins` 数据；不改变 preset-host 的注册机制、`/preset` 行为或用户自定义预设机制。

## 2. 技术方案与关键决策

- **单一版本来源**：精确版本写入 `package.json`，由 `npm install` 重新解析 `package-lock.json`；不手工拼改 lockfile。保留 `engines.node` 与 `overrides.undici` 现状。
- **运行时依赖只服务插入行**：`cordis.patch.yml` 中 bundle 自身插入的 `@deepseek-ai/*` 行必须在 TUI 的 `dependencies` 中声明，并由 `pack-check` 的 allowlist 精确约束；预设文件内引用的宿主包由 preset-host 从 DSH 安装锚点解析，不进入 TUI 运行时依赖。因此移除 `@deepseek-ai/dsh-tool-cordis`，新增 `office-kit`、`skill-office`、`mcp-manager`。
- **组合行沿用条件禁用模式**：新插入行沿用现有 workspace / runner 行的 `!!js` 表达式，仅当宿主（如混合 Web profile）没有活跃的同 id、同 name 官方行时才启用；配置值复制上游 Web bundle 的对应行，避免桌面/非桌面 Python 环境偏差。
- **预设迁移保持上游顺序与 `!!js` 表达**：只改版本目标、移除 `applyPatch: false`、替换被移除的插件行，保持 `!!js` 表达式原样与上游顺序；来源注释更新为 `DSH 0.2.3-alpha.3`。
- **TUI 展示层无需新增卡片类型**：宿主 `apply_patch` 使用 `diff` 卡，`document_*` 使用 `generic` 卡，均为 TUI 现有支持面；本阶段用契约测试锁定展示兼容，不改生产展示逻辑。
- **开发入口版本**：只修改本机 `$HOME/.local/bin/jing-tui-dev` 指向 `dsh-0.2.3-alpha.3`；不把该外部脚本纳入仓库，不改发布版 profile。

### 共享契约

1. `package.json` 仍是唯一依赖版本声明源；所有 `@deepseek-ai/dsh-*` 运行时/开发依赖精确为 `0.2.3-alpha.3`，`@deepseek-ai/cordis` 精确为 `4.2.1`，`engines.node` 保持 `^24.22.3 || >=26.13.1`。
2. 运行时 DSH 依赖精确为 `pack-check` allowlist 中列出的六个包：`dsh-workspace`、`dsh-api-workspace-files`、`dsh-cordis-host-runner`、`dsh-office-kit`、`dsh-skill-office`、`dsh-mcp-manager`；不允许其他 `@deepseek-ai/*` 运行时依赖，不允许插入包的非允许子路径。
3. TUI bundle patch 必须包含每个 allowlist 行且仅一次；`workspace`、`workspace-files`、`cordis-host-runner`、`office-kit`、`skill-office`、`mcp-manager` 各有条件禁用表达式，当存在活跃的同 id、同 name 宿主行时禁用；`preset-host` 与 `dsh-jing-tui` 行保留；旧 `@deepseek-ai/dsh-tool-cordis/host` 行不存在。
4. 内置预设不再引用已移除的 `dsh-tool-office`、`dsh-tool-executor-ptc`；`tool-fs` 不再配置 `applyPatch: false`；standard 与 ptc 挂载 `tool-document`，ptc 挂载 `tool-registry-ptc`；四个预设及元数据的来源目标版本注释均为 `DSH 0.2.3-alpha.3`。
5. 宿主 `--dump-config` 在 TUI-only profile（`@deepseek-ai/dsh-base` + `dsh-jing-tui`）中应显示新插入的 `office-kit`、`skill-office`、`mcp-manager` 行，且不出现旧 `dsh-tool-cordis/host` 行。
6. 产品文档（README、功能目录 14/15 的中英文版本）中的 DSH 版本声明与 `package.json` 目标版本一致，为 `0.2.3-alpha.3`，不残留旧基线版本声明。
7. `jing-tui-dev` 的执行目标为 `dsh-0.2.3-alpha.3`；开发 profile 的 `node_modules/dsh-jing-tui` 必须解析到当前仓库 checkout。
8. `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的状态表按实际完成与验收证据改写：已完成的依赖对齐、预设与组合迁移、文档/README/CI 同步和隔离 alpha.3 契约/冒烟验收标 ✅ 或保留 🟨 并写明剩余验收；未实施的 TUI 功能缺口不得误标完成。

## 3. 阶段拆分

### P1 依赖基线、组合补丁与宿主契约

- **Outcome**：仓库 DSH 依赖与 lockfile 对齐 `0.2.3-alpha.3`；`cordis.patch.yml` 完成 alpha.3 组合迁移；`pack-check` 依赖 allowlist 与校验随插入行更新；CI smoke 目标版本同步；真实契约测试断言新组合行。
- **Depends on**：none
- **Parallel**：serial（后续 P2 依赖本阶段的依赖安装结果与基线测试合同）
- **Test scope**：`test/bundle.test.ts`、`test/pack-check.test.ts`、`test/platform-workflows.test.ts`、`test/live/dsh-contract-live.test.ts`
- **Impl scope**：`package.json`、`package-lock.json`、`cordis.patch.yml`、`scripts/pack-check.ts`、`.github/workflows/smoke.yml`
- **Test contract**：
  - `package.json` 的 `engines.node` 保持 `^24.22.3 || >=26.13.1`；全部 `@deepseek-ai/dsh-*` 运行时/开发依赖精确为 `0.2.3-alpha.3`；`@deepseek-ai/cordis` 精确为 `4.2.1`；lockfile 根声明与全部解析出的 `@deepseek-ai/dsh-*` 均为 `0.2.3-alpha.3`，`@deepseek-ai/cordis` 为 `4.2.1`。
  - 运行时依赖集合与 allowlist 精确一致（六包），不含 `@deepseek-ai/dsh-tool-cordis`；`pack-check` 接受新 allowlist 六包，拒绝未声明 DSH 包、旧 `dsh-tool-cordis/host` 及任意不允许子路径；`validateHostDependencies` 对缺任一允许包、多出非允许包报错。
  - `cordis.patch.yml` 首次 insert 保留 workspace、workspace-files、cordis-host-runner、preset-host、dsh-jing-tui 行；每条新组合行（`office-kit`、`skill-office`、`mcp-manager`）恰好一条，带预期名称/配置与条件禁用表达式：当 loader 中存在同 id 同 name 的活跃行时结果为 true，仅 id 错、仅 name 错、已有行被禁用或空列表时为 false。旧 `dsh-tool-cordis/host` 行不存在。workspace 早于 workspace-files，workspace-files 早于 preset-host，各新组合行与 runner 均早于 preset-host，preset-host 早于 dsh-jing-tui；`HOST_OWNED_ROWS` 禁用清单保持既有契约。
  - smoke workflow 安装 `@deepseek-ai/dsh@0.2.3-alpha.3`，其测试断言对应更新。
  - opt-in 真实契约测试在 `--dump-config` 中观察到 preset-host、dsh-jing-tui、workspace、cordis-host-runner、office-kit、skill-office、mcp-manager 行，并断言不存在 `@deepseek-ai/dsh-tool-cordis/host` 行。
- **Inputs**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 版本基线、4.6、4.8、4.12、4.14；本机 `~/.local/dsh/0.2.3-alpha.3/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-web-app/cordis.patch.yml` 与对应包元数据；当前 `package.json`、`package-lock.json`、`cordis.patch.yml`、`scripts/pack-check.ts`、`.github/workflows/smoke.yml` 及相关测试；共享契约 1–3、5。
- **Acceptance**：A1、A2（组合与依赖部分）、A4（宿主行部分）、A5（CI 部分）
- **Notes**：lockfile 由 `npm install` 生成；删除旧 `tool-cordis/host` allowlist 子路径白名单及其专用测试；不得引入 README/功能目录改动。

### P2 内置预设迁移与展示契约

- **Outcome**：四个内置预设与 `0.2.3-alpha.3` 上游一致，移除 `applyPatch: false`、迁移 Office 与 PTC 插件行、更新版本来源注释；PTC 折叠注释改指新注册表包；TUI 对 `apply_patch` 与 `document_*` 的展示契约有测试覆盖。
- **Depends on**：P1
- **Parallel**：serial（与 P1 串行提交，确保每个提交在统一依赖基线下可验证）
- **Test scope**：`test/preset-data.test.ts`、`test/tool-presenters.test.ts`
- **Impl scope**：`presets/standard/agent.cordis.yml`、`presets/standard/preset.yml`、`presets/ptc/agent.cordis.yml`、`presets/ptc/preset.yml`、`presets/cordis/agent.cordis.yml`、`presets/cordis/preset.yml`、`presets/minimal/agent.cordis.yml`、`presets/minimal/preset.yml`、`src/adapters/dsh/transcript-fold.ts`
- **Test contract**：
  - 四个预设仍为顶层入口列表、metadata 与 composition 均记录 `DSH 0.2.3-alpha.3` 来源且 order 仍为 1/2/3/4；上游路径与 `!!js` 条件保留。
  - standard 与 ptc 均含 `tool-document`（`@deepseek-ai/dsh-tool-document`），均不含 `tool-office`；ptc 含 `tool-registry-ptc`（`@deepseek-ai/dsh-tool-registry-ptc`），不含 `tool-executor-ptc`；standard/ptc/cordis 的 `tool-fs` 均不含 `applyPatch` 配置（且预设中不出现 `applyPatch: false`）；minimal 的插件行、顺序和 `tool-fs` 配置保持不变。
  - 既有契约不退化：standard 的必需插件集合、PTC 的 `skill-filesystem` 路径表达式与 plugin-manager 表达式、PTC 禁用的 workflow 行、Creator 的 `tool-skill.excludedSkills`、Minimal 的仅终端/图片/压缩组合。
  - 展示契约：用宿主公开的 presenter 形状构造 `apply_patch`（diff call/result）与 `document_render` / `document_convert` / `document_recalculate`（generic call）工具定义，`createToolResolvers` 透传相应视图，TUI 卡片渲染出差异行或对应标题；不导入宿主实现包。
- **Inputs**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 4.1、4.12、4.18；本机 alpha.3 `dsh-web-app/presets/*.patch.yml` 与 `dsh-tool-document`、`dsh-tool-fs` presenter 形状；当前 `presets/**`、`src/adapters/dsh/transcript-fold.ts` 与对应测试；共享契约 4。
- **Acceptance**：A2、A4（预设与展示部分）
- **Notes**：只迁移数据与注释；不修改 preset-host 实现，不修改 `tool-presenters.ts` 生产逻辑（现有卡片支持已足够）。

### P3 产品文档版本声明同步

- **Outcome**：README 与功能目录中的 DSH 版本声明同步到 `0.2.3-alpha.3`，并与 `package.json` 目标版本保持单一一致。
- **Depends on**：P1
- **Parallel**：serial（依赖 P1 的 `package.json` 目标版本作为文档契约来源）
- **Test scope**：`test/docs-version.test.ts`
- **Impl scope**：`README.md`、`README.zh-CN.md`、`docs/feature-catalog/14-compatibility-and-maintenance.md`、`docs/feature-catalog/zh-CN/14-compatibility-and-maintenance.md`、`docs/feature-catalog/15-architecture-and-maintenance-summary.md`、`docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md`
- **Test contract**：
  - 从 `package.json` 的 DSH 依赖读取唯一目标版本；上述六个产品文档均包含该目标版本（README/功能目录 14 安装与运行环境、功能目录 15 升级兼容表与预设同步说明），且不包含上一基线版本 `0.2.3-alpha.2` 作为当前声明。
  - 预设同步命令说明继续基于 `dsh-web-app/presets/<id>.patch.yml` 与 `parseEntryYaml`/`stringifyEntryYaml`，不引入不存在导出。
- **Inputs**：P1 的 `package.json` 目标版本；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 版本基线；当前 README 与功能目录 14/15 中英文文件；共享契约 6。
- **Acceptance**：A5、并保持版本声明一致性
- **Notes**：仅改 DSH 版本声明与预设同步说明中的版本号，不重写文档结构、不改写 `docs/version-changes/` 状态表。

### P4 开发入口版本切换与集成验证

- **Outcome**：本机 `jing-tui-dev` 指向 `dsh-0.2.3-alpha.3`；在 alpha.3 真实宿主下完成离线门禁、contract、PTY smoke 与 profile 组合核对。
- **Depends on**：P1、P2、P3
- **Parallel**：serial（环境文件变更后统一验证）
- **Test scope**：无仓库测试文件改动（由 P1 的 opt-in live contract 与命令验证覆盖）
- **Impl scope**：`$HOME/.local/bin/jing-tui-dev`（仓库外环境文件，不提交）
- **Test contract**：
  - 包装命令执行 `dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev`；开发 profile 仍链接当前仓库且不指向 npm 包。
  - 以隔离 alpha.3 `dsh` 与匹配 `DSH_TUI_DSH_ROOT` 运行真实 contract 与 PTY smoke 通过；`dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev --dump-config` 退出码 0 且含新组合行、无旧 inspect 行。
- **Inputs**：P1/P2/P3 提交结果；`$HOME/.local/bin/jing-tui-dev`、`$HOME/.local/bin/dsh-0.2.3-alpha.3`、`$HOME/.dsh/profiles/dsh-jing-tui-dev`；`.dsh/skills/dsh-upgrade-notes/SKILL.md` 的真实宿主验证要求。
- **Acceptance**：A3、A4
- **Notes**：若真实宿主暴露额外组合/API 失败，停止并按证据回报，不超出本次范围临时改无关代码。

### P5 版本改动状态表改写

- **Outcome**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 的结论、版本基线状态与相关条目状态按实际实现和真实宿主验证结果更新，清楚区分已完成与仍需后续实现的缺口。
- **Depends on**：P1、P2、P3、P4
- **Parallel**：serial（依赖前序实现与验证证据）
- **Test scope**：`test/version-change-docs.test.ts`
- **Impl scope**：`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`
- **Test contract**：
  - 文档基线状态表不再把本次已完成的「DSH 与 Cordis 依赖对齐」「预设与组合迁移」「文档 / README / CI 同步 DSH 版本」标为 🟥，并写明 `0.2.3-alpha.3` 实际依赖、预设/组合迁移与文档同步事实；若真实 alpha.3 契约/冒烟已验证，「使用隔离安装的 dsh-0.2.3-alpha.3 核对」标为已完成；否则保持如实的部分完成说明。
  - 与本次迁移直接相关的条目（4.1、4.6、4.8、4.12、4.18、4.19）状态说明与实际改动一致：已迁移的预设/组合、基于 `tool-registry-ptc`、`tool-document`、`apply_patch` 断言与 `mcp-manager` 宿主行写明；未运行的真实模型/Office/PTC 对话验收明确标为剩余项，不把未验收项标 ✅。
  - 未实施的 TUI 功能缺口（2.1、2.2、2.6、2.10、2.12 等）保持未完成标记；实验性功能仍为 ⏸️。
- **Inputs**：P1–P4 的实现提交、测试输出与真实宿主验证记录；`docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 当前文档；共享契约 8。
- **Acceptance**：A6
- **Notes**：只改写文档状态与事实说明，不更改官方条目顺序、编号、实验性标注口径或未实现条目的范围。

## 4. 集成顺序与验证

1. TEST：由独立测试作者按 P1、P2、P3、P5 的 Test scope / Test contract 编写测试并提交（先于实现，保留 red 证据；既存行为保持 green）。
2. 测试集经用户批准后，BUILD 按 P1 → P2 → P3 → P4 串行由独立实现子代理/执行者完成并验证；随后 P5 根据 P1–P4 证据改写状态表并验证。
3. 默认门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`。
4. 真实宿主验证：临时 `PATH` 指向 `~/.local/bin/dsh-0.2.3-alpha.3`（或隔离包装），`DSH_TUI_DSH_ROOT=$HOME/.local/dsh/0.2.3-alpha.3/lib/node_modules/@deepseek-ai/dsh`，运行 `DSH_TUI_REAL_DSH=1 npm run test:contract` 与 `DSH_TUI_PTY_SMOKE=1 npm run test:smoke`；核对 `--dump-config`。
5. REVIEW 由独立审阅子代理执行；若有修复项，进入一轮 FIX 并按修复项复验。

## 5. 风险与 TBD

- **npm 解析差异**：升级 alpha.3 可能改变传递依赖（含 `zod` 去重）；由 `npm install` 真实生成 lockfile 并在 `pack:check` 与测试中验证，不手改依赖树。
- **组合行解析**：新插入行依赖 host Loader 对 `!!js` 与 `dshHomePath` 的解析；通过 fake 表达式求值单测 + 真实 `--dump-config` 双重验证。
- **预设与上游细节**：若上游 `config.plugins` 顺序或注释与当前文件存在非行为差异，以行为契约与来源版本为准，不额外重构未受影响插件。
- **真实 profile 隔离**：默认全局 `dsh` 仍为 `0.2.2-rc.5`，真实验证必须使用隔离 alpha.3 包装与匹配 `DSH_TUI_DSH_ROOT`，并确认发布版 profile 未受影响。
