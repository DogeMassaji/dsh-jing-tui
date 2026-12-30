# 6. Terminology, Casing, and Copy

[← Back to index](README.md)

## 6.1 Keyboard Hints

**Canonical form**:

- All key notations are lowercase, including modifiers, named keys, and bare letter keys; no spaces within combinations, always use `+`.
- Modifier combinations: `ctrl+o`, `ctrl+t`, `ctrl+e`, `ctrl+l`, `ctrl+z`, `ctrl+c`, `ctrl+d`, `ctrl+v`, `ctrl+j`, `ctrl+x`, `ctrl+n`, `ctrl+r`, `ctrl+p`, `ctrl+u`, `ctrl+a`, `ctrl+k`, `ctrl+end`, `shift+tab`, `shift+enter`, `alt+h`, `alt+n`, `alt+d`, `alt+a`, `alt+v`.
- Named keys: `enter`, `esc`, `tab`, `space`, `backspace`, `delete`, `home`, `end`, `pgup`, `pgdn`. Do not use full names such as `escape`, `pageup`, `pagedown`, `return`.
- Arrow keys: `↑/↓`, `←/→` (no spaces).
- Bare letter keys are also lowercase without modifiers, such as `d` (delete), `k` (kill), `o` (open URL); casing is no longer used to distinguish bare keys from combinations.
- Use a space between key and action: `enter select`, `esc close`; separate multiple "key + action" pairs with ` · `; use `/` for multiple keys with the same action: `backspace/delete remove`, `shift+tab/esc back`.
- Unified action vocabulary: `select` (move the list cursor), `move` (move in trees/scroll), `change` (change a value left/right), `apply` (take effect immediately and close), `toggle` (check/toggle), `confirm` (confirm a dialog/destructive action), `save` (save text/persist), `next` (enter the next step), `open` (open a session/URL), `back` (go back one step), `cancel` (cancel the flow), `close` (close a read-only view/modal), `switch` (tab switching may use `switch`, but do not use `change` on the same button), `remove` (remove), `kill` (stop a background job, distinguished from `stop` as below).
- **Avoid mixing synonyms**:
  - For `/preset` and `/permission`, `enter` is always written `enter apply` (no longer `switch` in one place and `apply` in another).
  - Delete confirmation is always `enter confirm · esc cancel`.
  - Text input submission: rename/path uses `enter save` / `enter register` (according to the business verb), and API keys use `enter save`; do not mix `submit` and `save` in the same context.
  - Going back one step is always `esc back`; cancelling the entire flow is always `esc cancel`; closing a read-only view is always `esc close`.
  - Stopping background jobs/subagents: the hint copy and the action use the same verb; `kill` is the key name bound to a single row, while prose prefers `stop` (except in key hints).

All key names in key hints are uniformly lowercase (such as `ctrl+o`, `ctrl+t`, `ctrl+c`, `ctrl+d`, `backspace/delete`, `ctrl+x`, `o`), without mixing cases.

## 6.2 Casing and Punctuation

