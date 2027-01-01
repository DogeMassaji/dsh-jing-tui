# 9. 模型、Provider 与账号

[← 返回目录](README.md)

## 9.1 `/model`：模型与推理强度

- `/model` 打开 `Model and reasoning` 弹层，列出 DSH 模型目录中的全部 provider/model 组合：
  - 每行身份为 `provider/model · 模型显示名`，不额外显示上下文窗口或 effort；
  - 当前会话使用的模型后标 `[current]`，用户固定过模型 + effort 的全局默认标 `(default)`；首次使用时没有 `(default)`；
  - 输入框可按 provider、provider 名称、模型 id 或显示名过滤；`↑` / `↓`、`PgUp` / `PgDn` 与 `(n/N)` 翻页，`Enter` 进入下一步，`Esc` 取消。
- 选择模型后进入 `Reasoning effort · provider/model` 第二步：
  - 支持推理强度的模型列出该模型可选的 effort，必须显式选择一个具体 effort；
  - 初始光标优先落在当前会话对该模型记录的 effort，其次模型声明默认 effort，再次第一项；
  - 当前会话对该模型记录的 effort 标 `[current]`，全局默认项标 `(default)`；`↑` / `↓` 选择，`Enter` 应用，`Esc` 返回模型列表（在 `/provider` 的“选择模型”入口中，`Esc` 返回 provider 列表）；
  - 没有推理等级的模型按 `Enter` 直接应用，不再进入第二步。
- 应用模型+effort（主会话）：
  - 立即更新当前会话的模型与 effort，状态栏同步刷新；
  - 同时写入 DSH 全局默认模型（供以后的新会话使用）；
  - 若当前会话正在运行，不打断本轮，状态栏模型旁显示 `next request`，下一次请求使用新模型后标记消失；
  - 如果选中的就是当前完全相同的选择，直接关闭不做修改；应用或保存失败显示 notice，保留原模型。
- 在已进入的子智能体会话（live 或冷可续聊快照）中，`/model` 与 `/provider` 的「Choose model」选择模型入口通过宿主 `subagents.selectModelByUser` 只作用于当前子智能体会话，不写入 DSH 全局默认模型；状态栏、推理强度显示与模型选择器 `[current]` 当前标记反映子智能体选择，运行中的子智能体显示 `next request`；失败时保留原模型与推理强度并显示提示。
- 模型目录加载中、为空、不可用或出错会显示对应状态；模型目录在 provider 变更后自动失效并重新读取。
- `/provider` 的“选择模型”入口也复用这个弹层，但只列出所选 provider 的模型。

## 9.2 `/effort`：当前模型推理强度

- `/effort` 直接列出当前模型可选的推理强度，当前生效项标 `[current]`，全局默认项标 `(default)`；`↑` / `↓` 选择，`Enter` 应用，`Esc` 取消。
- 主会话下只修改 effort，不改变 provider/model；应用成功后立即更新当前会话并写入 DSH 全局默认模型（同时保留当前 provider/model）。
- 在已进入的子智能体会话中，`/effort` 通过宿主 `subagents.selectModelByUser` 只作用于当前子智能体（不写入 DSH 全局默认模型），成功后会更新子智能体的状态栏与推理强度 `[current]` 当前标记（运行中显示 `next request`），失败时保留原推理强度并显示提示；主会话的 `/effort` 仍保持写入 DSH 全局默认模型的行为不变。
- 没有当前模型时提示先用 `/model` 选择；当前模型没有推理等级时提示 `This model has no reasoning efforts.`；目录不可用或保存失败时给出 notice。

## 9.3 `/provider`：Provider 管理

`/provider` 打开 `Provider` 管理视图（服务可用时），支持查看和管理 route、凭证、自定义端点、模型与账号。

**列表**

- 合并显示所有 active、可配置（catalog 或已声明）以及未配置的 route，同一 route 只出现一行；即使 route 只存在于 active 列表也会显示。
- 每行左列显示 active 绿点、`<route>`（若显示名不同则 `route — displayName`）以及状态标签，右列对齐显示凭证/认证状态值：
  - 当前会话正在用的 route 标 `[current]`；全局默认 route 标 `(default)`；
  - adapter 报告配置错误时标 `[error]`（`error` 色），错误原因显示在底部描述区；
  - active 用绿色状态点表达，不再显示 `active` / `catalog` / `custom` 等文字分类标签；
  - 凭证状态值：`key: env`（环境变量来源且已配置）、`env`、`configured`、`signed in`、`needs key`、`not configured`，环境变量名在聚焦提示区说明。
- 列表顶部固定提供 `+ Add provider…`（仅当可写且相关能力可用，否则显示只读说明）；键入即按 route、显示名、状态文本和错误信息过滤；`↑` / `↓`、`PgUp` / `PgDn`、`(n/N)` 翻页，`Enter` 进入动作菜单，`Esc` 关闭。
- 列表与状态会随凭证、账号授权、设置变更和模型目录事件自动刷新；关闭再打开也会重新读取。

