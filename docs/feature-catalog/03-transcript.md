# 3. Transcript

[← Back to index](README.md)

## 3.1 Turns and Dividers

- Before each conversation turn, a full-width divider `──── turn N ────` is displayed, with `turn N` centered and the number increasing from 1.
- When a turn contains multiple user messages they share the same turn number, and the divider is displayed only once before the first visible entry.
- Turn numbers are view-layer information and are not written to the session log; when a session is resumed they are rebuilt consecutively from visible turns, starting at 1 when attaching mid-session.
- Turns and entry blocks are separated by blank lines; body text uniformly keeps one column of left padding.

## 3.2 User Messages

- The header line consists of three parts:
  - `You` badge: blue background, white text, bold;
  - local time: `HH:MM:SS` for the same day, `YYYY/MM/DD HH:MM:SS` across days (24-hour clock; omitted when time is unavailable);
  - a `[copy]` button after the time when copyable.
- The body is the rendered Markdown result, with one column of left padding; blank lines carry no prefix.
- Image attachments are displayed inline after the body (or alone when there are only images), or fall back to a text placeholder depending on terminal capability; when there are only images and no text, the `You` header is still displayed, but no copy button is shown.
- Messages submitted while running but not yet consumed by DSH are displayed with the same header, with `Interjection · pending · Esc undo` or `Queued · pending · Esc undo` appended after the time; after the message is consumed, the line is replaced by the formal user message and the pending marker disappears.
- User message blocks remain separated by blank lines.

## 3.3 Assistant Messages and Thinking Blocks

- When the assistant has visible body text, an `Assistant` badge (yellow background, black text, bold) is displayed before the body; the body is Markdown with one column of left padding.
- A draft being streamed that has no settled entries yet is also displayed in real time with the same structure, including the `Assistant` label and a copy button (when body text is non-empty).
- Fenced code blocks in the assistant body (settled entries and the streaming draft) show an accent `[click below to copy]` hint on the opening fence line after the language identifier; the hint comes from i18n, adds no rows, and truncates or disappears at narrow widths. In hover mode the hint appears only while the pointer is over the entire code block (see §3.7); the whole fenced block can still be clicked to copy its code while the hint is hidden.
- An interrupted assistant message shows a yellow `interrupted` marker after the body.
- Thinking blocks are separate from body text:
  - The header line is fixed as `Thinking…`, preceded by a status symbol: a spinner while thinking is still streaming, a static dot after settling; both header and body use the thinking dim color, and expanded body is italic Markdown; the header line ends with a dim ` · ctrl+t` hint (except for a thinking block currently displayed in progress under `always fold`).
  - Collapsed by default, showing only the header line; expanded shows the header line + thinking body.
  - `Ctrl+T` globally toggles thinking body collapse/expand and writes the setting; clicking an individual thinking header toggles it temporarily; the precedence and clearing rules for the two paths are in §3.6.
  - An assistant entry with only thinking and no visible body does not generate an empty `Assistant` label line; the thinking block is still displayed as described above.
- When collapsing steps in a turn causes multiple assistant bodies to share one `Assistant` label, those bodies are displayed contiguously under the same label, with the copy button shown only once at the first label; copying that label merges all bodies (see §3.7).

## 3.4 Tool Cards

Tool calls are displayed as borderless, backgroundless plain-text cards, with one collapsed title line; expanded state reveals call information and results.

**Header line**

- Prefix + title + metadata:
  - Prefix: spinner while running, `✓` for `ok`, `✗` for `failed` / `rejected`, `⊘` for `cancelled`;
  - Title priority: terminal tool presenter `description` (summary) > title provided by the presenter (terminal tools prefixed with `$ `) > when there is no presenter, "tool name + argument summary" (`key=value` summary, at most about 100 characters when collapsed);
  - Metadata: duration + status word, in the form `1.3s · ok`; for a failed `web_fetch` whose structured error code is one of the 7 transport failure codes, the localized readable reason and guidance is appended in the error color after the status word, in the form `failed · <summary>` (collapsed rows truncate by width; expanded headers show the full summary, wrapping to an indented continuation when it cannot share the status line);
  - Root tool card header lines end with a dim ` · ctrl+o` hint (not shown for PTC child calls and for a tool card currently displayed in progress under `always fold`).
