# dsh-jing-tui

[中文](README.zh-CN.md)

A terminal frontend for DSH: brings DSH Agent conversations, tool calls, approvals, and questions into a single full-screen terminal interface.

- Connects only to the DSH backend; models and sessions come from the DSH profile
- Fullscreen alternate screen; restores the terminal on normal exit and plugin unload (process-signal exits are handled by the host exit flow)
- Tool card status prefixes, three-mode step visibility, `/tree` session tree, Jump to latest, approval / question modals, session workbench, `/model` and reasoning effort, `/bg` background view with live status dots, `/resume` recent sessions, `@` file completion
- Todo checklist blocks and Present delivery blocks: Todo titles are yellow, and each turn that called `todo/write` persists its latest snapshot per turn (even an empty-list call keeps the header); the current turn updates in place at the turn footer, is expanded by default, and supports clicking a block's title to collapse it or `ctrl+l` to collapse/expand all; Present titles are green, and after the turn ends the turn's delivered files are shown at the turn footer (before Todo) as a `-` list with a `click to copy` hint; clicking the whole row copies the full path
- Command selectors, approvals, and questions all open modally in the bottom dock area instead of centered dialogs; `esc` / `ctrl+c` cancels
- Agent preset switching: built-in Standard / PTC / Minimal / Creator, with user presets able to override by the same name
- Syntax highlighting for 12 languages plus diff coloring
- Incremental rendering for long sessions: after 10,000 events only the tail is still reflowed
- English UI; copy goes through the i18n message catalog from day one

## Environment

- Node `>=24.9.0` (verified environment `v24.22.3`)
- DSH `0.2.2-rc.5` (verified version; after upgrading, re-check presets and host interfaces following the steps in this document)
- pi-tui `1.6.1` (pinned version; private protocols/methods are centralized in `src/ui/runtime/pi-tui-compat.ts`; re-check that compatibility layer and host interfaces when upgrading)
- Interactive TTY

At runtime it statically depends only on the packages the bundle itself needs; DSH runtime types/helper values do not add a second copy of host packages to `dependencies` (type-only dependencies such as `@deepseek-ai/dsh-session` and `@deepseek-ai/dsh-attachment` stay in `devDependencies`, and the small amount of pure semantics the TUI needs is implemented in-repo). The only DSH packages allowed in `dependencies` are `@deepseek-ai/dsh-workspace` and `@deepseek-ai/dsh-api-workspace-files`, which `cordis.patch.yml` inserts; host resolution by `preset-host` is the sole dynamic exception, verified by the `pack:check` allowlist. `.npmrc` also uses `allow-scripts=esbuild` to approve the esbuild postinstall of the tsx dependency (npm 12 blocks dependency install scripts by default); `overrides.undici=8.14.1` fixes the audit vulnerability in `undici@8.11.2` transitively locked by DSH `0.2.2-rc.5` without changing DSH package versions.

## Build

```sh
npm install
npm run build
npm test
```

## Install into a Dedicated Profile

Using a dedicated `dsh-jing-tui` profile is recommended, running in parallel with web or an existing TUI.

### Global command (recommended)

```sh
npm install -g @deepseek-ai/dsh dsh-jing-tui
jing-tui
```

`jing-tui` boots the dedicated profile and forwards every argument to `dsh --profile dsh-jing-tui`. On first run, when the profile is missing or its installed bundle is unreadable, it initializes the profile through `dsh plugin --profile dsh-jing-tui add dsh-jing-tui@<version>` (first-run setup needs `pnpm`). `jing-tui --help` and `jing-tui --version` describe the launcher itself; all other flags and arguments are forwarded.

### Manual profile installation

To install the bundle into the profile explicitly, first create the profile directory:

```sh
mkdir -p ~/.dsh/profiles/dsh-jing-tui
```

`~/.dsh/profiles/dsh-jing-tui/package.json` must contain at least:

```json
{
  "name": "dsh-profile-dsh-jing-tui",
  "private": true,
  "dependencies": {
    "dsh-jing-tui": "0.1.0"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "dsh-jing-tui"
      ]
    }
  }
}
```

Or install the published package with DSH's plugin manager:

```sh
dsh plugin --profile dsh-jing-tui add dsh-jing-tui@0.1.0
```

For local development, use `"dsh-jing-tui": "link:/absolute/path/to/dsh-jing-tui"` in the profile manifest, or install a local tarball:

```sh
npm pack
dsh plugin --profile dsh-jing-tui add ./dsh-jing-tui-0.1.0.tgz
```

After installation, confirm that `dsh.profile.bundles` lists both `@deepseek-ai/dsh-base` and `dsh-jing-tui`.

### Model Configuration

The TUI does not hard-code provider / model. Model routing is determined by the profile; for example:

`~/.dsh/profiles/dsh-jing-tui/cordis.patch.yml`

```yaml
- id: agent-default-model
  config:
    provider: deepseek-account
    model: deepseek-flash
```

Replace provider / model with routes available in your DSH environment. Credentials continue to use `$DSH_HOME/.credentials.yaml` or environment variables; the TUI does not create its own login.

