# DSH 版本升级注意事项

> 本文是 `SKILL.md` 的中文对照，仅供人阅读；`SKILL.md` 不引用本文件，DSH skill 加载时只读取 `SKILL.md`。

将 `dsh-jing-tui` 升级到新的 DSH 版本时按以下要点执行。

## 检查清单

1. 明确范围并按目标版本同步基线。
   - 根据版本改动文档区分兼容工作与 DSH Web/Desktop 新功能；默认不实现范围外功能。
   - 对齐 `package.json`（`engines.node`、全部 `@deepseek-ai/dsh-*`、`@deepseek-ai/cordis`）、`package-lock.json`、CI workflows、README 与 feature catalog。
   - 同时搜索明文和正则转义写法的版本字符串（例如 workflow 测试可能写成 `/@deepseek-ai\/dsh@0\.2\.2-rc\.5/u`），以及包名和配置键。
2. 对比上游宿主组合，不要只看预设文件。
   - 对比目标安装包中的 `dsh-web-app/cordis.patch.yml` 与 `dsh-base/cordis.patch.yml`。
   - 配套行、条件 `disabled` 表达式、运行时依赖与 allowlist/patch 校验要一起复制。一个预设工具可能需要多行宿主配置：例如 `tool-cordis` 同时需要 `cordis-host-runner` 和 `cordis-inspect-providers`（`@deepseek-ai/dsh-tool-cordis/host`）。
   - 使用目标 Include YAML 方言从上游 `config.plugins` 重新生成内置预设，并更新来源版本注释。
3. 在实现前保持受影响的测试与契约完整。
   - 把每个改动的产物（manifest/lockfile、patch、workflows、presets、文档）追踪到已有测试，把所有受影响文件写入该阶段的 Test scope，包括静态测试和 opt-in 测试。
   - 断言目标契约：`dsh --version` 等于仓库目标版本且与 `DSH_TUI_DSH_ROOT` 指向包的版本一致；`--dump-config` 包含所有插入的宿主行及配套行；`pack-check` 覆盖所有插入的运行时依赖和允许的子路径。
   - 测试提交必须先于其启用的实现提交。若 BUILD 或 REVIEW 发现漏测，先修改计划/Test scope，再走独立的测试作者动作；不要让迟到的测试修改落在实现之后。
4. 使用真实目标宿主验证。
   - 使用隔离安装的目标 `dsh`（如通过临时 `PATH` 条目）及匹配的 `DSH_TUI_DSH_ROOT`，不要依赖默认全局 `dsh`。
   - 运行离线门禁与真实 contract/smoke 测试，并确认 `--dump-config` 显示预期的宿主行。
