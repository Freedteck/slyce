#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

// Stop words prevent generic layer/extension folders (src, api, test, js) from becoming bogus feature anchors.
const STOP = new Set(("src lib app pkg internal main index core common shared util utils helper helpers " +
  "component components page pages view views feature features module modules service services controller " +
  "controllers model models route routes router api test tests spec specs doc docs config configs style styles " +
  "type types schema schemas dto mock mocks fixture fixtures data assets public client server web dist build " +
  "repo js ts jsx tsx mjs cjs json css scss md py go java kt rs sql yaml yml txt html svg png").split(" "));
const R_SFX = /[._-](?:test|spec|service|controller|model|routes?|schema|types|styles?|module|dto|mock|helper|util)$/i;
const C_SFX = /(?:Service|Controller|Model|Routes?|Schema|Types|Styles|Module|Helper|Util|View|Page|Test|Spec)$/;
const CFG_RE = /(?:^\.gitignore$|^\.env|package(?:-lock)?\.json$|tsconfig\.json$|\.config\.|dockerfile|makefile)/i;
const DOC_RE = /(?:^readme|^license|^changelog|^contributing|\.md$)/i;
// Word boundaries prevent substrings like "spec" inside "inspectionProfiles" from matching as tests.
const TEST_RE = /(?:^|[/_.-])(?:tests?|specs?)(?:[/_.-]|$)/i;
const SECRET_RE = /(?:^|\/)(?:\.env(?:\.|$)|.*\.pem$|.*\.key$|credentials\.|secrets?\.|id_rsa)/i;

// Respect TTY detection and NO_COLOR so piped output stays clean of ANSI escape codes.
const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const S_COLOR = { added: 32, modified: 33, deleted: 31, renamed: 35 };

const git = (args, cwd = process.cwd(), stdio = "pipe") => execFileSync("git", args, { cwd, encoding: "utf8", stdio });
const tryGit = (args, cwd = process.cwd()) => {
  try { return git(args, cwd, ["ignore", "pipe", "ignore"]).trim(); } catch { return null; }
};
const isGitRepo = (cwd = process.cwd()) => tryGit(["rev-parse", "--is-inside-work-tree"], cwd) === "true";
const getRepoInfo = (cwd = process.cwd()) => ({ root: git(["rev-parse", "--show-toplevel"], cwd).trim(),
  branch: tryGit(["branch", "--show-current"], cwd) || "(detached)" });

// Parse NUL-delimited porcelain output so spaces, quotes, and renames stay intact.
export function discoverChanges(cwd = process.cwd()) {
  const parts = git(["status", "--porcelain=v1", "-z", "-uall"], cwd).split("\0").filter(Boolean), files = [];
  for (let i = 0; i < parts.length; i++) {
    const xy = parts[i].slice(0, 2), filePath = parts[i].slice(3), isR = "RC".includes(xy[0]) || xy[1] === "R";
    const oldPath = isR ? parts[++i] : undefined;
    const status = xy === "??" || xy[0] === "A" ? "added" : xy[0] === "D" || xy[1] === "D" ? "deleted"
      : isR ? "renamed" : "modified";
    files.push({ path: filePath, oldPath, status, xy, staged: xy !== "??" && xy[0] !== " " });
  }
  return files;
}

// Read-only remote status check using local tracking refs (never fetches, pulls, or pushes).
export function inspectRemote(files, cwd = process.cwd()) {
  const up = tryGit(["rev-parse", "--abbrev-ref", "@{u}"], cwd);
  if (!up) return null;
  const cnt = tryGit(["rev-list", "--left-right", "--count", `HEAD...${up}`], cwd);
  if (!cnt) return { upstream: up, ahead: 0, behind: 0, overlap: [] };
  const [ahead, behind] = cnt.split(/\s+/).map(Number);
  const rf = behind > 0 ? new Set((tryGit(["diff", "--name-only", `HEAD..${up}`], cwd) || "").split("\n")) : null;
  const overlap = rf ? files.filter((f) => rf.has(f.path) || rf.has(f.oldPath)).map((f) => f.path) : [];
  return { upstream: up, ahead, behind, overlap };
}