The only hard startup gates are `agents` and `agentLoop`; all other services (`commands`, `sessionQuery`, `sessionProjectionCache`, `sessionTitle`, `agentDefaultModel`, `llm`, `tools`, `tokenMeter`, `workspaceFiles`, `workspaceRegistry`, `permissionPresets`, `jingTuiAgentPresets`, `attachments`, `jobs`, `subagents`, `agentTeams`, etc.) are optional capabilities; when missing, the corresponding feature degrades to an empty state, diagnostic, or explicit hint without blocking startup or the main conversation. `workspaceFiles` (`@` completion) is mounted by this bundle's patch via `@deepseek-ai/dsh-api-workspace-files`.

## Launch

```sh
jing-tui
```

`jing-tui` is equivalent to `dsh --profile dsh-jing-tui`; both boot the same profile. Start after entering the project directory. The new session created at startup takes its `cwd` from the directory where startup occurred or from the configured `cwd`; afterward `/new` inherits the current session's `cwd` (remaining in that workspace after resuming from another workspace), `/bg`'s `ctrl+n` uses the explicitly selected workspace, and fork/resume use their respective session records.

Startup first enters fullscreen and renders the shell (`DSH starting…`), then waits for `agents`/`agentLoop`; the entire startup has a single 10-second budget counted from plugin entry. If core capabilities time out, resources are cleaned up, the terminal and stderr are restored, missing items are listed, and the process exits non-zero. Before startup is ready, typed content is retained in the editor as typeahead but does not send messages or execute commands, and App-level shortcuts do not take effect; on startup failure the status line shows `DSH failed to start` (idle shortcuts are not shown), and on retry `DSH starting…` is shown again.

Startup immediately creates and enters a real session: the status bar, preset, skill catalog, and `@` completion all come directly from that session; there is no longer a "no session" draft state. If the session exits without sending any message, or is replaced when `/new`, `/resume`, or `/bg` creates/switches sessions, this unused session is automatically deleted after its handle is released (criteria: zero turns, no messages, no title, containing only automatic events such as permission/preset); deletion failures are only logged and do not block exit. Leftovers from crashes or forced kills are not scanned automatically; keep using `npm run prune` to clean them up. While running, this empty session is visible to other clients (web / dsh-tui) and disappears after exit. Sessions created at startup or via `/new` are best-effort registered in the background, within bounds, to the registered workspace corresponding to their cwd (`attachSession`), without blocking startup, switching, or exit; when a session created by this process and unused is reclaimed, its registration is removed at the same time (`detachSession`) to avoid ghost entries in the workspace; if the workspace service arrives late or registration fails, only a hint is shown and session usability is unaffected.

While in fullscreen, logs the host writes to stderr are redirected to `$DSH_HOME/logs/dsh-jing-tui.log` to avoid tearing the screen; on exit or unload, only the currently active generation still holding the wrapper restores stderr/terminal.

### Keyboard Shortcuts

