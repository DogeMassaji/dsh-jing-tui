---
name: dsh-version-docs
description: Create, update, and audit dsh-jing-tui's DSH version and implementation-status docs (docs/version-changes/<release>/dsh-v<version>.md) from official release notes and installed DSH packages, preserving official order, marking experimental features, and classifying TUI applicability. Load when asked to organize or refresh docs under docs/version-changes.
---

# DSH version documentation

Maintain `docs/version-changes/<release>/` as an evidence-based record of what a DSH release changed and what it means for `dsh-jing-tui`. The reference example is `docs/version-changes/v0.1.1/dsh-v0.2.3-alpha.1.md`.

This skill is documentation-only. Use `dsh-upgrade-notes` for actual upgrade implementation. Do not change product code while updating these docs unless the user asks separately.

## Sources

- **Official release notes** — fetch the complete release body (for example from the GitHub release API) and keep its order: 新增功能 (New Features) → 体验优化 (Improvements) → 问题修复 (Bug Fixes) → 其他变更 (Chores). Do not reorder by topic.
- **Installed target DSH packages** — read the isolated install, usually `$HOME/.local/dsh/<version>/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/`: package READMEs, `src/`, `package.json`, `cordis.patch.yml`, `presets/`, and bundle manifests. Do not rely on memory of DSH behavior.
- **TUI profile and code** — verify the actual composition with `dsh-<version> --profile dsh-jing-tui-dev --dump-config`, and read `package.json`, `cordis.patch.yml`, `presets/*/agent.cordis.yml`, `src/adapters/dsh/`, `src/app/`, `src/ui/`, and relevant `test/` files.
- **Existing archive docs** — `docs/version-changes/<release>/README.md` and its `dsh-v<version>.md` version documents.

## Workflow

1. **Pin the baseline**
   - Record the official version being reviewed, its date/link, and the runnable DSH version actually installed for verification.
   - If an alpha release cannot boot, say so; use the nearest runnable patch as the verification baseline and state that explicitly (for example, review `alpha.1` while verifying on `alpha.2`).
   - Update the baseline table only from verified repository facts: Node requirement, dependency alignment, `--dump-config`, contract/smoke tests, docs/CI sync.

2. **Build the official checklist**
   - Number every official bullet in its original section order.
   - Keep the official wording as the `官方条目` column, or a faithful translation if only another language is available.
   - Split a bullet into multiple table rows only when its parts have different statuses or applicability. Keep the official bullet number and order: non-split rows use the bare number (`2`), while split rows append a sub-number (`1.1`, `1.2`, …; for example official item 14 in section 4 split into two rows uses `14.1` and `14.2`).
   - Never drop an item, merge two official numbers, or renumber the official list.

3. **Detect experimental features**
   - Mark 🧪 when either is true:
     - the official release note explicitly says “实验性” / “experimental”;
     - the implementing package, bundle, or README is explicitly experimental: package name/path starts with `experimental`, `package.json` description says Experimental, README says 实验性/experimental, the bundle appears in DSH's experimental plugin list, or the feature is the experimental package's own tool/UI.
   - If a release-note bullet omits the word “实验性” but its implementation is an experimental package, still mark it 🧪, set status ⏸️, and add it to `实验性功能一览` with a note explaining the package evidence.
   - Treat an experimental item as ⏸️ even when it is missing from the TUI; do not record it as 🟥.
   - Check shared experimental bundles carefully: one `dsh-experimental-forge-bundle` can cover several official items, and a stable provider inside an experimental bundle (for example `dsh-forge-gitlab`) still belongs to the experimental feature.
   - A feature can contain an experimental part while the surrounding UI is stable; mark it if the reviewed behavior itself is experimental, and explain the scope in the note.
   - Keep `实验性功能一览` complete and consistent with the 🧪 rows in the section tables.

4. **Classify TUI applicability**
   Use this order, then verify with code instead of assuming:
   - **Experimental** → ⏸️.
   - **Web/Desktop-only or no TUI surface** (plugin page, browser menu, PWA/installer, desktop window/menu, code-review panel, action cards, MCP manager UI, client CSS, SDK-only API, etc.) → ⏸️.
   - **Host-inherited** (DSH base, presets, tools, LLM adapters, session/persistence, compaction, web fetch, team, etc.):
     - If the host package provides the change and the TUI only consumes its events/services, mark ✅ and state the host package/behavior and why no TUI code is required.
     - If config/composition is ready but live runtime acceptance is missing, mark 🟨 and name the missing acceptance.
   - **TUI already correct or has a different implementation** → verify the exact code/test and mark ✅, explaining why the reported bug/behavior does not apply.
   - **TUI has the same bug or is missing the behavior** → mark 🟥 and name the exact TUI code path, missing profile/preset row, or absent capability.
   - **Optional capability not integrated and not planned** → ⏸️ with a clear note; if it is a genuine missing integration the user may want later, use 🟥 and note that it is optional.

   Status definitions:
   - ✅ 已完成: repository code/config/tests/acceptance complete, or host-inherited and verified with no TUI work required.
   - 🟨 部分完成: partial implementation, or implementation is present but runtime acceptance is not complete.
   - 🟥 未完成: concrete missing TUI behavior, feature, or integration; not experimental.
   - ⏸️ 不做: experiment, Web/Desktop-only, no TUI scenario, or intentionally out of scope.
   - 🧪 实验性: always paired with ⏸️.

