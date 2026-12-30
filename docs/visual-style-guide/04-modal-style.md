# 4. Modal Style

[← Back to index](README.md)

## 4.1 Shell

All dock modals are rendered through `modalRows`, with a unified form:

```text
────────────────────────────────────────────  ← full-width border line
 title │ tab bar                               ← bold title, optional aside separated by │
                                               ← exactly one blank line
 body line                                     ← 1-column left indent per line, right side truncated to width
 ...
                                               ← pagination/blank line/hint, depending on content
```

- Top line: `─` repeated to the terminal width, in `border` color.
- Title: single-line `bold`, sentence case; dynamic titles passed by commands are sanitized first.
- Tab bar (multi-content modals only): directly to the right of the title, with ` │ ` separated in `border` color; when space is insufficient, preserve the title first and trim the tab bar. The active tab uses the selected style (`accent + bold`); inactive tabs use `muted`; tab text is sentence case.
- Exactly one blank line after the title; each body line is uniformly indented by 1 column on the left; when width is insufficient, trim the aside first, then truncate the body with a trailing `…`.
- **Extremely narrow fallback**: when `width < 8`, return only the rule line and bold title, without rendering the body.
- No border box, no background color, no bottom line; when a modal opens, it replaces the composer (Working, attachment strip, editor, and status bar are hidden) and restores them when closed.

## 4.2 Shared Section Order

Fixed from outer to inner and top to bottom:

1. **Search/input row** (only when needed): uniformly written as `> query/placeholder`. `> ` is muted, the placeholder uses `muted`, and entered text uses normal color. Do not wrap the entire row (including entered query) in `muted`; do not produce `> > Search…`.
2. **Blank line**.
3. **Title/header/context** (only when needed): title or main question uses normal color; header/detail, errors, and descriptions use muted or semantic colors. Multi-line text wraps to width.
4. **List/body**: one item per line; collapsible trees indent by two spaces; selection rules in §3.3.
5. **Pagination** (only when the list is truncated): `  (current/total)`, muted, two leading spaces, placed after the last list row; when the list is fully displayed, do not show pagination.
6. **Blank line**.
7. **Hint bar/temporary message**: muted, on the last line; aligned to a fixed column; shows the current operation hint, and when necessary shows the current item's description before the shortcuts. When space is insufficient, trim the description first and always keep the shortcut hints.

Notes:

- Empty states (no data/no matches/loading) use a single muted line of copy; errors use a single line in `error` color; do not invent empty-state backgrounds or borders.
- Input modals (`TextPromptModal`, `SecretPromptModal`, `Question` custom answer) use the same input-row rule; secret masking shows only an equal-length mask and never echoes the original value.
- Confirmation modals (approval, destructive operation confirmation) may omit the search row; the button/option row goes after the description and before the hint bar.
- Description placement: decide by whether the description participates in the current selection judgment, and use only one approach within the same modal:
  - Lists where multiple options must be compared or checked simultaneously (Question, MultiSelect): descriptions are part of option semantics, written inline as `label — description` and muted when unselected; when the row is selected, they enter `accent + bold` with the row.
  - Single-select, action, setting, or error explanation for the current focus only (Choice, Provider, Model, Settings): focused-item description goes in the hint bar (muted, before the shortcuts), while the row keeps only the primary element, status/current/default tags, and brief metadata.
  - Structured brief metadata (time, path, count, context window, etc.) may stay inline in muted color; explanatory sentences, reasons, and error details go in the hint bar.
  - When the description duplicates the label, omit it entirely; do not repeat the same item both inline and in the hint; do not put the description on a separate second line (except interactive states such as `/question` input).
- Hint bar copy uses `action · action` separation; key combinations must not be split across lines (wrap at ` · `).
- In hint bars, normal descriptions/notes use `muted`; error-class notes (such as Provider route errors) use `error` color for the entire line; key-hint rows remain `muted`.
- Modal height is still bounded by the half-screen budget (exception: the Background overlay can be toggled to fullscreen with `Ctrl+Z` and then uses the full terminal height; toggling back restores the half-screen budget); the body is truncated or windowed to the budget, and pagination/hint/empty state do not overflow.

## 4.3 Ownership of Each Modal Type

| Modal | Search | Header/context | List/body | Pagination | Hint |
|---|---|---|---|---|---|
| Approval | None | `Tool:` / `Reason:` muted; reason may wrap | One horizontal row of options, no `❯` | None | key hints |
| Question | Custom answer only | header muted, question normal color, detail muted | Option rows + custom row; `[x]` indicates checked; description inline ` — description` | None (window scrolling) | single/multi-select key hints or custom prompt |
| Choice (`/preset`, `/permission`, single-select confirmation) | Yes by default, can be disabled | None | Primary element + `[current]` + `(default)`; disabled row muted | Yes | focused-item description + key hints |
| Model | Yes | model step / effort step distinguished by title | Model rows / effort rows; current/default tags as above; description and contextWindow in hint | Yes | focused-item description + key hints |
| Resume | None | None | Grouped by workspace title; status dot + title + `[current]` + time | Yes | key hints; `d`/`delete` etc. all lowercase |
| Provider | Yes | None | Route rows: active green dot + primary identity + `[current]`/`(default)`/`[error]` tags; configurable authentication/credential status values placed in the right column with two-column alignment (§3.6); remove `catalog`/`custom`/`active` tags | Yes | focused-item description/error + key hints |
| Settings | Yes | None | `key + aligned value` rows | None | description + current value explanation + key hints |
| Background | workspace/team yes; jobs/subagents no | Tab bar to the right of the title | Tree or single-line list; status dot/tags/time | Yes | key hints (always shown; no hide option) |
| Tree / Branch | None | None | Tree rows/flat branch rows; `▸/▾`, `★`, selection rules | position `(n/N)` | key hints |
| MultiSelect / Provider wizard selection | Yes (input filtering) | optional description | Check column + primary element + inline description ` — description` | Yes | key hints |
| Text / Secret Prompt, Authorization, Review | Input row as needed | Description as needed | Single-line input/confirmation info; in Review `label: value`, label muted, value normal color | None | key hints |
| Temporary messages in Session tree / Branch | — | — | Hint bar temporarily replaces the key-hint row, muted | — | — |

## 4.4 Consistency of Modal User Input

Search/input rows in all modals are uniformly:

```text
> Search choices            ← > and placeholder muted
> /mod                      ← > muted, entered text normal color
```

- The search field occupies one line only and does not wrap; when too long, truncate the query itself rather than pushing `>` out.
- Indentation of the hint bar and pagination row matches the body; the pagination row has a two-space prefix, and paging hints such as `pgup` are not shown unless the modal actually supports paging.
- All `esc` behavior follows: confirmation/cancel flow `esc cancel`; wizard back `esc back`; read-only view `esc close`. See §6.2.

---