- Status words and colors:
  - `running`: gray spinner + gray `running`;
  - `ok`: green `✓` + green `ok`;
  - `failed`: red `✗` + red `failed`;
  - `rejected`: red `✗` + red `rejected`;
  - `cancelled`: gray `⊘` + gray `cancelled`.
- Collapsed state shows only the single title line, without a result preview or "N more lines" hint; if the tool returned image attachments, the images are still displayed inline below the header line or fall back to a text placeholder.
- Expanded headers wrap fully by width without truncation, followed by call information and results.

**Call information when expanded**

- Terminal cards: if the title came from `description`, first show one line `$ full command`, then list parameters not covered by the title; `command` and `description` are not listed twice.
- Other cards: list parameters not included in the title one by one, strings as-is, objects/arrays as indented JSON; diff cards skip call information to avoid repeating the whole file.
- Each parameter is one line `key: value`, with continuation lines indented.

**Result body when expanded**

| Card Type | Displayed Content |
|---|---|
| terminal | Output displayed line by line in dim color; `no output` when empty; ends with `exit <code>` or signal name |
| diff | File path + line-level diff prefixed by `+` / `-` / space; additions green, deletions red, context dim |
| read | File path + 4-column right-aligned line numbers + line contents; `(empty)` when no content |
| search | Path list, or "line number + matching line" grouped by file; ends with `N matches` |
| web | fetch shows `URL (status code)`; search shows answer summary and source title/URL/summary, ending with `N sources` |
| generic | Raw result text in dim color |
| Error | Error text displayed in the error color before the result; failed `web_fetch` transport failures also show the localized readable reason and guidance in the header for their error code, while this area keeps the raw diagnostic/error code |
| Image | Image attachments returned by the tool displayed inline below the card title or result, or falling back to a text placeholder |

**PTC child calls**

- After the parent card is expanded, its PTC child calls are displayed one by one indented in dim color with `│ `, with child cards 2 columns narrower than the parent, reusing the same tool card style and status expression; child cards are expanded by default along with the parent and show their body text.
- Maximum nesting depth is 256 levels.
- PTC child calls are displayed with parent card expansion and are not counted separately toward the step count; click folding and keyboard focus both apply to the parent card.

**Other behavior**

- Running tool cards show a spinner and update elapsed time in real time; animation stops once the status settles.
- All external text inside tool cards is sanitized and never overflows boundaries or injects terminal control sequences.
- Consecutive tool calls each take their own line in call order, without process merging or summarization.

## 3.5 Turn Footer and Notice Lines

- At the end of each turn, a dim read-only summary line is appended:
  - Completed normally with a duration: `Completed in 12s · 17:42:05`;
  - Completed without a duration: `Completed · 17:42:05`;
  - Interrupted/cancelled: `Stopped`;
  - Failed: `Failed`.