5. **Write evidence in `当前实际情况`**
   - Prefer concrete evidence: DSH package/module name, config row, function/file, error code, test, or the exact missing TUI call.
   - Distinguish host side from TUI side explicitly, for example: “宿主 `X` 已修复；TUI 只调用 `Y`，随 DSH 升级继承，无需 TUI 适配”.
   - For a TUI gap, state the cause and the needed fix (for example, session switch clears `pendingImages`, or user messages omit `clientTimeZone`, or profile lacks an experimental/tool bundle).
   - Do not write vague “未实现/未验收” when the item is actually host-inherited, Web-only, or already correct.
   - Do not claim live acceptance that did not happen; use 🟨 and say what remains untested.
   - When a mixed item has one satisfied and one missing aspect, split the row rather than hiding the gap.

6. **Update the document as a whole**
   - Name each DSH version document `dsh-v<version>.md` under `docs/version-changes/<release>/` (for example `dsh-v0.2.3-alpha.1.md` and `dsh-v0.2.3-alpha.2.md`); keep `README.md` index links in sync when adding, renaming, or deleting a document.
   - Keep the document structure: title, date/status/source links, `结论与判定口径`, runnable baseline table, `实验性功能一览`, then the four official sections in order.
   - Use numeric section headings `## 1. 新增功能`, `## 2. 体验优化`, `## 3. 问题修复`, `## 4. 其他变更` so items can be referenced as `1.1`, `2.14`; for split rows use `<section>.<official-number>.<part>` (for example `4.9.1`, `4.14.2`). Use those references in the overview's `所在章节` column and prose.
   - Use the section table columns `| 序号 | 官方条目 | 状态 | 当前实际情况 |` and the overview columns `| 所在章节 | 条目 | 官方标注 | 状态 |`.
   - Put `🧪` at the start of the `官方条目` text for every experimental row.
   - Re-check and update the top conclusion, legend, experimental overview, and counts whenever statuses or experimental classification change.
   - Record verification limits beside the claim that needs them, rather than burying them in the summary.

7. **Verify**
   - Confirm every official bullet is present in order, with split rows carrying the official item number plus `.1`, `.2`, … sub-numbers and preserving official order.
   - Confirm every 🧪 row is ⏸️ and appears in `实验性功能一览`.
   - Confirm ✅/🟨/🟥/⏸️ match the legend: an unverified host-inherited item is 🟨, not ✅; an experimental item is ⏸️, not 🟥.
   - Check concrete references against installed package sources and TUI code; use `--dump-config` with the versioned `dsh` for composition claims.
   - If statuses rely on existing tests, rerun the narrow relevant tests or cite the test file; do not run broad suites for a docs-only change unless needed.
   - For a docs-only task, `git status` should show only the intended documentation files.
   - If the working tree has unrelated edits, do not revert them; report only the files you changed.

## Using subagents

When assessing TUI applicability or exploring TUI code, spawn subagents when the work is broad enough to benefit from parallel investigation — for example, many release-note items, several subsystems, or long files that would require many searches and reads.

- Split the work by official section/item group or TUI subsystem; give each subagent the exact items or paths and require concrete evidence (package, file/function, config row, test) plus a proposed status.
- Use subagents for focused TUI code exploration (for example transcript folding, session switching, provider admin, modal/editor behavior) when a question spans multiple modules.
- Keep experimental detection, final status decisions, cross-checking, and document edits in the main agent; verify subagent findings against the actual code before recording them.
- Do not spawn subagents for a tiny edit or a single quick lookup.

## Reporting

Reply in Chinese and summarize by category:

- actual TUI gaps (🟥);
- host-inherited but unverified or partial items (🟨);
- experimental, Web/Desktop-only, or no-TUI-scenario items (⏸️);
- verified done or inherited items (✅).

State the updated document path and explicitly say whether any code was changed. Mention counts only after checking them against the final tables.
