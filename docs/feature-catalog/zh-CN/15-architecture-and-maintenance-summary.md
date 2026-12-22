# 15. 架构与维护摘要

[← 返回目录](README.md)

## 15.1 分层与依赖方向

```text
src/
├─ index.ts                 Cordis 入口：name、Config schema、apply
├─ plugin/                  唯一组合根、生命周期、终端/stderr 所有权、preset-host
├─ adapters/
│  ├─ dsh/                  DSH 服务/事件适配、所有权与事务、Provider Gateway
│  └─ platform/             文件、偏好、剪贴板、图片、git、prune 等系统边界
├─ app/                     控制器、会话协调、弹层宿主、展示状态库
├─ core/                    纯 TypeScript：DTO、规则、窄端口
├─ ui/                      pi-tui 组件、渲染原语、pi-tui 兼容层、主题
├─ i18n/                    类型化消息目录
└─ cli/                     `jing-tui` 启动器：profile 初始化与 DSH 参数/退出码转发
```

依赖方向由 `npm run arch:check` 静态强制：`core` 无 I/O 与第三方依赖；`ui` 不依赖 DSH/Cordis/Node I/O/app/adapters；`adapters/dsh` 不依赖 ui/i18n/pi-tui；`app` 不直接接触 DSH/Cordis/Node I/O；`cli` 只依赖 Node 内置模块、本层文件与版本元数据，通过 spawn 调用 DSH 而非 import 它；真实终端与 stderr wrapper 只存在于 `plugin/terminal-host.ts`。适配工厂入口可以接收 Cordis `Context`，但必须立即收窄为最小服务源接口。

## 15.2 关键所有权

- **插件进程生命周期**：`Lifecycle` 拥有 `mounting → waitingCore → opening → ready → stopping → disposed`/`failed` 阶段、单一 10 秒启动预算与幂等 `shutdown`。同一进程新激活先等待旧代次释放会话与终端，再安装自己的终端与 stderr wrapper；终端/stderr 租约只有当前所有者能恢复，重叠租约获取前先停止旧终端。
- **会话所有权**：`DshSessionHost` 管理 current、parked 与 outstanding prepared handle，以及 `disposed` 代次。仅 owned 句柄会被 cancel/dispose；borrowed 会话的 `SessionAdapter.shutdown()` 只 detach，不影响其他客户端。`dispose()` 先释放 outstanding 句柄，禁止迟到 rollback 重新 park，迟到创建的句柄进入最终 dispose+reclaim 路径。workspace attach 是每会话 generation/AbortController 控制的有界后台任务，不阻塞 prepare/commit/shutdown；超时、取消或销毁后的迟到结果不会建立成员关系，已完成的迟到 attach 会被 detach。
- **会话切换与呈现**：`SessionCoordinator` 串行化 startup/switch/new/resume/fork 事务；水合分块折叠并在块间让出事件循环，`emitHydrationFrames=false` 仅抑制中间发布，提交时单次 `reset` 并显示最终页。`SessionPresentationStore` 拥有 transcript/draft/status/pending/local overlay 与有界缓存。审批/提问的 abort 会同时关闭弹层并从 broker 队列推进，避免队头阻塞。
- **Provider 事务**：`core/provider/plan.ts` 定义纯 Plan 与 `ProviderGateway`；适配器 `applyPlan` 负责凭证读取、写入、回滚与 settings mutate。回滚在覆盖前校验当前值仍是本事务写入值，否则报告 `credentialMaybeChanged`；每次 Apply/Authorization attempts 维护已知 secret 集合并统一脱敏、结束后清空。授权与 Apply 支持中止；登出重新检查实时 flow 状态、先取消全部在途 flow 再统一等待，并返回逐 record 的结果/失败信息。
- **交互与终端安全**：外部剪贴板文本先清洗 ESC/C0/C1 控制序列再进入编辑器；Modal 的私有光标 marker 只允许可信渲染行保留，外部字段按不可信文本清洗；图片行依赖组合根注入的不可预测 nonce。`DialogHost` 是唯一弹层 Promise 所有者，构造视图失败时也会执行 dispose。
- **平台边界**：Windows 无法探测 writer 锁时自动回收按 `lock-unknown` 保守保留；POSIX prune 在隔离区复核锁与路径并处理隔离区崩溃残留；preferences 锁校验持有者存活并保留跨进程 read-merge-write 与无变化不写盘；prune CLI 存在真实失败时返回非零退出码。
- **维护与工程**：`pack:check` 只允许 `preset-host` 对明确列出的宿主包/`js-yaml` 做动态解析，并在最小依赖环境实际解析；CI 运行离线门禁，真实 DSH 契约与 profile/PTY 冒烟也有自动化工作流入口。信号方面，正常退出/`Ctrl+C`/插件卸载/宿主 effect 退出可恢复终端，pi-tui 另有 `exit` 兜底；OS `SIGINT`/`SIGTERM` 路径尚未单独实测，不宣称已完成信号恢复验证。