// Fingerprint HEAD, live git status/index, and selected file contents to catch changes during review.
export function fingerprint(files, root) {
  const h = createHash("sha256");
  h.update(`${tryGit(["rev-parse", "HEAD"], root) || "NO_HEAD"}\0`);
  h.update(`${tryGit(["status", "--porcelain=v1", "-z", "-uall"], root) || ""}\0`);
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    h.update(`${f.path}|${f.oldPath || ""}|`);
    try {
      const abs = path.join(root, f.path), st = fs.lstatSync(abs);
      h.update(st.isSymbolicLink() ? `L:${fs.readlinkSync(abs)}` : fs.readFileSync(abs));
    } catch { h.update("MISSING"); }
    h.update("\0");
  }
  return h.digest("hex");
}

const singular = (w) => (w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const splitWords = (t) => t.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/);
const cleanWords = (t) => splitWords(t).filter((w) => w.length >= 2 && !STOP.has(w)).map(singular);
const title = (k) => k.split("-").map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
const baseOf = (p) => path.posix.basename(p.replaceAll("\\", "/"));
const cnt = (n) => `${n} file${n === 1 ? "" : "s"}`;
const mkGroup = (key, name, confidence, files, warning = null) => {
  const g = { key, name, confidence, warning, files }; g.message = suggestMessage(g); return g;
};

function extractMeta(file) {
  const norm = file.path.replaceAll("\\", "/"), base = baseOf(norm);
  const raw = base.slice(0, base.length - path.posix.extname(base).length).replace(R_SFX, "").replace(C_SFX, "");
  const sw = cleanWords(raw), dirs = path.posix.dirname(norm).split("/").filter((d) => d && d !== ".");
  // Isolate hidden config dirs (.idea, .vscode) and gradle/ so they never absorb unrelated source files.
  const hidden = dirs.find((d) => d.startsWith(".")), fDirs = dirs.map((d) => cleanWords(d).join("-")).filter(Boolean);
  let featureDir = hidden ? cleanWords(hidden).join("-") || hidden.slice(1)
    : dirs[0] === "gradle" ? "gradle" : fDirs.at(-1) || null;
  // Collapse Android resource qualifiers (mipmap-hdpi, drawable-v24, values-night) into one group.
  if (featureDir) featureDir = featureDir.replace(/^(mipmap|drawable|values)-.+$/, "$1");
  const isMetaDir = Boolean(hidden) || dirs[0] === "gradle";
  const kind = !dirs.length && CFG_RE.test(base) ? "config" : !dirs.length && DOC_RE.test(base) ? "docs" : "code";
  return { file, stem: sw.join("-") || null, featureDir, tokens: new Set(cleanWords(norm)), kind, isMetaDir };
}

export function suggestMessage(g) {
  const allNew = g.files.every((f) => f.status === "added"), allDel = g.files.every((f) => f.status === "deleted");
  const verb = allNew ? "add" : allDel ? "remove" : "update";
  if (g.key === "docs") return `docs: ${verb} documentation`;
  if (g.key === "config") return `chore: ${verb} configuration`;
  const scope = g.key && g.key !== "other" ? `(${g.key})` : "";
  const type = g.files.every((f) => TEST_RE.test(f.path)) ? "test" : g.isolated ? "chore" : allNew ? "feat" : "chore";
  return `${type}${scope}: ${verb} ${g.files.length === 1 ? baseOf(g.files[0].path) : cnt(g.files.length)}`;
}

