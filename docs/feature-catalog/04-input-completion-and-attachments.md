# 4. Input, Completion, and Attachments

[← Back to index](README.md)

## 4.1 Editor and Submission

- Supports multi-line input and cursor movement:
  - `Enter` sends;
  - `Ctrl+J` or `Shift+Enter` inserts a newline (depending on how the terminal encodes Shift+Enter);
  - pasting multi-line text, code indentation, and newlines are preserved;
  - when the editor is focused and no overlay is open, `↑` / `↓` navigate input history.
- Input method (IME) composition uses the zero-width cursor protocol; Chinese and other composition input does not lose characters or break lines; the input layer is independent of UI language.
- Leading and trailing whitespace is trimmed before submission; messages with only images and no text are also allowed to send.
- On submission failure the original editor text is restored and an error notice is displayed, without clearing the draft.
- Input box read-only states: submission is disabled while startup is not ready, during session switching, and while an overlay is open; text typed before startup is ready is retained as typeahead and is not cleared by shortcuts, and focus is restored after closing the overlay or completing the switch.

## 4.2 `/` Command Completion and Skills

- Typing `/` at the start of the input line triggers command completion; further typing filters command names by prefix, `↑` / `↓` select, `Tab` / `Enter` accept, `Esc` closes; while the list is open `Esc` prioritizes closing the list and does not interrupt the agent even if the current turn is running; the list scrolls when it exceeds the visible lines.
- The completion list first lists local commands and remote commands registered with DSH, then appends skills available to the current Agent and callable by the user (from skill roots such as `~/.dsh/skills/`, project `.dsh/skills/`, and built-in skills), appearing as `/skill-name` with a description.
- The skill list refreshes immediately after session startup; if skill discovery fails, the last available list is silently retained without affecting command completion.
- Accepting a completion inserts `/command-name ` or `/skill-name ` into the input line and appends a space.
- When input has the form `/command ` and the argument is still empty, a dim argument placeholder hint is displayed at the end of the input line (e.g. `/rename ` shows `<new title>`, `/permission` / `/preset` show `<preset id>`, and remote commands show their `input.hint`); the hint disappears once argument typing begins, and the placeholder hint does not change line width.
- Execution rules:
  - Local commands take precedence;
  - Registered remote commands such as `/compact` are executed by the DSH command service, with result text or failure reason displayed as a notice;
  - A `/` line that is neither a local command nor a registered remote command is not judged an "unknown command", but is sent to the Agent as a normal message. Skill invocations typed as `/skill-name` use the same channel.
- `/help` opens a scrollable keyboard help overlay that lists all keyboard shortcuts by scenario section; it does not list commands, skills, or mouse operations.

## 4.3 `@` File Completion

- Typing `@` at a token start position opens completion; `@` must be at the start of a line or after a valid boundary such as whitespace/punctuation (for example `mail@host` does not trigger); only the last `@` before the cursor is recognized.
- Further typing serves as the query term; `↑` / `↓` select, `Tab` / `Enter` accept, `Esc` closes; while the list is open `Esc` prioritizes closing the list without interrupting a running agent; the list scrolls when it exceeds visible lines, and accepting a directory immediately expands the next level.
- Query rules:
  - Empty query `@`: lists workspace root directory contents;
  - Query ending with `/` (e.g. `@src/`): lists that directory's contents;
  - Other queries: perform a workspace-wide search via the workspace file service; results are sorted by match quality and path (prefix, path prefix, contains, fuzzy match);
  - `@` followed only by whitespace (e.g. `@ `) is treated as plain text and does not trigger search.
- Completion results distinguish files and directories:
  - Files insert a relative path and automatically add a space (if whitespace already follows the cursor, no duplicate space is added);
  - Directories append `/` at the end and immediately continue expanding the next level;
  - Paths containing spaces or quotes automatically use the `@"..."` quoted form; directories keep the quote unclosed to make continued typing easy, while files get the closing quote and a trailing space;
  - Only the path is inserted; file contents are not read.
- Hidden files are hidden by default and ignore rules are respected; `Alt+H` switches between "normal mode" and "include hidden and ignored files" and shows the `Hidden files included/excluded` hint.
- When the service is unavailable or search fails, a diagnostic hint is shown once instead of an empty list; completion automatically becomes available again once the service becomes ready after UI startup.
- Pressing `Tab` on an `@` token retriggers completion.

