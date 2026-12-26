# PLAN — 升级适配 DSH v0.2.3-alpha.2

> 日期：2026-12-26 | 依据：用户请求 `实现 docs/version-changes/v0.1.1/README.md`，以及同目录 `v0.2.3-alpha.1.md`、`v0.2.3-alpha.2.md`

## 1. 目标与范围

将 `dsh-jing-tui` 从 DSH `0.2.2-rc.5` 升级到可启动的 `0.2.3-alpha.2` 运行基线，并完成文档指出的宿主接口兼容；不实现 `v0.2.3-alpha.1` 中 Web/Desktop 主导的新产品功能（时间线、未读状态、代码审阅、远程登录、连接器账号、跨 Session 消息 UI、SQLite 持久化后端接入等）。

### 1.1 验收基线（来自文档）

- **R1**：运行时依赖、Cordis、Node.js `engines`、lockfile、CI 与文档版本基线同步到 `0.2.3-alpha.2` / Node `^24.22.3 || >=26.13.1`（`v0.2.3-alpha.2.md` §三、§五；`v0.2.3-alpha.1.md` §六）。
- **R2**：内置预设数据与 `0.2.3-alpha.2` 上游一致；`cordis-plugin-include` 1.2.1 的解析接口变化被适配；TUI-only profile 下新标准预设的 `tool-cordis` 有可用的 `cordisInspect` 宿主行（`v0.2.3-alpha.1.md` §三/§五、§六及本机 `0.2.3-alpha.2` 包差异）。
- **R3**：会话分支创建遵循新的 `parentSource` 契约；会话当前目录跟随 `workspace-root/change`，不读取旧 `working-directory/change`；`working_directory` 工具相关代码无残留引用（`v0.2.3-alpha.1.md` §五.5、§六）。
- **R4**：结构化工具/附件错误的本地镜像与 `0.2.3-alpha.2` 宿主一致，包含新增附件错误码（`v0.2.3-alpha.1.md` §五.3）。
- **R5**：README、功能目录门禁与真实宿主契约/冒烟验证在 `0.2.3-alpha.2` 下成立；文档只声明实际验证过的版本组合（`README.md` 结论；`docs/feature-catalog/15-architecture-and-maintenance-summary.md` §15.4）。

### 1.2 影响审计结论（不做代码改动的条目）

- `ctx.deepseekAuth`：TUI 的 Provider Gateway 只读写 `settings` / `credentials` / `authorization` / `deepseekAccount`，DeepSeek 模型与 Web 请求鉴权由宿主插件消费 `ctx.deepseekAuth`；这些服务在 `0.2.3-alpha.2` 的 `dsh-base` 中仍存在，TUI 不直接调用 `ctx.deepseekAuth`。
- 会话状态包拆分：TUI 的 `sessionStatus` 是进程内展示存储，不是 Cordis 服务，也不注入 `dsh-client-ui-session-status`；无冲突，无需迁移。
- `list_agents` 返回结构、`fileAddressFor`：TUI 不解析 `list_agents` 工具结果，也不使用 `fileAddressFor`；无需代码变更。
- Office `/office`、PTC Python 移除：TUI 无对应功能实现；语法高亮中的 Python 语言支持不属于 PTC，保留。
- SQLite 会话存储：属于默认关闭的实验性新功能；本次不接入，保持默认 JSONL 假设。

## 2. 技术方案与关键决策

- **依赖基线统一**：`package.json` 的所有 `@deepseek-ai/dsh-*` 依赖升到精确版本 `0.2.3-alpha.2`，`@deepseek-ai/cordis` 精确锁定 `4.2.1`，`engines.node` 改为 `^24.22.3 || >=26.13.1`；由 `npm install` 生成 lockfile。
- **TUI-only profile 的 `cordisInspect`**：`0.2.3-alpha.2` 的 standard 预设新增 `tool-cordis`（`inject: ['tools', 'cordisInspect']`），而 Web bundle 的 `cordis-host-runner` 行不在 TUI-only profile 中。在 `cordis.patch.yml` 插入带条件禁用的 `@deepseek-ai/dsh-cordis-host-runner` 行（已存在同 id/name 的活跃行时禁用），并将其加入运行时依赖与 `pack-check` 的 DSH 依赖 allowlist。
- **Include YAML 方言迁移**：`cordis-plugin-include@1.2.1` 移除 `entryListSchema`，提供 `parseEntryYaml`；`preset-host` 动态解析改为只加载 include 的 `parseEntryYaml`，不再解析或依赖 `js-yaml`。预设文件继续用宿主 Include 的解析/序列化方言从上游提取，保留 `!!js`。
- **会话兼容采用端口扩展而非破坏性替换**：`SessionFeed` 增加可选 `workspaceRoot` 与 `onWorkspaceRootChange` 回调，保持 subagent snapshot 适配器与现有 fake 兼容；fork 通过已有 `agents.create` 结构扩展可选 `parentSource`，仅在非空分支时传递。
- **附件错误镜像保持手动常量集**：延续现有“不在运行时导入宿主包”的约束，新增宿主错误码到本地集合与注释目标版本。
- **不提升 `dsh-jing-tui` 包版本**：文档未要求发布版本号变更；只同步 DSH/Node 兼容基线。

