---
name: dsh-version-install
description: Install a specific DSH version into an isolated npm prefix and generate a dsh-<version> command; leaves the default dsh and profiles untouched. Load when DSH versions must coexist or be launched by version.
---

# Install multiple DSH versions

The task provides the target `<version>`. Install it under `$HOME/.local/dsh/<version>` with the command `$HOME/.local/bin/dsh-<version>`; do not change the default `dsh` in PATH, and do not modify profiles, sessions, or configuration under `$DSH_HOME`.

## Steps

1. Check that Node satisfies the version requirement: `npm view @deepseek-ai/dsh@<version> engines.node`. If not, stop and report; do not switch Node.
2. If `$HOME/.local/bin/dsh-<version>` already exists and its `--version` equals `<version>`, skip installation; otherwise run:
   ```sh
   npm install -g --prefix "$HOME/.local/dsh/<version>" "@deepseek-ai/dsh@<version>"
   ```
   If the default registry lacks that version, add `--registry=https://registry.npmjs.org/`.
3. Write the wrapper command and make it executable:
   ```sh
   cat > "$HOME/.local/bin/dsh-<version>" <<'EOF'
   #!/bin/sh
   exec "$HOME/.local/dsh/<version>/bin/dsh" "$@"
   EOF
   chmod +x "$HOME/.local/bin/dsh-<version>"
   ```
   Confirm that `$HOME/.local/bin` is on PATH; if not, report how to invoke it by absolute path.
4. Verify and report:
   - `dsh-<version> --version` prints `<version>`;
   - the default `dsh --version` matches its value before installation;
   - prefix `$HOME/.local/dsh/<version>`, command `$HOME/.local/bin/dsh-<version>`.
   If any verification fails, stop immediately, report the original error and exit code, keep the installation in place, and do not bypass the failure by changing upstream dependency versions.

## Rules

1. Do not touch the default `dsh`: do not change the global npm installation or PATH order.
2. Install one version at a time.
3. Do not modify `$DSH_HOME` or any profile; versioned commands share `$DSH_HOME` with the default `dsh` by default.
