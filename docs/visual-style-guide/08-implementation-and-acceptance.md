# 8. Implementation and Acceptance Constraints

[← Back to index](README.md)

- All style changes maintain pure-render/injectable tests: colors, pointers, labels, widths, and color-disabled output can be asserted without a real terminal, network, or real model.
- Each change covers at least: target widths (80/120 and extremely narrow), no ANSI when color is disabled, no overflow after truncation, selection/status/current/default combinations, tag order, and key-hint copy strings.
- `theme.selected` remains defined as `accent + bold`, and must not contain inverse video (`\x1b[7m`) or background (`\x1b[48;` / `49m`)—except for identity badges such as user/assistant/jump-to-latest/copy-feedback badges.
- Text sanitization (`sanitizeLine` / `sanitizeExternalText`) is performed before styles are applied; do not let external ANSI enter the theme pipeline.
- New user-visible copy must go through i18n; the Chinese catalog will later be translated according to this specification's terminology (fixed terms such as "current"/"default" keep their shape: `[current]` / `(default)` are either untranslated or uniformly mapped by language, consistent with i18n conventions).
- When changing rules or trade-offs listed in this document, update this document accordingly.

---