### 共享契约

1. `package.json` 是唯一依赖版本来源；运行时 DSH 依赖仅允许 `pack-check` allowlist 中的三个包：`dsh-workspace`、`dsh-api-workspace-files`、`dsh-cordis-host-runner`。
2. `preset-host` 的宿主模块动态解析只允许 `@deepseek-ai/dsh-agent-preset-registry` 与 `@deepseek-ai/cordis-plugin-include` 两个 DSH 包。
3. `prepareFork` 的非空边界创建参数：完整 seed（保留现有格式）、`inheritedEventCount = boundary + 1`、`parentSource = { sessionId: 父会话 id, endSeq: boundary + 1 }`；空历史分支不传 seed、`inheritedEventCount`、`parentSource`。
4. 会话当前目录语义：`workspace-root/change` 的 `data.cwd`（非空字符串）是新的当前目录；`working-directory/change` 不再改变当前目录；打开会话时夹具/适配器记录的最新目录优先于 header cwd 的回退。
5. 本地 `isAttachmentError` 的识别集合必须与 `@deepseek-ai/dsh-attachment` 的导出错误码集合完全一致。

## 3. 阶段拆分

### P1 运行时基线、Bundle 宿主行与文档/CI 同步

- **Outcome**：依赖、Node、Cordis、lockfile、CI、文档基线升级到目标版本；`cordis.patch.yml` 为 TUI-only profile 提供条件 `cordis-host-runner`；`pack-check` 允许该运行时依赖并移除对 `js-yaml` 的动态加载放行；功能目录升级说明改用 `parseEntryYaml`/`stringifyEntryYaml`。
- **Depends on**：none
- **Parallel**：serial（后续阶段依赖同一依赖/文档基线；共享文件 `package.json`、`package-lock.json`、文档只在本阶段修改）
- **Test scope**：`test/bundle.test.ts`、`test/pack-check.test.ts`
- **Impl scope**：`package.json`、`package-lock.json`、`cordis.patch.yml`、`scripts/pack-check.ts`、`.github/workflows/smoke.yml`、`README.md`、`README.zh-CN.md`、`docs/feature-catalog/14-compatibility-and-maintenance.md`、`docs/feature-catalog/zh-CN/14-compatibility-and-maintenance.md`、`docs/feature-catalog/15-architecture-and-maintenance-summary.md`、`docs/feature-catalog/zh-CN/15-architecture-and-maintenance-summary.md`
- **Test contract**：
  - manifest 的 `engines.node` 为 `^24.22.3 || >=26.13.1`；所有 `@deepseek-ai/dsh-*` 依赖与开发依赖为精确 `0.2.3-alpha.2`；`@deepseek-ai/cordis` 为精确 `4.2.1`；lockfile 中根声明与解析出的对应版本一致。
  - 运行时 `dependencies` 包含 `@deepseek-ai/dsh-cordis-host-runner: 0.2.3-alpha.2`；`cordis.patch.yml` 的 insert 列表包含该行，且 `disabled` 条件在 loader 已存在活跃的 `cordis-host-runner` 行（id `cordis-host-runner`、name `@deepseek-ai/dsh-cordis-host-runner`）时为真，同时保留现有 workspace / workspace-files / preset-host / TUI 行顺序语义。
  - `pack-check` 的 DSH 依赖 allowlist 精确为 `dsh-workspace`、`dsh-api-workspace-files`、`dsh-cordis-host-runner`；`preset-host` 动态宿主允许列表精确为 `@deepseek-ai/dsh-agent-preset-registry` 与 `@deepseek-ai/cordis-plugin-include`，不再允许 `js-yaml`；现有 forbidden-host 校验仍拒绝宿主包静态运行时导入。
