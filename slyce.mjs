#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const STOP = new Set(("src lib app pkg internal main index core common shared util utils helper helpers " +
  "component components page pages view views feature features module modules service services controller " +
  "controllers model models route routes router api test tests spec specs doc docs config configs style styles " +
  "type types schema schemas dto mock mocks fixture fixtures data assets public client server web dist build " +
  "repo js ts jsx tsx mjs cjs json css scss md py go java kt rs sql yaml yml txt html svg png").split(" "));
const R_SFX = /[._-](?:test|spec|service|controller|model|routes?|schema|types|styles?|module|dto|mock|helper|util)$/i;
const C_SFX = /(?:Service|Controller|Model|Routes?|Schema|Types|Styles|Module|Helper|Util|View|Page|Test|Spec)$/;
const CFG_RE = /(?:^\.gitignore$|^\.env|package(?:-lock)?\.json$|tsconfig\.json$|\.config\.|dockerfile|makefile)/i;
const DOC_RE = /(?:^readme|^license|^changelog|^contributing|\.md$)/i;
const TEST_RE = /(?:^|[/_.-])(?:tests?|specs?)(?:[/_.-]|$)/i;
const SECRET_RE = /(?:^|\/)(?:\.env(?:\.|$)|.*\.pem$|.*\.key$|credentials\.|secrets?\.|id_rsa)/i;

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const S_COLOR = { added: 32, modified: 33, deleted: 31, renamed: 35 };

const git = (args, cwd = process.cwd(), stdio = "pipe") =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio });
const tryGit = (args, cwd = process.cwd()) => {
  try { return git(args, cwd, ["ignore", "pipe", "ignore"]).trim(); } catch { return null; }
};
const isGitRepo = (cwd = process.cwd()) => tryGit(["rev-parse", "--is-inside-work-tree"], cwd) === "true";
const getRepoInfo = (cwd = process.cwd()) => ({
  root: git(["rev-parse", "--show-toplevel"], cwd).trim(),
  branch: tryGit(["branch", "--show-current"], cwd) || "(detached)" });

// Parse NUL-delimited porcelain output so spaces, quotes, and renames stay intact.
export function discoverChanges(cwd = process.cwd()) {
  const parts = git(["status", "--porcelain=v1", "-z", "-uall"], cwd).split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i < parts.length; i++) {
    const xy = parts[i].slice(0, 2), filePath = parts[i].slice(3);
    const isRename = xy[0] === "R" || xy[1] === "R" || xy[0] === "C";
    const oldPath = isRename ? parts[++i] : undefined;
    const status = xy === "??" || xy[0] === "A" ? "added"
      : xy[0] === "D" || xy[1] === "D" ? "deleted" : isRename ? "renamed" : "modified";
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
const splitWords = (t) => t.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase()
  .split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
const cleanWords = (t) => splitWords(t).filter((w) => !STOP.has(w)).map(singular);
const title = (k) => k.split("-").map((p) => p[0].toUpperCase() + p.slice(1)).join(" ");
const mkGroup = (key, name, confidence, files, warning = null) => {
  const g = { key, name, confidence, warning, files };
  g.message = suggestMessage(g); return g;
};

function extractMeta(file) {
  const norm = file.path.replaceAll("\\", "/"), base = path.posix.basename(norm);
  const raw = base.slice(0, base.length - path.posix.extname(base).length).replace(R_SFX, "").replace(C_SFX, "");
  const sw = cleanWords(raw), dirs = path.posix.dirname(norm).split("/").filter((d) => d && d !== ".");
  const hidden = dirs.find((d) => d.startsWith(".")), fDirs = dirs.map((d) => cleanWords(d).join("-")).filter(Boolean);
  let featureDir = hidden ? cleanWords(hidden).join("-") || hidden.slice(1)
    : dirs[0] === "gradle" ? "gradle" : fDirs.at(-1) || null;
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
  const allTests = g.files.every((f) => TEST_RE.test(f.path));
  const scope = g.key && g.key !== "other" ? `(${g.key})` : "";
  const type = allTests ? "test" : g.isolated ? "chore" : allNew ? "feat" : "chore";
  const what = g.files.length === 1 ? path.posix.basename(g.files[0].path.replaceAll("\\", "/"))
    : `${g.files.length} files`;
  return `${type}${scope}: ${verb} ${what}`;
}

// Constrained anchor-based grouping: weighted tokens, no hard cutoff, no chaining.
export function planGroups(files) {
  const metas = files.map(extractMeta), df = new Map(), anchors = new Map();
  for (const m of metas) for (const t of m.tokens) df.set(t, (df.get(t) || 0) + 1);
  const weight = (t) => 1 / Math.sqrt(df.get(t) || 1);
  const get = (key, confidence, isolated = false) => {
    if (!anchors.has(key)) anchors.set(key, { key, name: title(key), confidence, isolated, items: [],
      tokens: new Set(), stems: new Set() });
    return anchors.get(key);
  };
  const add = (g, m) => {
    g.items.push(m.file); if (m.stem) g.stems.add(m.stem);
    for (const t of m.tokens) g.tokens.add(t);
  };
  const pending = [], still = [], leftovers = [], sc = new Map();
  for (const m of metas) {
    if (m.featureDir) add(get(m.featureDir, "HIGH", m.isMetaDir), m);
    else if (m.kind === "config") add(get("config", "LOW", true), m);
    else if (m.kind === "docs") add(get("docs", "LOW", true), m);
    else pending.push(m);
  }
  const canAbsorb = (g) => !g.isolated && g.key !== "config" && g.key !== "docs";
  for (const m of pending) {
    const match = (m.stem && anchors.has(m.stem) && canAbsorb(anchors.get(m.stem)))
      ? anchors.get(m.stem) : [...anchors.values()].find((g) => canAbsorb(g) && m.stem && g.stems.has(m.stem));
    if (match) add(match, m); else still.push(m);
  }
  for (const m of still) if (m.stem) sc.set(m.stem, (sc.get(m.stem) || 0) + 1);
  for (const m of still) {
    if (m.stem && sc.get(m.stem) >= 2) add(get(m.stem, "HIGH"), m); else leftovers.push(m);
  }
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
    const g = groups[i];
    const paths = [...new Set(g.files.flatMap((f) => (f.oldPath && !f.staged ? [f.path, f.oldPath] : [f.path])))];
    try {
      git(["add", "-A", "--", ...paths], cwd);
      git(["commit", "-m", g.message], cwd);
      done.push(g);
    } catch (err) {
      return { done, failed: g, remaining: groups.slice(i + 1), error: err.message.trim() };
    }
  }
  return { done, failed: null, remaining: [], error: null };
}