| Key | Behavior |
|---|---|
| `enter` | Send |
| `ctrl+j` | Insert newline |
| `ctrl+v` | Read the system clipboard: images enter the pending attachment bar; file paths / text are inserted into the editor |
| `tab` / `shift+tab` | When the input box is empty, no overlay is open, and no pending images exist, quickly switch to the next / previous session in `/resume`'s fixed order (skipping the current session and wrapping at the ends); with non-empty input `tab` keeps completion semantics, and with pending images `shift+tab` enters the attachment bar |
| `shift+tab` | Enters the attachment bar when pending images exist; `↑` / `↓` select an image, `backspace` / `delete` delete, `shift+tab` / `esc` return to the editor |
| `ctrl+z` | Undo the latest unsent interject / queued message |
| `↑` / `↓` | Editor history / select in overlays / select images in the attachment bar |
| `ctrl+t` | Expand / collapse thinking (also writes the setting) |
| `ctrl+o` | Expand / collapse tool output (also writes the setting) |
| `ctrl+e` | Toggle step collapse / expand for the most recent turn (when the editor is empty; does not write settings) |
| `ctrl+l` | Toggle collapse / expand for all currently displayed Todo checklist blocks (when the editor is empty; does not write settings) |
| `ctrl+end` | Return to the bottom and resume following; when away from the bottom, a full `You`-style `↓ Jump to latest · ctrl+end` badge is centered and overlaid on the transcript bottom line (covering only the badge's own columns, leaving the rest of the content intact) |
| `ctrl+c` | Cancels when an overlay is open; in the main UI clears text when text exists, clears images when there is no text but pending images exist; with no text/images enters the exit flow (when input or a working agent exists, the first press shows a hint and pressing `ctrl+c` again within 2 seconds is required to exit) |
| `ctrl+q` | When the main UI has no overlay: return from an entered subagent to the direct parent agent; in the root session only shows a hint |
| `ctrl+d` | Exit key; when input exists (text/pending images) or an agent in the current/other workspace is working (including current running subagents), the first press shows a hint and a second press within 2 seconds is required to exit; otherwise exits directly |
| `esc` | Prioritizes the currently open overlay (including approval, question) or `/` / `@` autocomplete list: closes them without interrupting the agent; only when no overlay and no completion list are open and the current agent in the main UI editor is running/cancelling/compacting does it interrupt the current agent (retaining input text, applies to subagents); when idle it retains the double-press branching semantics |
| `←` / `→` | Collapse / expand steps in `/tree`; `↑` / `↓` move, `enter` jumps |
| `pgup` / `pgdn` | Scroll transcript |
| `alt+h` | Toggle hidden / ignored files during `@` completion |

`ctrl+v` places clipboard images into the pending attachment bar above the editor (at most 4 images); on enter they are admitted through `ctx.attachments` and sent directly with the user message as `ImageBlock`s, so the model does not need to call `read_image`. Image files copied from a file manager are handled the same way and do not write the original path into the editor; without attachment storage they are copied to an anonymous temporary path `jing-clipboard-<uuid>.<ext>`, while non-image files are still inserted one path per line. Each image in the attachment bar occupies one numbered line; after entering the attachment bar with `shift+tab`, `↑` / `↓` select, `backspace` / `delete` delete, and `shift+tab` / `esc` return to the editor. On Kitty terminals, when the attachment bar is focused each image shows a thumbnail of at most 20 columns × 3 rows; other terminals and image read failures fall back to a numbered text list. Images are displayed inline on terminals supporting Kitty graphics (Ghostty, Kitty, WezTerm, etc.), for both user messages and tool results. `pi-tui` actively disables iTerm2 images in fullscreen mode, and iTerm2, tmux, screen, and terminals without inline image support fall back to `[Image: …]` text.

The `ctrl+end` badge shares the same `You` label background as `Jump to latest`, is centered and overlaid on the transcript bottom line, and replaces only the columns covered by the badge itself while the rest of the line continues to show the content behind it; when too wide it truncates inside the badge while keeping the background of `…`, and degrades to plain text when color is disabled.

The transcript area supports the following left-click mouse operations (they do not steal editor focus or write to the session / defaults):

- Clicking anywhere on the `▸ Show steps (N)` / `▾ Hide steps (N)` line of any ended turn expands / collapses that turn's step group (sharing per-turn temporary state with `ctrl+e` and `/tree`, without writing `steps view`). Turns without user input (such as synthetic turns or turns reconstructed on restore) likewise display this collapse line at the start of the turn and support clicking. After expansion, a clickable `▴ Hide steps (N)` line (upward triangle; the ` · ctrl+e` hint, like the top line, only appears on the most recent ended turn) is also displayed at the end of the expanded content before the turn footer line.
- Clicking a thinking block header line or a root tool card header line temporarily toggles that item's body expand / collapse; header lines end with dim ` · ctrl+t` / ` · ctrl+o` hints respectively, while PTC child call lines do not show the `ctrl+o` hint; under `always fold` the current step displayed while in progress shows only its header line and thus does not show these two hints (it can still be interrupted with `esc interrupt`). Per-item click overrides take precedence over global `thinking view` / `tools view`, and are cleared on global `ctrl+t` / `ctrl+o`, `/settings` changes, or session switches / `/new`. In `fold` mode the current in-progress step is still forced to show only its header, and clicks do not bypass this.
- In normal terminals, `[copy]` appears in the label line only when the mouse enters the entire text content corresponding to `You` / `Assistant`, without flickering while moving within the block; clicking `[copy]` copies the plain-text body for that label (consecutive Assistant bodies are joined with blank lines; excludes thinking / tool outputs / notices / timestamps / labels, and does not copy image binaries); success / failure shows a centered `Copied` / `Copy failed` badge at the bottom of the transcript (covering only the badge's own columns; when away from the bottom and `Jump to latest` is shown, located above it separated by a blank line); automatic copy on drag-selection uses the same style and uniformly shows `Copied`. After the mouse leaves the text / transcript, it stays for 2 seconds before hiding; `tmux` / `zellij` / `screen` have no hover-move events, so `[copy]` falls back to always visible in those environments.
- Todo titles are yellow; clicking the entire header line of a Todo checklist block toggles only that block's collapse / expand; when the editor is empty, `ctrl+l` toggles all currently displayed Todo blocks between all collapsed / all expanded. All blocks are expanded by default; collapse state is temporary view state for the current session, not written to settings or the session, and returns to expanded by default after switching sessions / `/new`; checklist items themselves are not clickable.
- Present delivery block titles show `◆ Presented files (N) · click to copy` (`◆` and the title are green, and the copy hint goes through i18n); files are shown as a `-` list with filenames in the accent color; clicking anywhere on any file row (including the `-` prefix) copies that file's full absolute path (not the `~`-shortened path used for display); success / failure reuses the transient `Copied` / `Copy failed` feedback without stealing editor focus or writing to the session or settings; the block header and other lines do not trigger copying.
- Clicking body text / output / blank areas does not trigger folding; drag-selection, double-click word selection, wheel, and scrollbar keep their existing behavior; when the terminal does not support the mouse, `ctrl+e` / `ctrl+l` / `ctrl+o` / `ctrl+t` and `/tree` remain available.

If the current profile does not mount an attachment store, pasting images falls back to pi's temporary path approach: write to `os.tmpdir()/jing-clipboard-*.png` and insert the path, for the model to call `read_image`.

The `Workspace` tab of `/bg` is a single-column collapsible tree: workspaces are parent rows (`▸` / `▾`) and sessions are indented as child rows; `←` / `→` collapse / expand (`→` on an expanded workspace enters the first session, `←` on a session row returns to the parent workspace), `↑` / `↓` move, `enter` opens a session only on session rows, `ctrl+n` creates a new session in the workspace at the cursor (or the session's workspace), `ctrl+r` renames the workspace / session depending on the row type (session rows only apply to the current session), `ctrl+d` archives / unarchives a session, `ctrl+p` pins / unpins, `alt+n` registers a new workspace, `alt+d` removes a workspace registration, `alt+a` shows / hides archived sessions, and `tab` / `shift+tab` still switch `Workspace` / `Jobs` / `Subagents` / `Team` tabs, with the tab bar immediately to the right of the `Background` title separated by vertical bars `│`; the bottom hint is always shown (`f1` no longer hides hints). Search matches only session titles (case-insensitive), not workspace titles / paths or session ids; opening the tab automatically expands the current workspace and selects the current session. The current workspace and session are marked with `[current]` after their titles (narrow screens do not truncate it along with long paths); unregistered directories use `(unregistered)`.

### Commands

`/new`, `/resume`, `/model`, `/provider`, `/effort`, `/bg`, `/tree`, `/jobs`, `/team`, `/subagents`, `/parent`, `/permission`, `/preset`, `/settings`, `/rename <title>`, `/compact`, `/help`, `/quit`. `/help` opens a scrollable keyboard shortcut help overlay that lists all keyboard shortcuts by scenario section (it does not list commands, skills, or mouse operations): `↑`/`↓` scroll, `PgUp`/`PgDn` page, and `esc` closes. `/compact` and registered remote DSH commands are handed to the DSH command service; local commands take precedence. While `/compact` is compacting, the status line shows `Compacting context… · esc interrupt`, and pressing `esc` cancels compaction. A `/` line that matches neither a local command nor a remote command is sent to the Agent as a normal message instead of reporting "unknown command" — that is how users invoke skills (`SKILL.md` in skill roots such as `~/.dsh/skills/`): lines like `/dev` and `/rush` are skill invocations injected by the `dsh-tool-skill` user gesture, not DSH commands. `/new` immediately creates the next session and parks or releases the current session as needed (a running turn, job, or subagent makes the old session stay parked; switches / exits that do not park first drain the subagent tree, and drain failures are only logged without blocking the switch / exit); the new session resets to global defaults. `/` completion lists agent-scoped user-invocable skills (`ctx.skills`, including `~/.dsh/skills/`, project `.dsh/skills/`, and built-in skills) as `/name`; they are available immediately after session startup, and skill discovery failures silently keep the previous list without affecting command completion. `/permission` and `/preset` without arguments open dock lists where typing filters, arrow keys select, enter applies to the current session, and esc cancels; with an argument they switch directly. `/settings` opens the settings list: type to search, `↑`/`↓` select, `←`/`→` directly change `steps view` / `thinking view` / `tools view` / `send while running` and persist immediately, while the hint area explains the current item and its values; in-session toggles from `ctrl+t` / `ctrl+o` also write the same settings. `steps view` supports `after turn` (default, collapse when the turn ends), `always fold` (during the turn keep only one line), and `always show` (always show individually). `send while running` defaults to `interject`: input while running interjects at the next step boundary; switching to `queue` queues it for the next turn. Pending messages display an `Interjection` / `Queued · pending` status bar in the transcript, and `ctrl+z` undoes the latest one; the status bar disappears after DSH consumes the message.

`/provider` first selects a provider, then a model and effort under that provider, and the selection is also written to the global default (editing Base URL preserves the original query; manual model input and discovered models share the limit of 256 characters/1000 entries; multi-flow deletion cleans up all OAuth records for that route); when a flow is signing in, `/logout` first cancels and waits for convergence before deleting the record, and on timeout deletes nothing while showing a hint; `/effort` changes only the current model's reasoning effort and persists it as the global default. `/bg` opens the background view (workspace is writable, jobs / team are read-only, subagents can enter subagents): the workspace tab is a single-column collapsible tree connected to the native DSH workspace registry (sharing the same data as web), supporting workspace rename, registering existing directories, removing registrations, as well as opening sessions, creating a session in the workspace at the cursor, archive / unarchive, and pin / unpin; search covers only session names (case-insensitive), not workspace names / paths or session ids, and opening automatically expands the current workspace and selects the current session; `/jobs`, `/team`, and `/subagents` reuse the same view and land directly on the corresponding tab. Archiving only hides the session from the list without deleting logs; physically deleting sessions and moving sessions across workspaces are not provided.

`jobs` and `team` come from two different sources: `jobs` merges the in-memory DSH registry with `job/registered` / `job/settled` events from the current session's append-only log. Live rows use the status and progress from `ctx.jobs.list(sessionId)`; finished rows discarded from the registry when the owner disposes are restored from the log, so switching away and back, or exiting and returning to the same session with `/resume`, still shows those historical rows. The log retains only events whose `owner` equals the current session; jobs of parent sessions copied by fork are not shown, and the same jobId appears on only one row. Ordinary foreground bash calls are temporarily registered as jobs by DSH, but both the dock and `/bg` history filter them out by tool result; only bash that uses `run_in_background` or moves to the background after timeout (promoted) is shown. Rows display id, status, label, and progress / detail, with the time shown dim at the end: running shows elapsed running time, finished rows show completion time, and records that only have registered and no settled show `interrupted` (red dot) rather than pretending to be running. `/jobs` does not show job output; the list has no entry limit and is browsed with `↑` / `↓`, `pgup` / `pgdn`, and the `(n/N)` pager, while search matches id, label, and time text together. `team` reads the Agent Teams task board, which has data only after Team mode is enabled for that session. `subagents` reads the current session's persisted subagent directory, showing all descendants and durable completed / failed results; the dock uses only states observed by this process and does not merge this durable history. The list itself is read-only, but pressing `enter` on a `child` row (hint shown in lowercase as `enter open`) enters the subagent session: running/parked subagents only borrow the host live Agent; cold subagents are opened through a read-only historical snapshot without calling generic `agents.resume` or creating a new Agent. After entering, the main UI shows the subagent path (e.g. `reviewer/checker`) and the bottom hint shows `ctrl+q parent · /parent` (while running: `ctrl+q parent · /parent · esc interrupt`, where `esc` interrupts the current subagent and keeps the draft): with no overlay, press `ctrl+q` or type `/parent` at any time to return to the direct parent agent; nested subagents return layer by layer along directory lineage, and successful normal session switches (`/new`, `/resume`, `/fork`, opening a session from `/bg` workspace, etc.) clear the return chain. `one-shot` and unknown modes are read-only: full history can be viewed, but sending is intercepted with the draft retained, without triggering any Agent/subagent write or interrupt interface; `continuable` subagents allow sending text, delivered through the DSH subagent continuation entry (`interject` maps to `steer`, `queue` maps to `queue`), and after a cold subagent's first continuation is accepted it rebinds to the live view; subagent continuation does not yet support image/file attachments and gives a clear hint. Entering/exiting subagents follows the park, interaction ownership, and failure rollback semantics of normal session switching: pending approval/question in the parent session is not carried into the subagent UI, the parent session stays parked while it still has running subagents, and exiting only detaches the borrowed subagent without disposing/draining the subagent tree.

`/resume` lists sessions that were **successfully visited** (up to 20 retained; visit history is persisted in jing-tui defaults and survives restarts), across workspaces; display order is fixed: workspaces sorted by display name ascending (case-insensitive; same name ordered by cwd path), and within the same workspace by creation time descending (new→old); the current session keeps the `[current]` marker but is not pinned to the top. Sessions never visited are not listed; archived sessions do not appear in the list or quick switching (except the current session), and after unarchiving they reappear while visit history is retained. When the input box is empty, no overlay is open, and there are no pending images, `tab` / `shift+tab` quickly switch to the next / previous session in this fixed order (skipping the current session and wrapping at the ends), going through the same switch transaction as `/resume`.

Every row in the four `/bg` tabs is preceded by a static status dot (`/resume` session rows use the same green / yellow / red set): green = last turn normally `completed`; yellow = working (session / job running, Team `in_progress`, subagent running) or queued / not started (e.g. Team `pending`); red = cancelled / interrupted / errored or other abnormal end (including `blocked`, `max-tokens`, job `killed` / `failed` / `interrupted`); empty column = never ran, has no result, or is a cold session not in this process. No yellow dot blinks. The `/bg` workspace dot takes the worst status among child sessions (red > yellow > green). The dock's second-line `jobs(...)` counts jobs in the current process registry: completed green, running / stopping yellow, failed / killed red; the registry is empty after owner dispose or process restart, so history only remains in `/bg` and does not light up the dock. `subagents(...)` likewise uses results from this process's `SessionStatusStore`: completed / failed stay green / red while the session is alive, and after restart cold subagents have no status so the group is hidden. The dock recalculates after job registered / stopping / settled / removed events, not relying on turn status transitions and not recalculating on output / progress events. Session status is pushed live by in-process `agent/status` and `session/event`; jobs / subagents / team re-read the current tab every second while running rows exist and stop polling after they end. Sessions in other DSH processes do not show live status.

`/tree` opens the current session tree: by default it shows only user input and model output; `→` expands that turn's thinking / tools / notices and `←` collapses them; `enter` jumps to the transcript, first expanding the target if it is collapsed by a step group, tool body, or thinking body. The tree is a snapshot at open time, does not refresh live, and does not show forks/branches.

`/model` selects both model and reasoning effort; models with reasoning levels require choosing a concrete effort, and no `default` option is offered. The model global default **has no initial value**: until first use the deployment default model runs, and only after selecting model+effort once is the global default written and marked `(default)`. The status bar's first line shows `workspace · session · git branch` on the left (workspace in the theme's blue) and `permission · preset` on the right, and the second line shows `model · effort · ctx · tok/s`; `ctx` shows context usage, and `tok/s` is estimated in real time from the last 2-second window while streaming; once a rate is produced within a session the last valid value is retained (pause and turn changes do not clear it), and it resets to `-- tok/s` after switching or re-entering the session. effort shows the actually effective value (when the user has not pinned one, the model adapter's default is used for display only and not written as the default).

### Global Defaults

`preset`, `permission`, and `model+effort` all have global defaults, and new sessions are created with the default values:

- In the `/preset` and `/permission` lists, `[current]` indicates the current session value and `(default)` the global default; enter applies to the current session, and shift+enter sets it as the global default (without changing the current session).
- Initial defaults are preset `standard` and permission `workspace-write`; both are persisted in `$DSH_HOME/dsh-jing-tui.defaults.json` (default `~/.dsh/dsh-jing-tui.defaults.json`). Multiple processes share this file: writes re-read under a cross-process file lock and merge by field (preserving unknown top-level fields and nested `settings` fields), then atomically replace via a unique temporary file; concurrent writes to different fields are both preserved, and concurrent writes to the same field go to the last lock acquirer; lock timeouts/stale locks recover, and write failures only show a hint.
- `steps view` / `thinking view` / `tools view` live in the `settings` field of the same file: `steps view` starts as `afterTurn`, and the two view settings start as `fold`; `/settings`, `ctrl+e` (temporary), `ctrl+t` / `ctrl+o`, and temporary overrides produced by clicking header lines share this display state; per-item click overrides are not persisted and are cleared when global settings change or sessions switch.
- `send while running` lives in the same `settings` field, initially `interject`; `queue` is optional. It only affects submissions while the Agent is running; when idle they still send as a normal turn.
- `model+effort` uses DSH's global default model setting but has no initial default; choosing a model requires choosing an effort, and the choice becomes the default; afterward the model list and effort step mark `(default)`.

### Permission Presets

`/permission` opens the permission list: the primary entry is marked `[current]` and the global default entry `(default)`; enter applies, shift+enter sets the default. Only the experimental `auto` shows an additional risk confirmation and cannot be set as default (it applies only to the current session); `danger-full-access` takes effect directly. `/permission <preset>` switches directly without another confirmation. Permission presets are grouped by deployment configuration (sandbox mode + approval policy), and jing-tui only reads the catalog published by the DSH permission service; when the service is absent it falls back to the remote `/permission` command.

### Agent Presets

Four built-in official DSH presets: Standard (`standard`), PTC (`ptc`), Minimal (`minimal`), and Creator (`cordis`). New sessions assemble with the global default (initially `standard`); `/preset` opens the list, marking the current assembled preset `[current]` and the global default `(default)`; enter switches the current session, shift+enter sets the default; presets that fail to assemble can still be focused with the cursor and show the reason in the bottom hint bar, but cannot be confirmed with Enter. Switching is only allowed before the session's first turn starts; after conversation has begun the list remains viewable but not selectable, and shift+enter can still change the default; run `/new` first to apply it to the current session.

#### Custom Presets

User presets live in `$DSH_HOME/.agent-presets/<id>/` (default `~/.dsh/.agent-presets/<id>/`), and the id may contain only lowercase letters, digits, and hyphens:

```
~/.dsh/.agent-presets/my-mode/
├── preset.yml          # display metadata
└── agent.cordis.yml    # Cordis entry list (top-level array)
```

`preset.yml` fields are optional, but at least `name` is recommended:

```yaml
name: My mode
description: What this mode is for.
order: 10
```

`agent.cordis.yml` is a Cordis entry list, not a patch; each line is one plugin declaration, and `!!js` expressions are allowed:

```yaml
- id: persona
  name: '@deepseek-ai/dsh-persona'
  config:
    prefix: You are a coding agent.
- id: tool-fs
  name: '@deepseek-ai/dsh-tool-fs'
```

When a user directory has the same id as a built-in preset, the user directory takes precedence (for example `~/.dsh/.agent-presets/standard/` overrides built-in Standard). Preset lines resolve from the host DSH installation directory, so `name` can simply be the `@deepseek-ai/*` package name; jing-tui does not install a second copy of DSH packages. `!!js` expressions in user directories are executed under the local configuration trust model, so only place files you trust there.

#### Syncing with Upstream Preset Data

`presets/<id>/agent.cordis.yml` is extracted verbatim from `config.plugins` in `dsh-web-app/presets/<id>.patch.yml` of the local DSH installation (current target DSH `0.2.2-rc.5`). After upgrading DSH, regenerate it and review the diff using the following steps:

```sh
INST="$(npm root -g)/@deepseek-ai/dsh" node --input-type=module -e '
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
const require = createRequire(process.env.INST + "/package.json")
const yaml = await import(require.resolve("js-yaml"))
const { entryListSchema } = await import(require.resolve("@deepseek-ai/cordis-plugin-include"))
const id = process.argv[1]
const patch = yaml.load(readFileSync(`${process.env.INST}/node_modules/@deepseek-ai/dsh-web-app/presets/${id}.patch.yml`, "utf8"), { schema: entryListSchema })
process.stdout.write(yaml.dump(patch[0].insert[0].config.plugins, { schema: entryListSchema, noRefs: true, lineWidth: -1 }))
' standard
```

Write the output over `presets/standard/agent.cordis.yml` (keeping the source comment at the top of the file), then repeat for `ptc` / `minimal` / `cordis`. The English names and descriptions in `preset.yml` come from entries such as `presetStandardName` in `dsh-client-ui-agent-preset/src/client/locales.ts`. After verifying, run `npm run typecheck && npm test`.

### `@` File Completion

Type `@` at the start of a token, then keep typing as the query; `↑/↓` select, `tab` / `enter` accept, and `esc` closes. Only relative paths are inserted, without reading file contents; accepting a file automatically adds a space, while a directory appends `/` and immediately expands the next level; pressing `tab` on an `@` token also retriggers completion. The list returns all matches in the current directory or from search (bounded by DSH service limits), and scrolls with `↑` / `↓` when exceeding visible lines. Ignore rules are respected and hidden files are hidden by default; `alt+h` switches to include hidden and ignored paths. Directory listing itself does not apply ignore filtering; typed paths are searched with ignore rules. Pure-whitespace tokens like `@ ` are treated as plain text and do not trigger search. Data comes from the `workspaceFiles` service mounted by this bundle (`@deepseek-ai/dsh-api-workspace-files`); when a mixed profile already mounts the official `workspace-files` row, that row is reused. If the service becomes ready after App construction, completion automatically recovers once the service is available rather than staying degraded for the whole session.

### Syntax Highlighting

Fenced code blocks are highlighted by language: TypeScript / JavaScript / JSON / Python / Go / Rust / Bash / SQL / Markdown / YAML / HTML / CSS, plus diff. Unknown languages fall back to plain monospaced text; highlighting changes only color and not visible width.

## Uninstall

Remove `dsh-jing-tui` from the profile's dependencies and delete the same-named entry from `dsh.profile.bundles`, then remove the package from that profile's lock / `node_modules`. If the global launcher was installed, remove it separately with `npm uninstall -g dsh-jing-tui`. The TUI does not modify DSH source and leaves no patches behind.

## Boundaries

Does not do regular / inline modes, multiple windows, multiple root sessions in parallel, Mermaid / LaTeX, voice, physical session deletion or moving sessions across workspaces, rewind / export, `!` shell, startup animation, a third-party TUI plugin API, or multi-backend login. See [`docs/feature-catalog/`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md) for the complete behavior baseline and architecture summary, and [`docs/visual-style-guide/`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/README.md) for the visual style guide.

## Quality Baseline (P0, 2026-12-19)

- Baseline starting point: initial HEAD `ae8c2a2` (before P0 implementation; SPEC commit is `7cb6d5a`); verification environment Node `v24.22.3`, npm `12.2.3`, DSH `0.2.2-rc.5`, pi-tui `1.6.1`.
- Before P0: `npm run typecheck` covered only `src`; `npm test` had 1,106 cases (1,105 pass / 1 skip), with 7 YAML `!!js` warnings and 1 `MaxListenersExceededWarning`; strict type checking of tests/scripts had 140 errors (36 test files); `dist` contained stale `ui/hint-bar`, and `dist/dsh/runtime.js` depended at runtime on undeclared host packages; the lockfile pointed to a mirror; there was no lint/format/CI.
- After P0: `npm run typecheck` covers `src`, `test`, and `scripts` and is all green; `npm test` has 1,125 cases all green (0 fail / 0 skip / no unexpected warnings); `npm run lint`, `npm run format:check`, `npm run arch:check`, and `npm run pack:check` are all green (minimal-dependency resolution passes after tarball extraction); `npm ci` is reproducible from the official registry; `dist/**/*.js` has no static host package imports; the support matrix is unified as Node `>=24.9.0` with verified DSH `0.2.2-rc.5`.
## Quality Baseline (P1, 2026-12-19)

- After P1: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run arch:check`, and `npm run pack:check` are all green; `npm test` has 1,206 cases (1,206 pass / 0 fail / 0 skip, about 8.4 seconds), with no unexpected warnings.
- Reliability additions: shell-first rendering plus a single 10-second startup budget counted from apply, hard gates only on `agents`/`agentLoop` with an optional-capability degradation matrix, activation generations and terminal/stderr ownership leases, unified App teardown and idempotent shutdown, conservative parking on job anomalies, external text sanitization in shared overlays, Provider/credential boundary fixes, in-lock merge for defaults across processes, pure cwd decisions for new sessions across five entry points, retention of startup typeahead with submission disabled, preset-host cancellation and fiber cleanup, and injectable contract tests for clipboard backends.

- Biome rules are exempted by scope: `test/**` disables `noNonNullAssertion` (legacy test assertions) and `noAdjacentSpacesInRegex` (tests asserting alignment spaces); `src/**` and `test/**` disable `noControlCharactersInRegex` (terminal control sequence parsing and ANSI assertion domain); `scripts/**` is unaffected by these exemptions.

## Quality Baseline (P5, 2026-12-20)

- After P5: `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run arch:check`, and `npm run pack:check` all exit with code 0; `npm test` has 1,491 cases all passing (0 fail / 0 skip / 0 cancel / 0 todo, about 7.4 seconds), with no unexpected warnings. Verification environment Node `v24.22.3`, npm `12.2.3`, DSH `0.2.2-rc.5`, pi-tui `1.6.1`.
- Test organization: headless e2e is split by domain into `app-e2e-core/models/background/media` (62 journeys total) sharing `test/harness/app-harness.ts`; L6 benchmarks moved to `test/l6/` (`npm run test:bench`), and default tests do not include live/L6/bench, network, real terminals, or local absolute path dependencies.
- pi-tui private protocols/methods are centralized in `src/ui/runtime/pi-tui-compat.ts` (capability probing + diagnostic degradation) and statically guarded by `npm run arch:check`; see [`Feature Catalog`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/15-architecture-and-maintenance-summary.md) §15 for the architecture and ownership summary.
- Opt-in real runs: `DSH_TUI_REAL_DSH=1 npm run test:contract` and `DSH_TUI_PTY_SMOKE=1 npm run test:smoke` passed locally (isolated `DSH_HOME`, temporary profile, tmux 3.8) and were not run on remote GitHub Actions; Provider live network tests remain opt-in and were not run in this round. `.github/workflows/smoke.yml` runs these two entry points on push/pull_request and manual triggers.

## Quality Baseline (2026-12-21 Architecture Review Fixes)

- Default gate all green: `typecheck`, `lint`, `format:check`, `arch:check`, and `pack:check` exit with code 0; `npm test` has 1,564 cases all passing (0 fail / 0 skip / no unexpected warnings), and the real DSH contract and profile/PTY smoke tests each passed 1 item locally.
- Fixes cover external clipboard/overlay marker security boundaries, Provider rollback CAS/known secret set sanitization/live logout, borrowed session and overlapping activation/late handle ownership, workspace attach backgrounding, chunked hydration yields, Windows reclamation fail-closed, platform locks/quarantine, packaging dynamic allowlist, and CI gates.

## Manual Acceptance Checklist

Automated tests cover rendering and resize at 80×24 / 120×40, but the following items require execution in a real terminal and recording:

1. Resize inside `tmux`: 10 times each between 80×24 ↔ 120×40, confirming focus and input are not lost.
2. Real IME: Chinese composition input for `@file` and normal messages, confirming no dropped characters and no accidental sends.
3. 2-hour soak: 3 subagents + multiple tool calls + `/model` switching, observing input echo, RSS, and exit restoration.

## Development

```sh
npm ci
npm run build
npm run typecheck
npm test
npm run lint
npm run format:check
npm run arch:check
npm run pack:check
```

See [`Feature Catalog`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/README.md) for the project overview, complete behavior baseline, and architecture summary, and [`Visual Style Guide`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/visual-style-guide/README.md) for the visual style guide.

`npm run clean` empties `dist`; `npm run prepack` automatically runs clean+build before packing; `npm run pack:check` validates `dist` external import classification, the tarball file list, and stale artifacts, and extracts the tarball to resolve all runtime imports in a minimal-dependency environment. `npm test` is offline by default and rejects unexpected runtime warnings (listener leaks, YAML parsing warnings, etc.).

Tests use a fake Terminal and fake DSH services, requiring no real terminal, real model, or network. Default `npm test` discovers only top-level `test/*.test.ts` and does not include `test/live/**`, `test/l6/**`, or bench scripts. Standalone entry points on demand:

```sh
# L6 wall-clock/memory trends (not a default gate)
npm run test:bench
npx tsx scripts/bench-resume.ts --synthetic 1000

# opt-in real DSH host contract (requires installed dsh 0.2.2-rc.5 and a prior build)
DSH_TUI_REAL_DSH=1 npm run test:contract

# opt-in real profile/PTY startup-exit smoke test (requires dsh, tmux, and build artifacts; uses an isolated DSH_HOME)
DSH_TUI_PTY_SMOKE=1 npm run test:smoke

# run explicitly when network verification of Provider endpoints is needed (30-second timeout; sends no request if opt-in is disabled or the key is empty)
DSH_TUI_PROVIDER_LIVE=1 DEEPSEEK_API_KEY=... npm run test:live
```

`test:contract`/`test:smoke` are explicitly skipped when the corresponding environment variables are not set, do not access the network, and do not start real terminals or profiles; when enabled, missing prerequisite tools fail clearly. See [`Feature Catalog`](https://github.com/DogeMassaji/dsh-jing-tui/blob/main/docs/feature-catalog/15-architecture-and-maintenance-summary.md) §15.4 for verified Node/DSH/pi-tui combinations and upgrade checks.

### Cleaning Up Historical Empty Sessions

Older versions immediately wrote a zero-turn session to disk on startup and `/new`. When cleanup is needed, run (dry-run by default, listing only without deleting):

```sh
npm run prune -- --dry-run
npm run prune -- --yes
```

`--cwd <path>` specifies the workspace (defaults to the current directory), and `--all` scans all workspaces. Named sessions, sessions with messages/turns, subagents, additional files in the directory, a held write lock, or that cannot be confirmed are skipped; the script is provided only with the repository and is not published with the npm package.

## License

[MIT](LICENSE)
