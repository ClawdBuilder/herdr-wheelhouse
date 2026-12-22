// Times wheelhouse-prs (PR & CI) outside Herdr, so a change can be compared with the version before it. It loads the
// mod's own code under the test harness (tests/wheelhouse-git/support/harness.mjs: stand-ins for "herdr" and the gpui
// modules) with an exec that really runs each command: here with spawn, on WSL with herdr-core's "hc exec --on", as
// Herdr's own remote exec does. Each run is a fresh node process, a cold panel with no cache, and the versions take
// turns, so a slow minute on GitHub falls on both.
//
//   node scripts/bench-wheelhouse-prs.mjs [--mod <folder>] [--before <git ref> | --before-mod <folder>]
//       [--win <dirs>|none] [--wsl <dirs>|none] [--machine wsl] [--runs 3] [--out <file.json>]
//
// --mod is the version to time, by default the installed copy (~/.config/herdr-app/mods/wheelhouse-prs). --before
// times this repo's mods/wheelhouse-prs at a commit beside it (--before HEAD: the last commit), --before-mod any other
// folder. <dirs> is a comma-separated list: on Windows by default this repo (one repository) and its parent folder
// (many); no WSL folders unless given. From Git Bash, set MSYS_NO_PATHCONV=1 so a /home/... folder arrives as written.
//
// For each folder it reports, as the median of the runs that met no error:
//   list   the first tab drawn with what the folder holds (inside one repository: its pull requests, read in full)
//   read   every GitHub read of the first tab done; calls: the execs it made (git and gh)
//   render one render() of what was read: the mod's own JavaScript with stand-in elements, median of 30
//   mine   a press on Mine after that: drawn, every read done, and its calls
// GitHub's answer time dominates and swings from minute to minute: compare the calls first, then the times.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const REPO = path.resolve(import.meta.dirname, "..");
const HARNESS = pathToFileURL(path.join(REPO, "tests", "wheelhouse-git", "support", "harness.mjs")).href;
const argv = process.argv.slice(2);

if (argv[0] === "--child") await child(...argv.slice(1));
else await main();

// ---- One run, in its own process: node caches a module per process, and a cold panel needs a fresh one ----