function showGroups(groups, compact = false) {
  groups.forEach((g, i) => {
    const tag = g.warning ? paint(33, `  ! ${g.warning}`) : g.confidence === "LOW" ? paint(33, "  (review)") : "";
    const n = g.files.length, suffix = /\d+ files?$/.test(g.message) ? "" : ` (${n} file${n === 1 ? "" : "s"})`;
    console.log(`${paint(36, `${i + 1}.`.padEnd(3))} ${paint(1, g.message)}${paint(2, suffix)}${tag}`);
    if (!compact) for (const f of g.files) {
      const ch = paint(S_COLOR[f.status] || 37, f.status[0].toUpperCase());
      console.log(`    ${ch} ${paint(2, f.path + (f.oldPath ? ` <- ${f.oldPath}` : ""))}`);
    }
  });
}

async function interactive(cwd, dryRun) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const it = rl[Symbol.asyncIterator]();
  const ask = async (q) => (process.stdout.write(q), ((await it.next()).value ?? "").trim());
  try {
    if (!isGitRepo(cwd)) {
      if (dryRun) { console.error("No Git repository found."); process.exitCode = 1; return; }
      if ((await ask("No Git repository found. Initialize Git here? [y/N] ")).toLowerCase() !== "y") return;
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
    const n = Number(await ask(`\nSuggested: ${groups.length}. How many commits? [Enter=${groups.length}] > `)) || 0;
    if (Number.isInteger(n) && n >= 1 && n !== groups.length) {
      const adj = adjustCount(groups, n); groups = adj.groups; if (adj.note) console.log(adj.note);
    }
    while (true) {
      console.log(""); showGroups(groups, true);
      const cmd = (await ask("\n[m] move [n] new [r] msg [o] reorder [c] continue [q] quit > ")).toLowerCase();
      if (cmd === "q") return console.log("Cancelled. No changes made.");
      if (cmd === "c") break;
      if (cmd === "r") {
        const g = groups[Number(await ask("Group # > ")) - 1];
        const m = g ? await ask(`Msg [${g.message}] > `) : "";
        if (m) { g.message = m; g.custom = true; }
      } else if (cmd === "o") {
        const ord = (await ask(`Order (1..${groups.length}) > `)).split(/[,\s]+/).map((x) => Number(x) - 1);
        if (ord.length === groups.length && new Set(ord).size === groups.length && ord.every((i) => groups[i])) {
          groups = ord.map((i) => groups[i]);
        } else console.log("Invalid order.");
      } else if (cmd === "m" || cmd === "n") {
        const src = groups[Number(await ask("From group # > ")) - 1];
        if (!src) continue;
        src.files.forEach((f, i) => console.log(`  ${i + 1}. ${f.path}`));
        const fi = Number(await ask("File # > ")) - 1;
        if (!src.files[fi]) continue;
        const [moved] = src.files.splice(fi, 1);
        if (cmd === "n") {
          const name = (await ask("New group name > ")) || "custom";
          groups.push(mkGroup(cleanWords(name).join("-") || "custom", name, "HIGH", [moved]));
        } else {
          const dst = groups[Number(await ask("To group # > ")) - 1];
          if (dst) { dst.files.push(moved); if (!dst.custom) dst.message = suggestMessage(dst); }
          else src.files.splice(fi, 0, moved);
        }
        if (src.files.length && !src.custom) src.message = suggestMessage(src);
        groups = groups.filter((g) => g.files.length > 0);
      }
    }
    for (let i = 0; i < groups.length; i++) {
      console.log(`\nCommit ${i + 1}/${groups.length}: ${groups[i].message}`);
      const custom = await ask("Message (Enter to accept) > ");
      if (custom) { groups[i].message = custom; groups[i].custom = true; }
    }
    console.log(`\nReady to create ${groups.length} commits:`);
    groups.forEach((g, i) => console.log(`  ${i + 1}. ${g.message} (${g.files.length} files)`));
    if ((await ask("Create these commits? [y/N] ")).toLowerCase() !== "y") return console.log("Cancelled.");
    const res = executeCommits(groups, info.root, baseFp);
    res.done.forEach((g) => console.log(`${paint(32, "ok")} ${g.message}`));
    if (res.failed) {
      console.error(`${paint(31, "fail")} ${res.failed.message}\n${res.error}\nRemaining: ${res.remaining.length}`);
      process.exitCode = 1;
    } else console.log(paint(32, `\nCreated ${res.done.length} commit(s).`));
  } finally { rl.close(); }
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
    const args = process.argv.slice(2);
    if (args.includes("--help") || args.includes("-h")) {
      console.log("Usage: slyce [--dry-run] [--help]\nOrganize uncommitted changes into reviewable commits.");
    } else interactive(process.cwd(), args.includes("--dry-run"));
}