## 15.3 验证入口

默认门禁：`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run arch:check`、`npm run pack:check`、`npm test`。真实宿主入口：`npm run test:contract`、`npm run test:smoke`、`npm run test:live`、`npm run test:bench`（均按需 opt-in / L6）。

## 15.4 升级与兼容

| 组件 | 声明/验证范围 | 说明 |
|---|---|---|
| Node | `package.json` `engines.node` = `>=24.9.0`；已验证 `v24.22.3` | 下限跟随宿主 DSH 的 `engines`；CI 固定 `24.22.3` |
| DSH | `0.2.2-rc.5`（已验证） | 宿主包版本在 `devDependencies` 锁定；真实契约与 profile/PTY 冒烟按此版本记录 |
| pi-tui | `1.6.1`（已验证、固定版本） | 私有协议/方法集中在 `src/ui/runtime/pi-tui-compat.ts` |
| npm | `12.2.3`（已验证） | `npm ci` 复现依赖 |

- **DSH 升级**：同步 `engines` 与 `devDependencies` 版本并更新 lockfile；按 §15.5 重新生成 `presets/{standard,ptc,minimal,cordis}/agent.cordis.yml`；核对 `cordis.patch.yml` 的 bundle 行与 `preset-host` 动态解析模块；核对可选能力（含 `presetForSession` 缺失时回退 `observeSession` 精确读取）仍按能力矩阵降级；跑默认门禁与 opt-in 真实契约/PTY 冒烟；只声明实际验证过的版本组合，并同步 README、本文件与 `[视觉样式规范](../../visual-style-guide/zh-CN/README.md)`（如涉及视觉）。
- **pi-tui 升级**：保持精确版本与单一副本，不新增私有子路径 import；私有协议/方法只允许存在于 `src/ui/runtime/pi-tui-compat.ts`；先跑兼容层契约测试与全部门禁，再按失败定位私有 API 变化，上游提供公开 API 时优先替换并删除对应私有依赖。
- 发布说明、README 与本文件只写**实际验证过**的 Node/DSH/pi-tui 组合；`test:contract`/`test:smoke` 默认显式跳过、不联网、不启动真实终端或 profile，开启后缺前置工具或构建产物会明确失败。

## 15.5 与上游预设数据同步

`presets/<id>/agent.cordis.yml` 逐字提取自本地 DSH 安装的 `dsh-web-app/presets/<id>.patch.yml` 的 `config.plugins`（当前目标 DSH `0.2.2-rc.5`）。升级 DSH 后按以下步骤重新生成并审查差异：

```sh
INST="$(npm root -g)/@deepseek-ai/dsh" node --input-type=module -e '
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
const require = createRequire(process.env.INST + "/package.json")
const yaml = await import(require.resolve("js-yaml"))
const { entryListSchema } = await import(require.resolve("@deepseek-ai/cordis-plugin-include"))
const id = process.argv[1]
const patch = yaml.load(readFileSync(`${process.env.INST}/node_modules/@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`, "utf8"), { schema: entryListSchema })
process.stdout.write(yaml.dump(patch[0].insert[0].config.plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 }))
' standard
```

把输出写回 `presets/standard/agent.cordis.yml`（保留文件顶部来源注释），然后对 `ptc` / `minimal` / `cordis` 重复上述步骤。`preset.yml` 中的英文名称和描述来自 `dsh-client-ui-agent-preset/src/client/locales.ts` 中的 `presetStandardName` 等条目。验证后运行 `npm run typecheck && npm test`。
