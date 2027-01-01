# 8. Background View (`/bg`, `/jobs`, `/team`, `/subagents`)

[← Back to index](README.md)

## 8.1 Common Structure

- `/bg` opens the `Background` overlay, with the tab bar `Workspace` / `Jobs` / `Subagents` / `Team` immediately to the right of the title, separated by vertical bars `│`: `Background │ Workspace  Jobs  Subagents  Team`; the current tab is bold in the accent color, inactive tabs are dim, and on narrow screens the tab bar is truncated/hidden first to preserve the list.
- `/jobs`, `/team`, and `/subagents` reuse the same overlay and land directly on the corresponding tab; opening `/bg` by default lands on `Workspace`.
- `Tab` (next) and `Shift+Tab` (previous) cycle among the four tabs; switching tabs re-reads that tab's data and clears that tab's search/expansion/cursor state.
- Each tab independently displays loading, read failure, service unavailable, no current session, empty list, no search results, etc.; switching tabs or closing the overlay cancels old reads, and stale responses do not overwrite the current view.
- `Ctrl+Z` toggles the `/bg` overlay between the normal half-screen dock modal and fullscreen (the whole terminal, with the transcript/editor/status bar hidden). Toggling preserves the active tab, search text, cursor, workspace expansion and session paging, and survives terminal resize; closing and reopening `/bg` starts in the normal dock modal state again.
- Lists uniformly use windowed scrolling, `↑` / `↓`, `PgUp` / `PgDn`, and a `(current/total)` page indicator; each row is preceded by a static status dot (green / yellow / red / empty) that does not blink.
- `F1` no longer hides or shows the bottom hint area; the `/bg` bottom hint is always rendered.
- `Esc` / `Ctrl+C` closes. Switching sessions closes all overlays.
- Text filtering is centralized in the `workspace` and `team` tabs; `jobs` and `subagents` are pure keyboard lists, and ordinary character input does not change the list.
- When the current tab contains running rows, read-only tabs re-read status once per second; polling stops after running ends. The `workspace` tab instead repaints relative time once per second without re-reading workspace structure.

## 8.2 `workspace` Tab: Workspaces and Session Tree

Data comes from the native DSH workspace registry (sharing the same data as DSH Web); workspaces are parent rows and sessions are indented as child rows.

**Workspace parent rows**

- Display: cursor column + fold column + status dot + `workspace name [status label] · workspace path`, with `N sessions` right-aligned at line end (`1 session` for 1, `0 sessions` for 0 too; archived sessions are excluded from the count).
- Workspace name prefers the registry title; without a title uses the last path segment; status labels immediately follow the name: `[current]` means the workspace containing the current session, `(unregistered)` means a synthetic row for the unregistered current directory (dim).
- Workspace path shortens `$HOME` to `~` and displays it dim; workspaces with no visible sessions are still shown but cannot be collapsed.
- Workspace status dot takes the worst effective status among observed child sessions under that workspace: red > yellow > green (green = unread normal completion, yellow = running, red = unread abnormal end); empty when no effective status is known.
- Workspace rows do not show a time.
- On narrow screens, truncate the path before the title, preserving status labels, fold marker, and trailing session count as much as possible; path and count always stay dim, and the selected row uses accent-color bold across the whole row (status dots keep semantic colors).

**Session child rows**

- Indented two columns relative to the workspace, with no fold marker; displays status dot, optional pin star `★`, session title (missing shows `(untitled)`), status label `[current]` / `[archived]` (dim, immediately after the title), and right-aligned relative activity time.
- Status dot meanings: green = unread result after normal background completion, yellow = running, red = unread result after abnormal background end, empty = read, unobserved, or the current session's own settled turn; unread markers are only created by settlement while not current, are cleared by switching to that session, and opening an old session never marks it from its log's last outcome; time uses the event time observed by this process, then persisted log modification time, then creation time; shows a date when older than 7 days.
- When the title is too long, truncate the title first and append `…`, preserving `[current]` / `[archived]` and time as much as possible.
- Archived sessions are hidden by default and only shown with `Alt+A`; archived sessions show `[archived]`.

**Session paging**

