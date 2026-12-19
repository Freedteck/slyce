# Slyce

An offline, deterministic, zero-dependency Node.js CLI that turns large collections of uncommitted changes into smaller, reviewable Git commits without AI.

## Requirements
- **Node.js >= 18** (built-in modules only: `node:child_process`, `node:crypto`, `node:fs`, `node:path`, `node:process`, `node:readline/promises`, `node:url`)
- **Git** installed and available on `PATH`

No runtime dependencies, no external libraries, no network APIs required.

## Install (Standalone CLI)

```bash
# Install globally from npm
npm install -g slyce-cli

# Or run without installing
npx slyce-cli

# Or install directly from GitHub
npm install -g github:Freedteck/slyce
```

## Usage

```bash
# Preview the suggested commit plan without modifying anything (fully read-only, offline)
slyce --dry-run

# Run interactively
slyce

# Show CLI help
slyce --help
```

You can also run it directly without installing:

```bash
node /path/to/slyce/slyce.mjs --dry-run
```

## How It Works
1. **Inspect:** Checks repository state (offers `git init` if none exists), stops safely on pre-existing staged changes, flags suspicious sensitive filenames (`.env`, `*.pem`, `*.key`, `credentials.*`, `secret*`, `id_rsa`), and checks local upstream tracking refs for ahead/behind + potential file overlap warnings (no network fetch).
2. **Analyze:** Discovers changes with `git status --porcelain=v1 -z -uall` (handling spaces, renames, deletions, and untracked files) and groups them feature-first using constrained anchor-based clustering with weighted path tokens.
3. **Customize:** Accepts or adjusts the recommended commit count (merges the most similar groups first, warns on weak merges, and refuses meaningless/empty splits). Edit the plan interactively:
   - `m`: move a file between groups (auto-refreshes generated messages, preserves custom messages)
   - `n`: create a new group from a selected file
   - `r`: edit a group's commit message
   - `o`: reorder commits (e.g. `3,1,2`)
   - `c`: continue to message review
   - `q`: quit without changes
4. **Review & Commit:** Lets you accept or replace each suggested commit message, verifies `HEAD`, live `git status`/index, and selected file contents via a SHA-256 fingerprint, asks for final confirmation, and creates commits sequentially. Stops immediately on any failure without discarding work.

## Safety & Limitations
- **Fully offline and read-only during preview.** `--dry-run` never runs `git fetch`, `git pull`, or `git push`. Remote behind/overlap counts reflect local tracking refs (potentially stale until you fetch).
- **File-level grouping only.** Changes inside a single file are not split into separate commits.
- **Deterministic, not semantic.** Suggested commit messages are inferred from paths and statuses (no AI), so review and edit them before confirming.
- **Format-on-save:** `.vscode/settings.json` disables Format On Save and `.prettierrc` sets `printWidth: 120` to match the counter's 120-character line rule.

## Testing

```bash
npm test
# or: node slyce.test.mjs
```

Runs 13 end-to-end test suites against temporary Git repositories (feature-based, similarity-first merging, layer-based, single-feature 100%-token edge case, dry-run, `HEAD`/index/content fingerprinting, rename/delete execution, staged-change safety, interactive move/custom-message/reorder workflow, cancel, pre-commit hook failure, offline remote check, and symlinked standalone CLI invocation). Tests, docs, and config files are excluded from the 300-line budget.

## Checking Line Count

```bash
python3 sprint_count.py
```

Current count for `slyce.mjs`: **295 / 300 counted lines** (`0` lines over 120 characters).
