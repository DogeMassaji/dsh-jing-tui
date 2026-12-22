# 7. Decision Log

[← Back to index](README.md)

All discussion outcomes as of 2026-12-21 are recorded as confirmed, with no open items for now; supplement later if new edge cases are found during implementation.

**Confirmed (2026-12-21 discussion)**

- `Working…` remains green; color is not the focus of this discussion, and unifying it with `Compacting…` is not required.
- Ellipsis is uniformly `…`: `Thinking…`, collapsed args `…`, truncation `…`.
- Background view tabs uniformly capitalize the first letter: `Workspace` / `Jobs` / `Subagents` / `Team`.
- Regular text always goes through `theme.text` (including assistant body, editor input, and unselected modal rows), and muted text always goes through `muted`; `theme.text` remains light blue `#c0caf5` (256-color 153) as the unified override token for regular text (confirmed on 2026-12-21 to keep the original light blue rather than change to pure white).
- Selection is **full-row** `accent + bold`: pointer, labels, description, and metadata all enter the selected style with the row; the status dot retains its green/yellow/red semantic color and does not turn blue with selection; only unselected rows display by status color/muted color.
- Description placement is determined by interaction form: option descriptions that **participate in the current selection judgment** (Question, MultiSelect) appear inline as ` — description`; choices/actions/settings/errors that **only explain the current focus** (Choice, Provider, Model, Settings) go in the focused-item hint; structured short metadata such as time, path, count, and context window may stay inline in muted color; descriptions that duplicate labels are removed. See Appendix A for per-component recommendations.
- Current/default always use `[current]` / `(default)`; `·` is only a separator; the effort step also displays both.
- Inline code uses `warning` yellow; `warning` yellow is the theme's secondary color (also serving warnings/pending/badges/logo, etc.), with no separate inline-code token.
- Warning/error notices remain colored across the whole segment; all error-class displays (error tags, error body text, error notices, Provider error hints) use `error` color.
- Provider route rows: `active` uses a green dot, `[current]` / `(default)` / `[error]` use tags, and `catalog` / `custom` / `active` text labels are deleted; authentication/configuration status values use two-column alignment like Settings.
- General rule: **user-changeable setting/configuration values** in an entry are always designed with two-column alignment (subject/key on the left, aligned value on the right), and must not be mixed with other states into a tag string; see §3.6 for details.

---