- Each expanded workspace initially shows at most 20 visible sessions (after the archived-session filter). When more visible sessions exist, a selectable `Show more (N remaining)` row follows the twentieth session instead of the rest; it aligns with session rows and has no status dot or time.
- Selecting the `Show more` row and pressing `→` or `Enter` reveals the next 10 sessions (or all remaining sessions if fewer than 10); the row remains with the updated remaining count while more sessions are hidden. The cursor stays on the row while it remains, and moves to the last newly revealed session when the final batch removes the row.
- Collapsing the workspace, switching tabs, or closing/reopening `/bg` resets that workspace to at most 20 sessions; merely moving the cursor to another workspace and back does not reset it.
- `Ctrl+A` toggles all visible sessions of the focused workspace against the 20-session page: on a collapsed workspace it expands the workspace and shows all sessions; when partially shown it shows all; when all are shown it returns to at most 20 sessions (keeping the workspace expanded and showing `Show more` when needed). If the focused session becomes hidden by collapsing, the cursor returns to the workspace parent row.
- The 20-session initial limit takes precedence over selecting the current session: if the current session is beyond the first 20 sessions it is hidden and the cursor falls back to the current workspace parent row; it is selected once revealed and visible.
- Search results are not paginated: matching sessions are all listed with no `Show more` row. Clearing the search restores the previous expansion set, cursor, and per-workspace page count.

**Search and expansion**

- Search matches only session titles, case-insensitive; it does not match workspace names/paths or session ids:
  - When sessions match, keep their workspace parent row as a non-collapsible header and list only matching sessions;
  - When no sessions match, show no workspace rows at all (including queries that only match workspace names/paths);
  - The degraded read-only board likewise filters workspace parent rows only by session title;
  - Clearing the search restores the previous expansion set and cursor position.
- Opening a tab automatically expands the workspace containing the current session and places the cursor on the current session when it is visible within the initial 20-session page (otherwise on the current workspace parent row); subsequent refreshes preserve the user's expanded set and the row containing the cursor (kept by row id, not array index), falling back to an adjacent visible row when the row disappears.
- `←` / `→`: collapse/expand workspace rows; `→` on an expanded workspace enters the first session child row; `→` or `Enter` on a `Show more` row reveals the next 10 sessions; `←` on a session child row returns to the parent workspace.
- `↑` / `↓` and `PgUp` / `PgDn` move among visible rows.

**Workspace and session actions**