**route 动作菜单**

选中 route 后按能力显示：

- `Choose model…`（active 且模型目录可用）：只针对该 route 打开模型+effort 选择；
- `Edit provider…`（存在可编辑字段时）：进入编辑流程；设置或凭证只读时该项禁用并说明原因；
- `Sign in…` / `Sign in again…`（该 route 有可用账号授权 flow 时）；若该 flow 正在登录中，改为 `Cancel sign-in`，只提供取消；授权能力缺失时禁用并说明；
- `Sign out`（该 flow 已配置凭证时）：删除保存的账号记录；
- 若宿主提供 DeepSeek 账号服务且该 route 对应账号：已存储凭证时显示 `Sign out of DeepSeek account`；未登录时显示 `Sign in to DeepSeek account`，选择后提示在 Web / DSH 中完成登录（TUI 内不弹浏览器回调流程）。

**添加 Provider（`+ Add provider…`）**

分步向导，每一步单问单答，可随时 `Esc` 取消：

1. **模式**：
   - `Catalog provider`：从已安装目录中尚未启用、未配置的 catalog route 里选择；
   - `Custom endpoint`：声明新的 OpenAI-compatible / Anthropic-compatible 端点（没有可用 adapter 命名空间时该项禁用）；
   - `Account sign-in`：转入账号登录选择器。
2. **路由与名称**：
   - Catalog 选择具体未配置 route；Custom 手工输入 route id，规则为小写字母开头，只能含小写字母、数字和单连字符，最长 64 字符，且不能与现有 route 重名；
   - 显示名可选，会拒绝换行/控制字符，留空则使用 route id 作为显示名。
3. **API Key**：
   - 按 route 派生凭证引用名（大写 route + `_API_KEY`，如 `my-gateway` → `MY_GATEWAY_API_KEY`）；
   - 根据当前凭证状态提供选项：使用环境凭证（已有 env 来源时）、使用已有保存凭证（已有且非 env 时）、输入/替换 API key、跳过（catalog route 使用环境/ambient 认证）或声明无需认证（custom route）；
   - 输入新 key 使用遮蔽输入框：每输入一个字符只显示一个圆点，不显示原文、不进历史、不回显到终端；提交前去除首尾空白并校验非空、无控制字符、最多 8 KiB；支持粘贴。
4. **Endpoint 与协议**：
   - Custom route 必须填写 base URL；catalog route 可留空使用目录默认端点，也可填写覆盖值；
   - 仅允许 `http://` / `https://`，拒绝带用户名/密码、fragment 或非 http(s) 协议的 URL；非 loopback 的 `http://` 会给出安全警告；
   - Custom route 必须选择 wire protocol：`openai-completions`、`openai-responses` 或 `anthropic-messages`；catalog route 不填则沿用目录协议。
5. **模型**：
   - 可选择 `Discover models from endpoint` 或 `Enter models manually`；
   - 自动发现使用当前草稿中的端点、协议与 key（草稿 key 只存在于内存中，不落盘），最长约 15 秒、可取消；成功进入多选列表（支持搜索、`Space` 切换、`Enter` 确认、`PgUp` / `PgDn`）；空结果、失败、超时或取消都会显示原因并转到手动输入；
   - 手动输入用逗号或换行分隔多个模型 id，自动 trim、去重，拒绝空值和控制字符；至少需要一个模型；
   - Catalog route 若全选目录模型，则不写入 `models`（继续使用完整 catalog）；只选子集时写入所选 id；Custom route 必须至少选一个模型。
6. **Review（确认页）**：
   - 显示 route、显示名、endpoint、协议、模型数量（或 `all`）、凭证来源（`stored` / `env` / `ambient` / `none`），不显示 key 的任何片段；
   - 列出警告（非 loopback http、覆盖环境变量凭证、自定义 route 未配置认证等）；
   - `Enter` 保存，`Esc` 取消。
7. **写入与失败处理**：
   - 需要写入新 key 时先写凭证，再按字段写入 route profile 到 DSH 设置；profile 只写本次声明的字段（`displayName`、`baseURL`、`api`、`apiKeyEnv`、`models`）；
   - profile 写入失败时按情况回滚本次新建的 key 或恢复被替换的旧 key；共享凭证不误删；无法回滚（如 env 来源或旧值不可读）时明确提示“provider 未保存，但凭证可能已变化”；
   - 设置被其他窗口同时修改（revision 冲突）时不自动重试，提示重新打开 Provider 后重做；
   - 设置为只读时禁用写入并说明；保存成功后清空草稿密钥、刷新 Provider 列表与模型目录，并显示 `<route> saved.`。

**编辑 Provider**