// Constrained anchor-based grouping: weighted tokens, no hard cutoff, no chaining.
export function planGroups(files) {
  const metas = files.map(extractMeta), df = new Map(), anchors = new Map();
  for (const m of metas) for (const t of m.tokens) df.set(t, (df.get(t) || 0) + 1);
  // Down-weight common tokens smoothly instead of dropping them (so a 100%-auth repo still groups on "auth").
  const weight = (t) => 1 / Math.sqrt(df.get(t) || 1);
  const get = (key, confidence, isolated = false) => anchors.get(key) ||
    anchors.set(key, { key, name: title(key), confidence, isolated, items: [], tokens: new Set(), stems: new Set() })
      .get(key);
  const add = (g, m) => {
    g.items.push(m.file); if (m.stem) g.stems.add(m.stem); for (const t of m.tokens) g.tokens.add(t);
  };
  const pending = [], still = [], leftovers = [], sc = new Map();
  // Pass 1: anchor files living inside explicit feature/config/docs directories.
  for (const m of metas) {
    if (m.featureDir) add(get(m.featureDir, "HIGH", m.isMetaDir), m);
    else if (m.kind !== "code") add(get(m.kind, "LOW", true), m);
    else pending.push(m);
  }
  // Never let isolated config/meta groups swallow unrelated code or tests.
  const canAbsorb = (g) => !g.isolated && g.key !== "config" && g.key !== "docs";
  // Pass 2: attach cross-directory files (e.g. tests/login.test.js) matching an anchor stem.
  for (const m of pending) {
    const match = (m.stem && anchors.has(m.stem) && canAbsorb(anchors.get(m.stem))) ? anchors.get(m.stem)
      : [...anchors.values()].find((g) => canAbsorb(g) && m.stem && g.stems.has(m.stem));
    if (match) add(match, m); else still.push(m);
  }
  // Pass 3: cluster remaining layer-based files that share a stem across >= 2 files (e.g. order*).
  for (const m of still) if (m.stem) sc.set(m.stem, (sc.get(m.stem) || 0) + 1);
  for (const m of still) if (m.stem && sc.get(m.stem) >= 2) add(get(m.stem, "HIGH"), m); else leftovers.push(m);
  // Pass 4: attach loose files to their single strongest anchor (no transitive chaining).
  const fAnchors = [...anchors.values()].filter(canAbsorb);
  for (const m of leftovers) {
    let best = null, bestScore = 0;
    for (const g of fAnchors) {
      let s = 0; for (const t of m.tokens) if (g.tokens.has(t)) s += weight(t);
      if (s > bestScore) { bestScore = s; best = g; }
    }
    if (best && bestScore >= 0.45) { if (best.confidence === "HIGH") best.confidence = "MEDIUM"; add(best, m); }
    else add(get("other", "LOW"), m);
  }
  return [...anchors.values()].map((g) => {
    const out = mkGroup(g.key, g.name, g.confidence, g.items.sort((a, b) => a.path.localeCompare(b.path)));
    out.isolated = g.isolated; out.message = suggestMessage(out); return out;
  });
}

// Adjust group count cleanly without inventing meaningless extension splits or empty commits.
export function adjustCount(groups, target) {
  let res = groups.map((g) => ({ ...g, files: [...g.files] }));
  if (target < res.length) {
    while (res.length > target) {
      // Merge the pair with the highest shared-token overlap first; use smallest combined size only as tie-breaker.
      let bi = 0, bj = 1, bestOv = -1, bestSz = Infinity;
      const toks = res.map((g) => new Set(g.files.flatMap((f) => cleanWords(f.path))));
      for (let i = 0; i < res.length; i++) for (let j = i + 1; j < res.length; j++) {
        let ov = 0;
        for (const w of toks[i]) if (toks[j].has(w)) ov++;
        const sz = res[i].files.length + res[j].files.length;
        if (ov > bestOv || (ov === bestOv && sz < bestSz)) { bi = i; bj = j; bestOv = ov; bestSz = sz; }
      }
      const a = res[bi], b = res[bj];
      res.splice(bj, 1);
      res[bi] = mkGroup(a.key, `${a.name} + ${b.name}`, bestOv > 0 ? "MEDIUM" : "LOW",
        [...a.files, ...b.files], bestOv > 0 ? null : "weak relationship between merged groups");
    }
    return { groups: res, note: null };
  }
  while (res.length < target) {
    let split = false;
    for (let i = 0; i < res.length; i++) {
      const buckets = new Map();
      for (const f of res[i].files) {
        const d = path.posix.dirname(f.path.replaceAll("\\", "/"));
        (buckets.get(d) || buckets.set(d, []).get(d)).push(f);
      }
      if (buckets.size > 1) {
        const parts = [...buckets.entries()].map(([d, fs]) => {
          const k = cleanWords(d).at(-1) || res[i].key;
          return mkGroup(k, title(k), "MEDIUM", fs);
        });
        res.splice(i, 1, ...parts.slice(0, 2));
        if (parts.length > 2) res[i + 1].files.push(...parts.slice(2).flatMap((p) => p.files));
        split = true; break;
      }
    }
    if (!split) return { groups: res, note: `Only ${res.length} coherent groups can be formed automatically.` };
  }
  return { groups: res, note: null };
}

