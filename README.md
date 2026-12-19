# Slyce

**Discipline:** Sprint (Code Olympics Winter Championship 2026)

An offline, deterministic, zero-dependency Node.js CLI that turns large collections of uncommitted changes into smaller, reviewable Git commits without AI.

## Requirements
- **Node.js >= 18** (built-in modules only: `node:child_process`, `node:crypto`, `node:fs`, `node:path`, `node:process`, `node:readline/promises`, `node:url`)
- **Git** installed and available on `PATH`

No runtime dependencies, no external libraries, and no network APIs required.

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

You can also run it directly from a clean checkout without installing:

```bash
node slyce.mjs --dry-run
node slyce.mjs
```

## How It Works
1. **Inspect:** Checks repository state (offers `git init` if none exists), stops safely on pre-existing staged changes, flags suspicious sensitive filenames (`.env`, `*.pem`, `*.key`, `credentials.*`, `secret*`, `id_rsa`), and checks local upstream tracking refs for ahead/behind + potential file overlap warnings (no network fetch).
2. **Analyze:** Discovers changes with `git status --porcelain=v1 -z -uall` (handling spaces, renames, deletions, and untracked files) and groups them feature-first using constrained anchor-based clustering with weighted path tokens.
3. **Customize:** Accepts or adjusts the recommended commit count (merges the most similar groups first, warns on weak merges, and refuses meaningless/empty splits). Use the numbered menu (single-letter aliases still work):
   - `1` (`c`): commit these groups
   - `2` (`m`): move a file to another group (accepts `#` or exact filename; auto-refreshes generated messages, preserves custom messages)
   - `3` (`n`): split a file into a new group
   - `4` (`r`): edit a group's commit message
   - `5` (`o`): reorder commits (e.g. `2,1`)
   - `6` (`q`): cancel without changes
4. **Review & Commit:** Lets you accept or replace each suggested commit message, verifies `HEAD`, live `git status`/index, and selected file contents via a SHA-256 fingerprint, asks for final confirmation, and creates commits sequentially. Stops immediately on any failure without discarding work.

## Main Design Decisions
- **No AI (deterministic by design):** Runs offline, instantly, and predictably with zero API keys or subscriptions. Works across programming languages because it analyzes Git metadata, paths, and filenames rather than ASTs.
- **Constrained anchor-based grouping with weighted tokens:** Feature directories and shared stems form anchors; rare path tokens weigh more (`1 / sqrt(df)`) without a hard frequency cutoff (so a single-feature repo where `auth` appears in 100% of files still groups properly). Avoids weak transitive chaining through generic folders like `tests/`.
- **Isolated metadata dirs:** Hidden directories (`.idea`, `.vscode`, etc.) and `gradle/` are isolated so they do not swallow unrelated source files and default to `chore`. Android resource variants (`mipmap-*`, `drawable-*`, `values-*`) collapse into single groups.
- **No auto-fetch, auto-pull, or auto-push:** `--dry-run` is strictly offline and read-only. Pulling over uncommitted work risks tangled merge conflicts, so Slyce only reports local tracking ref overlap as a potential risk.
- **File-level grouping (not hunk-level):** Keeps v0.1 reliable inside the 300-line Sprint budget rather than risking corrupted partial patches.
- **Pre-execution safety over cleverness:** Stops on pre-existing staged changes, fingerprints `HEAD` + live `git status` + file contents before committing, refuses to fabricate empty commits, and warns on weak merges instead of hiding uncertainty.
- **Async line iterator for prompts:** Uses `rl[Symbol.asyncIterator]()` instead of `rl.question()` so both live terminals and buffered/piped stdin work reliably.

## How AI Tools Were Used
- AI coding assistants (Antigravity and Copilot) were used during the 72-hour window to discuss architecture trade-offs, critique grouping/safety edge cases, draft code and tests, and polish documentation.
- Every design decision was reviewed, debated, and validated against real repositories (including Kotlin/Android projects and dogfooding Slyce on its own repository).
- All final behavior is verified by automated tests (`node slyce.test.mjs`), real interactive runs, and `python3 sprint_count.py`.

## Safety & Limitations
- **Fully offline and read-only during preview.** `--dry-run` never runs `git fetch`, `git pull`, or `git push`. Remote behind/overlap counts reflect local tracking refs (potentially stale until you fetch).
- **File-level grouping only.** Changes inside a single file are not split into separate commits.
- **Deterministic, not semantic.** Suggested commit messages are inferred from paths and statuses (no AI), so review and edit them before confirming.
- **Not atomic across commits.** If a commit fails midway (e.g. a pre-commit hook rejects it), earlier commits remain and remaining work is left untouched on disk.
- **Format-on-save:** `.vscode/settings.json` disables Format On Save and `.prettierrc` sets `printWidth: 120` to match the counter's 120-character line rule.

## Testing

```bash
npm test
# or: node slyce.test.mjs
```

Runs **14 end-to-end test suites** against temporary Git repositories (feature-based, similarity-first merging, layer-based, single-feature 100%-token edge case, dry-run, `HEAD`/index/content fingerprinting, rename/delete execution, abort on fingerprint mismatch, staged-change safety, interactive move/custom-message/reorder workflow, cancel, pre-commit hook failure, offline remote check, symlinked standalone CLI invocation, and numbered menu UX with filename lookup). Tests, docs, and config files are excluded from the 300-line budget.

## Checking Line Count

```bash
python3 sprint_count.py
```

Current count for `slyce.mjs`: **295 / 300 counted lines** (`0` lines over 120 characters).