仅对 profile 型 pi-ai route 提供完整编辑；原生 route 只在其配置了 `apiKeyEnv` 时提供 API key 动作。编辑菜单包含：

- `API key`：
  - 选择保持当前 key / 保持环境凭证 / 替换 key（遮蔽输入）/ 移除 API key；
  - 环境来源默认只读，明确选择替换时写入保存的 key 并提示环境变量不再是实际来源；
  - 若同一凭证引用被其他 route 共用：移除被禁止并提示共用它的 route；替换前需要二次确认共享引用；
  - 只移除凭证，不删除 route profile。
- `Base URL`（仅自定义声明 route）：重新校验并保存；编辑时预填原始端点（保留 `?query`），仅警告/提示中脱敏显示不带 query。
- `Protocol`（仅自定义声明 route）：在三种协议中重新选择。
- `Models`：可重新自动发现或手动输入；多选列表会保留当前已有模型与发现结果，已有模型 id 的未知字段原样保留，新增模型只写 `{ id }`；所有模型全选时恢复使用完整 catalog。
- `Display name`：修改显示名；留空则清除 `displayName` 并回退为 route id。
- `Delete provider` / `Reset to inherited`：
  - 如果该 route 在底层（base）设置中也有配置，菜单显示 `Reset to inherited`：确认后只移除用户层覆盖，底层配置仍然生效并保持 active，不涉及凭证清理；
  - 否则显示 `Delete provider`：确认删除后进入凭证清理选择——默认 `Keep credentials`，可选同时移除 API key、同时移除账号记录或两者都移除；共享的 API key 引用需要额外确认；实际保存时先移除设置中的 route profile，再执行所选凭证清理，清理失败只给 warning，不回滚已完成的 profile 删除。
- 所有编辑都只改动目标字段，未知字段（headers、timeout、retry、图像预算等）原样保留；设置只读、revision 冲突和凭证写入失败均有明确提示；所有错误信息都会脱敏，不显示 key/token。

## 9.4 `/login` 与 `/logout`：账号登录与登出

**`/login`**

- 打开 `Sign in` 选择器，列出宿主提供的账号授权 flow：
  - 每项显示 flow 名称、对应 route 与状态：进行中 / 已登录 / 未登录；
  - 同时列出 `DeepSeek account` 项（宿主提供时），显示已登录状态或引导去 Web / DSH 登录；已登录时选择只提示已登录状态。
- 选择普通 flow：
  - 若该 flow 已有进行中的授权尝试（in-flight），只提供 `Cancel sign-in` 一项，确认后请求取消并提示 `Sign-in cancellation requested.`，不会重复发起；
  - 否则选择登录方式（method 列表来自宿主），进入授权弹层。
- 授权弹层：
  - 标题 `Sign in — <flow>`，等待时显示 `Waiting for the authorization flow…`；
  - 宿主发来的消息、URL、一次性 code 会显示在弹层中；有 URL 时可按 `o` 尝试用系统浏览器打开（失败不影响流程，URL 保留显示）；
  - `Esc` 或 `Ctrl+C` 取消授权，返回取消提示而不是系统错误；
  - 授权流程可能要求：明文文本输入、遮蔽的 secret 输入、二选一/多选一选择；分别使用文本输入弹层、遮蔽输入弹层、选择弹层完成，取消步骤即取消整个授权；
  - 成功：刷新 Provider 与模型目录，显示 `Signed in to <label>.`；对于还没有 profile 的 catalog route，会写入最小 profile 以启用该 route；如果最小 profile 写入失败，明确提示 `Signed in, but the provider is not enabled yet.` 及原因；
  - 失败：只显示脱敏后的失败原因，不把 token、设备码、code verifier 写入日志或 transcript。
- 没有任何可用 flow 时显示 `No account sign-in flows are available.`。

**`/logout`**

- 打开 `Sign out` 选择器，列出已登录或正在登录的普通账号 flow，以及已登录的 DeepSeek 账号（若有）。
- 选择普通 flow 后：
  - 若该 flow 正在登录中，先取消授权并等待取消收敛，再删除其保存的 OAuth 记录；等待超时/失败时不删除记录并提示原因；
  - 只删除保存的账号凭证记录，不删除 route profile，也不声称已执行远端 token 撤销；
  - 显示 `Signed out of <label>.`；如果当前会话正使用该 provider 的模型，额外警告下一次请求会失败，且不会自动切换模型。
- 选择 DeepSeek 账号后：调用宿主账号登出，清理本地 DeepSeek 账号凭证；成功显示 `Signed out of the DeepSeek account.`；当前模型使用该账号时同样给出下一次请求会失败的警告。
- 没有可登出的账号时显示 `No signed-in accounts to sign out.`；服务不可用时显示对应降级提示。
- 登录/登出都会刷新 Provider 列表和模型目录缓存；相关窗口事件也会触发自动刷新。

---