- `Completed` lines include the local time when the turn ended (`HH:MM:SS` for the same day, full date across days); `Stopped` and `Failed` do not append a time.
- A failed turn additionally displays an error notice before the turn footer, including the failure reason.
- Successful context compaction only appends a dim `Session compacted.` notice at the corresponding position; compaction failures are reported by the `/compact` command result without duplicating lines; the compaction process `start` / `summary` / `prune` events each do not get their own line. While compaction is in progress the status line shows `Compacting context…` and `esc interrupt`, and pressing `esc` invokes cancellation (which can abort an idle manual compaction's maintenance or the current turn).
- Command output from user-executed commands, command failures, unparseable events, orphaned tool results, assistant attempts producing no visible message, workspace/rename/Provider operation results, etc. are all presented as notice lines; local notices stay tightly adjacent to the event that produced them and do not drift to the bottom of the session. Local notices and pending rows anchored to the same fold point are ordered by creation time, so a pending row created earlier stays above notices produced later.
- `llm/retry-started` events append a dim info notice line with copy `Retrying model request (attempt {retry})…`, where `retry` comes from the event payload; malformed payloads (missing, non-positive, fractional, or non-numeric `retry`) are ignored and produce no notice. Existing `assistant/attempt` / `llm/retry` attempt-warning collapse is unchanged, and the retry notice is kept across success and turn end.

## 3.6 Step Visibility and Folding

"Steps" refer to the tool cards and thinking blocks within a turn, grouped into step groups per turn; assistant body text, notices, user messages, Todo checklist blocks, Present delivery blocks, and the turn footer are always visible. Step visibility is determined by the `steps view` setting:

| Mode | Turn in progress | After the turn settles |
|---|---|---|
| `after turn` (default) | Steps shown one by one | All steps collapsed, leaving only a single `▸ Show steps (N)` line |
| `always fold` | Only the latest in-progress (or most recently ended) step is shown, forced to show only the header line | All steps collapsed, leaving only a single `▸ Show steps (N)` line |
| `always show` | Steps shown one by one | Steps remain shown one by one; no collapsed line appears |

**Collapse/expand line**

- A settled turn that contains steps shows a line below the turn's first user input; if the turn has no user input (e.g., a synthetic turn or a turn reconstructed on restore), it is shown before the turn's first content (below the turn divider):
  - Collapsed: `▸ Show steps (N)`;
  - Expanded: the top shows `▾ Hide steps (N)`, and an extra line with a downward triangle `▴ Hide steps (N)` is shown at the end of the expanded content before the turn footer; either line can be clicked to collapse;
  - Only the most recent settled turn containing steps shows the ` · ctrl+e` hint at the end of both top and bottom lines.
- `N` counts only root steps in that turn (tool calls + thinking blocks), excluding PTC child calls; turns without steps do not show the collapse line.
- The `Ctrl+E` for the most recent turn only takes effect when the editor is empty: with text present it is still passed to the editor for end-of-line movement; it does not take effect while a turn is running or in `always show` mode; this expanded state is temporary, is not written to the `steps view` setting, and is cleared after switching sessions.
- Under `after turn` / `always fold`, historical turns display according to the current setting by default; turn numbers and step collapse are regenerated when resuming a session.

**Reserved rows for the live step area**

- With thinking folded, an active turn reserves trailing rows for the live step area so streaming rows do not shift the transcript. In `after turn` and `always show`, an active turn ending in a user message reserves four trailing blank rows; a reasoning-only streaming thinking draft renders one `Thinking…` row followed by two trailing blank rows; a tool card reserves two trailing blank rows; and a tool card followed by a streaming thinking draft keeps the same height with one blank row followed by a `Thinking…` row. In `always fold`, only the current live item is shown: an active turn ending in a user message reserves two trailing blank rows; a streaming thinking draft occupies one blank row plus a `Thinking…` row; a tool card occupies one blank row plus the tool row with no trailing blank rows; and while any streaming draft is visible, the previous tool/thinking step of the active turn is hidden so thinking and tool rows never appear simultaneously. Expanded thinking does not reserve these trailing blank rows, and settled turns do not reserve them either.

**Mouse and per-item overrides**

- Left-clicking anywhere on the `Show steps` / `Hide steps` line of any settled turn (including the top line and the bottom `▴ Hide steps` line after expansion, the count, and the shortcut hint) toggles that turn's step group; it does not write global `steps view`.
- Clicking a thinking block header line or a root tool card header line temporarily toggles that item's body collapse/expand; per-item click overrides take precedence over global `thinking view` / `tools view`.
- Per-item overrides produced by clicks are not persisted; they are cleared when the corresponding global setting is changed via `Ctrl+T` / `Ctrl+O` or `/settings`, and when switching sessions; terminal resize only reflows and does not clear overrides.
- In `always fold` mode, the current step in progress is forced to remain a single header line, and clicking does not bypass step collapse to expand the body; when a step group is collapsed, hidden thinking/tool lines inside it are not clickable; the currently displayed tool card and thinking block (including streaming draft thinking) do not show ` · ctrl+o` / ` · ctrl+t` hints, and normal rules resume after the turn ends or steps view is switched.
- Only a left mouse click with no drag hitting an interactive region is consumed; clicking body text, output, or blank areas does not trigger folding; clicks do not steal editor focus, do not type characters into the input box, and do not produce notices or session records; body text drag-selection, double-click word selection, wheel, and scrollbar retain their existing behavior.

## 3.7 Copy Button (`[copy]`)

- Position:
  - User messages: within the `You` header line, `[copy]` appears after the time; when width is insufficient the time is truncated first to keep the button visible as much as possible;
  - Assistant messages: `[copy]` follows immediately to the right of the `Assistant` label; it is also displayed when the streaming draft body is non-empty;
  - User messages with empty body or only images do not show a copy button.
- Display:
  - Normal terminals show on hover by default: when the mouse enters the entire text region corresponding to that `You` / `Assistant`, `[copy]` appears in the label line, and moving within the same block does not flicker;
  - After leaving the text or moving to the dock / overlay, it remains for about 2 seconds before hiding; re-entering cancels hiding;
  - In environments without hover-move events such as `tmux`, `zellij`, and `screen`, `[copy]` falls back to always visible.
- The button click region takes precedence over other click semantics of the line; clicking does not steal focus, trigger folding, or write to session or defaults files.
- Copied content:
  - Only plain-text body is copied, excluding ANSI styles, label text, timestamps, pending status bar, `interrupted` marker, thinking content, tool output, notices, or turn footer;
  - **User label**: copies the source text of that user message; image binaries are not copied;
  - **Assistant label**: copies all body text led by that label; if multiple assistant bodies share one label due to step collapsing, they are joined in occurrence order with blank lines; a streaming draft copies the body snapshot at click time;
  - Text has terminal escape sequences removed and control characters folded to spaces, while normal newlines are preserved; empty payloads do not write to the clipboard or report success.
- Fenced code block copy (assistant body only):
  - Every fenced code block (```` ``` ```` or `~~~`, with or without a language identifier, including diff) in assistant body text—settled entries and the streaming draft—shows the localized `[click below to copy]` hint on its opening fence line, right after the language identifier (a block without a language identifier shows ` ``` [click below to copy]`). The hint uses the `accent` style with a plain space before the brackets and is truncated or omitted at narrow widths without wrapping into extra rows or exceeding the terminal width; with color disabled it contains no ANSI. In hover mode it is hidden initially and appears while the pointer is anywhere over the entire block (opening fence through closing fence, including wrapped continuation rows), lingers about 2 seconds after leaving, and falls back to always visible in `tmux` / `zellij` / `screen`; hiding the hint does not affect click-to-copy.
  - Left-clicking anywhere on any row of the block (opening fence line, code lines, wrapped continuations, and closing fence line) copies that block's code; multiple code blocks in one assistant body each copy their own code. Clicks outside the block, non-left or modified clicks, drag, press, and wheel do not trigger code copying. Label `[copy]` hits keep priority when regions overlap; clicking does not steal editor focus, type characters, fold, or write session/settings/log files.
  - The copied payload is the raw code text between the fences, excluding the fence lines and language identifier, preserving original line breaks, indentation, and tabs; `CRLF`/`CR` normalize to `LF`, terminal escape sequences are removed and remaining C0/C1 control characters fold to spaces, and no extra trailing newline is appended. Empty or whitespace-only code blocks still show the hint but never write to the clipboard or report success, matching the label and delivery-path empty-payload rule.
  - Only assistant body fenced code blocks support hint and click-to-copy; user message bodies, thinking blocks, tool cards, and indented code blocks are unchanged, and the `Assistant` label `[copy]` still copies the full source including fence lines.
- Writing to the system clipboard uses the same path as full-screen selection copying; success shows `Copied`, failure shows `Copy failed` (the same centered overlay badge; drag-selection copying also reuses this path and unifies pi-tui's success message as `Copied`), neither blocking input nor writing logs or session records.

## 3.8 Scrolling, Following, and Jump to Latest

- The transcript follows the latest output to the bottom by default; after the user scrolls up with the mouse wheel, `PgUp` / `PgDn`, or the scrollbar, following pauses, and new content does not force it back to the bottom.
- When content height exceeds the visible height, a themed scrollbar appears automatically on the right side of the transcript (track and thumb use dim/border colors); it is hidden when content is insufficient.
- When away from the bottom, a `↓ Jump to latest · Ctrl+End` badge is centered and overlaid on the transcript's bottom line:
  - The entire badge uses the same blue-background, white-text bold style as `You`;
  - When width is insufficient it truncates inside the label and appends `…`, prioritizing the `Jump to latest` part;
  - As an overlay it covers only the columns of the badge itself, adds no layout line, does not obscure the rest of the same line, does not enter the transcript cache, does not steal focus, and does not intercept the keyboard;
  - Pressing `Ctrl+End` returns to the bottom and resumes following, and the badge disappears;
  - The badge is not shown when back at the bottom or when the viewport is already at the bottom;
  - The copy feedback badge has the same style and is centered: when the jump badge is shown it sits above it separated by a blank line; when the jump badge is hidden it sits on the transcript bottom line.
- Mouse drag-selection copy, double-click word selection, wheel, and scrollbar interaction are provided by the full-screen interface and coexist with `[copy]` and click folding.

## 3.9 Markdown, Code Highlighting, and Images

- User messages, assistant body text, and thinking body text are all rendered as Markdown: headings, lists, quotes, inline code, code blocks, bold/italic, strikethrough, links, etc.
- Only fenced code blocks in assistant body text show the copy hint and respond to click-to-copy (§3.7); code block content, language labels, syntax highlighting colors, and wrapping behavior are otherwise unchanged.
- Fenced code blocks support syntax highlighting by language: TypeScript, JavaScript, JSON, Python, Go, Rust, Bash, SQL, Markdown, YAML, HTML, CSS, and diff; unknown or unlabeled languages fall back to plain monospaced text without changing visible width. Highlighting affects color only.
- diff code blocks preserve semantics with `+` / `-` / space prefixes and use green/red/dim colors to distinguish additions, deletions, and context.
- Image attachments in user messages and tool results:
  - Terminals that support inline images (Kitty graphics protocol, such as Ghostty / Kitty / WezTerm, etc.) display them inline directly; non-PNG images are converted to PNG before display;
  - Other terminals or when inline images are unsupported fall back to text placeholders such as `[Image: type widthxheight filename]`, with paths shortened to `~`, not giving up on expressing the image's existence and metadata;
  - Attachment reading is asynchronous, and when ready only affected regions are repainted without blocking the entire transcript;
  - Auto-refresh when terminal display capability changes or after image loading completes.

## 3.10 Long-Session Behavior

- When resuming a long session or switching sessions, the old session's view and scroll position remain unchanged; new history is folded in chunks in the background with event-loop yields between chunks, and on commit a single `reset` shows only the final page, publishing no intermediate frames and not blocking the first frame.
- Streaming appends, scrolling, per-item collapse/expand, and click interactions update only the changed parts, with historical content reused; sessions with tens of thousands of events still keep input echo and scrolling responsive.
- Animations, durations, and relative times refresh only when needed; no pointless repaints when idle.
- Terminal resize, cross-day date changes, etc. invalidate corresponding caches and reflow, leaving no misaligned lines.

## 3.11 Todo Checklist Blocks and Present Delivery Blocks

**Todo checklist blocks**

- Data comes from successful `todo/write` full-table snapshots, attributed to the turn in which the call occurred: within the same turn later writes overwrite earlier ones; each turn that called `todo/write` retains its own block (even if the latest snapshot is an empty array it still shows a `0/0 done` header), while turns that never called it show no block; blocks from old turns are not removed when entering a new turn. Session switching, history replay, and restart rebuild the same per-turn blocks from the log.
- Position: the current turn's block while running is always at the end of the current turn's visible content, placed after the streaming draft when one exists; after `turn/end` it is placed after that turn's Present block and before error notices and the turn footer summary; blocks from old turns remain at their respective turn footers.
- Rendering: the header is ` ▾ Todo · {done}/{total} done · ctrl+l` (` ▸` when collapsed), with the `Todo` title bold and yellow, and the collapse marker/progress/`ctrl+l` hint in dim color; items display by status as `  ✓ content` (completed, success color), `  ● content` (in_progress, warning color), `  ○ content` (pending, dim color), with content in the normal text color; long content wraps by display width with continuation lines indented 4 spaces; no background, no border; when color is disabled, status is still distinguishable by symbols.
- Expanded by default; left-clicking the entire header line of a Todo block toggles only that block's collapse/expand; when the editor is empty, `ctrl+l` toggles all currently displayed blocks between all collapsed / all expanded (if any block is expanded, collapse all; if all are collapsed, expand all); the items themselves are not clickable. Collapse state is temporary view state for the current session: it is not written to settings files or the session, a new snapshot with the same Todo key keeps that block's collapse state, other blocks are unaffected; a new turn's Todo block returns to expanded by default, and it is cleared after switching sessions / `/new` / `/resume`.
- Todo blocks do not count toward the step count, are not hidden when step groups collapse, and do not enter `/tree`, `/fork` branch lists, or label copy candidates.

**Present delivery blocks**

- Only successful `deliverables/presented` events are consumed (including nested PTC calls); failed, rejected, or cancelled `present` calls produce no delivery entry; nothing is guessed from tool arguments, body text, or result text.
- Multiple delivery events within the same turn merge into one block: duplicate paths are kept only once, ordered by first appearance, and descriptions use the latest declaration in that turn; invalid events or individual invalid files are ignored.
- Delivery blocks are not displayed while the turn is running; after `turn/end` a single delivery block is generated at the current turn footer, placed before the Todo block and before the turn footer summary. If the turn is stopped or fails, previously recorded deliveries are still retained if there were successful records before; session restore and event replay rebuild historical delivery blocks by the same rules.
- Rendering: the header is ` ◆ Presented files ({count}) [click below to copy]` (the copy hint goes through i18n), with `◆` and title in green, title bold, count in dim color, and the copy hint in `accent` color with a plain space before the brackets (when the hint is hidden the header is ` ◆ Presented files ({count})`); each file is one line `  - name · path — description` (`-` dim, filename in accent color, ` — description` omitted when there is no description), with path and description dim; displayed paths shorten the `$HOME` prefix to `~`, and overly wide lines truncate on a single line with `…`, guaranteeing no overflow; external text is sanitized first, and when color is disabled there is no ANSI, no background or reverse video. In hover mode the hint is hidden initially and appears while the pointer is anywhere over the entire delivery block (header or any file row), lingers about 2 seconds after leaving, and falls back to always visible in `tmux` / `zellij` / `screen`; hiding the hint does not affect clicking file rows to copy their paths.
- The entire line of each file row is clickable: left-clicking anywhere within the row copies the full absolute path recorded for that file (not the displayed `~`-shortened text), reusing the same clipboard write path and `Copied` / `Copy failed` transient feedback as `[copy]`; it does not steal editor focus, type characters, or write to session or settings files; block headers, other lines, non-left clicks, modified clicks, or drag clicks do not trigger copying.
- Present blocks do not count toward the step count, are not hidden when step groups collapse, and do not enter `/tree`, `/fork` branch lists, or label copy candidates.

## 3.12 System Prompt Updates

- Only in-session appended `system/message` updates are shown: the initial full system prompt is hidden, and surface replacements (such as compaction rebuilds) never render an entry, only deciding whether a later append counts as an update.
- An update block is created only when a nonempty retained prompt already exists and the appended system prompt has displayable content; empty or malformed system messages never create an empty block, and duplicate sequences or replays are idempotent and keep the entry at the event's transcript position.
- Collapsed by default: the header shows the localized `System prompt update` title with a fold marker and a source summary in change order (one or two source names, `N sections` when there are more than two, and no summary separator when there is no section metadata); the body stays hidden while collapsed.
- Expanded by left-clicking the header line (the unmodified click is consumed and does not steal focus or type into the editor): shows the `reset` notice `Replaces all earlier instructions` when the update resets earlier sections, then top-level notices, then per-source changes in change order with source action labels (`Added` / `Updated` / `Cleared` / `Reordered` / `Removed` / `Unchanged` + source name), source notices, and nonempty source text; legacy updates without section metadata expand to the full prompt text with line breaks; lines stay within terminal width and external ANSI escapes/control characters are sanitized.
- Collapse state is temporary session-local view state, cleared on view reset/dispose; system prompt update blocks stay visible under all `steps view` modes, do not count toward the step count, and are not copy label candidates (no copy button); all labels go through i18n.
- Automated coverage lives in `test/system-prompt-update.test.ts` (fold, render, mouse, i18n, width, and isolation cases).

---
