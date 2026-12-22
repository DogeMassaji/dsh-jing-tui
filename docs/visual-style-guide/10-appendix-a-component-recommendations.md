# Appendix A: Component Recommendations

[← Back to index](README.md)

> Follow the rules in §4.2: **options that must be compared or checked simultaneously** (Question, MultiSelect) put descriptions inline as ` — description`; choices/actions/settings/errors that **only explain the current focus** (Choice, Provider, Model, Settings) put descriptions in the focused-item hint; structured short metadata such as time, path, and count stays inline in muted color; duplicate descriptions are deleted outright.
>
> The following are plain-text layout illustrations with no color escapes shown:
> - **Selected row (starts with `❯`)**: all content on the row uniformly uses `accent + bold`, except the status dot `●` retains its green/yellow/red semantic color; no background fill, no inverse video.
> - **Unselected row**: primary element `text` (light blue `#c0caf5`); description/time/path/tags/separators `muted`; status dot by green (completed)/yellow (running·pending)/red (failed); error `error`.
> - **Hint text and keys**: all `muted`; when color is disabled, rely only on `❯`, symbols, and text.
> - Errors uniformly use `error` red; warnings use `warning` yellow (theme secondary color); warning/error notices are colored across the whole segment.
> - `[current]` / `(default)` confirmed; `·` is only a separator.

| Component | Description location | Notes |
|---|---|---|
| Choice (`/preset`, `/permission`, confirmation, wizard single-select, Provider actions) | Focused-item hint | Labels often contain `id — name` and `[current]`/`(default)`; keep the row clean |
| Question | Inline ` — description` | Options must be compared simultaneously; single/multi-select toggling |
| MultiSelect | Inline ` — description` | Browse multiple items simultaneously; delete descriptions that merely duplicate labels |
| Provider route list | Focused-item hint (errors in `error` color) | active green dot; `[current]`/`(default)`/`[error]` tags; remove `catalog`/`custom`/`active`; authentication status values right-column aligned like Settings |
| Model (model step and effort step) | Focused-item hint | Show description / contextWindow as focused-item explanation |
| Settings | Focused-item hint | Key-value columns aligned; do not break column width with long inline descriptions |
| Resume / Background / Session tree / attachment strip / completion menu / tool card | No independent description field (metadata stays inline in muted color) | Selected row `accent + bold`; unselected by status color/muted color |

## A.1 Choice (`/preset`, `/permission`, confirmation, and wizard selection)

```text
────────────────────────────────────────────
 Permission preset

 > Search choices

 ❯ workspace-write — Workspace Write [current] (default)
   danger-full-access — Full access
   auto — Auto review

 Write inside the workspace
 ↑/↓ select · enter apply · shift+enter default · esc cancel
```

Styles: the entire selected row (including `workspace-write — Workspace Write [current] (default)`) is `accent + bold`; unselected row labels use `text`, `[current]`/`(default)` use `muted`; focused-item description is `muted` in the hint, and the key-hint row is `muted`.

Notes: the label already joins the id and display name with ` — `, so the description goes in the hint and a second ` — ` does not appear inline; rows without a description remain on one line as-is. Confirmation-type Choice modals may disable the search field.

## A.2 Question (single-select/multi-select)

```text
────────────────────────────────────────────
 Question 1 / 1

 Color
 Pick a color
 One choice only.

 ❯ [x] Red — warm
   [ ] Blue — cool
   [ ] Green — fresh
   Type a custom answer…

 ↑/↓ select · enter next
```

Styles: the entire selected option row (`❯ [x] Red — warm`) is `accent + bold`; unselected option labels use `text`, `[ ]` and descriptions use `muted`; the unfocused custom row is `muted`; the question body is `text`, header/detail and key hints are `muted`.

Notes: multiple options are visible simultaneously and need comparison, so the description follows the label directly as ` — description`, muted when unselected; when the row is selected, the description changes color with the whole row. Multi-select (`multiSelect: true`) shares the same row form, only changing the key hints to `space toggle · enter next`; `[x]/[ ]` is the check column and `❯` only indicates the cursor.

## A.3 MultiSelect (multi-select list, e.g. Provider model multi-select)

