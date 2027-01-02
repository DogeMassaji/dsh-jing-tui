# 13. Keyboard and Mouse Operations

[← Back to index](README.md)

`/help` opens a scrollable keyboard shortcut help overlay that lists all keyboard shortcuts from this section and 13.2 by scenario section (`↑` / `↓` scroll one line, `PgUp` / `PgDn` page, and when content overflows shows a `(start-end/total)` page indicator); it does not list commands, skills, or mouse operations.

## 13.1 Global and Editor Shortcuts

| Key | Active Context | Behavior |
|---|---|---|
| `Enter` | Editor / text overlay | Submit message / confirm input; inside overlays confirms per widget semantics |
| `Ctrl+J` / `Shift+Enter` | Editor | Insert newline |
| `↑` / `↓` | Editor, overlays, attachment bar | Editor history; list up/down movement; attachment selection |
| `PgUp` / `PgDn` | transcript or overlays | Scroll transcript; overlay paging (`/bg` overlays take over paging keys) |
| `Ctrl+V` | Editor focused, no overlay | Read system clipboard: images enter the attachment bar, file paths/text are inserted into the editor |
| `Tab` / `Shift+Tab` | Input box empty, no overlay, no pending images | Quickly switch to next / previous session in `/resume` fixed order (skip current and wrap around) |
| `Shift+Tab` | In editor when pending images exist | Enter attachment bar; in `/bg` switch to previous tab |
| `Backspace` / `Delete` | Attachment bar | Delete selected image |
| `Ctrl+T` | Main UI (no overlay) | Toggle thinking body collapse/expand and persist `thinking view` |
| `Ctrl+O` | Main UI (no overlay) | Toggle tool body collapse/expand and persist `tools view` |
| `Ctrl+E` | Main UI, editor empty | Toggle step collapse/expand for the most recent ended turn that has steps (not persisted) |
| `Ctrl+L` | Main UI, editor empty | Collapse all / expand all currently displayed Todo checklist blocks (not persisted) |
| `Ctrl+End` | transcript | Return to bottom and resume following |
| `Ctrl+C` | Overlay open | Cancel the current overlay |
| `Ctrl+C` | Main UI, input text present | Clear only the edit box (does not interrupt agent or exit) |
| `Ctrl+C` | Main UI, no text but pending images | Clear only pending images |
| `Ctrl+C` | Main UI, no text/images, no input and no working agent | Exit the TUI directly |
| `Ctrl+C` | Main UI, no text/images but a working agent exists (current/other workspaces/current running subagents) | First press shows `agent working · press ctrl+c again to quit`; exits only if pressed again within 2 seconds |
| `ctrl+q` | Main UI (no overlay) | In the root session, exit the current idle, non-new session: remove its id from `/resume` history, switch to the next visible earlier visited session (or create a new session in the current workspace); refuse with `Cannot exit the current session while it is still working.` / `Cannot exit a new session.` when busy or new; inside an entered subagent, return to the direct parent agent without exiting or changing `/resume` history; inert with an overlay open or while a switch/exit is in progress |
| `Ctrl+D` | Main UI, no input and no working agent | Exit the TUI directly |
| `Ctrl+D` | Main UI, input (text/images) or working agent exists | First press shows a/b hint; exits only if the same key is pressed again within 2 seconds; no longer passed to the editor to delete characters |
| `Esc` | Overlay open (including approval, question) | Cancel/close current overlay (in custom-answer mode exits input first), does not interrupt current agent |
| `Esc` | Main UI, `/` or `@` autocomplete list open | Close completion list without interrupting current agent; input retained |
| `Esc` | No overlay, no completion list, editor focused, pending interject/queued messages exist | Cancel the newest pending message (FILO; repeat until none remain) without interrupting the current agent or starting the branch gesture |
| `Esc` | No overlay, no completion list, editor focused, no pending messages, current agent running/cancelling/compacting | Interrupt current agent (including subagents), regardless of whether text exists; keeps draft |
| `Esc` | No overlay, no completion list, editor focused, no pending messages, current agent idle | Single press keeps editor semantics; two consecutive presses within 400 ms while idle, no text/images, and no overlay open `/fork` branch selection |
| `Alt+H` | Main UI (no overlay) | Toggle whether `@` completion includes hidden and ignored files, with a hint |
| `Tab` / `Shift+Tab` | `/bg` | Switch to next/previous tab |
| `Ctrl+Z` | `/bg` (any tab) | Toggle the overlay between the normal dock modal and fullscreen; preserves the active tab, search text, cursor, expansion and session paging |
| `Enter` | `/bg` `subagents` | Enter the currently selected child subagent and close the overlay; diagnostic rows cannot be entered |
| `k` | `/bg` `jobs` / `subagents` | Stop currently selected live job or running subagent (no confirmation) |
| `Ctrl+X` | `/bg` `jobs` / `subagents` | Stop/interrupt all live jobs or running subagents in this tab (second confirmation) |
| `o` | Authorization hint overlay | Try opening the current authorization URL in the system browser |
| `Space` | Multi-select lists / question multi-select | Toggle selected state |
| `Shift+Enter` | Selection lists supporting defaults | Set current item as global default (does not switch current value) |
| `Ctrl+D` | `/resume` | Remove selected session from history list (current session protected) |
| `Ctrl+X` | `/resume` | Clear history list except current session |
| `←` / `→` | Settings list | Switch current setting value |
| `←` / `→` | `/tree` | Collapse/expand; on an expanded node enter first child row, child row returns to parent row |
| `←` / `→` | `/bg` `workspace` | Collapse/expand workspace; when expanded enters first session, child row returns to parent workspace |
| `→` / `Enter` | `/bg` `workspace` `Show more` row | Reveal the next 10 sessions of that workspace |
| `Ctrl+A` | `/bg` `workspace` workspace row, session row or `Show more` row | Expand all visible sessions of the focused workspace, or collapse back to at most 20 |
| `Ctrl+N` | `/bg` `workspace` | Create a new session in the workspace at the cursor / owning workspace |
| `Ctrl+R` | `/bg` `workspace` | Rename workspace or current session |
| `Ctrl+D` | `/bg` `workspace` | Archive / unarchive session; current session cannot be archived |
| `Ctrl+P` | `/bg` `workspace` | Pin / unpin session |
| `Alt+N` | `/bg` `workspace` | Register a new workspace (enter absolute path) |
| `Alt+D` | `/bg` `workspace` | Remove workspace registration (requires confirmation; current workspace cannot be removed) |
| `Alt+A` | `/bg` `workspace` | Show / hide archived sessions |