- **Inputs**：`docs/version-changes/v0.1.1/README.md`、`v0.2.3-alpha.2.md` §三/§五、`v0.2.3-alpha.1.md` §五/§六；当前 `package.json`、`package-lock.json`、`cordis.patch.yml`、`scripts/pack-check.ts`、两个 workflow、两个 README 与功能目录 14/15。
- **Acceptance**：R1、R2（宿主行与 allowlist 部分）、R5（文档/CI 版本部分）
- **Notes**：实现者需运行 `npm install` 更新 lockfile，但不得手动删改已有无关依赖；文档中的 preset 再生成命令改为从 include 导入 `parseEntryYaml`/`stringifyEntryYaml`，不再出现 `entryListSchema` / `js-yaml` 动态解析描述。

### P2 内置预设数据与 preset-host YAML 解析适配

- **Outcome**：四个内置预设与 `0.2.3-alpha.2` 上游 `dsh-web-app/presets/*.patch.yml` 的 `config.plugins` 一致并更新来源注释；`preset-host` 通过宿主 `cordis-plugin-include` 的 `parseEntryYaml` 解析预设，不依赖 `js-yaml`。
- **Depends on**：P1
- **Parallel**：serial（`preset-host` 的打包校验依赖 P1 的 allowlist 合同）
- **Test scope**：`test/preset-host.test.ts`、`test/preset-data.test.ts`
- **Impl scope**：`presets/standard/{preset.yml,agent.cordis.yml}`、`presets/ptc/{preset.yml,agent.cordis.yml}`、`presets/minimal/{preset.yml,agent.cordis.yml}`、`presets/cordis/{preset.yml,agent.cordis.yml}`、`src/plugin/preset-host/host.ts`
- **Test contract**：
  - `resolveHostModules` 在一个只有 `@deepseek-ai/dsh-agent-preset-registry` 与 `@deepseek-ai/cordis-plugin-include`（导出 `parseEntryYaml`，不提供 `js-yaml`）的安装布局下成功解析；返回的 `parseYaml` 把输入文本交给 include 的 `parseEntryYaml` 并原样返回其结构化结果（保留 `!!js` 表达式节点）；registry 或 `parseEntryYaml` 缺失时给出明确错误。
  - 预设数据：标准预设包含 `tool-cordis`；PTC 预设的 `skill-filesystem.config.customSkillDirs` 使用与 standard/cordis 相同的上游路径表达式，`tool-plugin-manager` 的禁用条件是 `!ctx.get('profileContext')` 表达式而非字面 `true`，工作流行仍禁用；Creator 预设的 `tool-skill.config.excludedSkills` 为 `['official-plugins', 'personalized-pages']`；Minimal 数据保持不变；所有预设的 order 仍为 1/2/3/4，来源注释与元数据注释目标版本为 `DSH 0.2.3-alpha.2`。
  - 既有行为保持：元数据/入口列表校验、无效目录诊断、用户预设覆盖内置预设、`!!js` 条件保留不退化。
- **Inputs**：P1 基线；本机 `~/.local/dsh/0.2.3-alpha.2/.../dsh-web-app/presets/*.patch.yml`；当前 `presets/**`、`src/plugin/preset-host/host.ts`、测试文件。
- **Acceptance**：R2、R5（预设数据与 §15.5 说明）
- **Notes**：预设文件需用 Include 方言生成以保留 `!!js`；不得修改 `package.json`/lockfile/文档（由 P1 负责）。

### P3 会话宿主兼容（分支来源、当前目录、附件错误镜像）