- **sentence case**: modal titles, buttons, options, tabs, field names, the first sentence of notices, and command descriptions. For example `Model and reasoning`, `Resume session`, `Reasoning effort`, `Allow once`, `New workspace`, `Background`; the `Workspace`, `Jobs`, `Subagents`, and `Team` tabs also uniformly capitalize the first letter.
- **Fixed lowercase terms**: status words (`running`, `ok`, `failed`, `rejected`, `cancelled`, `pending`, `completed`, `interrupted`), label terms (`[current]`, `[archived]`, `(default)`, `(untitled)`, `(unregistered)`), `turn` in `turn N`, and external identifiers such as keys/paths/model ids remain as-is. The `You` / `Assistant` badges always capitalize the first letter.
- **Brand and product names**: `DSH`, `DeepSeek`, `DeepSeek Harness`, `dsh-jing-tui`, `pi-tui`, and `Agent Teams` follow their official spellings; command names `/new`, `/model`, etc. remain lowercase.
- **Ellipsis**: UI truncation and unfinished/in-progress copy uniformly use `…` (`Thinking…`, `Loading…`; `Copy failed` has no ellipsis; `key=value…` also uses `…`). Do not use ASCII `...` anymore; the only exception is user input or code content itself.
- **Separators**: parallel information uses ` · `; primary element and description use ` — `; key-value pairs use `: ` (`Tool: bash`, `label: value`); in shortcut hints, keys and actions use a space; after exclamation/question marks follow English sentence-start rules.
- **Quotation marks**: name references use curly quotes `“…”` (`Session renamed to “x”.`); code/paths/keys are not quoted, and keys use inline-code-style uppercase.
- **Periods**: titles, buttons, options, hint bars, and labels have no period; complete notice/error sentences have a period; keep the colon and space before `{reason}` at the end of error sentences.
- **Error phrasing**: action failures uniformly use `Could not <verb>: <reason>` (such as `Could not save the setting: …`, `Could not load sessions: …`); status results still use `failed` (`Turn failed: …` may remain as a turn-result summary). Do not use all three forms `X failed: reason`, `Failed to X: reason`, and `Could not X: reason` at the same time.

## 6.3 Glossary

| Adopt | Meaning / English UI | Do not mix with | Notes |
|---|---|---|---|
| session | session | conversation, chat | Use `Untitled session` only in full sentences/titles; use `(untitled)` as the list placeholder |
| workspace | workspace | project, folder, directory | Use `(unregistered)` for unregistered directories; do not call it a "temporary workspace" |
| provider | Provider configuration/provider | route (UI copy) | route is only an identifier/internal field; the UI title uses `Provider`, inline `route — Display name` |
| model | model | — | `provider/model` is the id form; keep the slash |
| reasoning effort | reasoning effort; title `Reasoning effort` | effort may be used as a short hint/status bar label | Use the full name in modal titles and descriptions; key hints/status bar fields may abbreviate to `effort` |
| preset | Agent preset/composite preset | mode | Where ambiguous, write `Agent preset` or `Permission preset`; do not use `preset` alone to refer to both |
| permission preset | permission preset | permission mode | Title `Permission preset`; status bar field value is an id (such as `workspace-write`) |
| turn | turn | round, step | UI `turn N`, `after turn` |
| step | step (tool call or thinking block) | — | Step group collapse row `Show steps` / `Hide steps` |
| tool / tool card | tool / tool card | action | Tool status words remain lowercase |
| thinking | thinking (block) | reasoning (UI title) | UI label `Thinking…`; documentation may call it a thinking block |
| notice | notice/hint line | toast, log | Traceable record within the session; one-off floating feedback is not written into the session |
| transcript | transcript area | conversation, log | Documentation term; does not necessarily need to appear in the UI |
| dock / composer | bottom input area (Working + attachments + editor + status bar) | footer | A modal replaces the composer when open |
| modal | modal (within dock) | dialog, popup, window | Small confirmations are also modals; implementation has no border box |
| hint | hint bar/operation hint | helper | Muted, located at the bottom of a modal or to the right of the Working row |
| status bar | status bar | footer | Two lines, shows currently active state, no shortcuts |
| background view | background view | tasks, task board | Tabs `Workspace` / `Jobs` / `Subagents` / `Team` |
| background job | background job | task | `jobs` tab; `team` is an Agent Teams task, call it separately |
| subagent | subagent | sub-agent | Status dots match the list |
| current | effective value in the current session | active, selected | Tag `[current]`; "active provider" uses `active`, do not confuse it with current |
| default | globally persisted default | default value (generic) | Tag `(default)` |
| selected / focus | item under the cursor | active, current | Use only the selected style; do not write it into UI copy |
| pending / queued | pending / queued | waiting | In-flight submissions use `Interjection` / `Queued` labels; status word `pending` |
| failed / rejected / cancelled / interrupted | failed / rejected / cancelled / interrupted | stopped (turn end only) | Tool status and turn end each stay consistent |
| archive / unpin / pin | archive / unpin / pin | delete | Archiving only hides the session and does not delete logs; do not write delete in the UI |

---