async function child(mod, root, machineArg) {
    const MACHINE = machineArg === "-" ? null : machineArg;
    process.env.WHEELHOUSE_GIT_DIR = mod;
    const H = await import(HARNESS);
    let inflight = 0,
        calls = 0,
        lastEnd = 0;
    const proc = (cmd, args, opts) =>
        new Promise((resolve) => {
            const p = spawn(cmd, args, { ...opts, windowsHide: true });
            let out = "",
                err = "";
            p.stdout.on("data", (d) => (out += d));
            p.stderr.on("data", (d) => (err += d));
            p.on("error", (e) => resolve({ code: 127, stdout: "", stderr: String(e.message) }));
            p.on("close", (code) => resolve({ code: code ?? 1, stdout: out, stderr: err }));
        });
    const exec = async (cmd, args, { cwd, on, timeout } = {}) => {
        inflight++, calls++;
        try {
            if (!on) return await proc(cmd, args, { cwd });
            const seconds = String(Math.max(1, Math.ceil((timeout ?? 30_000) / 1000)));
            const r = await proc("hc", ["exec", "--json", "--on", on, "--timeout", seconds, ...(cwd ? ["--cwd", cwd] : []), "--", cmd, ...args], {});
            const answer = JSON.parse(r.stdout.trim() || r.stderr.trim() || "{}");
            if (answer.error) throw new Error(answer.error.message);
            const text = (s) => Buffer.from(s ?? "", "base64").toString("utf8");
            return { code: answer.code ?? 1, stdout: text(answer.stdout), stderr: text(answer.stderr) };
        } finally {
            inflight--;
            lastEnd = performance.now();
        }
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // Settled: no exec running for 400 ms, so a read that starts another after a file read is still counted.
    const settle = async () => {
        let quiet = null;
        for (;;) {
            await new Promise((r) => setImmediate(r));
            if (inflight > 0) {
                quiet = null;
                await sleep(5);
                continue;
            }
            quiet ??= performance.now();
            if (performance.now() - quiet > 400) return;
            await sleep(10);
        }
    };
    const until = async (test, limit = 60_000) => {
        const start = performance.now();
        while (!test()) {
            if (performance.now() - start > limit) return false;
            await sleep(2);
        }
        return true;
    };
    const ctx = H.context(root, { machine: MACHINE, platform: process.platform === "win32" ? "windows" : "linux" });
    ctx.exec = exec;
    ctx.shown = "wheelhouse-prs";
    const { view, cx, timers } = await H.load();
    const t0 = performance.now();
    view.render(cx); // the first draw finds a new folder and asks for a read on the next tick
    for (const timer of timers.splice(0)) if (timer.ms === 0) await timer.fn(cx);
    const errors = [];
    if (!(await until(() => view.data?.main !== undefined))) errors.push("no list in 60 s");
    const list = performance.now() - t0;
    await settle();
    const read = lastEnd - t0,
        readCalls = calls;
    if (view.error) errors.push(String(view.error));
    const repos = view.single ? 1 : (view.data.main?.repos?.length ?? 0);
    const renders = [];
    for (let i = 0; i < 30; i++) {
        const r0 = performance.now();
        view.render(cx);
        renders.push(performance.now() - r0);
    }
    calls = 0;
    view.error = null;
    const m0 = performance.now();
    view.tab = "mine";
    if (view.data.mine === undefined) view.load(cx, true);
    if (!(await until(() => view.data?.mine !== undefined))) errors.push("no Mine in 60 s");
    const mine = performance.now() - m0;
    await settle();
    if (view.error) errors.push(String(view.error));
    const result = {
        repos,
        single: Boolean(view.single),
        list,
        read,
        calls: readCalls,
        render: median(renders),
        mine,
        mineRead: Math.max(0, lastEnd - m0),
        mineCalls: calls,
        errors: errors.map((e) => e.split("\n")[0].slice(0, 120)),
    };
    process.stdout.write(JSON.stringify(result) + "\n");
    process.exit(0);
}

// ---- The comparison ----

async function main() {
    const opt = (name, fallback) => {
        const i = argv.indexOf(`--${name}`);
        return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
    };
    const list = (value, fallback) =>
        value === undefined ? fallback : value === "none" ? [] : value.split(",").map((s) => s.trim()).filter(Boolean);
    const fwd = (p) => String(p).replace(/\\/g, "/");
    const MOD = fwd(path.resolve(opt("mod", path.join(homedir(), ".config", "herdr-app", "mods", "wheelhouse-prs"))));
    const WIN = list(opt("win"), process.platform === "win32" ? [REPO, path.dirname(REPO)].map(fwd) : []);
    const WSL = list(opt("wsl"), []);
    const MACHINE = opt("machine", "wsl");
    const RUNS = Math.max(1, Number(opt("runs", 3)));
    const OUT = opt("out", null);
    const mangled = WSL.find((f) => /^[A-Za-z]:[\\/]/.test(f));
    if (mangled) {
        process.stderr.write(`${mangled} is not a Linux path: from Git Bash, run with MSYS_NO_PATHCONV=1.\n`);
        process.exit(2);
    }

    // The version to compare with: a commit of this repo, written out file by file (no tar: Git Bash's would read C: as a
    // host), or a folder.
    let scratch = null,
        before = opt("before-mod", null);
    const ref = opt("before", null);
    if (ref) {
        scratch = mkdtempSync(path.join(tmpdir(), "bench-wheelhouse-prs-"));
        const git = (...args) => execFileSync("git", ["-C", REPO, ...args], { maxBuffer: 1 << 26 });
        for (const file of git("ls-tree", "-r", "--name-only", ref, "mods/wheelhouse-prs").toString().split("\n").filter(Boolean)) {
            mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
            writeFileSync(path.join(scratch, file), git("show", `${ref}:${file}`));
        }
        before = path.join(scratch, "mods", "wheelhouse-prs");
    }
    const versions = [{ name: "now", dir: MOD }, ...(before ? [{ name: ref ? `at ${ref}` : "before", dir: fwd(before) }] : [])];
    const folders = [...WIN.map((root) => ({ root, machine: null })), ...WSL.map((root) => ({ root, machine: MACHINE }))];

    const one = (dir, root, machine) =>
        new Promise((resolve) => {
            const p = spawn(process.execPath, [import.meta.filename, "--child", dir, root, machine ?? "-"], { windowsHide: true });
            let out = "",
                err = "";
            const timer = setTimeout(() => p.kill(), 300_000);
            p.stdout.on("data", (d) => (out += d));
            p.stderr.on("data", (d) => (err += d));
            p.on("close", () => {
                clearTimeout(timer);
                try {
                    resolve(JSON.parse(out.trim().split("\n").pop()));
                } catch {
                    resolve({ errors: [(err || out || "no answer").trim().split("\n").pop().slice(0, 160)] });
                }
            });
        });

    const results = [];
    for (const folder of folders) {
        process.stderr.write(`reading ${folder.machine ?? "here"} ${folder.root}\n`);
        const runs = Object.fromEntries(versions.map((v) => [v.name, []]));
        for (let i = 0; i < RUNS; i++) for (const v of versions) runs[v.name].push(await one(v.dir, folder.root, folder.machine));
        for (const v of versions) results.push({ ...folder, version: v.name, runs: runs[v.name] });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });

    const ms = (x) => (x == null ? "-" : x >= 100 ? String(Math.round(x)) : String(Math.round(x * 10) / 10));
    const rows = results.map((r) => {
        const ok = r.runs.filter((run) => !run.errors?.length);
        const m = (key) => (ok.length ? median(ok.map((run) => run[key])) : null);
        const first = ok[0] ?? {};
        return {
            machine: r.machine ?? "here",
            folder: r.root,
            version: r.version,
            repos: first.single ? "1 (inside)" : String(first.repos ?? "-"),
            list: ms(m("list")),
            read: ms(m("read")),
            calls: String(first.calls ?? "-"),
            render: ms(m("render")),
            mine: ms(m("mine")),
            "mine read": ms(m("mineRead")),
            "mine calls": String(first.mineCalls ?? "-"),
            ok: `${ok.length}/${r.runs.length}`,
            error: r.runs.flatMap((run) => run.errors ?? [])[0] ?? "",
        };
    });
    const keys = Object.keys(rows[0] ?? {});
    const width = Object.fromEntries(keys.map((k) => [k, Math.max(k.length, ...rows.map((row) => row[k].length))]));
    const line = (row) => keys.map((k) => row[k].padEnd(width[k])).join("  ").trimEnd();
    console.log(`wheelhouse-prs bench · ${versions.map((v) => `${v.name}: ${v.dir}`).join(" · ")} · ${RUNS} runs each · ms, median of the runs with no error`);
    console.log(line(Object.fromEntries(keys.map((k) => [k, k]))));
    for (const row of rows) console.log(line(row));
    if (OUT) {
        writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), versions, runs: RUNS, results }, null, 2));
        console.log(`JSON: ${OUT}`);
    }
}

function median(xs) {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}
