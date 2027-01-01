# 9. Models, Providers, and Accounts

[← Back to index](README.md)

## 9.1 `/model`: Models and Reasoning Effort

- `/model` opens the `Model and reasoning` overlay, listing all provider/model combinations in the DSH model catalog:
  - Each row's identity is `provider/model · model display name`, without additionally showing context window or effort;
  - The model used by the current session is marked `[current]`, and the global default where the user fixed model + effort is marked `(default)`; on first use there is no `(default)`;
  - The input box filters by provider, provider name, model id, or display name; `↑` / `↓`, `PgUp` / `PgDn`, and `(n/N)` page, `Enter` proceeds to the next step, `Esc` cancels.
- After choosing a model, it enters the second step `Reasoning effort · provider/model`:
  - Models that support reasoning efforts list the model's available efforts, and a concrete effort must be explicitly selected;
  - The initial cursor prefers the effort recorded by the current session for that model, then the model's declared default effort, then the first item;
  - The effort recorded by the current session for that model is marked `[current]`, and the global default item is marked `(default)`; `↑` / `↓` select, `Enter` applies, `Esc` returns to the model list (within `/provider`'s "Choose model" entry, `Esc` returns to the provider list);
  - Models without reasoning levels apply directly on `Enter` without entering the second step.
- Applying model + effort (main session):
  - Immediately updates the current session's model and effort, and refreshes the status bar synchronously;
  - Also writes the DSH global default model (for future new sessions);
  - If the current session is running, the current turn is not interrupted, and the status bar shows `next request` next to the model; the marker disappears after the next request uses the new model;
  - If the selection is exactly the same as the current selection, close directly without modification; application or save failures show a notice and retain the original model.
- In an entered subagent conversation (live or cold continuable snapshot), `/model` and `/provider`'s Choose model entry apply the selection only to the child session through the host's `subagents.selectModelByUser` and do not write the DSH global default model; the status bar, reasoning effort display, and model picker `[current]` marker reflect the child's selection, a running child shows `next request`, and a failed selection keeps the previous model and effort and shows a notice.
- Loading, empty, unavailable, or error states of the model catalog display corresponding statuses; the model catalog automatically invalidates and reloads after provider changes.
- `/provider`'s "Choose model" entry reuses this overlay but lists only models of the selected provider.

## 9.2 `/effort`: Current Model Reasoning Effort

- `/effort` directly lists the reasoning efforts available for the current model, with the currently effective item marked `[current]` and the global default item marked `(default)`; `↑` / `↓` select, `Enter` applies, `Esc` cancels.
- For the main session, it only changes effort, not provider/model; after successful application it immediately updates the current session and writes the DSH global default model (while retaining the current provider/model).
- In an entered subagent conversation, `/effort` commits the route through the host's `subagents.selectModelByUser` for the child session only, does not write the DSH global default model, updates the child's status bar and effort `[current]` marker (showing `next request` while the child is running), and on failure keeps the previous effort and shows a notice; for the main session, `/effort` continues to update the DSH global default model.
- When there is no current model it prompts to choose one with `/model` first; when the current model has no reasoning levels it shows `This model has no reasoning efforts.`; when the catalog is unavailable or saving fails it shows a notice.

## 9.3 `/provider`: Provider Management

`/provider` opens the `Provider` management view (when the service is available), supporting viewing and managing routes, credentials, custom endpoints, models, and accounts.

**List**

- Merges and displays all active, configurable (catalog or declared), and unconfigured routes, with each route appearing on only one row; a route is shown even if it exists only in the active list.
- The left column of each row shows the active green dot, `<route>` (`route — displayName` when the display name differs), and status labels; the right column right-aligns credential/auth status values:
  - The route currently used by the session is marked `[current]`; the global default route is marked `(default)`;
  - When the adapter reports a configuration error it is marked `[error]` (`error` color), with the error reason shown in the bottom description area;
  - Active is expressed with a green status dot, no longer showing text category labels such as `active` / `catalog` / `custom`;
  - Credential status values: `key: env` (environment variable source and configured), `env`, `configured`, `signed in`, `needs key`, `not configured`; the environment variable name is explained in the focus hint area.
- The top of the list always provides `+ Add provider…` (only when writable and relevant capabilities are available, otherwise shows a read-only explanation); typing filters by route, display name, status text, and error message; `↑` / `↓`, `PgUp` / `PgDn`, `(n/N)` page, `Enter` opens the action menu, `Esc` closes.
- The list and statuses auto-refresh on credential, account authorization, settings changes, and model catalog events; closing and reopening also re-reads.

**route action menu**

After selecting a route, actions are shown based on capabilities:

- `Choose model…` (active and model catalog available): opens the model+effort selection for that route only;
- `Edit provider…` (when editable fields exist): enters the edit flow; disabled with a reason when settings or credentials are read-only;
- `Sign in…` / `Sign in again…` (when that route has an available account authorization flow); if that flow is currently signing in, changed to `Cancel sign-in`, offering only cancellation; disabled with a reason when authorization capability is missing;
- `Sign out` (when that flow has configured credentials): deletes the saved account record;
- If the host provides the DeepSeek account service and that route corresponds to the account: shows `Sign out of DeepSeek account` when credentials are stored; shows `Sign in to DeepSeek account` when not signed in, and selecting it prompts to complete sign-in in Web / DSH (the TUI does not pop up a browser callback flow).

**Adding a Provider (`+ Add provider…`)**

A step-by-step wizard, one question and one answer per step, cancellable at any time with `Esc`:

1. **Mode**:
   - `Catalog provider`: choose from installed catalog routes that are not yet enabled and unconfigured;
   - `Custom endpoint`: declare a new OpenAI-compatible / Anthropic-compatible endpoint (disabled when no adapter namespace is available);
   - `Account sign-in`: proceed to the account sign-in selector.
2. **Route and name**:
   - Catalog chooses a specific unconfigured route; Custom manually enters a route id, which must start with a lowercase letter, contain only lowercase letters, digits, and single hyphens, be at most 64 characters long, and not duplicate an existing route name;
   - Display name is optional; newlines/control characters are rejected; leaving it empty uses the route id as the display name.
3. **API Key**:
   - Derives the credential reference name from the route (uppercase route + `_API_KEY`, e.g. `my-gateway` → `MY_GATEWAY_API_KEY`);
   - Options based on current credential status: use environment credential (when an env source exists), use existing saved credential (when present and non-env), enter/replace API key, skip (catalog route uses env/ambient auth), or declare no auth needed (custom route);
   - Entering a new key uses a masked input box: each typed character shows only one dot, without showing the plaintext, entering history, or echoing to the terminal; before submission it trims leading/trailing whitespace and validates non-empty, no control characters, at most 8 KiB; paste is supported.
4. **Endpoint and protocol**:
   - Custom routes must fill in a base URL; catalog routes may leave it empty to use the catalog default endpoint, or enter an override;
   - Only `http://` / `https://` are allowed; URLs with username/password, fragments, or non-http(s) protocols are rejected; non-loopback `http://` gives a security warning;
   - Custom routes must select a wire protocol: `openai-completions`, `openai-responses`, or `anthropic-messages`; catalog routes leave it empty to inherit the catalog protocol.
5. **Models**:
   - Can choose `Discover models from endpoint` or `Enter models manually`;
   - Auto-discovery uses the endpoint, protocol, and key from the current draft (the draft key exists only in memory and is never written to disk), times out after about 15 seconds, and is cancellable; on success enters a multi-select list (supports search, `Space` toggle, `Enter` confirm, `PgUp` / `PgDn`); empty results, failures, timeouts, or cancellation all show the reason and switch to manual input;
   - Manual input separates multiple model ids by commas or newlines, automatically trims and deduplicates, rejects empty values and control characters; at least one model is required;
   - If a catalog route selects all catalog models, `models` is not written (continuing to use the full catalog); when only a subset is selected, the selected ids are written; custom routes must select at least one model.
6. **Review (confirmation page)**:
   - Shows route, display name, endpoint, protocol, model count (or `all`), credential source (`stored` / `env` / `ambient` / `none`), without showing any fragment of the key;
   - Lists warnings (non-loopback http, overriding environment variable credentials, custom route without auth configured, etc.);
   - `Enter` saves, `Esc` cancels.
7. **Writing and failure handling**:
   - When a new key needs to be written, write the credential first, then write the route profile fields to DSH settings; the profile writes only fields declared this time (`displayName`, `baseURL`, `api`, `apiKeyEnv`, `models`);
   - If profile writing fails, roll back the newly created key or restore the replaced old key as appropriate; shared credentials are not accidentally deleted; when rollback is impossible (e.g. env source or old value unreadable), clearly warn "provider was not saved, but credentials may have changed";
   - When settings are modified concurrently by another window (revision conflict), do not retry automatically; prompt to reopen Provider and redo;
   - When settings are read-only, disable writing and explain; after successful save, clear the draft key, refresh the Provider list and model catalog, and show `<route> saved.`.

**Editing a Provider**

Full editing is provided only for profile-type pi-ai routes; native routes only offer the API key action when they have `apiKeyEnv` configured. The edit menu includes:

- `API key`:
  - Choose keep current key / keep environment credential / replace key (masked input) / remove API key;
  - Environment source is read-only by default; explicitly choosing replace writes a saved key and warns that the environment variable is no longer the actual source;
  - If the same credential reference is shared by other routes: removal is prohibited with the sharing routes listed; replacing requires a second confirmation for the shared reference;
  - Only the credential is removed; the route profile is not deleted.
- `Base URL` (custom declared routes only): revalidate and save; when editing, prefills the original endpoint (retaining `?query`), and only masks it in warnings/hints by omitting the query.
- `Protocol` (custom declared routes only): reselect among the three protocols.
- `Models`: can re-discover automatically or enter manually; the multi-select list preserves current models and discovery results, unknown fields of existing model ids are preserved as-is, and newly added models write only `{ id }`; selecting all models restores use of the full catalog.
- `Display name`: modify the display name; leaving it empty clears `displayName` and falls back to the route id.
- `Delete provider` / `Reset to inherited`:
  - If the route is also configured in the underlying (base) settings, the menu shows `Reset to inherited`: after confirmation only the user-layer override is removed, the underlying configuration remains effective and active, and credential cleanup is not involved;
  - Otherwise it shows `Delete provider`: after delete confirmation it proceeds to credential cleanup choices — default `Keep credentials`, optionally also removing the API key, also removing the account record, or both; shared API key references require extra confirmation; when actually saving, first remove the route profile from settings, then perform the chosen credential cleanup; cleanup failure only gives a warning and does not roll back the completed profile deletion.
- All edits modify only the target fields, preserving unknown fields (headers, timeout, retry, image budgets, etc.) as-is; read-only settings, revision conflicts, and credential write failures all have clear messages; all error messages are sanitized and never show keys/tokens.

## 9.4 `/login` and `/logout`: Account Sign-in and Sign-out

**`/login`**

- Opens the `Sign in` selector, listing account authorization flows provided by the host:
  - Each item shows the flow name, corresponding route, and status: in progress / signed in / not signed in;
  - Also lists the `DeepSeek account` item (when provided by the host), showing signed-in status or guiding to Web / DSH sign-in; when signed in, selecting it only shows the signed-in status.
- Selecting a normal flow:
  - If that flow already has an in-flight authorization attempt, only the `Cancel sign-in` item is offered; confirming requests cancellation and shows `Sign-in cancellation requested.`, without starting a duplicate attempt;
  - Otherwise select a sign-in method (method list comes from the host) and enter the authorization overlay.
- Authorization overlay:
  - Title `Sign in — <flow>`, showing `Waiting for the authorization flow…` while waiting;
  - Messages, URLs, and one-time codes sent by the host are displayed in the overlay; when a URL exists, press `o` to try opening it in the system browser (failure does not affect the flow, and the URL remains displayed);
  - `Esc` or `Ctrl+C` cancels authorization, returning a cancellation hint instead of a system error;
  - The authorization flow may require: plaintext text input, masked secret input, two-choice/multi-choice selection; completed with the text input overlay, masked input overlay, and selection overlay respectively; cancelling a step cancels the entire authorization;
  - Success: refreshes Providers and model catalog, and shows `Signed in to <label>.`; for catalog routes that do not yet have a profile, writes a minimal profile to enable that route; if writing the minimal profile fails, clearly shows `Signed in, but the provider is not enabled yet.` and the reason;
  - Failure: shows only the sanitized failure reason, never writing tokens, device codes, or code verifiers to logs or the transcript.
- When no flows are available it shows `No account sign-in flows are available.`.

**`/logout`**

- Opens the `Sign out` selector, listing normal account flows that are signed in or currently signing in, as well as the signed-in DeepSeek account (if any).
- After selecting a normal flow:
  - If that flow is signing in, cancel authorization first and wait for cancellation to settle, then delete its saved OAuth record; if waiting times out or fails, do not delete the record and report the reason;
  - Deletes only the saved account credential record; does not delete the route profile, and does not claim to have performed remote token revocation;
  - Shows `Signed out of <label>.`; if the current session is using a model from that provider, additionally warns that the next request will fail and does not automatically switch models.
- After selecting the DeepSeek account: calls the host account sign-out and clears local DeepSeek account credentials; success shows `Signed out of the DeepSeek account.`; when the current model uses that account it likewise warns that the next request will fail.
- When there are no accounts to sign out it shows `No signed-in accounts to sign out.`; when the service is unavailable it shows the corresponding degraded hint.
- Sign-in/sign-out both refresh the Provider list and model catalog cache; related window events also trigger automatic refresh.

---
