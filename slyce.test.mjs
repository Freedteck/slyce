import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  adjustCount,
  discoverChanges,
  executeCommits,
  fingerprint,
  inspectRemote,
  planGroups,
} from "./slyce.mjs";

const CLI = path.resolve("./slyce.mjs");

function makeTempRepo(name, initialFiles = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `slyce-${name}-`));
  const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test Dev"]);
  git(["config", "user.email", "test@example.com"]);
  for (const [rel, content] of Object.entries(initialFiles)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  if (Object.keys(initialFiles).length) {
    git(["add", "."]);
    git(["commit", "-m", "chore: initial commit"]);
  }
  return { dir, git };
}

function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
}

function withRepo(name, initialFiles, fn) {
  const repo = makeTempRepo(name, initialFiles);
  try {
    return fn(repo);
  } finally {
    fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}

function runInteractive(cwd, answers) {
  return spawnSync("node", [CLI], {
    cwd,
    input: `${answers.join("\n")}\n`,
    encoding: "utf8",
  });
}

// 1. Feature-based grouping + message suggestions + dry-run CLI
withRepo("feature", {
  "package.json": "{}",
  "README.md": "# App\n",
  "src/features/auth/login.js": "old\n",
  "src/features/payment/checkout.js": "old\n",
}, ({ dir, git }) => {
  writeFiles(dir, {
    "package.json": '{"version":"1.0.0"}\n',
    "README.md": "# App\nUpdated.\n",
    "src/features/auth/login.js": "new\n",
    "src/features/auth/session.js": "new\n",
    "tests/login.test.js": "test\n",
    "src/features/payment/checkout.js": "new\n",
    "src/features/payment/receipt.js": "new\n",
    "tests/payment.test.js": "test\n",
  });
  const files = discoverChanges(dir);
  const groups = planGroups(files);
  assert.equal(groups.length, 4);
  assert.equal(groups.find((g) => g.key === "docs").message, "docs: update documentation");
  assert.equal(groups.find((g) => g.key === "config").message, "chore: update configuration");
  assert.equal(groups.find((g) => g.key === "auth").message, "chore(auth): update 3 files");
  assert.ok(groups.find((g) => g.key === "auth").files.some((f) => f.path === "tests/login.test.js"));
  assert.ok(groups.find((g) => g.key === "payment").files.some((f) => f.path === "tests/payment.test.js"));

  // Dry-run must not create commits.
  const out = execFileSync("node", [CLI, "--dry-run"], { cwd: dir, encoding: "utf8" });
  assert.match(out, /Dry run, nothing changed\./);
  assert.equal(git(["rev-list", "--count", "HEAD"]).trim(), "1");

  // adjustCount cannot split beyond coherent subdir boundaries.
  const singleDir = [groups.find((g) => g.key === "docs")];
  const cantSplit = adjustCount(singleDir, 3);
  assert.equal(cantSplit.groups.length, 1);
  assert.ok(cantSplit.note, "expected honest note when split isn't possible");
});

// 2. Similarity-first merging in adjustCount (related groups merge before unrelated)
withRepo("similarity", {}, ({ dir }) => {
  const mk = (p) => ({ path: p, status: "added", xy: "??", staged: false });
  const groups = [
    { key: "auth", name: "Auth", confidence: "HIGH", warning: null, files: [mk("src/auth/a.js"), mk("src/auth/b.js"), mk("src/auth/c.js"), mk("src/auth/d.js")] },
    { key: "payment", name: "Payment", confidence: "HIGH", warning: null, files: [mk("src/payment/a.js"), mk("src/payment/b.js"), mk("src/payment/c.js")] },
    { key: "payment-test", name: "Payment Test", confidence: "HIGH", warning: null, files: [mk("tests/payment/t1.js"), mk("tests/payment/t2.js")] },
    { key: "docs", name: "Docs", confidence: "LOW", warning: null, files: [mk("README.md")] },
  ];
  const merged = adjustCount(groups, 3);
  assert.equal(merged.groups.length, 3);
  const payMerged = merged.groups.find((g) => g.files.length === 5);
  assert.ok(payMerged, "payment (3) and payment-test (2) should merge before docs (1)");
  assert.equal(payMerged.warning, null);

  // Forced unrelated merge must warn.
  const forced = adjustCount(merged.groups, 1);
  assert.ok(forced.groups[0].warning, "expected weak relationship warning when merging unrelated groups");
});

// 3. Layer-based grouping (no chaining via tests/)
withRepo("layer", {
  "src/controllers/orderController.js": "old\n",
  "src/models/user.js": "old\n",
}, ({ dir }) => {
  writeFiles(dir, {
    "src/controllers/orderController.js": "new\n",
    "src/services/orderService.js": "new\n",
    "src/models/order.js": "new\n",
    "tests/order.test.js": "new\n",
    "src/controllers/userController.js": "new\n",
    "src/services/userService.js": "new\n",
    "src/models/user.js": "new\n",
    "tests/user.test.js": "new\n",
    "src/services/invoiceService.js": "new\n",
    "tests/invoice.test.js": "new\n",
  });
  const groups = planGroups(discoverChanges(dir));
  assert.equal(groups.find((g) => g.key === "order").files.length, 4);
  assert.equal(groups.find((g) => g.key === "user").files.length, 4);
  assert.equal(groups.find((g) => g.key === "invoice").files.length, 2);
});

// 4. Single-feature repo (100% shared token edge case)
withRepo("single", {}, ({ dir }) => {
  writeFiles(dir, {
    "src/auth/login.js": "login\n",
    "src/auth/register.js": "register\n",
    "tests/auth.test.js": "test\n",
    "docs/auth.md": "docs\n",
  });
  const groups = planGroups(discoverChanges(dir));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].key, "auth");
});