- **Outcome**：分支创建传递 `parentSource` 与完整 seed；会话折叠/恢复/实时更新遵循 `workspace-root/change` 当前目录并忽略旧事件；本地附件错误识别集合与宿主 `0.2.3-alpha.2` 一致。
- **Depends on**：P1
- **Parallel**：serial（写作用域与 P1/P2 不重叠，但测试依赖 P1 安装后的宿主包对照与契约）
- **Test scope**：`test/runtime.test.ts`、`test/session-adapter.test.ts`、`test/session-coordinator.test.ts`、`test/runtime-helpers.test.ts`
- **Impl scope**：`src/adapters/dsh/session-host.ts`、`src/adapters/dsh/session-adapter.ts`、`src/adapters/dsh/attachment-error.ts`、`src/adapters/dsh/fork-seed.ts`、`src/core/ports/session.ts`、`src/app/session-coordinator.ts`
- **Test contract**：
  - `prepareFork(boundary)` 在非空边界传入 `seed`、`inheritedEventCount = boundary + 1` 与 `parentSource = { sessionId: 父会话 id, endSeq: boundary + 1 }`；`prepareFork(null)` 不传 `seed`、`inheritedEventCount`、`parentSource`；非法边界与创建失败行为不变，父日志不被修改。
  - `SessionFeed` 可暴露最新 `workspaceRoot`；`SessionAdapterOptions` 支持 `onWorkspaceRootChange(cwd)` 回调。历史或实时折叠到 `workspace-root/change`（`data.cwd` 为非空字符串）时，适配器更新 `workspaceRoot` 并通知回调；历史水合后的会话打开以该最新目录为初始绑定 cwd；当前会话实时收到该事件会更新协调器 `currentCwd` 并重新绑定会话位置（文件补全/会话浏览器等服务收到新 cwd）；`working-directory/change` 不改变 cwd；缺失或空 cwd 事件被忽略且不影响其他折叠行为。
  - 本地 `isAttachmentError` 对宿主 `@deepseek-ai/dsh-attachment` 导出的全部错误码（含新增 `IMAGE_REQUEST_TOO_LARGE`）与宿主判断完全一致；非 Error 或未知 code 仍为 false。
  - 既有分叉 seed 闭合、恢复、子代理、附件错误既有行为保持不退化。
- **Inputs**：`docs/version-changes/v0.1.1/v0.2.3-alpha.1.md` §五.3/§五.5/§六；本机 `0.2.3-alpha.2` 的 `dsh-agent`、`dsh-session`、`dsh-working-directory`、`dsh-attachment` 源码；当前 session host/adapter/coordinator/port 与测试。
- **Acceptance**：R3、R4
- **Notes**：测试须在实现前可编译/类型检查；新端口字段可在测试中通过结构断言观察；实现者不得修改测试文件。`fork-seed.ts` 仅更新目标版本注释等非行为内容，生成逻辑以现有宿主对照测试为准。

## 4. 集成顺序与验证

1. 按 P1 → P2 → P3 顺序实现并各自提交实现 commit；每个阶段完成后运行相关测试与全量 default gate。
2. 默认门禁：`npm run typecheck`、`npm test`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`。
3. 真实宿主验证（使用本机隔离安装的 `0.2.3-alpha.2`）：以临时 `PATH` 中的 `dsh` 指向 `~/.local/bin/dsh-0.2.3-alpha.2`，设置 `DSH_TUI_DSH_ROOT=$HOME/.local/dsh/0.2.3-alpha.2/lib/node_modules/@deepseek-ai/dsh`，运行 `DSH_TUI_REAL_DSH=1 npm run test:contract` 与 `DSH_TUI_PTY_SMOKE=1 npm run test:smoke`。
4. 是否需要修复以 REVIEW 结果为准；REVIEW 通过后结束。

## 5. 风险与 TBD

- **真实宿主契约风险**：`cordis-host-runner` 行是否足以让 TUI-only profile 的 standard 预设挂载 `tool-cordis`，需由真实 `--dump-config`/PTY smoke 验证；若仍缺宿主 inspect provider 或出现必填入口审计失败，再按真实报错调整（不超出本次升级兼容范围）。
- **Cordis 4.2 兼容风险**：升级 `@deepseek-ai/cordis` 到 4.2.1 后，现有插件/服务测试可能因验证错误类型、fiber/事件行为或 `Context` 细节变化暴露问题；测试仍视为契约，若确为上游 API 变化需走独立测试作者修订。
- **SQLite 实验后端**：本次不接入；若后续用户启用 SQLite，本 TUI 的 prune/reclaim 仍按 JSONL 假设工作，属于后续功能范围。
- **真实命令路径**：默认全局 `dsh` 仍是 `0.2.2-rc.5`，真实验证时必须显式切换到隔离的 alpha.2 包装命令，避免误用旧宿主。