export function executeCommits(groups, cwd, expectedFp) {
  if (fingerprint(groups.flatMap((g) => g.files), cwd) !== expectedFp) {
    throw new Error("Working tree changed during review. Re-run slyce before committing.");
  }
  const done = [];
  for (let i = 0; i < groups.length; i++) {
    // Only pass oldPath for unstaged renames; staged renames already track the old path in the index.
    const g = groups[i], ps = g.files.flatMap((f) => (f.oldPath && !f.staged ? [f.path, f.oldPath] : [f.path]));
    try { git(["add", "-A", "--", ...new Set(ps)], cwd); git(["commit", "-m", g.message], cwd); done.push(g); }
    catch (err) { return { done, failed: g, remaining: groups.slice(i + 1), error: err.message.trim() }; }
  }
  return { done, failed: null, remaining: [], error: null };
}

function showGroups(groups, compact = false) {
  groups.forEach((g, i) => {
    const tag = g.warning ? paint(33, `  ! ${g.warning}`) : g.confidence === "LOW" ? paint(33, "  (review)") : "";
    const suffix = /\d+ files?$/.test(g.message) ? "" : ` (${cnt(g.files.length)})`;
    console.log(`${paint(36, `${i + 1}.`.padEnd(3))} ${paint(1, g.message)}${paint(2, suffix)}${tag}`);
    if (!compact) for (const f of g.files) {
      const ch = paint(S_COLOR[f.status] || 37, f.status[0].toUpperCase());
      console.log(`    ${ch} ${paint(2, f.path + (f.oldPath ? ` <- ${f.oldPath}` : ""))}`);
    }
  });
}

