# 3. Text Hierarchy and Entry Grammar

[← Back to index](README.md)

## 3.1 Four Element Types

| Category | Style | Typical content | Rules |
|---|---|---|---|
| Primary element | `text` (light blue); block titles may be bold; selected row is entirely `accent + bold`; status bar workspace name uses `accent` | Name, title, command/tool/model/session/workspace name, question body, menu item label | An entry has only one primary element; it is the visual center of gravity of the row |
| Secondary element | `muted` (in a selected row, turns `accent + bold` with the whole row) | Time, relative time, path, count, duration, pagination `(n/m)`, description, placeholder, shortcut hint, separator, `(default)`, `[current]`, unknown value `--` | When unselected, do not compete with the primary element's brightness; when selected, changes color together with the whole row |
| Status element | Semantic color + symbol or text (on selection, the status dot keeps its semantic color and the rest turns `accent + bold` with the row) | Status dot `●`, tool prefix `⠋/✓/✗/⊘` + status word, `warning` / `error` / `success` hints | When unselected, keep at least one of symbol or text; status words are lowercase; color lands only on the smallest fragment |
| Structural symbols | `muted` / `border`; in a selected row, turns `accent + bold` with the whole row | `❯`, `▸/▾`, `★`, `[x]/[ ]`, `│`, `─`, `·`, `—`, `…` | Structural symbols are independent of semantic colors; structural symbols in a selected row also enter selected |

Additional rules:

- **Bold only for block titles and selected rows**: modal titles, tool card titles, Markdown headings, and the entire selected row. Secondary elements, descriptions, and labels in unselected rows are not bold (buttons/titles follow their own component rules).
- **Italic only for thinking**: collapsed `Thinking…` and expanded thinking body.
- **Underline only for links and H1** (Markdown semantics).
- **Normal color is never used for secondary elements**: time, path, count, description, pagination, shortcuts, and default markers are always muted; unless it is itself the row's primary element (for example, the model name or current session name in the status bar).

## 3.2 Entry Anatomy

A row with status/current/default is laid out in the following order:

```text
[indent][❯ ][● ][primary element][ [current] ][ (default) ][ · secondary elements ... ][ right-side secondary elements ]
```

Rules:

1. **Pointer column** is at the far left; when nothing is selected, retain two spaces to keep columns aligned. `❯` is the only focus pointer.
2. **Status column** immediately follows the pointer and occupies one fixed column: `●` green/yellow/red; unknown status is left blank, with no placeholder symbol.
3. After the **primary element**, place the current tag `[current]` first, then the default suffix `(default)`; both are muted and have different shapes.
4. **Secondary elements** are joined with ` · ` (space + middle dot + space) and are muted overall; descriptive text is joined with ` — ` (space + em dash + space), also muted.
5. **Right-aligned metadata** (time, count, duration) goes at the end of the line in muted color; when space is insufficient, truncate the primary element first and then consider hiding right-side metadata; do not color the primary element and metadata together.
6. **Single-line principle**: the entry body stays on one line; explanations that do not fit go in the modal bottom hint or expanded body. Do not put explanations on a separate line under the entry (except in interactive states such as `/question` input or multi-line body).

Example (text is purely semantic illustration; colors follow the table above):

```text
❯ ● deepseek/r1 · R1 [current] (default) · 2h ago
  ● Fix login page [current] · just now
❯ ● deepseek-account — DeepSeek [current] (default)  signed in
  ✓ Run tests · 1.3s · ok
```

## 3.3 Selection

**Selection = the row where the cursor is (focus)**, not the current value and not a checkbox.