```text
────────────────────────────────────────────
 Choose models
 > Search choices

 ❯ [x] DeepSeek Chat (deepseek-chat) — Chat completions
   [ ] DeepSeek Reasoner (deepseek-reasoner) — Reasoning model
   [ ] DeepSeek Vision (deepseek-vision) — Image input

 space toggle · enter confirm · esc cancel
```

Styles: the entire selected row (including `❯`, `[x]`, label, and description) is `accent + bold`; unselected row labels use `text`, `[ ]` and descriptions use `muted`; search row `> ` and placeholder use `muted`, entered text uses `text`; hint is `muted`.

Notes: same as Question, descriptions participate in multi-select judgment and are shown inline; if the description merely repeats the label (for example `{name} ({id}) — {name}`), delete it outright and do not repeat the name just to fill the position.

## A.4 Provider (route list and action selection)

**Route list: active green dot + left-column tags + right-column status values; errors in the hint use `error` color**

```text
────────────────────────────────────────────
 Provider
 > Filter providers

 ❯ ● deepseek-account — DeepSeek [current] (default)  signed in
   ● openai — OpenAI                                  not configured
     gemini — Google Gemini                           needs key
   ● gateway — My Gateway [error]                     key: env

 ↑/↓ move · enter actions · esc close
```

Styles: the entire selected route row is `accent + bold`; unselected rows show an active green dot (`success`), with the column blank when not active; primary identity uses `text`; `[current]`, `(default)` are muted, `[error]` uses `error` color; right-column authentication/credential status values (`signed in`, `not configured`, `needs key`, `key: env`, etc.) are aligned in two columns like Settings and use `text` when unselected; the focused route's error/description is shown in the hint, with the error line in `error` color and normal explanations in `muted`; key hints are `muted`.

```text
 (when a route with an error is focused, the first hint line is entirely error-colored)
 Authentication failed: invalid API key
 ↑/↓ move · enter actions · esc close
```

Notes: delete text labels such as `active`, `catalog`, `custom`—use the active green dot to express enabled state and stop occupying the row with non-actionable classification info; changeable credential/authentication status belongs to setting values and follows Settings two-column alignment. Details such as env variable names are explained in the focused hint. When width is insufficient, prioritize keeping right-column values readable and truncate the left column first.

**Provider actions (`Choose…` / `Edit…` / `Sign in…`): descriptions in the focused-item hint**

```text
────────────────────────────────────────────
 Provider: deepseek-account

 ❯ Choose model…
   Edit provider…
   Sign in…

 Pick this provider’s model and reasoning effort
 ↑/↓ action · enter select · esc back
```

Styles: the entire selected row is `accent + bold`; unselected action labels use `text`; focused-item description is `muted` in the hint; key hints are `muted`.

## A.5 Model (model step and effort step)

```text
────────────────────────────────────────────
 Model and reasoning
 > Search provider or model

 ❯ deepseek/deepseek-r1 · R1 [current] (default)
   deepseek/deepseek-v3 · V3

 Reasoning model · 128k context
 type to search · ↑/↓ model · enter next · esc cancel
```

Styles: the entire selected model row (including `· R1 [current] (default)`) is `accent + bold`; unselected rows use `text` for the primary identity and `muted` for names/tags; focused-item description and contextWindow are `muted` in the hint; search row `> ` and placeholder are `muted`.

```text
────────────────────────────────────────────
 Reasoning effort · deepseek/deepseek-r1

 ❯ High [current] (default)
   Medium
   Low

 More reasoning effort, slower responses
 ↑/↓ select · enter apply · esc cancel
```

Styles: the entire selected row is `accent + bold`; unselected row labels use `text`, `(default)` uses `muted`; effort descriptions are `muted` in the focused-item hint. If an effort has no description, show only the key-hint row; do not add an extra blank line.

Notes: `description` and `contextWindow` are both explanatory/comparative information and go in the hint, consistent with the Choice family; model rows no longer squeeze tags because of long descriptions.

## A.6 Settings (settings list)

