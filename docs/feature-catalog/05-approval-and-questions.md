# 5. Approval and Questions

[← Back to index](README.md)

## 5.1 Approval

- When DSH initiates a tool approval, the dock opens an approval modal showing:
  - title `Confirmation needed`;
  - the tool requesting approval `Tool: {tool}`;
  - optional reason `Reason: {reason}` (truncated to the line budget and suffixed with `…` when too long);
  - two options `Allow once` and `Deny`.
- Controls: `←` / `→` switch between options, `Enter` confirms the current option, `Esc` cancels (returns a cancelled result), and `Ctrl+C` also cancels; while the overlay is open the input box and status bar yield, and approval leaves no extra record in the transcript.
- The approval result is passed back to the Agent as-is: allow once, deny, or cancel.
- When a session switches or exits, pending approvals belonging to the old session are cancelled and are not attached to the new session.

## 5.2 Question

- When DSH initiates a user question, the dock opens a question modal titled `Question current/total`, showing one question at a time and advancing step by step.
- Each question may contain:
  - optional `header`, question body, and supplementary `detail`;
  - a set of options (single-select or multi-select), each showing a label and optional description;
  - always an embedded "custom answer" entry `Type a custom answer…` (usable even when there are no options).
- Controls:
  - `↑` / `↓` select options;
  - Single-select: `Enter` selects the current option and advances to the next question;
  - Multi-select: `Space` toggles `[x]` / `[ ]`, `Enter` advances to the next question;
  - Moving to the custom answer row and pressing `Enter` or `Space` enters input mode; after typing, `Enter` submits and advances to the next question, and `Esc` exits custom input back to the option list (without cancelling the whole question set);
  - When there are no options it shows `No options; type an answer.`;
  - In normal mode `Esc` or `Ctrl+C` cancels the whole question set and returns a cancelled result to the Agent.
- After the last question is submitted, the selected items and optional custom text from all questions are returned together as the answer to the Agent.
- When a question is too long or there are too many options, windowing, wrapping, and truncation are performed within the modal height budget, always retaining the option list and hints.

---

