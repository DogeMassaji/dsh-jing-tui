# dsh-TUI 的 DSH 适配与插件化实现

> 日期：2026-11-27 | 状态：已验证

---

## 一、概述

本文根据 `~/workspace/dsh-TUI` 源码梳理 dsh-TUI 如何接入 DSH 的运行时、组合 DSH 插件，以及向第三方暴露可控的 TUI 扩展接口。源码检查对象为 `@deepseek-harness-tui/dsh-tui` **0.20.2**；对照的本机 DSH 安装包为 `@deepseek-ai/dsh` **0.2.2-rc.5**。下文以静态源码为证据，未在本任务中启动应用或运行测试。

核心结论：dsh-TUI 不是通过修改 DSH 核心来接入；它以 **Cordis 插件包和 DSH bundle** 的形式挂入 DSH 的插件组合，通过 DSH 的 Agent、Session、Loader、profile 与服务接口工作。同时，dsh-TUI 还在 TUI 内部建立了自己的插件贡献准入和 UI API。这两层插件化相关但不相同：

1. **DSH 层**：DSH 安装和组合 dsh-TUI bundle；Cordis Loader 负责插件生命周期和服务依赖。
2. **TUI 扩展层**：第三方包用 `dsh-plugin.json` 声明 TUI 贡献，由 dsh-TUI 验证身份、契约和授权，再调用受限的 `tui*` 服务。

本文是对外部源码实现的调研记录，不把该仓库的所有产品功能或多后端实现自动纳入本项目范围。

---

## 二、dsh-TUI 如何适配 DSH

### 2.1 作为 DSH 可安装的 bundle 交付

`package.json` 将包注册为可执行的 TUI 包，同时公开 `dsh-tui` / `dst` 启动命令和多组 API 子路径；`dsh.bundle.patch` 指向 `cordis.patch.yml`，因此 DSH 的插件管理器可以把它作为 bundle 安装并纳入 profile 组合。`cordis.patch.yml` 在 DSH 基础层之上覆写配置或追加 TUI 所需的 Cordis 行，而不是把所有 DSH 能力复制进 TUI。

关键证据：

- `~/workspace/dsh-TUI/package.json:2-4, 42-55, 602-605`：包身份、命令入口、模块导出和 bundle patch 声明。
- `~/workspace/dsh-TUI/cordis.patch.yml:1-10, 196-207`：bundle 是面向 DSH 基础层的配置补丁，明确描述覆写关系。
- `~/workspace/dsh-TUI/cordis.patch.yml:218-313, 408-412`：按职责插入 workspace、panel、plugin-host、extensions 和 TUI 主入口等 Loader 行。

独立组合样例 `cordis.yml` 也以 Cordis 配置行装配 `user-questions`、`approval`、LLM、shell、文件系统、工具和 agent-spine，再挂入 TUI 服务与主界面。这体现的不是 TUI 自己实现 Agent/工具运行时，而是选择、配置并使用 DSH 插件提供的能力（`~/workspace/dsh-TUI/cordis.yml:1-57, 105-197`）。

### 2.2 遵循 Cordis 的插件和服务模型

主插件入口 `src/dsh-adapter/index.ts` 导出 `name`、`inject`、配置 schema 和 `apply`；目前代码级硬依赖只有 `agents`。插件被 Loader 挂载后，由 `apply(ctx)` 在当前 Cordis context 下启动运行时。DSH 本身的插件教程也采用 `apply(ctx)`、`inject` 和 Loader 组合的模型；服务依赖由注入关系表达，插件注册的 effect 随插件卸载清理（本机 DSH 0.2.2-rc.5 文档：`docs/cordis-tutorial/01-first-plugin.zh.md:5-31, 47-51`、`docs/cordis-tutorial/07-into-the-harness.zh.md:17-52`）。

对于可选 TUI 扩展服务，`cordis.patch.yml` 在具体入口行上声明依赖顺序，但源码不把这些服务都设为插件级硬依赖。源码注释解释了原因：旧 profile 的 patch 与实际加载的包可能版本错位；把新服务硬写进代码级 `inject` 会令插件永久停在 PENDING。缺少可选行时，运行时软探测服务并给出诊断，再按能力降级（`src/dsh-adapter/index.ts:23-34`、`cordis.patch.yml:408-424`、`src/dsh-adapter/plugin.ts:1380-1437`）。

这是 DSH 插件化理念在应用层的具体落地：**插件通过 Loader 组合、通过服务声明依赖，能力缺失通过可诊断的软依赖处理，而不是绕过组合去直接改宿主。**

### 2.3 在 DSH 的运行时和同一个 Cordis 根中运行

当前源码已包含独立启动入口。`host-entry.ts` 在加载 TUI 主模块前定位并读取已安装的 DSH，准备宿主 Cordis root 与 profile module resolution，再将 dsh-TUI profile 组合到运行时；如无法建立可用的 DSH host，DSH 后端会退回 `dsh --profile` 路径（`src/dsh-adapter/host-entry.ts:120-201, 207-247`）。`host-dsh.ts` 使用已安装 DSH 导出的 `Context`、Loader 和 app-boot/profile-boot 模块，且先安装 DSH 的包解析环境，确保 Cordis 和相关 `@deepseek-ai/*` 包来自同一个宿主安装，而非误载第二份实例（`src/dsh-adapter/host-dsh.ts:201-249, 331-377`）。