- Unified full-row form: **all content** of the cursor's row (`❯`, primary element, tags, separators, description, right-side metadata) uses `accent + bold`; **the only exception is the status dot `●`: it retains its green/yellow/red semantic color and does not turn blue with selection**.
- No background fill, no inverse video, no padding spaces to full width; if a truncated `…` is inside the selected row, it keeps the selected style.
- Selection is a temporary focus layer: tags/muted colors inside the selected row are temporarily overridden by selected and restore their respective semantic colors or muted colors after leaving selection; the status dot always retains its semantic color during selection. A simple row consisting only of a primary element is naturally selected as a whole row.
- Disabled rows can still be focused by the cursor so their description can be read; when selected, they also use full-row `accent + bold`, `enter` has no effect, and the hint bar explains why.
- Horizontal button/option groups (such as approval's `Allow once` / `Deny`) have no `❯`: the selected label as a whole uses `accent + bold`, with one space on each side; arrow keys select and `enter` confirms. This is the only pointerless exception.
- Input cursors (editor, secret mask box) belong to input controls, not list selection; do not apply the list selected rule to mask characters; placeholders/masks in the mask box use normal foreground or the input control's own cursor marker.
- All selection interfaces use this single style, including: modal lists, completion menus, tab bars, attachment strips, settings rows, session trees, question options, approval options, and provider/background lists. `theme.selected` is defined as `accent + bold`, not `text + bold`.

## 3.4 Status, Current, Default, Checked, Pinned

| Semantics | Form | Position | Color | Notes |
|---|---|---|---|---|
| Run status | `●` (one column) | After pointer column | Unselected follows status color: green completed / yellow running·pending / red failed / blank unknown; when selected, the status dot keeps its semantic color and the rest enters `accent + bold` | Static, no blinking; workspace aggregation takes the worst status among children (red > yellow > green). Tool cards treat status as content, using "prefix icon + lowercase status word" rather than `●` |
| active (Provider only) | `●` (one column) | After pointer column | Green `success` (remains green when selected); non-active leaves the column blank | Provider route active is marked with a green dot; `active`/`catalog`/`custom` text labels are no longer written |
| current (effective in session) | `[current]` | After primary element, before default | Muted when unselected; selected row turns `accent + bold` as a whole | Current value in this session; at most one per list scope; used for choice/model/provider/workspace/session, replacing the old `·` prefix |
| default (global default) | `(default)` | After `[current]`, before separator | Muted when unselected; selected row turns `accent + bold` as a whole | Persisted global default; can coexist with current |
| checked (multi-select/single-select selected) | `[x]` / `[ ]` | Fixed column after pointer | Follows row role when unselected; selected row turns `accent + bold` as a whole | Used for `/question` and multi-select modals; multi-select may have multiple `[x]`, single-select allows only one `[x]`; `❯` still only indicates the cursor |
| pinned | `★ ` | Before primary element | Normal color; selected row turns `accent + bold` as a whole | Only for pinned sessions; not a status color |
| collapse | `▸ ` / `▾ ` | After depth indentation and pointer | Muted; selected row turns `accent + bold` as a whole | Only for trees/collapsible lists |

Three key constraints:

1. **`·` is only a separator within an entry.** It no longer means "current"; the `·` at the start of a notice line is a fixed info-level marker unrelated to the current value. Always write current as `[current]`.
2. **When `[current]` and `(default)` appear together, show both**, in the fixed order `primary element [current] (default)`; do not merge them into `[current/default]` and do not omit either.
3. **The status dot does not compete for position with current/default**: the status dot is a colored dot in a fixed column; current/default are text tags after the primary element. When the three stack on one line, they form a readable single-line phrase:

When unselected, each displays its semantic color/muted color:

```text
  ● deepseek/r1 · R1 [current] (default) · 2h ago
```

When selected, the entire row uniformly becomes `accent + bold` (the status dot keeps its semantic color and all other elements change color with it):

```text
❯ ● deepseek/r1 · R1 [current] (default) · 2h ago
```

The structural information (`●` status, `[current]` current, `(default)` default) still exists; only its color is overridden by the selected style during selection. Users read structure first and then the colors of unselected rows.

## 3.5 Additional Conventions for Elements

- **Description**: "description" in this document refers to the optional explanatory field attached to an entry—the `description` of options/entries (`ChoiceItem`, `Question` options, `MultiSelectItem`, Provider route descriptions/errors, etc.), as well as `description` / `contextWindow` in the `Model` catalog; the current-item explanation in `Settings` also falls under "description". It is not the primary label, status word, `[current]`/`(default)` tag, or metadata such as time/path/count. When unselected, descriptions are muted (inline ` — description` or focused-item hint, see §4.2); a selected row enters `accent + bold` as a whole.
- **Missing values** use `--` (muted). Do not use `—` or `-` to indicate missing; `—` is only the separator in "primary element — description".
- **Synthetic placeholder names** use parentheses: `(untitled)`, `(unregistered)`, muted; do not also use another variant such as `Untitled session`.
- **Tag shapes**: square brackets `[]` indicate runtime state/markers (`[current]`, `[archived]`, `[error]`, `[x]`); parentheses `()` indicate configuration/synthetic placeholders (`(default)`, `(untitled)`, `(unregistered)`). Two spellings for the same semantics must not coexist.
- **Tag order**: `[current]` → `(default)` → `[error]`; other states use symbols/dots, and non-actionable category labels such as `active`, `catalog`, `custom` are no longer combined into text tag strings.
- **Error tag** `[error]` uses `error` color; ordinary tags are always muted. Do not color every tag.

## 3.6 Two-Column Alignment for Configurable Values

If an element in an entry represents a **user-changeable setting/configuration value**, do not combine it with other states into a ` · ` tag string; instead follow Settings' two-column structure:

```text
[subject/setting column]  [value column]
```

Rules:

- **Left column**: subject/setting name; may carry the selection pointer, status dot (`●`), `[current]`, `(default)`, `[error]`, but does not pile on non-actionable category labels.
- **Right column**: configurable/toggleable values (such as Settings' `after turn` / `fold`, Provider's `signed in` / `not configured` / `needs key` / `key: env`, etc.). The starting column of values is fixed and aligned across all rows; column widths are calculated from the full row set and do not drift with scrolling, filtering, or refreshing.
- **Color**: right-column values use normal text color `text`; descriptions/reasons remain muted in the hint (error reasons use `error` color); when the row is selected, the whole row enters `accent + bold`.
- **Width**: on narrow screens, first preserve readable width for right-column values and truncate the left column first; do not wrap lines and break two-column alignment.
- **Responsibility boundary**: `[current]` / `(default)` are status tags; `[error]` / green dot / status dot are status and are not configurable values; non-actionable category labels such as `catalog`, `custom`, `active` are deleted outright.

Currently applicable targets:

- **Settings**: left column setting name, right column current value (already the case).
- **Provider route list**: left column = active green dot + `route — Display name` + `[current]`/`(default)`/`[error]`; right column = credential/authentication status values (`signed in`, `not configured`, `needs key`, `key: env`, etc.). `catalog` / `custom` / `active` text labels are deleted, and `active` is expressed by the green dot instead.

---

