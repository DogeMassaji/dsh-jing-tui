# dsh-jing-tui 功能目录

[English](../README.md)

本目录是 dsh-jing-tui 的功能基线文档，按主题章节拆分为多个文件。下表为各文件的索引与内容摘要；视觉样式规范见 [`视觉样式规范`](../../visual-style-guide/zh-CN/README.md)。

| 章节 | 文件 | 摘要 |
|---|---|---|
| 概览与功能速览 | [00-overview.md](./00-overview.md) | 说明文档范围与项目定位，并以表格汇总各能力域的功能速览。 |
| 1. 运行形态与启动 | [01-runtime-and-startup.md](./01-runtime-and-startup.md) | 说明 bundle 接入方式、启动与失败流程、初始会话、启动 banner 及终端呈现基础。 |
| 2. 界面结构与状态呈现 | [02-interface-and-status-presentation.md](./02-interface-and-status-presentation.md) | 描述 transcript 与 dock 布局、弹层统一形态、状态提示行、两行状态栏与通知反馈。 |
| 3. 对话记录区（Transcript） | [03-transcript.md](./03-transcript.md) | 覆盖轮分隔线、消息与思考块、工具卡、步骤折叠、复制与滚动跳转、Markdown/图片以及 Todo 和 Present 块。 |
| 4. 输入、补全与附件 | [04-input-completion-and-attachments.md](./04-input-completion-and-attachments.md) | 说明多行编辑与提交、`/` 命令与技能补全、`@` 文件补全、剪贴板图片附件及运行中插话/排队。 |
| 5. 审批与提问 | [05-approval-and-questions.md](./05-approval-and-questions.md) | 描述审批模态与多问题提问模态的展示、键位操作和结果回传规则。 |
| 6. 会话管理 | [06-session-management.md](./06-session-management.md) | 说明会话生命周期与切换驻留、`/resume` 历史、新建/重命名/退出及空会话清理脚本。 |
| 7. 会话树与分支 | [07-session-tree-and-branching.md](./07-session-tree-and-branching.md) | 覆盖 `/tree` 会话树浏览跳转以及 `/fork` 与双击 `Esc` 的历史分支创建规则。 |
| 8. 后台视图（`/bg`、`/jobs`、`/team`、`/subagents`） | [08-background-view.md](./08-background-view.md) | 说明 `/bg` 的统一结构与 workspace、jobs、subagents、team 四个标签的能力和降级行为。 |
| 9. 模型、Provider 与账号 | [09-models-providers-and-accounts.md](./09-models-providers-and-accounts.md) | 覆盖模型与推理强度选择、Provider 管理/添加/编辑、账号登录与登出流程。 |
| 10. Agent 预设与权限 | [10-agent-presets-and-permissions.md](./10-agent-presets-and-permissions.md) | 说明内置与自定义 Agent 预设、权限预设切换及全局默认值的持久化规则。 |
| 11. 设置（`/settings`） | [11-settings.md](./11-settings.md) | 列出四项偏好设置与宿主子智能体模型选择开关的取值、键位交互、持久化与即时重绘行为。 |
| 12. 命令速查表 | [12-command-reference.md](./12-command-reference.md) | 以表格汇总全部本地命令与远端命令的参数和行为。 |
| 13. 快捷键与鼠标操作 | [13-keyboard-and-mouse.md](./13-keyboard-and-mouse.md) | 汇总全局与编辑器快捷键、弹层通用键位以及鼠标操作。 |
| 14. 兼容性、健壮性与维护 | [14-compatibility-and-maintenance.md](./14-compatibility-and-maintenance.md) | 说明运行环境、安装隔离、持久化、能力降级、图片与复制、文本安全及维护验证。 |
| 15. 架构与维护摘要 | [15-architecture-and-maintenance-summary.md](./15-architecture-and-maintenance-summary.md) | 概述代码分层与依赖方向、关键所有权、验证入口及升级兼容策略。 |
