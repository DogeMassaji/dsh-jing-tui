# 1. Visual Principles

[← Back to index](README.md)

1. **No font sizes, only hierarchy.** A terminal has only one character size; hierarchy is expressed through position, indentation, prefixes, weight, muted color, whitespace, and thin separator lines. Do not use full-width backgrounds, inverse video, or nested borders to create hierarchy.
2. **One entry, one primary element.** The brightest, boldest, and only accented position in a line is reserved for identity/name/conclusion; explanations, time, source, and shortcuts all recede to secondary elements.
3. **Color is the second signal.** First use symbols and text to say "what it is", then use color to reinforce "how important it is"; neither may rely on color alone.
4. **Selection, status, current, and default are four orthogonal dimensions.** Selection is "where the cursor is", status is "the run result", current is "what is actually active in this session", and default is "the globally persisted default". They can be displayed together and cannot replace one another; when selected, the entire row uniformly uses the `selected` style (status dots retain their semantic color), while unselected rows display semantics according to status color or muted color.
5. **Restrained local emphasis.** An unselected row has at most one semantic-colored element (status dot or error word); a selected row uses `accent + bold` across the entire row, overriding semantic colors (status dots retain their semantic color); where muted color can make things clear, do not use yellow or red.
6. **External text is content only.** Titles, paths, model names, tool output, error reasons, etc. must not enter the theme system with styles attached; styles are applied only by components according to their role.

---

