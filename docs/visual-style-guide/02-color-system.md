# 2. Color System

[← Back to index](README.md)

## 2.1 Palette

Color values follow `src/ui/theme.ts`; truecolor and 256-color fallback values are as follows.

| token | truecolor | 256 | Role | Allowed uses | Not allowed |
|---|---:|---:|---|---|---|
| `text` | `#c0caf5` | 153 | Primary text (light blue) | All regular body text, primary elements, session names, `/bg` workspace names, regular input text, unselected modal rows | Do not use it for hints, separators, or secondary information |
| `muted` | `#737aa2` | 67 | Muted text | Time, path, count, duration, description, hint, pagination, placeholder, separator, default marker, unknown value, disabled row, tool output body | Do not downgrade error/warning body text to muted |
| `accent` | `#7aa2f7` | 111 | Primary color (blue) | Selected full row, pointer, link, title, list symbol, model name, `[copy]`, logo blue, active tab, status bar workspace name | Do not use as a full-row background; do not use for status dots in unselected rows; do not color secondary elements in unselected rows with it |
| `warning` | `#e0af68` | 179 | Secondary color (yellow) | Warnings, pending effect, pending/running status dots, full-access permission, interrupted, `Assistant` badge, logo yellow, inline code | Do not use as a large-area background; do not express success/failure |
| `success` | `#9ece6a` | 149 | Success/completion, busy | `ok`, completed status dot, `DSH started.`, `Working…`, diff additions, success hints | Do not express selection |
| `error` | `#f7768e` | 210 | Failure/error | `failed`/`rejected`, failed status dot, error hints, tool error body, diff deletions | Do not use as decoration; do not express warnings |
| `border` | `#3b4261` | 59 | Structural lines | Modal top line, vertical bar beside title, editor top/bottom borders, turn separator, Markdown separator/code fence, scrollbar track | Do not use for text content |
| `thinking` | okhsl(226 7% 65%) | 109 | Thinking | Thinking title, prefix, expanded body | Do not use for regular body text |
| `diffAdd` / `diffDel` | Same as `success` / `error` | 149 / 210 | Diff | `+` / `-` lines in tool cards and diff blocks | Do not use for status text (status text still uses `success`/`error`) |

Notes:

- **Regular text always goes through `theme.text` (light blue `#c0caf5` / 256-color 153)**, including assistant body text, editor input, and unselected modal rows; muted text always goes through `muted`. Future theme options only need to override theme tokens, not recolor each component individually.
- **Blue and yellow are primary and secondary, not the only allowed colors.** Red and green appear only in success/failure contexts; purple, cyan, and orange appear only in code syntax highlighting and do not enter regular interface chrome.
- **`warning` yellow is the theme's secondary color**: it serves warnings/pending/running, and is also used for the `Assistant` badge, logo yellow, and inline code (it has been confirmed that inline code continues to use this yellow without a separate token). All error-class displays uniformly use `error` red (error labels, error body text, error notices, Provider error hints, etc.).
- The yellow background of `assistantLabel` and the yellow of the logo use the same yellow, but its semantics are **secondary color/identity**, not warning. Code may continue to reuse the `warning` paint function where convenient, but the documentation and callers must understand it as the "secondary color" and must not expand its use just because it is named warning.
- `overlayBg`, `customBg`, `dim`, and `inverse` currently have no actual call sites. They do not enter this specification: do not use `inverse` for selection, and do not use `dim` instead of `muted`; these dead tokens can be cleaned up later.

## 2.2 Backgrounds

| Background | Usage | Form |
|---|---|---|
| User blue | `You` badge, `↓ Jump to latest · ctrl+end` and `Copied` / `Copy failed` feedback badges | `accent` blue background + white bold |
| Assistant yellow | `Assistant` badge | `warning` yellow background + black bold |
| Image preview | Kitty terminal images/thumbnails | Handled by the image renderer; does not participate in text styling |

Other than these, **no background is applied**: modals, selected list rows, tool cards, status bar, editor, notices, turn endings, and regular body text all have no background color. Selection is not a background fill.

## 2.3 Color Disabled

- With `createTheme(mode, false)`, all paint functions return the original text, and the output must not contain any remaining ANSI codes.
- With color disabled, selection remains identifiable via `❯`; status remains identifiable via `●` / `✓` / `✗` / `⊘` and status words; current/default remain identifiable via `[current]` / `(default)`; errors remain identifiable via `!` and error copy.

---