async function interactive(cwd, dryRun) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // Use async iterator instead of rl.question() so buffered/piped stdin never drops queued lines.
  const it = rl[Symbol.asyncIterator]();
  const ask = async (q) => (process.stdout.write(q), ((await it.next()).value ?? "").trim());
  const pickIdx = async (q, len, hint) => {
    const r = await ask(q), i = Number(r) - 1;
    if (!r) return -1;
    return Number.isInteger(i) && i >= 0 && i < len ? i : (console.log(paint(33, hint)), -1);
  };
  const pickFile = async (list) => {
    list.forEach((f, i) => console.log(`  ${i + 1}) ${f.path}`));
    const r = await ask(`File [1-${list.length} or name, Enter=cancel]: `); if (!r) return -1;
    const n = Number(r) - 1, idx = Number.isInteger(n) && n >= 0 && n < list.length ? n
      : list.findIndex((f) => f.path === r || baseOf(f.path) === r);
    if (idx < 0) console.log(paint(33, `Invalid file. Enter 1-${list.length} or an exact filename.`));
    return idx;
  };
  const refresh = (g) => { if (g.files.length && !g.custom) g.message = suggestMessage(g); };
  const MENU = "\n? What next?\n  1) Commit these groups\n  2) Move a file to another group\n" +
    "  3) Split a file into a new group\n  4) Edit a commit message\n  5) Reorder commits\n  6) Cancel (no changes)\n";
  try {
    if (!isGitRepo(cwd)) {
      if (dryRun) { console.error("No Git repository found."); process.exitCode = 1; return; }
      if ((await ask("No Git repository found. Initialize Git here? [y/N]: ")).toLowerCase() !== "y") return;
      git(["init"], cwd);
    }
    const info = getRepoInfo(cwd), files = discoverChanges(cwd);
    if (!files.length) return console.log(paint(2, `On ${info.branch}: working tree clean.`));
    if (files.some((f) => f.staged)) {
      console.error(paint(31, "error:") + " staged changes detected. Unstage or commit them first.");
      process.exitCode = 1; return;
    }
    const remote = inspectRemote(files, cwd), secrets = files.filter((f) => SECRET_RE.test(f.path));
    console.log(`\n${paint(1, info.branch)} ${paint(2, `(${files.length} changed)`)}`);
    if (remote?.behind > 0) console.log(paint(33, `warn: behind ${remote.upstream} by ${remote.behind} (local ref)`));
    if (remote?.overlap.length) console.log(paint(33, `warn: overlap risk: ${remote.overlap.join(", ")}`));
    if (secrets.length) console.log(paint(31, `warn: sensitive: ${secrets.map((f) => f.path).join(", ")}`));
    let groups = planGroups(files), baseFp = fingerprint(files, info.root);
    console.log(""); showGroups(groups);
    if (dryRun) return console.log(paint(2, `\n${groups.length} commit(s) planned. Dry run, nothing changed.`));
    const n = Number(await ask(`\nHow many commits? [Enter=${groups.length}]: `)) || 0;
    if (Number.isInteger(n) && n >= 1 && n !== groups.length) {
      const adj = adjustCount(groups, n); groups = adj.groups; if (adj.note) console.log(adj.note);
    }
    while (true) {
      console.log(""); showGroups(groups, true);
      const raw = (await ask(`${MENU}Choose [1-6, Enter=1]: `)).toLowerCase() || "1";
      const act = { 1: "c", 2: "m", 3: "n", 4: "r", 5: "o", 6: "q" }[raw] || raw;
      if (act === "q") return console.log("Cancelled. No changes made.");
      if (act === "c") break;
      if (act === "r") {
        const gi = await pickIdx(`Edit group [1-${groups.length}, Enter=cancel]: `, groups.length, "Invalid group.");
        const m = gi >= 0 ? await ask(`New message [${groups[gi].message}]: `) : "";
        if (m) { groups[gi].message = m; groups[gi].custom = true; }
      } else if (act === "o") {
        const raw = await ask(`New order (e.g. 2,1 for 1-${groups.length}): `);
        const ord = raw.split(/[,\s]+/).map((x) => Number(x) - 1);
        if (ord.length === groups.length && new Set(ord).size === groups.length && ord.every((i) => groups[i])) {
          groups = ord.map((i) => groups[i]);
        } else console.log(paint(33, `Invalid order. List 1-${groups.length} once each.`));
      } else if (act === "m" || act === "n") {
        const si = await pickIdx(`From group [1-${groups.length}, Enter=cancel]: `, groups.length, "Invalid group.");
        if (si < 0) continue;
        const src = groups[si], fi = await pickFile(src.files);
        if (fi < 0) continue;
        const [moved] = src.files.splice(fi, 1);
        if (act === "n") {
          const name = (await ask("New group name: ")) || "custom";
          groups.push(mkGroup(cleanWords(name).join("-") || "custom", name, "HIGH", [moved]));
        } else {
          const di = await pickIdx(`To group [1-${groups.length}, Enter=cancel]: `, groups.length, "Invalid group.");
          if (di >= 0) { groups[di].files.push(moved); refresh(groups[di]); } else src.files.splice(fi, 0, moved);
        }
        refresh(src); groups = groups.filter((g) => g.files.length > 0);
      } else console.log(paint(33, "Choose 1-6 (or press Enter to commit)."));
    }
    for (let i = 0; i < groups.length; i++) {
      console.log(`\nCommit ${i + 1}/${groups.length}: ${groups[i].message}`);
      const custom = await ask("Message [Enter=accept]: ");
      if (custom) { groups[i].message = custom; groups[i].custom = true; }
    }
    console.log(`\nReady to create ${groups.length} commit(s):`);
    groups.forEach((g, i) => console.log(`  ${i + 1}) ${g.message} (${cnt(g.files.length)})`));
    if ((await ask("Create these commits? [y/N]: ")).toLowerCase() !== "y") return console.log("Cancelled.");
    const res = executeCommits(groups, info.root, baseFp);
    res.done.forEach((g) => console.log(`${paint(32, "ok")} ${g.message}`));
    if (res.failed) {
      console.error(`${paint(31, "fail")} ${res.failed.message}\n${res.error}\nRemaining: ${res.remaining.length}`);
      process.exitCode = 1;
    } else console.log(paint(32, `\nCreated ${res.done.length} commit(s).`));
  } finally { rl.close(); }
}

// Resolve symlinks and file URLs so globally linked bins (`npm link`, `npm install -g`, Windows paths) run main().
const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
    const args = process.argv.slice(2);
    if (args.includes("--help") || args.includes("-h")) console.log("Usage: slyce [--dry-run] [--help]");
    else interactive(process.cwd(), args.includes("--dry-run"));
}