因此，这个版本的 dsh-TUI 已不只是“被 DSH 启动的一个 UI 插件”：它也有自己的入口与生命周期；但 DSH 仍是首要适配目标和首方后端，DSH profile 行仍能把 DSH Agent 接到 TUI channel。项目的独立入口设计文档也明确了这个演进方向与单根组合方案（`~/workspace/dsh-TUI/docs/standalone-host-design.md:7-11, 42-77, 122-136`）。

### 2.4 使用 DSH Agent 和 Session，而非重造 Agent Loop

TUI 内部把各后端统一成自己的 `AgentSession` seam；DSH 路径的 `createDshSession()` 将 DSH `Agent` / `AgentHandle` 包装成该接口。它从 DSH `session/event`、`agent/status` 和 inbox 事件形成 TUI 可消费的会话事件；历史则来自 DSH session log。DSH 输入被转换为 user message，接口将会话状态和事件映射到 channel，而不是复制 DSH 的 agent loop（`src/dsh-adapter/backend/session.ts:1-10, 72-93, 107-132, 182-205, 214-270`）。

`plugin.ts` 将自己定位为交互式前端：从 session log 和实时事件绘制 transcript，并通过 Agent 的 follow-up 路径提交用户轮次；profile 提供 Agent spine、LLM 和工具插件（`src/dsh-adapter/plugin.ts:128-135`）。

适配边界也被约束在 `src/dsh-adapter/`：独立宿主设计说明指出，channel 核心保持后端中立，DSH 原生能力通过 adapter 接入，避免核心 UI 直接依赖 DSH 包（`~/workspace/dsh-TUI/docs/standalone-host-design.md:23-25, 75-90`）。

---

## 三、dsh-TUI 如何遵循并扩展 DSH 插件化

### 3.1 两种“插件”身份不可混为一谈

| 层次 | 主要声明 | 用途 | 由谁解释 |
|---|---|---|---|
| DSH bundle | `package.json` 的 `dsh.bundle.patch` 与 `cordis.patch.yml` | 安装整个 TUI 组合，插入/覆写 Cordis Loader 行 | DSH 插件管理器与 Loader |
| TUI Component | 包根 `dsh-plugin.json` | 声明该包能向 TUI 贡献什么、要求哪些契约与权限 | dsh-TUI 的 admission loader 和 plugin-host |

`dsh.bundle.patch` 决定“哪些 Cordis 插件行进入 DSH profile”；`dsh-plugin.json` 决定“加载的第三方组件能否使用 dsh-TUI 的受控扩展 API”。它们位于不同边界，不能用其中一个替代另一个。`plugin-declaration.ts` 明确将 `dsh-plugin.json` 作为组件身份、TUI 贡献和权限声明来源（`src/dsh-adapter/plugin-declaration.ts:1-15, 31-48, 101-156, 175-229`）。

### 3.2 Admission loader 将声明绑定到真实 Cordis activation

`armAdmissionLoader()` 观察 Cordis Loader 的 activation 生命周期，按 Loader 自己的 resolver 找到实际执行的包入口，再从对应 package root 读取 `dsh-plugin.json`。这样 identity 来自 Loader 真正执行的包，而不是插件自行传入包名；admission 结果绑定到插件自己的 Cordis fiber（`src/dsh-adapter/admission-loader.ts:1-6, 68-85, 109-175, 198-238`）。

plugin-host 再解析并校验声明、检查契约支持和权限授权，只有兼容的身份才写入该 activation。公开 service proxy 不允许插件直接为自己伪造或替换身份；Loader 专用的 admission capability 不在公共插件 API 中（`src/dsh-adapter/plugin-host.ts:106-129, 445-529, 868-880, 938-947`）。未声明或未通过 admission 的插件不会因此被强行卸载，但不能使用依赖已验证 identity 的受控能力。

### 3.3 用受限的服务 API 做 TUI 贡献

TUI 将可扩展点拆成 Cordis 服务，而不是要求插件修改 Chat 组件或直接操作终端：

- `dsh-tui-extensions` 集中挂载 dialogs、status、shortcuts、renderers、toast、themes 和 mentions 等 UI 服务；decision events 由 channel 发出，经 plugin-host 管理的 registry 处理（`src/dsh-adapter/extensions.ts:7-32, 47-58`）。
- `dsh-tui-scenes` 提供全屏 scene 注册表；scene 使用宿主 React 与 UI kit，防止插件自带的 React 破坏宿主 reconciler（`src/dsh-adapter/scenes.ts:14-49, 129-183`）。
- `dsh-tui-panels` 通过描述符注册侧栏面板；宿主负责 ID 前缀、API 版本、尺寸校验、每插件/全局预算、激活归属和卸载清理（每插件最多 4 个、总计最多 32 个，`src/dsh-adapter/panels.ts:48-62, 409-583`）。
- `tuiPluginHost` 是插件互操作锚点，暴露 runtime generation、grants、Host Descriptor、受控 decision 注册和 command 注册等能力；实现将权限和调用身份绑定到当前 activation（`src/dsh-adapter/plugin-host.ts:7-23, 106-129, 1002-1017`）。
- `tuiPluginStorage` 按已验证的 Component 身份分配私有命名空间；读取/写入分别检查实时 grant，并限制配额，关闭 context 时关闭句柄但保留数据（`src/dsh-adapter/plugin-storage.ts:1-34, 391-417, 517-538`）。

