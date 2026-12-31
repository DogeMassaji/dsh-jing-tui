# Review - DSH依赖与预设迁移

> 审查范围：`61e9ab0..HEAD`（`3df9c98`）。任务目录中仅有 `PLAN.md`（无 `SPEC.md`），验收以 `PLAN.md` 的 A1–A6 与共享契约 1–8 为准。审查者未修改生产代码、测试、文档或 `PLAN.md`。

## Phase status

| Phase | Status | Notes |
|---|---|---|
| P1 依赖基线、组合补丁与宿主契约 | completed | `package.json` 全部 `@deepseek-ai/dsh-*` 运行时/开发依赖精确为 `0.2.3-alpha.3`，`@deepseek-ai/cordis` 为 `4.2.1`，`engines.node` 保持 `^24.22.3 \|\| >=26.13.1`；`package-lock.json` 根声明与全部 53 个 `@deepseek-ai/dsh-*` 条目均为 `0.2.3-alpha.3`，`@deepseek-ai/cordis` 4.2.1，锁文件仅一个 `zod@4.6.6`；运行时依赖恰为六个允许包且不含 `dsh-tool-cordis`。`cordis.patch.yml` 移除 `@deepseek-ai/dsh-tool-cordis/host`，新增 `office-kit`（`dshHomePath('office-kit','outputs')`）、`skill-office`（上游同款 `pythonEnvironment` 表达式）、`mcp-manager`（`inject: [credentials]`，与上游一致），六条插入行禁用表达式均使用上游官方 id/name（`workspace`、`workspace-files`、`cordis-host-runner`、`office-kit`、`skill-office`、`mcp-manager`），顺序满足契约 3；`scripts/pack-check.ts` allowlist 精确为六包并拒绝旧 `tool-cordis` 任意子路径及未声明包；`.github/workflows/smoke.yml` 安装 `@deepseek-ai/dsh@0.2.3-alpha.3`；`test/bundle.test.ts`、`test/pack-check.test.ts`、`test/platform-workflows.test.ts`、`test/live/dsh-contract-live.test.ts` 覆盖上述契约。移除以 `dsh-tool-cordis` 运行时依赖是正确的：`tool-document` 等预设引用宿主包由 preset-host 从 DSH 安装锚点解析（`src/plugin/preset-host/host.ts:369-377`），alpha.3 的 DSH 安装树包含 `dsh-tool-cordis`，且旧 `tool-cordis/host` 导出在 alpha.3 已不存在（包 `exports` 仅剩根入口等）。 |
| P2 内置预设迁移与展示契约 | completed | 用 README 15.5 的 `parseEntryYaml`/`stringifyEntryYaml` 从隔离 alpha.3 `dsh-web-app/presets/*.patch.yml` 重新生成四个预设，去掉来源注释后与仓库 `presets/{standard,ptc,cordis,minimal}/agent.cordis.yml` 逐字节一致（diff 为空）；`standard`/`ptc` 挂载 `tool-document`、`ptc` 挂载 `tool-registry-ptc`、三个预设移除 `applyPatch: false`、`minimal` 保持原组合；来源注释更新为 `DSH 0.2.3-alpha.3`；`transcript-fold.ts:768` 注释改指 `dsh-tool-registry-ptc`；`test/preset-data.test.ts`、`test/tool-presenters.test.ts` 覆盖契约。 |
| P3 产品文档版本声明同步 | completed | `README.md`、`README.zh-CN.md`、功能目录 14/15 中英文文档的 DSH 版本声明统一为 `0.2.3-alpha.3`；产品文档中无残留 `0.2.3-alpha.2`；安装命令与预设同步说明保留 `dsh-web-app/presets/<id>.patch.yml` + `parseEntryYaml`/`stringifyEntryYaml` 工作流；`test/docs-version.test.ts` 4 项通过。 |
| P4 开发入口版本切换与集成验证 | completed | 本机 `~/.local/bin/jing-tui-dev` 执行 `dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev "$@"`；`readlink -f ~/.dsh/profiles/dsh-jing-tui-dev/node_modules/dsh-jing-tui` 指向 `/home/gnimux/workspace/dsh-jing-tui`；发布版 profile 解析到 `.pnpm/dsh-jing-tui@0.1.0...` npm 安装包，未被改动；`dsh-0.2.3-alpha.3 --version` 输出 `0.2.3-alpha.3`；`--profile dsh-jing-tui-dev --dump-config` 退出码 0，含 `dsh-jing-tui-workspace`、`workspace-files`、`cordis-host-runner`、`office-kit`、`skill-office`、`mcp-manager`、`preset-host`、`dsh-jing-tui` 且 `dsh-tool-cordis/host` 零命中。主线程记录的隔离 alpha.3 contract 与 PTY smoke 均退出 0（审查者未重复执行 opt-in 真实宿主测试）。 |
| P5 版本改动状态表改写 | completed | `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md` 结论、版本基线表与 4.1/4.6/4.8/4.12/4.18/4.19 等条目已按实现与验证证据改写：依赖对齐、预设/组合迁移、隔离 alpha.3 核对、文档/CI 同步标 ✅；`apply_patch`/Office/PTC 新注册表保留 🟨 并明确写明未做真实模型/Office/PTC 会话运行验收；2.1/2.2/2.6/2.10/2.12 保持 🟥，实验性条目保持 ⏸️。相邻索引 `docs/version-changes/v0.1.1/README.md:17` 摘要未同步，见 Findings #1。 |

## Prechecks

审查者实际执行（工作区 `/home/gnimux/workspace/dsh-jing-tui`，HEAD `3df9c98`）：