| Key | Applies To | Behavior |
|---|---|---|
| `Enter` | session child row | Opens that session (except the current session) |
| `Enter` / `→` | `Show more` row | Reveals the next 10 sessions of its workspace (or the remaining sessions when fewer than 10) |
| `Ctrl+A` | workspace parent row, session child row, or `Show more` row | Expands all visible sessions of the focused workspace, or collapses back to at most 20 sessions |
| `Ctrl+Z` | any row | Toggles the `/bg` overlay between the normal dock modal and fullscreen |
| `Ctrl+N` | any row | Creates and switches to a new session in the workspace at the cursor (or the session's workspace) |
| `Ctrl+R` | workspace parent row | Opens a text input overlay to rename the workspace; naming an unregistered directory also registers it as a workspace |
| `Ctrl+R` | session child row | Opens a text input overlay to rename the session; only effective for the current session, other sessions show `Only the current session can be renamed.` |
| `Ctrl+D` | session child row | Archives unarchived sessions directly (hidden from the list, logs retained, activities stopped); unarchives archived sessions directly; the current session cannot be archived |
| `Ctrl+P` | session child row | Pin / unpin; when pinned a `★` is shown before the title and the session sorts toward the top |
| `Alt+N` | any row | Opens a text input overlay to register a new workspace, requiring an absolute path to an existing directory; if already registered, shows already exists |
| `Alt+D` | workspace parent row | Removes the workspace registration after confirmation (keeping directory and session logs); the current workspace cannot be removed; only registered real workspaces can be removed |
| `Alt+A` | any row | Show / hide archived sessions |
| `Esc` | any | Closes the overlay |

- Success/failure of actions is confirmed with notices; on failure the overlay stays open and refreshes.
- When the deployment does not provide a workspace registry, the tab degrades to a read-only directory-aggregated workspace list supporting only browsing, filtering, and paging, with a bottom hint explaining the read-only reason.

## 8.3 `jobs` Tab: Background Jobs

- The list merges two sources: live jobs visible to the current process and `job/registered` / `job/settled` history from the current session's persisted log; the same jobId appears as only one row, with the live row taking its status and `progress` from the live registry, and history filling in finished rows already discarded by the registry.
- Only historical rows whose owner is the current session are retained; jobs of parent sessions copied by fork are not shown; ordinary foreground bash calls do not appear in the list or dock; only bash running as a background job or moved to the background after timeout is shown.
- Each row shows: status dot + `id · status · label`, with ` · <content>` appended when progress or detail exists; the time is shown dim at line end:
  - Running (`running` / `stopping`): elapsed running time `M:SS` (`H:MM:SS` when over 1 hour);
  - Finished: completion time (same day `HH:MM`, same year cross-day `MM-DD HH:MM`, cross-year `YYYY-MM-DD HH:MM`);
  - `interrupted`: shows the start time.
- Status mapping:
  - Green = `completed`;
  - Yellow = `running` / `stopping`;
  - Red = `failed` / `killed` (UI copy `cancelled`) / `interrupted`;
  - Empty = unknown status.
- Status copy: `running`, `stopping`, `completed`, `cancelled`, `failed`, `interrupted`.
- Historical records that only have `registered` and no corresponding `settled` (e.g., process crash or force quit) are shown as `interrupted` (red dot) after history loading completes, and are not disguised as `running`; jobs still running when the TUI exits are settled as `cancelled` by DSH.
- Sorting: running/stopping rows first, ascending by start time; finished rows after, descending by completion time; cursor kept by jobId after refresh.
- All historical rows are retained; when exceeding one screen they are browsed via windowed scrolling, `↑` / `↓`, `PgUp` / `PgDn`, and `(n/N)`; the list shows only job summaries and does not expand output.
- Actions (when the control plane is available):
  - `k`: stops the currently selected live job (`running` / `stopping`) without a confirmation dialog; selecting a historical row does nothing and shows `Only running jobs can be stopped.`; after execution the cursor stays on that job as much as possible and the list refreshes;
  - `Ctrl+X`: stops all live jobs in the current tab's list (including ownerless jobs visible to the current session); first shows a confirmation dialog, cancelling issues no requests; after confirmation stops them one by one, a single failure does not abort the rest, and finally shows a summary notice (success/failure counts) and refreshes;
  - When the control plane is unavailable, the `k` / `Ctrl+X` hints are hidden and the bottom shows a degraded hint, without faking success;
  - After a stop request is sent, historical rows are retained, and the list refreshes to the latest status returned by the host.
- History/live refresh: while running rows exist the tab is re-read every second; polling stops after they end.
- When the service is missing it shows `The background job service is not available.`; without a current session `No live session yet.`; with no data `No background jobs in this session.`.

## 8.4 `subagents` Tab: Subagents

- Shows all subagent descendants of the current session (recursive tree), each row showing status dot + path/name + mode + activity status; both `one-shot` and continuable subagents are included.
- Status dots:
  - Running (`running`) is a yellow dot, taking precedence over historical results;
  - Non-running subagents read their persisted last-turn result: normal completion green dot, failure red dot; empty when there is no result;
  - Diagnostic rows (a subagent branch cannot be read) show `⚠ <name> · <reason>`, dim and with no status dot.
- The list shows only subagent summaries and status; stop requests only interrupt current activation, and the child session itself is retained.
- Actions:
  - `Enter` (hint `enter open`): enters the currently selected `child` subagent and closes the overlay; diagnostic rows cannot be entered and show `Only readable subagent sessions can be opened.`; entering is decoupled from stop control, so read-only viewing remains possible when `subagents.interrupt` is missing;
  - `k` (when control plane is available): interrupts the currently selected `running` subagent; `inactive` rows or diagnostic rows do nothing and show `Only running subagents can be stopped.`;
  - `Ctrl+X` (when control plane is available): interrupts all running subagents in this tab, with a confirmation dialog first; executed one by one, a single failure does not affect the rest, with a summary hint at the end;
  - After stopping, activity status is not optimistically rewritten locally; it waits for the next list refresh or status event update, so the status may briefly still show `running`; failures only log a notice;
  - When the control plane is missing, the `k` / `Ctrl+X` hints are hidden and a degraded hint is shown.
- Entering a subagent:
  - Running/parked subagents only borrow the host's existing live Agent (`owned=false`); cold subagents are opened via `sessionQuery` as read-only historical snapshots, without activating an Agent or calling the generic `agents.resume` / `agents.create`; normal session resume entry rejects sessions with `origin: 'subagent'`.
  - After entering, the main UI shows the subagent path/name and a read-only explanation; the bottom hint shows `↳ <path>` (including `read-only` when read-only) and `ctrl+q parent · /parent`, combined as `ctrl+q parent · /parent · esc interrupt` while running/compacting. While running or compacting, `esc` interrupts the current subagent (preserving the editor draft; read-only subagents do not trigger the interrupt interface). Opening `/subagents` again inside the current subagent lists its descendants rooted at that subagent; when entering a grandchild directly, the ancestor chain is built from directory `parentId` and returns layer by layer.
  - With no overlay open and inside an entered subagent, pressing `ctrl+q` or typing `/parent` returns to the direct parent agent; with an overlay open, `ctrl+q` does not trigger returning. In the root session, `/parent` only shows `Not inside a subagent.` and does not switch sessions, while `ctrl+q` exits the current idle, non-new session (see §6.3) and never runs the subagent return path or rewrites `/resume` history. Successful normal session switches (`/new`, `/resume`, `/fork`, opening a session from `/bg` workspace, etc.) clear the return chain.
  - `one-shot` and unknown-mode subagents are read-only: they reject text and image input as well as model/effort switching before any host call (no Agent, continuation, interrupt, or model-selection request); the draft and pending images are retained, showing `This subagent is read-only; only a continuable subagent accepts follow-ups.` for input and a failure notice for model/effort changes.
  - `continuable` subagents allow text and image continuation: text first followed by images in attachment-bar order through DSH's `subagents.prompt` (`interject` maps to `steer`, `queue` maps to `queue`), not written directly to the Agent inbox; the host admits image content and validates the model's image capability, so the TUI does not call local attachment admission for subagent images.
  - Subagent image failures map to the same notices as the main session: a model that does not support image input, rejected attachments, or unavailable attachment storage; the draft and pending images are retained on failure, and only images in a successful send snapshot are removed.
  - Both live and cold continuable subagents support model/effort switching and image continuation. Model and effort changes in a subagent conversation route through the host's `subagents.selectModelByUser` (request carries the child session id, provider, model, and optional reasoning effort): they apply only to the child session and never write the DSH global default model. The status bar, reasoning effort display, and model picker `[current]` marker reflect the child's selection; a running child shows `next request`; if `selectModelByUser` is missing or the host call fails, a failed selection keeps the previous model and effort and shows a failure notice.
  - Cold continuable snapshots read the latest durable `model/selection` from history (ignoring malformed records) and show that persisted selection in the status bar and picker `[current]` marker; they can switch model/effort through `subagents.selectModelByUser`, persisting the new selection to the child, and a first accepted continuation from a cold snapshot still rebinds to the live view.
  - Entering/exiting reuses the normal session-switch transaction: commit only after loading succeeds; on failure retain the original session/chain/draft and show a hint; while the parent session still has running work or subagents it parks per existing park rules; exiting only detaches the borrowed subagent without disposing/draining the subagent tree; pending approval/question of the parent session do not leak into the subagent UI, and background routing and post-return behavior match normal session switching.
- The list retains all subagent entries, browsed via windowed scrolling, paging, and `(n/N)`; while running rows exist it refreshes every second.
- When the service is missing it shows `The subagent service is not available.`; without a current session `No live session yet.`; with an empty list `No subagents in this session.`; when required read-only/continuation capabilities are missing it degrades with a clear hint, without treating unknown modes as continuable.

## 8.5 `team` Tab: Agent Teams Task Board

- Read-only display of the task board after Team mode is enabled for the current session; each row shows status dot + `id · status · subject`.
- Status copy: `pending`, `in progress`, `completed`, `deleted`; status dot mapping:
  - Green = `completed`;
  - Yellow = `pending` / `in_progress`;
  - Red = `failed` / `cancelled` (if returned by the host);
  - Empty = `deleted` or other unknown status.
- The search box filters by task row text (id / status / subject); the task board is read-only, providing scroll, paging, and filtered browsing.
- While in-progress tasks (`in_progress`) exist it refreshes every second, stopping after they end.
- When the service is missing it shows `The Team service is not available.`; without a current session `No live session yet.`; with an empty list `No Team tasks in this session.`.

---