## 4.4 Clipboard and Image Attachments

`Ctrl+V` (`Alt+V` is also supported on Windows) reads the system clipboard and processes it by content type:

- **File path list** (e.g. files copied in a file manager): processed after checking for unsafe control characters. Image files (identified by file header; convertible formats such as BMP/TIFF are normalized to PNG) do not insert the original path: when the profile provides attachment storage they enter the pending image attachment bar; without attachment storage they are copied to `os.tmpdir()/jing-clipboard-<uuid>.<ext>` and that anonymous temporary path is inserted. Non-image files are still inserted into the editor one path per line.
- **Text**: inserted at the cursor as an undoable edit.
- **Bitmap images**:
  - PNG/JPEG/WebP/GIF in the clipboard and convertible bitmap formats are prepared into images acceptable to the model;
  - When the profile provides attachment storage, they enter the "pending image attachment bar" above the input, without inserting a path directly;
  - A single message can attach at most 4 images; exceeding this shows `At most 4 images can be attached to one message.`;
  - When the profile has no attachment storage, it falls back to writing the image to `os.tmpdir()/jing-clipboard-*.png` and inserting that temporary path into the editor, for the model to read with `read_image`.
- Pending attachment bar:
  - Title shows `🖼 1 image` / `🖼 N images`; when the editor has focus it includes the `Shift+Tab to manage images` hint;
  - Each image is one line showing its index, file name, and file size;
  - `Shift+Tab` enters the attachment bar; then `↑` / `↓` cycle selection, `Backspace` / `Delete` delete the selected item, `Shift+Tab` / `Esc` return to the editor; after deleting the last image it automatically returns to the editor;
  - When the attachment bar is focused, in terminals supporting Kitty each image shows a thumbnail of at most 20 columns × 3 rows below it; other terminals keep the numbered text list;
  - When the attachment bar is focused it shows `↑/↓ select · Backspace/Delete remove · Shift+Tab/Esc back`.
- When sending a message with images:
  - Text comes first, and images in attachment bar order are admitted together with the message as image blocks through the DSH attachment entry;
  - If the current model does not support image input, shows `The current model does not support image input.`;
  - Missing attachment storage, rejected format/size/count, etc. are all reported as specific error notices, without sending or losing the draft;
  - After successful sending, only images in this send snapshot are removed; images newly pasted during admission are left for the next message.
- In an entered continuable subagent conversation, sending images follows the same rules as the main session: text comes first and images in attachment-bar order are delivered through the host `subagents.prompt` route, where the host admits image content and validates model image capability (the TUI does not locally admit subagent images); the same error notices are shown for rejected images, non-image-capable models, or unavailable attachment storage; on failure the draft and pending images are retained, and after success only images in the send snapshot are removed.
- Read-only subagents (`one-shot` or unknown-mode) still reject images before any host call, keeping the draft and pending images and showing the existing read-only notice.
- If a `/` command is being executed while pending images remain, after the command executes it shows `Images stay attached for the next message.`, keeping the images for the next message.
- Clipboard read failures, control characters in paths, etc. show error hints; image reads support timeout and cancellation, and triggering `Ctrl+V` again cancels the previous unfinished read.

## 4.5 Submitting While Running: Interject and Queue

The `send while running` setting determines submission behavior while the Agent is busy:

- **`interject` (default)**: submitted messages interject to the Agent at the next step boundary;
- **`queue`**: submitted messages are queued for the next turn.
- Submissions while the Agent is idle always send as a normal new turn regardless of this setting.
- After submission while running, the message immediately appears in the transcript as a pending user line, with the header marking `Interjection` or `Queued` status and `pending`; after DSH consumes the message the pending line disappears and it moves to its normal message position.
- `Esc` cancels the newest message still in pending state first (repeat to cancel earlier ones in FILO order); while any pending message remains, `Esc` does not interrupt the running agent, and only after all pending messages are gone does `Esc` interrupt the agent:
  - If still in the inbox, it is successfully removed;
  - If already taken by DSH, it shows `That message was already sent; it cannot be undone.`;
  - If undo fails, an error notice is displayed.
- Pending lines do not belong to any conversation turn and do not appear in `/tree`; the status bar is overlaid within the line and does not occupy a separate line.
- On session restore, if the DSH inbox still contains pending user messages, they reappear as pending with their actual `interject` / `queue` status.

---