// 5. Fingerprint detects content edits, index changes, and HEAD changes
withRepo("fingerprint", { "a.js": "v1\n" }, ({ dir, git }) => {
  writeFiles(dir, { "a.js": "v2\n" });
  const files = discoverChanges(dir);
  const fp1 = fingerprint(files, dir);

  // Content edit with same git status.
  writeFiles(dir, { "a.js": "v3\n" });
  const fp2 = fingerprint(files, dir);
  assert.notEqual(fp1, fp2, "fingerprint must detect content change");

  // New staged change alters live git status/index.
  git(["add", "a.js"]);
  const fp3 = fingerprint(files, dir);
  assert.notEqual(fp2, fp3, "fingerprint must detect staging/index change");

  // HEAD change.
  git(["commit", "-m", "chore: bump"]);
  const fp4 = fingerprint(files, dir);
  assert.notEqual(fp3, fp4, "fingerprint must detect HEAD change");
});

// 6. Full commit execution preserves final state (rename + delete + spaces + add)
withRepo("exec", {
  "src/auth/legacy auth.js": "legacy\n",
  "src/auth/oldSession.js": "delete me\n",
  "src/billing/plan.js": "old\n",
}, ({ dir, git }) => {
  git(["mv", "src/auth/legacy auth.js", "src/auth/modern auth.js"]);
  fs.unlinkSync(path.join(dir, "src/auth/oldSession.js"));
  writeFiles(dir, {
    "src/auth/login.js": "new login\n",
    "tests/auth.test.js": "auth test\n",
    "src/billing/plan.js": "updated plan\n",
    "docs/billing guide.md": "billing docs\n",
    "src/randomHelper.js": "misc\n",
  });
  const files = discoverChanges(dir);
  const groups = planGroups(files);
  const fp = fingerprint(files, dir);
  const res = executeCommits(groups, dir, fp);
  assert.equal(res.failed, null, res.error || "executeCommits failed");
  assert.equal(res.done.length, groups.length);
  assert.equal(discoverChanges(dir).length, 0, "working tree should be clean after all commits");
  assert.equal(git(["rev-list", "--count", "HEAD"]).trim(), String(1 + groups.length));
  assert.equal(fs.readFileSync(path.join(dir, "src/auth/modern auth.js"), "utf8"), "legacy\n");
  assert.equal(fs.existsSync(path.join(dir, "src/auth/oldSession.js")), false);
});

// 7. Fingerprint mismatch aborts executeCommits before committing anything
withRepo("abort-fp", { "a.js": "v1\n" }, ({ dir, git }) => {
  writeFiles(dir, { "a.js": "v2\n" });
  const files = discoverChanges(dir);
  const fp = fingerprint(files, dir);
  writeFiles(dir, { "a.js": "v3\n" });
  assert.throws(() => executeCommits(planGroups(files), dir, fp), /Working tree changed/);
  assert.equal(git(["rev-list", "--count", "HEAD"]).trim(), "1");
});

// 8. Pre-existing staged changes stop CLI safely
withRepo("staged", { "a.js": "v1\n" }, ({ dir, git }) => {
  writeFiles(dir, { "a.js": "v2\n" });
  git(["add", "a.js"]);
  assert.throws(
    () => execFileSync("node", [CLI], { cwd: dir, encoding: "utf8", stdio: "pipe" }),
    (err) => /staged changes detected/i.test(err.stderr)
  );
});