```text
────────────────────────────────────────────
 Settings
 > Search settings

 ❯ steps view          after turn
   thinking view       fold
   tools view          fold
   send while running  interject

 Work steps (thinking + tool cards) in a turn: after turn collapses them when the turn ends, always fold keeps one live step, always show keeps every step.
 fold: collapsed by default · expand: shown by default
 ←/→ change · ↑/↓ select · esc close
```

Styles: the entire selected row (label and value) is `accent + bold`; unselected row labels and values are both `text`, maintaining column alignment; description, value explanation, and key hints are all `muted`.

Notes: Settings is a key-value alignment table; inline descriptions would break column width and single-line structure, so explanations are fixed in the hint; shortcuts are always kept last, and when space is insufficient truncate the description before the explanation.

## A.7 Other Entries (full-row selection, tag and status combinations)

**Resume list**

```text
────────────────────────────────────────────
 Resume session

   Workspace  ~/workspace
   ❯   ● Fix login page [current] · 2h ago
       ● (untitled) · yesterday

 ↑/↓ select · enter resume · d/delete remove · ctrl+x clear · esc cancel
```

Styles: the selected session row as a whole is `accent + bold` (the status dot retains green/yellow/red/blank semantic color); unselected rows show status dots by green/yellow/red/blank, title `text`, `[current]`, time, and group path `muted`; workspace title `text`, path `muted`.

**Background workspace tree**

```text
────────────────────────────────────────────
 Background │ Workspace  Jobs  Subagents  Team
 > Search this view

 ❯ ▾ project [current] · 2 sessions          ~/workspace/project
   ● Fix login page [current] · 2h ago
   ● Write docs [archived] · yesterday
   ▸ other · 1 session                      ~/workspace/other

 ←/→ collapse/expand · ↑/↓ move · enter open · tab switch · esc close
```

Styles: tab bar active tab `Workspace` as a whole is `accent + bold`, inactive tabs are `muted`; the selected tree row as a whole is `accent + bold` (status dot retains semantic color); unselected row title `text`, status dot by status color, `[current]`, `[archived]`, `(unregistered)`, path, session count, and time `muted`; the `★ ` pinned marker is before the primary element and uses normal color when unselected.

**Session tree (`/tree`)**

```text
────────────────────────────────────────────
 Session tree

 ❯ ▾ user       Fix login page
     thinking   Thinking…
     bash       Run tests
     notice     Turn failed: timeout
   assistant    I updated the login flow.

 ↑/↓ move · → expand · ← collapse · enter jump · esc close
```

Styles: the selected row as a whole is `accent + bold`; unselected user/assistant content is `text`, with label column, indentation, and collapse marker `muted`; thinking/tool/notice rows are entirely `muted`; `Thinking…` uses the unified `…`.

**Attachment strip (focused state)**

```text
 🖼 2 images · shift+tab to manage images
 ❯ 1 screenshot-login.png (182.4 KB)
   2 screenshot-error.png (91.0 KB)
 shift+tab/esc back · ↑/↓ select · backspace/delete remove
```

Styles: the entire selected row (`❯`, index, filename, size) is `accent + bold`; unselected rows and the top description are `muted`; preview rows are drawn by the image renderer and do not participate in text selection styling.

**Completion menu (commands/files)**

```text
 /mod
 ❯ /model     Choose the model and reasoning effort
   /preset    Choose or switch the agent preset
   /provider  Manage providers, credentials, and models
```

Styles: the entire selected row (`❯`, command name, description) is `accent + bold`; unselected command names are `text` and descriptions are `muted`; no background fill, no inverse video.

**Tool card (background-free status comparison)**

```text
 ⠋ Run tests · 0.4s · running · ctrl+o
 ✓ Run tests · 1.3s · ok · ctrl+o
 ✗ Run tests · 1.3s · failed · ctrl+o
 ⊘ Run tests · 1.3s · cancelled · ctrl+o
```

Styles: title is `bold` + `muted`; duration, separators, args, and the trailing `ctrl+o` hint are `muted` (the currently displayed title line in progress under `always fold` does not show the trailing hint); prefix icon and status word follow gray/green/red semantic colors respectively; no row background, no status background; selection rules do not apply to tool cards.
