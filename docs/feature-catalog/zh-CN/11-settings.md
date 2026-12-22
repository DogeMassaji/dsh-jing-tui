# 11. 设置（`/settings`）

[← 返回目录](README.md)

`/settings` 打开 `Settings` 弹层，提供四项偏好设置，全部在修改时立即应用并持久化到默认值文件的 `settings` 字段：

| 设置项 | 可选值 | 默认值 | 作用 |
|---|---|---|---|
| `steps view` | `after turn` / `always fold` / `always show` | `after turn` | 轮内工具与思考步骤的显示策略，见 §3.6 |
| `thinking view` | `fold` / `expand` | `fold` | 思考正文默认折叠或展开 |
| `tools view` | `fold` / `expand` | `fold` | 工具正文默认折叠或展开 |
| `send while running` | `interject` / `queue` | `interject` | Agent 忙碌时提交的消息是下一步插话还是下一轮排队 |

- 弹层顶部有搜索框，按设置名称或说明过滤；`↑` / `↓` 选择设置项；`←` / `→` 直接循环/切换该设置的取值（`steps view` 按 `after turn → always fold → always show → after turn` 循环）；`Esc` 关闭。
- 右侧名称列对齐显示每项当前值；底部提示区说明当前聚焦设置的含义、各取值含义和键位，短终端行数不足时优先保留键位提示与列表，说明文字截断加 `…`。
- 键盘快捷方式与设置联动：
  - `Ctrl+T` 切换思考正文并立即写入 `thinking view`；
  - `Ctrl+O` 切换工具正文并立即写入 `tools view`；
  - `Ctrl+E` 只切换最近已结束轮的步骤组，属于临时状态，不写入 `steps view`；
  - 鼠标点击步骤/思考/工具标题产生的单条 override 也是临时状态，修改对应全局设置或切换会话时清空。
- 写入失败时显示 warning notice（`Could not save the setting: ...`），不阻断会话；已加载的当前设置继续在本次进程生效。
- 修改设置后 transcript 会立即按新设置重排（展开/收起状态与单条覆盖按上述规则处理），resize 只重排不清除临时状态。

---