// 9. Interactive workflow: move refreshes auto-message, custom message survives, reorder controls git log
withRepo("interactive", {
  "src/auth/a.js": "old\n",
  "src/auth/b.js": "old\n",
  "src/pay/p.js": "old\n",
}, ({ dir, git }) => {
  writeFiles(dir, {
    "src/auth/a.js": "new\n",
    "src/auth/b.js": "new\n",
    "src/pay/p.js": "new\n",
  });
  // Accept 2 groups, rename group 1 message, move file 1 from group 1 -> group 2, reorder 2,1, continue, confirm.
  const res = runInteractive(dir, [
    "",                       // accept suggested count (2)
    "r", "1", "chore(auth): custom msg", // custom message on group 1
    "m", "1", "1", "2",       // move a.js from group 1 -> group 2 (group 2 auto-refreshes to 2 files)
    "o", "2,1",               // reorder so pay comes first
    "c",                      // continue to message review
    "", "",                   // accept both messages
    "y",                      // confirm commit
  ]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const log = git(["log", "--format=%s", "-n", "2"]).trim().split("\n");
  assert.equal(log[0], "chore(auth): custom msg");
  assert.equal(log[1], "chore(pay): update 2 files");
});

// 10. Interactive cancel makes zero commits
withRepo("cancel", { "src/a/x.js": "old\n" }, ({ dir, git }) => {
  writeFiles(dir, { "src/a/x.js": "new\n" });
  const res = runInteractive(dir, ["", "q"]);
  assert.equal(res.status, 0);
  assert.equal(git(["rev-list", "--count", "HEAD"]).trim(), "1");
});

// 11. Failing pre-commit hook stops cleanly without discarding remaining work
withRepo("hook", { "src/auth/one.js": "old\n", "src/bill/two.js": "old\n" }, ({ dir }) => {
  const hook = path.join(dir, ".git/hooks/pre-commit");
  fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFiles(dir, { "src/auth/one.js": "new\n", "src/bill/two.js": "new\n" });
  const files = discoverChanges(dir);
  const groups = planGroups(files);
  const res = executeCommits(groups, dir, fingerprint(files, dir));
  assert.ok(res.failed, "expected hook failure");
  assert.equal(res.done.length, 0);
  assert.equal(res.remaining.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, "src/bill/two.js"), "utf8"), "new\n");
});

// 12. inspectRemote returns null safely without upstream (never invokes fetch)
withRepo("no-remote", { "a.js": "1\n" }, ({ dir }) => {
  writeFiles(dir, { "a.js": "2\n" });
  assert.equal(inspectRemote(discoverChanges(dir), dir), null);
});

// 13. Symlinked bin invocation works (standalone CLI check)
const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), "slyce-bin-"));
try {
  const link = path.join(linkDir, "slyce");
  fs.symlinkSync(CLI, link);
  const help = execFileSync("node", [link, "--help"], { encoding: "utf8" });
  assert.match(help, /Usage: slyce/);
} finally {
  fs.rmSync(linkDir, { recursive: true, force: true });
}

// 14. Numbered menu accepts filename when moving files and warns on invalid choice
withRepo("menu-ux", {
  "src/auth/a.js": "old\n",
  "src/auth/b.js": "old\n",
  "src/pay/p.js": "old\n",
}, ({ dir, git }) => {
  writeFiles(dir, { "src/auth/a.js": "new\n", "src/auth/b.js": "new\n", "src/pay/p.js": "new\n" });
  const res = runInteractive(dir, [
    "",         // accept suggested count (2)
    "9",        // invalid menu choice -> prints warning instead of silently resetting
    "2",        // move a file
    "1",        // from group 1
    "a.js",     // pick by filename instead of number!
    "2",        // to group 2
    "1",        // commit these groups
    "", "",     // accept both messages
    "y",        // confirm
  ]);
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.match(res.stdout, /Choose 1-6/);
  assert.match(res.stdout, /\(1 file\)/);
  assert.doesNotMatch(res.stdout, /\(1 files\)/);
  const log = git(["log", "--format=%s", "-n", "2"]).trim().split("\n");
  assert.equal(log[0], "chore(pay): update 2 files");
  assert.equal(log[1], "chore(auth): update b.js");
});

console.log("ALL 14 TEST SUITES PASSED!");
