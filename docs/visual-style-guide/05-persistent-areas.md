# 5. Persistent Areas

[← Back to index](README.md)

## 5.1 Transcript

| Area | Style |
|---|---|
| Startup banner | Logo blue/yellow comes from `accent`/`warning`; version line normal color, intro line muted; once per process; narrow screens hide the logo and let text fill the width |
| Turn separator | Full-width `─` in `border` color, with `turn N` muted in the middle; extremely narrow shows only `turn N`; turn numbering starts at 1 |
| User message | Header line ` You  time [copy]`: `You` blue-background white-bold badge, time/hint muted, `[copy]` accent; body uses `text`, 1-column left indent, no full-width background, no left vertical bar |
| Assistant message | When there is body, header line ` Assistant  time [copy]`: `Assistant` yellow-background black-bold badge, time muted, `[copy]` accent; body uses `text` (light blue `#c0caf5`); no badge when there is no body |
| Thinking | 1 leading space + prefix (streaming frame/static `•`), `thinking` color; collapsed line italic `Thinking…`, expanded body `thinking` color italic with 1-column indent; title line ends with muted ` · ctrl+t` (not shown for the currently displayed thinking block in progress under `always fold`); no background |
| Tool card | Collapsed single line: `prefix icon + bold muted title + muted args/duration/status word`; root tool card title line ends with muted ` · ctrl+o` (not shown for the currently displayed tool card in progress under `always fold`); expanded: title may wrap, call info and output indented 1 column; body muted by default, error body `error`, diff `+/-` uses `diffAdd`/`diffDel`, file/path titles may use normal color for distinction; PTC subcalls indent with a muted ` │ ` vertical bar and do not carry the `ctrl+o` hint; no status background |
| Interrupted marker | `warning` color `interrupted`, after the assistant body |
| Notice | info: muted `·` marker + muted body; warn/error: `warning`/`error` `!` marker + body in the same color; first-line marker column width 4, continuation lines indented 4 spaces |
| Todo list block | Header ` ▾/▸ Todo · {done}/{total} done · ctrl+l`: collapse marker, progress, `·`, and `ctrl+l` hint are `muted`, title is `bold(warning)` (yellow); no background, no border. Expanded items `  ✓/●/○ content`: status symbol in semantic color `success`/`warning`/`muted` (the only semantic color), content `text`; long content wraps, continuation lines indented 4 spaces; each turn that called `todo/write` retains one block, empty snapshots still show the `0/0 done` header; not counted as a step |
| Present delivery block | Header ` ◆ Presented files (N) · click to copy`: `◆` and title `bold(success)` (green), file names `accent`, count and copy hint `muted`; each file on one line `  - name · path — description`: list marker `-`, path and description `muted`, omit ` — description` when there is no description; displayed paths shorten `$HOME` to `~`, over-wide single lines truncate with `…`; the whole row is clickable to copy the full path; no background, no border |
| Turn end | Muted single line `Completed in …` / `Stopped` / `Failed` |
| Steps collapse row | `▸/▾ Show steps` uses accent color `accent`, count `(N)` and `ctrl+e` muted; only the most recently finished turn shows `ctrl+e`. A turn with no user input is shown before the first content at the start of the turn. After expansion, another matching ` ▴ Hide steps (N)` row (upward-pointing triangle) appears at the end of the expanded content and before the turn-end row, also clickable to collapse, with `ctrl+e` visibility rules the same as the top row |
| Jump to latest / copy feedback | Both are centered single-line overlay badges: the whole ` ↓ Jump to latest · ctrl+end ` or ` Copied ` / ` Copy failed ` uses the same blue-background white-text badge as `You`; occupies only the synthetic badge's own columns and does not obscure other content on the same line; when over-wide, truncate the unstyled text first and then color it, preserving the `…` background. The jump badge sits on the transcript's bottom row; the copy badge is one blank line above it, and when jump is hidden it falls on the transcript's bottom row |
| Scrollbar | Track `border`, thumb `muted` |
| Copy button | `[copy]` uses `accent`; success/failure feedback goes through a temporary overlay and does not enter the body |