- `npm run typecheck` → exit 0
- `npm run lint` → exit 0（`biome lint .`，Checked 337 files）
- `npm run format:check` → exit 0（`biome format .`，Checked 337 files）
- `npm run arch:check` → exit 0（157 source files, 336 total files, zero baseline）
- `npm run pack:check` → exit 0（`clean` + `build` + `tsx scripts/pack-check.ts`，`pack check passed: dist imports resolved in minimal profile, tarball clean`）
- `npm test` → exit 0（tests 1849，pass 1849，fail 0，skipped 0）
- 补充核对：lockfile 解析脚本确认全部 `@deepseek-ai/dsh-*` 为 `0.2.3-alpha.3`、`@deepseek-ai/cordis` 为 `4.2.1`、仅 `node_modules/zod@4.6.6`；预设与 alpha.3 上游逐字节对比无差异；`~/.local/bin/dsh-0.2.3-alpha.3 --profile dsh-jing-tui-dev --dump-config` exit 0 且行内容符合契约。
- 新增行安全扫描（排除 `package-lock.json`）：未发现硬编码密钥、shell/SQL 拼接、`eval`/`new Function`/`child_process` 等注入模式。

## Five-axis review

- Correctness: 发现 1 项 Important（索引摘要过时，见 Findings #1）；代码、配置、测试与已改写状态表符合 PLAN A1–A6 与共享契约 1–8。
- Readability: none
- Architecture: none
- Security: 已读取并应用 `.dsh/skills/tdd-review/references/security-checklist.md`。本次变更涉及外部集成（`mcp-manager` 宿主行）与依赖新增，但无新增请求/认证/上传/输入解析代码；无硬编码密钥或秘密泄漏；运行时 `@deepseek-ai/*` 依赖由 allowlist 精确约束为六个官方包，`pack-check` 拒绝未声明包与非允许子路径；`mcp-manager` 行与上游 `dsh-web-app` 一致（`inject: [credentials]`，base 提供 `credentials` 行），锁文件已提交且审计了新增传递依赖均来自官方 alpha.3 包树；未发现安全 finding。
- Performance: none

## TDD checks

- History and ownership: pass - 测试提交 `d2f3a81`（`test(dsh)`）先于实现提交 `f47c5cb`（P1）、`1e153aa`（P2）、`4cff810`（P3）；`f47c5cb`/`1e153aa`/`4cff810` 均未改任何 `test/` 文件；P5 的文档实现提交 `23c9d28` 只改 `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.3.md`。
- Evidence: pass - 主线程记录 TEST 红线（实现前 `npx tsx --test ...` exit 1，含预期断言失败；`test/tool-presenters.test.ts` characterization 35 pass 绿色；typecheck exit 0）；P1 目标测试 23 pass、typecheck/build/pack exit 0；P2 目标测试 42 pass；P3 文档测试 4 pass；最终完整离线门禁由审查者复跑 typecheck/lint/format/arch/pack exit 0、`npm test` 1849 pass 0 fail。红证据因历史已提交无法由审查者重放，记录的命令/退出码/失败模式与测试内容一致。
- Test quality: pass - 测试通过公开契约断言可观察行为（`package.json`/`package-lock.json` 内容、`cordis.patch.yml` 解析后的行与 `!!js` 表达式在沙箱中的求值、`pack-check` 导出函数与真实打包产物、预设 YAML 数据、文档状态表）；`tool-presenters` 用宿主 presenter 形状驱动真实 `createToolResolvers`/`renderToolCard`，未 mock 被测单元；未发现实现细节断言、同义反复或测试专用生产分支。
- Overfitting: pass - 生产改动仅依赖声明/锁文件、bundle 组合行、预设数据与文档；无硬编码测试值或测试专用分支；预设内容来自上游逐字节迁移。
- Test changes: 格式修复提交 `3df9c98`（`test(docs): format docs version test`）位于 P1–P3 实现提交之后、P5 之前，由独立 `test` 提交承载，仅将 `test/docs-version.test.ts` 的两处 `assert.equal`/数组表达式按 formatter 折行，未改变任何断言语义、预期值或覆盖范围，且为通过 `format:check` 所必需；评估为可接受的独立测试作者动作，非修复者内联改测试。

## Findings

### Critical

- none

### Important

- [x] `docs/version-changes/v0.1.1/README.md:17` - 索引表「结论摘要」仍写「标出 apply_patch/Office/PTC 预设迁移缺口、TUI 功能缺口与 13 项实验性功能」，与 `dsh-v0.2.3-alpha.3.md` 更新后的结论/状态表不一致：依赖对齐、预设与组合迁移、文档/CI 同步均已完成，仅剩 TUI 功能缺口与部分真实模型/Office/PTC 运行态验收；建议将该摘要同步改写为当前实际状态，避免读者按旧结论判断升级阻塞点。→ 已在 `ae9bf1c` 改写为已完成迁移与剩余缺口/运行态验收摘要。

### Suggestion

- [x] `src/adapters/dsh/attachment-error.ts:3`、`src/adapters/dsh/fork-seed.ts:144`、`src/adapters/dsh/jobs.ts:94` - 源码注释仍把镜像的宿主契约标注为 `0.2.3-alpha.2`，基线升级到 `0.2.3-alpha.3` 后已过时（已核对 `dsh-attachment`、`dsh-session` fork 实现与 `dsh-tool-bash` 后台提示在 alpha.2/alpha.3 间无差异）；建议同步改为 `0.2.3-alpha.3`，避免后续维护误判契约来源。→ 已在 `ae9bf1c` 同步为 `0.2.3-alpha.3`。

## Verdict

- [x] Approve (Important finding resolved in one FIX round; see `ae9bf1c`)
- [ ] Request changes (Critical or Important items exist)
