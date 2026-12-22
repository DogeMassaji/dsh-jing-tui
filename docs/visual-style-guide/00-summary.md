# Visual Style Guide

[← Back to index](README.md)

> Date: 2026-12-21 | Status: Current specification
>
> Scope: user-visible themes, text hierarchy, selection state, status/current/default markers, modal layout, terminology, and keyboard shortcut copy in `src/ui/*`, `src/app/background-modal.ts`, and `src/i18n/en.ts`.
>
> This document is the current visual style specification; where it conflicts with other documents or older descriptions, this document and the current code take precedence.

---

## 0. Executive Summary

- **Blue primary, yellow secondary**: `accent` blue handles selection, primary emphasis, links, model names, and main branding; `warning` yellow handles attention/pending, the assistant badge, the yellow in the logo, and warnings; `success` green handles success/completion (and the `Working…` busy label), while `error` red indicates failure/error only. Purple/cyan/orange appear only in code highlighting. **Regular text always uses `theme.text` (light blue `#c0caf5`)**, leaving a unified override point for future theme options.
- **One selection language**: Selected rows in all lists, tab bars, and completion menus use **full-row** `accent + bold` (including pointer, labels, description, and metadata; the status dot is the exception and retains its green/yellow/red semantic color), with no background fill and no inverse video; only unselected rows display in muted/status colors.
- **One-layer background rule**: Background is used only for identity badges (`You` blue background, `Assistant` yellow background, jump-to-latest/copy-feedback badges) and image previews; modals, list rows, tool cards, status bar, editor, and notices never use backgrounds.
- **Read an entry in one line**: An entry may have only one primary element. The primary element uses normal color (or bold for titles); time, path, count, description, shortcut, pagination, separator, default value, etc. are always muted; status uses symbols/color, current uses `[current]`, and default uses `(default)`. All three may appear together and are distinguished by **position + shape + text**, not by adding more colors.
- **Unified modal skeleton**: Full-width `─` top line → bold title (optionally with a tab bar separated by `│`) → blank line → body (indented by 1 column on the left) → pagination/blank line/muted hint. No bordered box, no background fill, no bottom line. The style and position of search, empty state, pagination, and hint are consistent across all modals.
- **Unified terminology and casing**: All key notations are lowercase, including modifiers, named keys, and bare letter keys: `ctrl+o`, `shift+enter`, `alt+h`, `enter`, `esc`, `pgup`, `pgdn`, `d`, `k`, `o`; titles, buttons, and options use sentence case; status words and label terms are lowercase; use `…` for ellipsis.
- **Color is only auxiliary**: With color disabled, all status, selection, current, default, and error information remains understandable from symbols, text, and position.

---