这个设计把插件贡献视为宿主可治理的资源：调用方必须是当前组合中的非 root activation；注册有明确 owner 和 disposer；面板、状态项等有尺寸或数量上限；插件 UI 只接收宿主定义的组件和能力，不取得任意终端控制权。

### 3.4 决策事件走受控通道

输入、回退、会话切换等可能改变交互流程的事件由 TUI channel 发出；第三方处理器通过 DecisionEvents registry 订阅，而不是以裸 `ctx.on` 绕过身份、scope 或 grant 检查。分发会冻结 payload、按稳定顺序逐个调用、限制单处理器和总等待时间、规范化返回值，并隔离异常；无有效决定时原有内建流程继续（`src/dsh-adapter/extension-events.ts:4-21, 85-108, 125-179`）。

这说明插件化并非“开放所有内部对象”：可扩展的是显式声明的决策点和 UI 面，核心输入、焦点、生命周期与授权仍由宿主掌握。

### 3.5 DSH 插件管理操作也由宿主服务承接

`/plugin install`、`enable`、`disable`、`remove` 的流程面向 DSH plugin-manager service；TUI 负责把流程步骤呈现到会话/UI，并将服务返回的变更与失败结果反映出来，而不是自行维护一套独立 profile 安装器（`src/dsh-adapter/plugin-install.ts:1-28, 29-49`、`src/dsh-adapter/plugin-manage.ts:1-34, 36-57`）。这使 DSH 仍是 profile 和 bundle 生命周期的权威来源。

---

## 四、从实现提炼出的适配原则

1. **把 DSH 当宿主，不当源码依赖**：用公开的 Cordis、Agent、Session、Loader、profile 和 plugin-manager 接口接入；不要为了 TUI 改 DSH 核心。
2. **让组合关系可见**：用 bundle patch 与 `inject` 声明插件、服务及依赖；核心不可缺的依赖才硬注入，可选扩展通过软探测和明确降级处理。
3. **隔离宿主适配代码**：UI/channel 依赖稳定的内部接口，DSH 类型与原生事件集中在 adapter 层转换。
4. **把扩展点设计成小而受控的服务**：UI 插槽、状态、命令、storage、decision events 分别给出窄接口；不要给第三方任意 root 或原始终端能力。
5. **把身份、授权、所有权和清理作为插件 API 的一部分**：身份由 Loader 确认，grant 在调用时校验，贡献归属具体 activation，卸载时自动撤销。
6. **兼容性通过能力探测和可诊断降级处理**：DSH/profile 与 TUI bundle 可能升级不同步；缺能力时应报告哪项服务缺失，而不是让整个插件永久 PENDING 或悄悄运行错误路径。

---

## 五、综合判断

dsh-TUI 的 DSH 适配由三部分组成：以 DSH bundle 安装并组合 Cordis 行；通过宿主运行时接入 DSH Agent/Session 与其他服务；以 adapter 将 DSH 原生事件转换成后端中立的 TUI 会话接口。它遵循 DSH 的插件化，不是只“支持安装插件”，而是将 Loader、Cordis context、服务依赖、profile 生命周期和 plugin-manager 作为实际架构基础。

其 TUI 扩展层则在 DSH 插件系统之上再加一层组件准入：`dsh-plugin.json` 申报契约与权限，admission loader 将身份绑定到 activation，`tui*` 服务在授权、scope、预算和生命周期规则下接受贡献。实现的关键不是把核心做得无边界可插拔，而是**用 DSH/Cordis 负责组合和生命周期，用 TUI 自己的窄服务契约负责界面扩展**。

---

## 参考源码与依据

- dsh-TUI：`~/workspace/dsh-TUI/package.json`、`cordis.patch.yml`、`cordis.yml`、`src/dsh-adapter/`（具体文件和行号见各节）。
- dsh-TUI 的宿主设计记录：`~/workspace/dsh-TUI/docs/standalone-host-design.md`。
- DSH 本机安装版本：`@deepseek-ai/dsh` 0.2.2-rc.5；Cordis 插件、生命周期和服务教程：`docs/cordis-tutorial/01-first-plugin.zh.md`、`06-composition-and-hmr.zh.md`、`07-into-the-harness.zh.md`。
- 核验方式：静态阅读上述源码和随包文档；未执行构建、启动或自动化测试。

---

## 结论

dsh-TUI 通过 DSH bundle 和 Cordis composition 接入 DSH，再以身份绑定、权限检查、受限服务和 activation 生命周期清理实现 TUI 插件化。DSH bundle 与 TUI Component 是两个不同的声明层，理解和设计扩展时应保持边界清晰。