Supplement: blocks within a turn are separated by one blank line; do not use background color to distinguish blocks. The `turn N` separator is view chrome and does not belong to the session record.

## 5.2 Composer and Status Bar

- **Working label row**: when idle, still occupies one line of muted shortcut hints (currently `ctrl+c clear · ctrl+d quit`; for subagents `ctrl+q parent · /parent`; lowercase rules in §6.1; when there is no status label the hint starts at the far left; the `ctrl+o` / `ctrl+t` hints have moved to the end of the corresponding tool card and thinking block title lines, and are not shown on the currently forced title line under `always fold`). When busy, the left `⠋ Working…` retains `success` green (confirmed; not worth agonizing over the color); `Compacting context…` remains `accent` blue; transient hints for start/interrupt/failure/confirmation may use `warning` / `success`. Shortcut hints immediately follow the right side of the status label, separated by muted ` · ` (no longer right-aligned): while running it is `esc interrupt` (subagents append `ctrl+q parent · /parent · `); on exit confirmation it is replaced by the re-press hint for `input present` / `agent working`; on narrow screens, prioritize keeping the hint and truncating the label, padding the end of the line with spaces to dock width.
- **Editor**: full-width top and bottom `─` borders in `border` color; input text uses `text` (light blue `#c0caf5`); argument placeholder hint `muted`, shown only when the argument after `/cmd ` is empty and it does not preempt input; remove the fake cursor on blur.
- **Completion menu**: uses the same selection rule as modal lists—the entire selected row (including `❯`, primary element, and description) is `accent + bold`, with no background fill and no inverse video. Slash command primary column and description column are aligned; `@` file completion is not limited by the 32-column primary-column cap. When color is disabled, only `❯` and plain text remain.
- **Attachment strip**: when unselected, title and file details are muted; when focused, the entire selected row (`❯`, index, filename, size) uniformly uses `accent + bold`; preview rows are handled by the image renderer; hint line is muted.
- **Status bar** (fixed two lines, left/right aligned, missing values muted `--`):
  - Line 1 left: workspace name `accent` (missing `muted` `--`) · session name `text` (unnamed `muted` `--`) · branch `muted`.
  - Line 1 right: permission (normal `muted`, `danger-full-access` `warning`) · preset `muted`.
  - Line 2 left: `sessions(...) · subagents(...) · jobs(...)` counts; group names/numbers/separators muted, status dots retain green/yellow/red semantic colors; empty groups hidden.
  - Line 2 right: model name `accent` (`next request` uses `warning`) · effort `muted` · `ctx xx% (...)` `muted` · `xx tok/s` `muted`.
  - Narrow-screen trimming: line 1 left column shrinks in the order workspace name (shorten from the start while keeping the trailing path) → drop workspace → session name → branch, while the right column keeps permission/preset until final alignment fallback (right column exceeding the width cap is truncated to at most 55%); line 2 right column still shrinks in the order: truncate to at most 55% first, drop rate → effort → ctx, and truncate model last.
  - Context usage has no threshold color for now (always `muted`); if added later, use `warning` only near the limit, and do not color normal usage yellow.
- **Empty-input quick switching**: when the input box is empty, there is no popup, and there are no pending images, `tab` / `shift+tab` switch to the next/previous session in the fixed `/resume` order (skipping the current session and wrapping around); non-empty input still uses completion, and when there are pending images `shift+tab` still enters the attachment strip.

## 5.3 Background View and Lists Outside Modals

- `/bg` workspace tree: workspace parent rows are collapsible (`▸/▾`), session child rows are indented by 2 spaces; keep the status dot column before parent/child rows; when unselected, the primary element (title) uses normal color, while path, time, session count, `[current]`, `[archived]`, `(unregistered)`, etc. are muted, and status dots follow status color; the entire selected row uniformly uses `accent + bold` (status dots retain semantic colors).
- Labels, pager, empty states, errors, and hints in list views all follow §4.2.

---