## 13.2 Common Overlay Keys

- List/selection: `↑` / `↓`, `PgUp` / `PgDn`, `Enter`, `Esc`, `Ctrl+C`; searchable lists filter by direct typing, `Backspace` deletes query characters.
- Filter input: supports `Backspace` to delete query characters and Bracketed Paste single-line paste; multi-select lists and Provider route filtering also support `Ctrl+U` to clear the query.
- Text input overlay: `Enter` submits, `Esc` cancels; when prefilled, the initial cursor is at the end.
- Masked input overlay: supports character insertion, `Backspace` / `Delete`, `←` / `→` movement, `Home` / `End`, `Ctrl+A` / `Ctrl+E` / `Ctrl+U` / `Ctrl+K`, and paste; `Enter` submits the trimmed non-empty value, `Esc` clears and cancels.
- Approval overlay: `←` / `→` switch `Allow once` / `Deny`, `Enter` confirms, `Esc` cancels.
- Question overlay: `↑` / `↓` select options, single-select `Enter` next question, multi-select `Space` checks then `Enter` next question, custom answer `Enter` submits, `Esc` first exits custom input / then cancels the whole set.
- Authorization overlay: `o` opens URL, `Esc` cancels.

## 13.3 Mouse Operations

- In the transcript area:
  - Wheel scrolling, text drag-selection, double-click word selection, and scrollbar interaction remain available; drag-selection copy shares the clipboard write path with `[copy]`;
  - Left click (press and release in the same cell with no drag):
    - Entire `Show steps` / `Hide steps` line of any ended turn: toggle that turn's step group;
    - Thinking block header line: toggle that thinking body's collapse/expand;
    - Root tool card header line: toggle that tool card body's collapse/expand;
    - Entire Todo checklist block header line: toggle only that checklist's collapse/expand (expanded by default, temporary state, not written to settings, cleared after switching sessions);
    - Entire each file row in a Present delivery block: copy that file's full absolute path (not the `~`-shortened display text), showing `Copied` / `Copy failed` on success/failure;
    - Entire each fenced code block in assistant body text (settled entries and streaming draft; opening fence line, code rows including wrapped continuations, and closing fence line): copy that block's sanitized code text, showing `Copied` / `Copy failed` on success/failure; empty or whitespace-only blocks do not write to the clipboard or report success;
    - `[copy]` next to `You` / `Assistant` labels: copy the corresponding body;
  - Clicking body text outside clickable fenced code blocks, output, Todo items, Present headers, or other blank lines does not trigger folding or copying; fenced code blocks in user messages, thinking blocks, and indented code blocks are not clickable code-copy regions; label `[copy]` hits keep priority over overlapping code-block hits; clicks do not steal editor focus, type characters, or produce notices/session records; PTC child cards do not independently respond to clicks;
  - Moving the mouse into the entire text region corresponding to `You` / `Assistant` shows that label's `[copy]`; moving into an entire fenced code block in assistant body text shows that block's opening-fence `[click below to copy]`; moving into an entire Present delivery block (header or any file row) shows its header `[click below to copy]`; all three use the same hover-reveal behavior (revealed immediately on entry, hidden after about 2 seconds off target, always visible in `tmux` / `zellij` / `screen`), and hiding the hints does not affect click-to-copy.
- Mouse events are used only for the above hit regions and existing scrolling/selection; when the terminal does not support the mouse, folding/expanding and `/tree` jumping can still be done entirely via keyboard (`Ctrl+E`, `Ctrl+O`, `Ctrl+T`, `/tree`, etc.), and body copying can use the terminal's own selection copy.

---
