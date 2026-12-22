// Times wheelhouse-git outside Herdr, so a change to how it reads can be compared with the one before.
// It loads the mod's own code under node with stand-ins for "herdr", "gpui-kit" and the other Herdr modules, and an
// exec that really runs each command: here with child_process (on the PATH a Windows app gets, where sh is missing), or
// on WSL through wsl.exe or herdr-core's own "hc exec --on". It then drives the panel the way Herdr does (init, the
// one-second tick, a refresh after an action) and times each step.
//
//   node scripts/bench-wheelhouse-git.mjs [--mod <folder>] [--win <dirs>|none] [--wsl <dirs>|none] [--runs 3]
//       [--idle-minutes 5] [--wsl-via wsl|hc] [--local-via spawn|hc] [--distro Ubuntu-24.04] [--machine wsl]
//       [--scratch <dir>] [--no-actions] [--keep-scratch] [--label <name>] [--out <file.json>] [--compare <old.json>,...]
//       [--renders 30] [--render-only] [--herdr-render] [--herdr-runs 3]
//
// <dirs> is a comma-separated list. Defaults: the installed copy (~/.config/herdr-app/mods/wheelhouse-git); on Windows
// this repo, its parent folder and the home folder; no WSL folders. From Git Bash, set MSYS_NO_PATHCONV=1 so a /home/...
// folder arrives as written. Time is real while a read runs and fast-forwarded between reads (the mod's Date.now is
// shifted), so an idle minute costs only the reads it starts.
// Each wsl.exe start costs 150-1200 ms and varies from call to call, so "adjusted" WSL times through it are rough;
// --wsl-via hc reports each exec's own time on the machine, which makes them exact.
// render() is timed too, on what each folder's first read found: as it opens, with every band and file drawn, and with a
// filter typed. Under node the elements are stand-ins, so those times are the mod's own JavaScript, and the count of
// builder calls says how big the tree is; --herdr-render also times the same renders in Herdr's own engine (QuickJS and
// real elements) through `herdr-app check` on a probe copy of the mod written under --scratch. --render-only skips the
// warm reads, the idle minutes and the actions.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as fsp from "node:fs/promises";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// ---- Options ----
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);
const fwd = (p) => String(p).replace(/\\/g, "/");
const list = (value, fallback) =>
    value === undefined ? fallback : value === "none" ? [] : value.split(",").map((s) => s.trim()).filter(Boolean);

const HOME = homedir();
const REPO = path.resolve(import.meta.dirname, "..");
const MOD = path.resolve(opt("mod", path.join(HOME, ".config", "herdr-app", "mods", "wheelhouse-git")));
const MOD_NAME = path.basename(MOD);
const WIN = process.platform === "win32";
const WIN_FOLDERS = list(opt("win"), WIN ? [REPO, path.dirname(REPO), HOME].map(fwd) : []);
const WSL_FOLDERS = list(opt("wsl"), []);
// Git Bash rewrites /home/... arguments into C:/Program Files/Git/home/...: a WSL folder must stay a Linux path.
const mangled = WSL_FOLDERS.find((f) => /^[A-Za-z]:[\\/]/.test(f));
if (mangled) {
    process.stderr.write(`${mangled} is not a Linux path: from Git Bash, run with MSYS_NO_PATHCONV=1.\n`);
    process.exit(2);
}
const RUNS = Math.max(1, Number(opt("runs", 3)));
const IDLE_MINUTES = Math.max(1, Number(opt("idle-minutes", 5)));
const OPEN_SECONDS = 10;
const DISTRO = opt("distro", "Ubuntu-24.04");
const MACHINE = opt("machine", "wsl");
const WSL_VIA = opt("wsl-via", "wsl");
const LOCAL_VIA = opt("local-via", "spawn");
const SCRATCH = path.resolve(opt("scratch", tmpdir()));
const RENDER_ONLY = flag("render-only");
const ACTIONS = !flag("no-actions") && !RENDER_ONLY;
const RENDERS = Math.max(1, Number(opt("renders", 30)));
const HERDR_RENDER = flag("herdr-render");
const HERDR_RUNS = Math.max(1, Number(opt("herdr-runs", 3)));
const LABEL = opt("label", "");
const STAMP = new Date().toISOString().replace(/[:.]/g, "-");
const OUT = path.resolve(opt("out", path.join(tmpdir(), `bench-wheelhouse-git-${STAMP}.json`)));
// One or more earlier runs, comma-separated. Read now: --out may name the same file.
const BEFORE = list(opt("compare"), []).map((file) => ({ file, data: JSON.parse(readFileSync(file, "utf8")) }));
const print = (line = "") => process.stdout.write(`${line}\n`);

// ---- What every exec and file read did ----
// One log for the whole run; a phase is the slice of it between its start and its end. An exec is logged when it ends.
const LOG = [];
const MARKS = []; // each refresh() call: when, with which arguments, and whether it started a read
let inflight = 0;
const waiters = [];
const track = (delta) => {
    inflight += delta;
    if (inflight === 0) for (const wake of waiters.splice(0)) wake();
};

/** Waits until no exec or file read is running and the promise chains they woke have run. */
async function settle() {
    for (;;) {
        if (inflight > 0) await new Promise((wake) => waiters.push(wake));
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));
        if (inflight === 0) return;
    }
}

// ---- Running programs ----
function spawnProc(program, args, { cwd, env } = {}, limit = 600_000) {
    return new Promise((resolve, reject) => {
        let child,
            done = false,
            timedOut = false;
        const finish = (fn, value) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            fn(value);
        };
        try {
            child = spawn(program, args, { cwd, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
        } catch (error) {
            return reject(error);
        }
        const out = [],
            err = [];
        child.stdout.on("data", (d) => out.push(d));
        child.stderr.on("data", (d) => err.push(d));
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill();
        }, limit);
        child.on("error", (error) => finish(reject, error));
        child.on("close", (code) =>
            timedOut
                ? finish(reject, new Error(`timed out after ${limit} ms`))
                : finish(resolve, {
                      code: code ?? 1,
                      stdout: Buffer.concat(out).toString("utf8"),
                      stderr: Buffer.concat(err).toString("utf8"),
                  }),
        );
    });
}

// Herdr is started from the Start menu, so it has the PATH saved in the registry, not this shell's: Git for Windows'
// usr/bin (sh, awk, sed) is not on it. MSYS variables from a Git Bash parent are dropped for the same reason.
let LOCAL_ENV = process.env;
let SH_ON_PATH = null;
async function herdrEnvironment() {
    if (!WIN) return;
    const r = await spawnProc("powershell.exe", [
        "-NoProfile",
        "-Command",
        "[Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')",
    ]);
    const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !/^(path|msystem.*|msys.*|mingw.*|original_path)$/i.test(k)),
    );
    env.PATH = r.stdout.trim();
    LOCAL_ENV = env;
    SH_ON_PATH =
        env.PATH.split(";")
            .filter(Boolean)
            .find((dir) => existsSync(path.join(dir, "sh.exe"))) ?? null;
}

const b64 = (s) => Buffer.from(s ?? "", "base64").toString("utf8");

/** herdr-core's exec, as Herdr's own remote exec uses it; "ms" in its answer is the time on the machine itself. */
async function runHc(on, cmd, args, cwd, limit) {
    const seconds = String(Math.min(600, Math.max(1, Math.ceil(limit / 1000))));
    const r = await spawnProc(
        "hc",
        ["exec", "--json", ...(on ? ["--on", on] : []), "--timeout", seconds, ...(cwd ? ["--cwd", cwd] : []), "--", cmd, ...args],
        {},
        limit + 5000,
    );
    let answer;
    try {
        answer = JSON.parse(r.stdout.trim() || r.stderr.trim());
    } catch {
        throw new Error(`hc exec said: ${(r.stderr || r.stdout).trim()}`);
    }
    if (answer.error) throw new Error(answer.error.message);
    if (answer.timed_out) throw new Error(`timed out after ${limit} ms`);
    return { code: answer.code ?? 1, stdout: b64(answer.stdout), stderr: b64(answer.stderr), core: answer.ms };
}

async function runLocal(cmd, args, cwd, limit = 30_000) {
    if (LOCAL_VIA === "hc") return runHc(null, cmd, args, cwd, limit);
    // The messages herdr-core gives for the same failures.
    if (cwd && !existsSync(cwd)) throw new Error(`cannot start folder ${cwd}: The directory name is invalid. (os error 267)`);
    try {
        return await spawnProc(cmd, args, { cwd, env: LOCAL_ENV }, limit);
    } catch (error) {
        if (error.code === "ENOENT") throw new Error(`cannot start ${cmd}: program not found`);
        throw error;
    }
}

async function runRemote(cmd, args, cwd, limit = 30_000) {
    if (WSL_VIA === "hc") return runHc(MACHINE, cmd, args, cwd, limit);
    // -e runs the program with these exact arguments; "--" would hand one joined line to the login shell.
    const r = await spawnProc("wsl.exe", ["-d", DISTRO, "--cd", cwd || "~", "-e", cmd, ...args], {}, limit);
    if (/CreateProcessCommon:\d+: chdir\(/.test(r.stderr))
        throw new Error(`cannot start folder ${cwd}: No such file or directory (os error 2)`);
    if (/CreateProcessCommon:\d+: execvpe\(/.test(r.stderr))
        throw new Error(`cannot start ${cmd}: No such file or directory (os error 2)`);
    return r;
}

/** Herdr's exec: { code, stdout, stderr }, rejecting when the program or folder can't be started or it times out. */
async function exec(cmd, args = [], options = {}) {
    const { cwd, on = null } = options ?? {};
    const limit = Math.min(Math.max(1, Number(options?.timeout) || 30_000), 600_000);
    const rec = { kind: "exec", on, cmd, args: [...args], cwd, start: performance.now() };
    track(+1);
    try {
        if (on != null && on !== MACHINE) throw new Error(`machine ${on} is not reachable`);
        const r = on == null ? await runLocal(cmd, args, cwd, limit) : await runRemote(cmd, args, cwd, limit);
        rec.code = r.code;
        if (r.core != null) rec.core = r.core;
        return { code: r.code, stdout: r.stdout, stderr: r.stderr };
    } catch (error) {
        rec.rejected = error.message;
        throw error;
    } finally {
        rec.end = performance.now();
        LOG.push(rec);
        track(-1);
    }
}

async function fsOp(op, target, fn) {
    const rec = { kind: "fs", op, path: fwd(target), start: performance.now() };
    track(+1);
    try {
        return await fn();
    } catch (error) {
        rec.rejected = error.message;
        throw error;
    } finally {
        rec.end = performance.now();
        LOG.push(rec);
        track(-1);
    }
}

// Herdr's "fs/promises": reads inside the home folder only, and a Dirent with nothing but name and isDirectory().
function readable(target) {
    const full = path.resolve(target).toLowerCase(),
        home = HOME.toLowerCase();
    if (full !== home && !full.startsWith(home + path.sep)) throw new Error(`${target} is outside the home folder`);
}
const refuse = (op) => (target) =>
    fsOp(op, target, async () => {
        throw new Error("the benchmark writes no files");
    });
const herdrFs = {
    readFile: (target, encoding) =>
        fsOp("readFile", target, async () => {
            readable(target);
            const bytes = await fsp.readFile(target);
            return encoding ? bytes.toString("utf8") : new Uint8Array(bytes);
        }),
    readdir: (target, options) =>
        fsOp("readdir", target, async () => {
            readable(target);
            const entries = await fsp.readdir(target, { withFileTypes: true });
            return options?.withFileTypes
                ? entries.map((d) => ({ name: d.name, isDirectory: () => d.isDirectory() }))
                : entries.map((d) => d.name);
        }),
    exists: (target) =>
        fsOp("exists", target, async () => {
            readable(target);
            return fsp.access(target).then(
                () => true,
                () => false,
            );
        }),
    writeFile: refuse("writeFile"),
    unlink: refuse("unlink"),
    rmdir: refuse("rmdir"),
    mkdir: refuse("mkdir"),
};

// ---- The panel's world: one space, one focused terminal in the folder, the panel on screen ----
const CTX = { root: null, on: null, shared: {}, storage: new Map(), outbox: [] };
const appHome = () =>
    fwd(path.basename(path.dirname(MOD)) === "mods" ? path.dirname(path.dirname(MOD)) : path.join(HOME, ".config", "herdr-app"));
const never = () => {
    const p = new Promise(() => {});
    p.cancel = () => {};
    return p;
};
const herdr = {
    exec,
    hc: async (args) => (CTX.outbox.push({ hc: args }), { code: 0, stdout: "", stderr: "" }),
    home: () => fwd(HOME),
    appHome,
    checking: () => false,
    readTextFile: (target, options) =>
        fsOp("readTextFile", target, async () => {
            if (options?.on) {
                const r = await runRemote("cat", [target]);
                return r.code === 0 ? r.stdout : null;
            }
            return fsp.readFile(target, "utf8").catch(() => null);
        }),
    writeTextFile: async (target) => (CTX.outbox.push({ write: target }), null),
    knownAgents: async () => [],
    machines: () => [
        { name: null, layout: "ready" },
        { name: MACHINE, layout: "ready" },
    ],
    spaces: () => [
        {
            active: true,
            id: "bench",
            name: "bench",
            folder: CTX.root,
            machine: CTX.on,
            tabs: [{ id: "bench-tab", name: "bench", active: true }],
        },
    ],
    panes: () => [{ pane: "bench-pane", tab: "bench-tab", space: "bench", terminal: "bench-t1", cwd: CTX.root }],
    terminals: () => [],
    agents: () => [],
    focused: () => ({
        space: "bench",
        tab: "bench-tab",
        pane: "bench-pane",
        terminal: "bench-t1",
        shown: null,
        agent: null,
        cwd: CTX.root,
    }),
    layout: () => ({
        type: "stack",
        id: "panel-body",
        active: MOD_NAME,
        children: [{ id: MOD_NAME, type: "block", content: { mod: MOD_NAME } }],
    }),
    window: () => ({
        platform: WIN ? "windows" : process.platform === "darwin" ? "macos" : "linux",
        titlebar: "none",
        buttons: false,
        maximized: false,
        fullscreen: false,
        active: true,
        visible: true,
    }),
    theme: () => new Proxy({}, { get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : "#808080") }),
    settings: () => ({ ui_font_size: 13 }),
    props: () => ({}),
    shared: (key) => CTX.shared[key],
    setShared: (key, value) => {
        CTX.shared[key] = value;
    },
    run: async (name, args) => (CTX.outbox.push({ run: name, args }), {}),
    openOverlay: (o) => CTX.outbox.push({ overlay: o?.mod ?? o?.kind }),
    closeOverlay: () => {},
    notify: (n) => CTX.outbox.push({ notify: n }),
    nextCommand: never,
    watchFolder: (target) => (CTX.outbox.push({ watch: fwd(target) }), never()),
    setWindowTitle: () => null,
    setBadge: () => null,
};

// GPUI elements are never drawn here: any method on any element returns another element, and the ones that take a
// callback run it at once, as Herdr does (`when`, `map`, and the hover, active and focus styles). Each call is counted.
let elementCalls = 0;
const callbacks = Object.assign(Object.create(null), {
    when: (condition, branch) => (condition ? branch(element) : element),
    map: (transform) => transform(element),
    hover: (declare) => (declare(element), element),
    active: (declare) => (declare(element), element),
    focus: (declare) => (declare(element), element),
});
const element = new Proxy(function () {}, {
    get: (_t, k) =>
        k === "then" || typeof k === "symbol"
            ? undefined
            : k in callbacks
              ? (...a) => (elementCalls++, callbacks[k](...a))
              : element,
    apply: () => (elementCalls++, element),
    construct: () => (elementCalls++, element),
});
class BenchState {
    static new(options) {
        return new BenchState(options);
    }
    constructor(options) {
        this.text = String(options?.value ?? "");
        this.handlers = {};
        return new Proxy(this, {
            get: (t, k) => (k in t ? t[k] : k === "then" || typeof k === "symbol" ? undefined : () => undefined),
        });
    }
    value() {
        return this.text;
    }
    set_value(text) {
        this.text = String(text ?? "");
    }
    on(event, fn) {
        (this.handlers[event] ??= []).push(fn);
    }
    is_focused() {
        return false;
    }
}
globalThis.__BENCH = { herdr, fs: herdrFs, element, BenchState };
globalThis.localStorage = {
    getItem: (k) => (CTX.storage.has(k) ? CTX.storage.get(k) : null),
    setItem: (k, v) => CTX.storage.set(k, String(v)),
    removeItem: (k) => CTX.storage.delete(k),
};

// ---- Loading the mod ----
function modFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory() && entry.name !== "node_modules") out.push(...modFiles(full));
        else if (/\.m?js$/.test(entry.name)) out.push(full);
    }
    return out.sort();
}
const GPUI = new Set(["gpui", "gpui-base", "gpui-kit", "gpui-component", "gpui-shell", "gpui-fps"]);
const STUBBED = new Set([...GPUI, "herdr", "fs/promises", "net", "websocket"]);

/** Every name the mod imports from a module Herdr provides, so each stand-in exports those as well as its own. */
function importedNames(files) {
    const names = {};
    for (const file of files) {
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(/import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g)) {
            if (!STUBBED.has(m[2])) continue;
            const set = (names[GPUI.has(m[2]) ? "gpui" : m[2]] ??= new Set());
            for (const part of m[1].match(/\{([\s\S]*)\}/)?.[1].split(",") ?? [])
                if (part.trim()) set.add(part.trim().split(/\s+as\s+/)[0]);
        }
    }
    return names;
}

function stubSources(names) {
    const ident = /^[A-Za-z_$][\w$]*$/;
    const each = (set, line) => [...set].filter((n) => ident.test(n)).map(line).join("\n");
    const herdrNames = new Set([...Object.keys(herdr), ...(names.herdr ?? [])]);
    const gpuiNames = new Set(["View", ...(names.gpui ?? [])]);
    const fsNames = new Set([...Object.keys(herdrFs), ...(names["fs/promises"] ?? [])]);
    const gpuiLine = (n) =>
        n === "View"
            ? "export class View { constructor() {} }"
            : /State$/.test(n)
              ? `export const ${n} = B.BenchState;`
              : `export const ${n} = B.element;`;
    const src = {
        herdr: [
            "const H = globalThis.__BENCH.herdr;",
            each(herdrNames, (n) => `export const ${n} = (...a) => (H.${n} ? H.${n}(...a) : null);`),
            "export default H;",
        ].join("\n"),
        gpui: ["const B = globalThis.__BENCH;", each(gpuiNames, gpuiLine), "export default B.element;"].join("\n"),
        "fs/promises": [
            "const F = globalThis.__BENCH.fs;",
            each(fsNames, (n) => `export const ${n} = (...a) => F.${n}(...a);`),
            "export default F;",
        ].join("\n"),
        net: "export const connect = async () => { throw new Error('no network in the benchmark'); }; export default { connect };",
        websocket: "export const WebSocket = { connect: async () => { throw new Error('no network in the benchmark'); } };",
    };
    return Object.fromEntries(
        [...STUBBED].map((spec) => [spec, `data:text/javascript,${encodeURIComponent(src[GPUI.has(spec) ? "gpui" : spec])}`]),
    );
}

const FILES = modFiles(MOD);
const STUBS = stubSources(importedNames(FILES));
registerHooks({
    resolve(specifier, context, next) {
        if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
        const resolved = next(specifier, context);
        // Each panel loads its own copy of every file of the mod, so no module state survives from the one before.
        const copy = context.parentURL?.match(/\?bench=\d+$/)?.[0];
        if (copy && /^\.\.?\//.test(specifier) && resolved.url.startsWith("file:") && !resolved.url.includes("?"))
            return { ...resolved, url: resolved.url + copy };
        return resolved;
    },
});
const MOD_HASH = createHash("sha1")
    .update(Buffer.concat(FILES.map((f) => readFileSync(f))))
    .digest("hex")
    .slice(0, 12);

// The mod's console goes to the JSON, not between the table rows.
const consoleLines = [];
for (const level of ["log", "info", "warn", "error", "debug"])
    console[level] = (...a) =>
        consoleLines.length < 200 && consoleLines.push(`${level}: ${a.map(String).join(" ").slice(0, 300)}`);
const problems = [];
process.on("unhandledRejection", (e) => problems.push(`unhandled rejection: ${String(e?.stack ?? e).split("\n")[0]}`));

// ---- Time: real while a read runs, fast-forwarded between ----
let offset = 0;
const realNow = Date.now.bind(Date);
Date.now = () => realNow() + offset;

function makePanel() {
    const panel = { timers: new Set(), errors: [], notifies: 0 };
    const fail = (e) =>
        panel.errors.length < 20 && panel.errors.push(String(e?.stack ?? e).split("\n").slice(0, 3).join(" | "));
    const add = (ms, fn, every) => {
        const timer = { ms: Math.max(1, Number(ms) || 0), fn, every, due: Date.now() + (Number(ms) || 0) };
        panel.timers.add(timer);
        return { cancel: () => panel.timers.delete(timer) };
    };
    const base = {
        timer: { every: (ms, fn) => add(ms, fn, true), after: (ms, fn) => add(ms, fn, false) },
        spawn: (fn) => {
            Promise.resolve()
                .then(() => fn(cx))
                .catch(fail);
        },
        notify: () => {
            panel.notifies++;
        },
        focus_handle: () => ({ focus() {}, blur() {}, is_focused: () => false }),
    };
    const cx = new Proxy(base, {
        get: (t, k) => (k in t ? t[k] : k === "then" || typeof k === "symbol" ? undefined : () => undefined),
    });
    panel.cx = cx;
    panel.fail = fail;
    panel.fire = () => {
        const now = Date.now();
        for (const timer of [...panel.timers].sort((a, b) => a.due - b.due)) {
            if (timer.due > now || !panel.timers.has(timer)) continue;
            if (timer.every) timer.due = now + timer.ms;
            else panel.timers.delete(timer);
            try {
                const r = timer.fn(cx);
                if (r && typeof r.then === "function") r.catch(fail);
            } catch (e) {
                fail(e);
            }
        }
    };
    return panel;
}

let loads = 0;
async function openPanel(root, on) {
    CTX.root = root;
    CTX.on = on;
    CTX.shared = {};
    CTX.storage = new Map();
    const mod = await import(`${pathToFileURL(path.join(MOD, "main.js")).href}?bench=${++loads}`);
    const panel = makePanel();
    const view = new mod.default({}, panel.cx);
    // Every refresh() call is marked, so a phase can say how many reads it started and when the read after an action began.
    if (typeof view.refresh === "function") {
        const refresh = view.refresh.bind(view);
        view.refresh = (...a) => {
            const mark = { t: performance.now(), user: a[1] ?? false, full: a[2] ?? false, only: a[3] ?? null };
            MARKS.push(mark);
            const r = refresh(...a);
            mark.started = view.loading === true;
            return r;
        };
    }
    return { view, panel, init: () => view.init?.({}, panel.cx) };
}

/** Runs the action, then waits for its work and for done(), ticking the panel's timers forward when it waits on them. */
async function phase(panel, action, done = () => true, { step = 250, maxWaitMs = 60_000 } = {}) {
    await settle();
    const from = LOG.length,
        marksFrom = MARKS.length,
        t0 = performance.now();
    try {
        await action();
    } catch (e) {
        panel.fail(e);
    }
    let waited = 0;
    for (;;) {
        await settle();
        if (done() || waited >= maxWaitMs) break;
        offset += step;
        waited += step;
        panel.fire();
    }
    return { ms: performance.now() - t0, waitedMs: waited, ops: LOG.slice(from), marks: MARKS.slice(marksFrom), t0 };
}

/** Some seconds of the panel's life with nothing happening: each second its timers fire, and what they start runs. */
async function fastForward(panel, seconds) {
    await settle();
    const from = LOG.length,
        marksFrom = MARKS.length,
        t0 = performance.now();
    for (let i = 0; i < seconds; i++) {
        offset += 1000;
        panel.fire();
        await settle();
    }
    return { ms: performance.now() - t0, ops: LOG.slice(from), marks: MARKS.slice(marksFrom), t0 };
}

// ---- Numbers ----
const round = (n) => (n == null || Number.isNaN(n) ? null : Math.round(n));
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const median = (xs) => {
    if (!xs.length) return null;
    const s = [...xs].sort((a, b) => a - b);
    return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
/** The longest run of execs that ran one after another: the ones whose per-exec overhead sits in the wall time. */
function chain(execs) {
    const out = [];
    let last = -Infinity;
    for (const e of [...execs].sort((a, b) => a.end - b.end))
        if (e.start >= last) {
            out.push(e);
            last = e.end;
        }
    return out;
}
function maxParallel(execs) {
    const edges = execs.flatMap((e) => [
        [e.start, 1],
        [e.end, -1],
    ]);
    let now = 0,
        most = 0;
    for (const [, d] of edges.sort((a, b) => a[0] - b[0] || a[1] - b[1])) most = Math.max(most, (now += d));
    return most;
}
const label = (e) =>
    [e.cmd, ...e.args.map((a) => (a.includes("\n") || a.length > 80 ? `[${a.length} B]` : a))].join(" ").slice(0, 160);

let OVERHEAD = 0; // per remote exec through wsl.exe, from measureOverheads()
const dur = (o) => o.end - o.start;
/** What a remote exec spent getting there and back: measured by hc ("ms" is the time on the machine), else OVERHEAD. */
const transport = (e) => (e.on == null ? 0 : e.core != null ? Math.max(0, dur(e) - e.core) : Math.min(OVERHEAD, dur(e)));

function summarize(ph, { commands = true } = {}) {
    const execs = ph.ops.filter((o) => o.kind === "exec"),
        files = ph.ops.filter((o) => o.kind === "fs"),
        remote = execs.filter((e) => e.on != null);
    const out = {
        ms: round(ph.ms),
        adjMs: round(Math.max(0, ph.ms - sum(chain(remote).map(transport)))),
        execs: execs.length,
        execMs: round(sum(execs.map(dur))),
        execAdjMs: round(sum(execs.map((e) => dur(e) - transport(e)))),
        maxExecMs: round(Math.max(0, ...execs.map(dur))),
        chain: chain(execs).length,
        maxParallel: maxParallel(execs),
        failed: execs.filter((e) => e.rejected || e.code !== 0).length,
        fs: files.length,
        fsMs: round(sum(files.map(dur))),
        refreshCalls: ph.marks.length,
        reads: ph.marks.filter((m) => m.started).length,
    };
    if (execs.some((e) => e.core != null)) out.coreMs = round(sum(execs.map((e) => e.core ?? 0)));
    if (ph.waitedMs) out.waitedVirtualMs = ph.waitedMs;
    if (commands)
        out.commands = execs.slice(0, 60).map((e) => ({
            cmd: label(e),
            cwd: e.cwd ?? null,
            ms: round(dur(e)),
            code: e.code ?? null,
            ...(e.rejected ? { rejected: e.rejected } : {}),
        }));
    return out;
}

function state(view) {
    const repos = Array.isArray(view.repos) ? view.repos : null;
    return {
        repos: repos?.length ?? null,
        files: repos ? sum(repos.map((r) => r.files?.length ?? 0)) : null,
        repoErrors: repos ? repos.filter((r) => r.error).length : null,
        error: view.error ?? null,
    };
}

const readDone = (view) =>
    typeof view.loaded !== "boolean" ? true : !view.loading && (view.loaded || Boolean(view.error));
const samePath = (a, b) => {
    const norm = (p) => fwd(p ?? "").replace(/\/+$/, "");
    return WIN ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

async function repeat(n, fn) {
    const runs = [];
    for (let i = 0; i < n; i++) runs.push(await fn());
    return {
        ...runs[runs.length - 1],
        ms: round(median(runs.map((r) => r.ms))),
        adjMs: round(median(runs.map((r) => r.adjMs))),
        runsMs: runs.map((r) => r.ms),
    };
}

// ---- render() ----
const hundredths = (n) => (n == null ? null : Math.round(n * 100) / 100);

/** One render() case: the median time to build the tree over RENDERS renders after three to warm up, and the builder
 *  calls one render makes. `before` runs ahead of each render and is timed with it (a keystroke's rebuild). */
function timeRender(view, cx, before = () => {}) {
    const ms = [];
    let calls = 0;
    for (let i = 0; i < RENDERS + 3; i++) {
        const from = elementCalls,
            t = performance.now();
        before();
        view.render(cx);
        if (i >= 3) ms.push(performance.now() - t);
        calls = elementCalls - from;
    }
    return { ms: hundredths(median(ms)), maxMs: hundredths(Math.max(...ms)), calls, bands: view.bands?.length ?? null };
}

/** Puts the view into one of the render cases and returns how to undo it. "open": as the read left it. "everything":
 *  every band open, the clean repos' line too, and Show all on each. "filter": each keystroke of a filter that matches
 *  nearly every repo and file ("e"), its rebuild included. */
const RENDER_CASES = {
    open: () => ({}),
    everything: (view) => {
        const saved = { cleanOpen: view.cleanOpen, opened: view.opened, shut: view.shut, fileAll: view.fileAll };
        const paths = view.repos.map((r) => r.path);
        Object.assign(view, { cleanOpen: true, opened: new Set(paths), shut: new Set(), fileAll: new Set(paths) });
        return { undo: () => Object.assign(view, saved) };
    },
    filter: (view) => ({
        before: () => {
            view.filter = "e";
            view.rebuildView();
        },
        undo: () => {
            view.filter = "";
            view.rebuildView();
        },
    }),
};

function renderCases(view, cx) {
    if (typeof view.render !== "function" || !Array.isArray(view.repos) || typeof view.rebuildView !== "function")
        return null;
    const out = {};
    for (const [name, setup] of Object.entries(RENDER_CASES)) {
        const { before, undo } = setup(view);
        out[name] = timeRender(view, cx, before);
        undo?.();
    }
    view.render(cx);
    return out;
}

// The probe's view is the panel itself with the read's checkouts in place and nothing that reads, ticks or follows focus.
// Its render times one case and throws the time, which `herdr-app check` prints as the mod's error. A check stops a render
// after about 40 ms, so the first render is timed alone and the median of the ones that fit after it is the case's time.
const PROBE = `import Panel from "./panel.js";
import fixture from "./fixture.js";

const now = () => globalThis.performance?.now?.() ?? Date.now();
const CASES = {
    open: () => ({}),
    everything: (view) => {
        const paths = view.repos.map((r) => r.path);
        Object.assign(view, { cleanOpen: true, opened: new Set(paths), shut: new Set(), fileAll: new Set(paths) });
        return {};
    },
    filter: (view) => ({ before: () => { view.filter = "e"; view.rebuildView(); } }),
};

export default class Probe extends Panel {
    init(props, cx) {
        super.init(props, cx);
        Object.assign(this, { repos: fixture.repos, loaded: true, switching: false, error: null, view: null });
        this.loadedContext = this.context;
    }
    locate() {
        this.loc = { root: fixture.root, on: fixture.on, space: null, follow: true };
        this.context = "probe";
        return this.context;
    }
    refresh() {}
    loadConfig() {}
    tick() {}
    render(cx) {
        const { before = () => {} } = CASES[fixture.case](this);
        const timed = () => {
            const t = now();
            before();
            super.render(cx);
            return now() - t;
        };
        // The first render also pays for what is done once (the icons, the module's first calls): timed apart.
        const first = timed();
        const times = [];
        const start = now();
        if (first < 15) while (times.length < 20 && now() - start + first < 22) times.push(timed());
        const two = (n) => Math.round(n * 100) / 100;
        const ms = times.length ? times.sort((a, b) => a - b)[times.length >> 1] : first;
        throw new Error(\`PROBE \${JSON.stringify({ ms: two(ms), first: two(first), n: times.length })}\`);
    }
}
`;

/** The render cases in Herdr's engine: a probe copy of the mod (under --scratch, never in Herdr's mods folder) whose
 *  fixture is this read's checkouts, loaded once per case by `herdr-app check`. ms per render; a case whose one render
 *  outlived the check's limit says so. */
async function herdrRender(view, on, folder) {
    const dir = path.join(SCRATCH, "wheelhouse-git-render-probe");
    rmSync(dir, { recursive: true, force: true });
    for (const from of [...FILES, path.join(MOD, "mod.json")]) {
        const rel = path.relative(MOD, from),
            to = path.join(dir, rel === "main.js" ? "panel.js" : rel);
        mkdirSync(path.dirname(to), { recursive: true });
        writeFileSync(to, readFileSync(from));
    }
    writeFileSync(path.join(dir, "main.js"), PROBE);
    const out = {};
    for (const name of Object.keys(RENDER_CASES)) {
        const fixture = { case: name, root: folder, on, repos: view.repos };
        writeFileSync(path.join(dir, "fixture.js"), `export default ${JSON.stringify(fixture)};\n`);
        const runs = [];
        for (let i = 0; i < HERDR_RUNS; i++) {
            const r = await spawnProc("herdr-app", ["check", fwd(dir)], { env: LOCAL_ENV }, 120_000).catch((e) => ({
                stdout: "",
                stderr: e.message,
            }));
            const said = `${r.stdout}\n${r.stderr}`,
                found = said.match(/PROBE (\{[^\n]*?\})\s*$/m);
            runs.push(
                found
                    ? JSON.parse(found[1])
                    : /^interrupted/m.test(said)
                      ? { ms: null, error: "a render outlived the check's limit (about 40 ms)" }
                      : { ms: null, error: said.trim().split("\n").slice(-2).join(" ").slice(0, 200) },
            );
        }
        const done = runs.filter((r) => r.ms != null);
        out[name] = done.length
            ? { ms: hundredths(median(done.map((r) => r.ms))), first: hundredths(median(done.map((r) => r.first))), runs: runs.length, failed: runs.length - done.length }
            : runs[0];
    }
    return out;
}

// ---- Benchmarks ----
async function benchFolder(machine, folder) {
    const on = machine === "wsl" ? MACHINE : null;
    const result = { machine, folder, on };
    const { view, panel, init } = await openPanel(folder, on);
    const cold = await phase(panel, init, () => readDone(view));
    result.cold = { ...summarize(cold), ...state(view) };
    result.render = renderCases(view, panel.cx);
    if (HERDR_RENDER && result.render) result.renderHerdr = await herdrRender(view, on, folder);
    result.afterOpen = { seconds: OPEN_SECONDS, ...summarize(await fastForward(panel, OPEN_SECONDS)) };
    if (RENDER_ONLY) {
        result.end = state(view);
        result.mod = { errors: panel.errors, notifies: panel.notifies };
        panel.timers.clear();
        return result;
    }
    if (typeof view.refresh !== "function") {
        result.skipped = "the view has no refresh(cx, user, full, only)";
        return result;
    }
    const read = (args) => async () =>
        summarize(await phase(panel, () => view.refresh(panel.cx, ...args), () => readDone(view)));
    // The backstop's read and a trigger's: reads nobody asked for, which may keep what the read before found. Then the
    // Refresh button's, which reads everything.
    result.warmFull = await repeat(RUNS, read([false, true]));
    result.warmVisible = await repeat(RUNS, read([false, false]));
    result.user = await repeat(RUNS, read([true, true]));
    const repos = Array.isArray(view.repos) ? view.repos : [];
    const one =
        repos.find((r) => samePath(r.path, folder)) ??
        repos.find((r) => fwd(folder).startsWith(`${fwd(r.path)}/`)) ??
        repos[0];
    result.oneRepo = one
        ? { path: one.path, ...(await repeat(RUNS, read([false, false, one.path]))) }
        : { skipped: `no repo was read${view.error ? `: ${view.error}` : ""}` };
    const idle = summarize(await fastForward(panel, IDLE_MINUTES * 60), { commands: false });
    result.idle = {
        minutes: IDLE_MINUTES,
        execsPerMin: idle.execs / IDLE_MINUTES,
        execMsPerMin: round(idle.execMs / IDLE_MINUTES),
        execAdjMsPerMin: round(idle.execAdjMs / IDLE_MINUTES),
        fsPerMin: idle.fs / IDLE_MINUTES,
        readsPerMin: idle.reads / IDLE_MINUTES,
        refreshCallsPerMin: idle.refreshCalls / IDLE_MINUTES,
    };
    result.end = state(view);
    result.mod = { errors: panel.errors, notifies: panel.notifies };
    panel.timers.clear();
    // More first reads, each by a panel of its own, for a median.
    const colds = [result.cold];
    for (let i = 1; i < RUNS; i++) {
        const again = await openPanel(folder, on);
        colds.push(summarize(await phase(again.panel, again.init, () => readDone(again.view)), { commands: false }));
        again.panel.timers.clear();
    }
    result.cold = {
        ...result.cold,
        ms: round(median(colds.map((c) => c.ms))),
        adjMs: round(median(colds.map((c) => c.adjMs))),
        runsMs: colds.map((c) => c.ms),
    };
    return result;
}

/** A throwaway repo with one commit and one changed file, here (under --scratch) or in WSL's /tmp. */
async function scratchRepo(machine) {
    const remote = machine === "wsl";
    const run = (args, cwd) => (remote ? runRemote("git", args, cwd) : runLocal("git", args, cwd));
    let dir;
    if (remote) {
        const r = await runRemote("mktemp", ["-d", "/tmp/wheelhouse-git-bench.XXXXXX"]);
        dir = `${r.stdout.trim()}/repo`;
        await runRemote("mkdir", [dir]);
    } else {
        mkdirSync(SCRATCH, { recursive: true });
        dir = fwd(path.join(mkdtempSync(path.join(SCRATCH, "wheelhouse-git-bench-")), "repo"));
        mkdirSync(dir);
    }
    const write = async (name, text) => {
        if (remote) await runRemote("sh", ["-c", 'printf %s "$1" > "$2"', "sh", text, name], dir);
        else writeFileSync(path.join(dir, name), text);
    };
    for (const args of [
        ["init", "-q", "-b", "main"],
        ["config", "user.name", "Wheelhouse Bench"],
        ["config", "user.email", "bench@example.invalid"],
        ["config", "commit.gpgsign", "false"],
        // Hooks from a global core.hooksPath would time the person's hooks, not the panel.
        ["config", "core.hooksPath", ".git/no-hooks"],
    ])
        await run(args, dir);
    await write("README.md", "bench\n");
    await write("a.txt", "one\n");
    await run(["add", "-A"], dir);
    await run(["commit", "-q", "-m", "init"], dir);
    await write("a.txt", "one\ntwo\n");
    const cleanup = async () => {
        if (flag("keep-scratch")) return;
        if (remote) await runRemote("rm", ["-rf", dir.replace(/\/repo$/, "")]);
        else rmSync(path.dirname(dir), { recursive: true, force: true });
    };
    return { dir, write, run, cleanup };
}

async function benchActions(machine) {
    const on = machine === "wsl" ? MACHINE : null;
    const repo = await scratchRepo(machine);
    const out = { machine, repo: repo.dir, rounds: [] };
    try {
        // The floor: the same git commands with nothing around them.
        const floor = { status: [], add: [], restore: [], commit: [] };
        for (let i = 0; i < RUNS; i++) {
            const name = `floor-${i}.txt`;
            await repo.write(name, "floor\n");
            const time = async (key, args) => {
                const t = performance.now();
                await repo.run(args, repo.dir);
                floor[key].push(performance.now() - t);
            };
            await time("status", ["--no-optional-locks", "status", "--porcelain=v1", "-b"]);
            await time("add", ["--literal-pathspecs", "add", "--", name]);
            await time("restore", ["--literal-pathspecs", "restore", "--staged", "--", name]);
            await repo.run(["add", "--", name], repo.dir);
            await time("commit", ["commit", "-q", "-m", `floor ${i}`]);
        }
        out.gitFloorMs = Object.fromEntries(Object.entries(floor).map(([k, v]) => [k, round(median(v))]));

        const { view, panel, init } = await openPanel(repo.dir, on);
        out.cold = { ...summarize(await phase(panel, init, () => readDone(view))), ...state(view) };
        const repoOf = () => (view.repos ?? []).find((r) => samePath(r.path, repo.dir)) ?? view.repos?.[0];
        if (!repoOf()) {
            out.skipped = `the panel read no repo${view.error ? `: ${view.error}` : ""}`;
            return out;
        }
        const missing = ["stageClick", "commitNow"].filter((m) => typeof view[m] !== "function");
        if (missing.length) {
            out.skipped = `the view has no ${missing.join(", ")}`;
            return out;
        }
        const action = async (fn, check) => {
            // When the clicked row first shows the result: at once for an optimistic change, else when a read lands.
            let shownAt = null;
            const look = () => {
                if (shownAt === null && check()) shownAt = performance.now();
            };
            const poll = setInterval(look, 1);
            const ph = await phase(
                panel,
                () => {
                    fn();
                    look();
                },
                () => !view.loading,
            );
            clearInterval(poll);
            look();
            const first = ph.marks[0];
            const note = view.notes?.[repoOf()?.path];
            const before = ph.ops.filter((o) => o.kind === "exec" && o.on != null && shownAt !== null && o.end <= shownAt);
            return {
                ...summarize(ph),
                // Click to the git command's end, then the one-repo read that follows it.
                actionMs: first ? round(first.t - ph.t0) : null,
                refreshMs: first ? round(ph.t0 + ph.ms - first.t) : null,
                shownMs: shownAt === null ? null : round(shownAt - ph.t0),
                shownAdjMs: shownAt === null ? null : round(Math.max(0, shownAt - ph.t0 - sum(chain(before).map(transport)))),
                ok: Boolean(check()),
                ...(note && !note.ok ? { note: note.message } : {}),
                ...(view.error ? { error: view.error } : {}),
            };
        };
        for (let i = 0; i < RUNS; i++) {
            const name = `bench-${i}.txt`,
                message = `bench round ${i}`,
                row = { file: name };
            out.rounds.push(row);
            await repo.write(name, `round ${i}\n`);
            await phase(panel, () => view.refresh(panel.cx, false, false, repoOf().path), () => !view.loading);
            const fileOf = () => repoOf()?.files?.find((f) => f.path === name);
            if (!fileOf()) {
                row.error = `${name} did not show after a one-repo refresh${view.error ? `: ${view.error}` : ""}`;
                break;
            }
            row.stage = await action(
                () => view.stageClick(panel.cx, repoOf(), fileOf(), true),
                () => fileOf()?.staged === true,
            );
            row.unstage = await action(
                () => view.stageClick(panel.cx, repoOf(), fileOf(), false),
                () => fileOf() && !fileOf().staged,
            );
            await action(
                () => view.stageClick(panel.cx, repoOf(), fileOf(), true),
                () => true,
            );
            view.makeCommitBoxes?.(panel.cx);
            view.commits?.get?.(repoOf().path)?.set_value(message);
            row.commit = await action(
                () => view.commitNow(panel.cx, repoOf()),
                () => !fileOf() && repoOf()?.head?.subject === message,
            );
        }
        out.summary = Object.fromEntries(
            ["stage", "unstage", "commit"].map((key) => {
                const runs = out.rounds.map((r) => r[key]).filter(Boolean);
                const pick = (k) => runs.map((r) => r[k]).filter((x) => x != null);
                return [
                    key,
                    {
                        ms: round(median(pick("ms"))),
                        adjMs: round(median(pick("adjMs"))),
                        actionMs: round(median(pick("actionMs"))),
                        refreshMs: round(median(pick("refreshMs"))),
                        shownMs: round(median(pick("shownMs"))),
                        shownAdjMs: round(median(pick("shownAdjMs"))),
                        execs: runs[0]?.execs ?? null,
                        ok: runs.length > 0 && runs.every((r) => r.ok),
                        note: runs.find((r) => r.note)?.note ?? runs.find((r) => r.error)?.error ?? null,
                    },
                ];
            }),
        );
        out.mod = { errors: panel.errors };
        panel.timers.clear();
    } finally {
        await repo.cleanup().catch((e) => problems.push(`cleanup ${repo.dir}: ${e.message}`));
    }
    return out;
}

async function times(n, fn) {
    await fn().catch(() => {}); // the first call also wakes WSL or the core
    const ms = [],
        core = [];
    for (let i = 0; i < n; i++) {
        const t = performance.now();
        const r = await fn();
        ms.push(performance.now() - t);
        if (r?.core != null) core.push(r.core);
    }
    return {
        n,
        medianMs: round(median(ms)),
        minMs: round(Math.min(...ms)),
        meanMs: round(sum(ms) / n),
        ...(core.length ? { coreMedianMs: round(median(core)) } : {}),
    };
}

async function measureOverheads(wsl) {
    const o = {};
    const safe = (p) => p.catch((e) => ({ error: e.message }));
    o.local = await safe(times(10, () => runLocal("git", ["--version"])));
    if (!wsl) return o;
    o.wslExe = await safe(times(20, () => spawnProc("wsl.exe", ["-d", DISTRO, "--cd", "~", "-e", "true"])));
    o.wslExeParallel8Ms = await safe(
        (async () => {
            const t = performance.now();
            await Promise.all(Array.from({ length: 8 }, () => spawnProc("wsl.exe", ["-d", DISTRO, "-e", "true"])));
            return round(performance.now() - t);
        })(),
    );
    o.hcExec = await safe(times(10, () => runHc(MACHINE, "true", [], null, 30_000)));
    o.remoteGit = await safe(times(10, () => runRemote("git", ["--version"])));
    // wsl.exe's own start varies by a hundred ms from one call to the next: subtract its fastest, never more than it
    // certainly cost. Through hc each exec says its own time on the machine, so this is not used.
    OVERHEAD = WSL_VIA === "hc" ? 0 : (o.wslExe.minMs ?? 0);
    o.subtractedPerExecMs = WSL_VIA === "hc" ? "each exec's own (hc time minus time on the machine)" : OVERHEAD;
    return o;
}

// ---- Report ----
const pad = (s, n) => String(s ?? "").padEnd(n);
const ms2 = (x) => (x == null ? "-" : x.adjMs != null && x.adjMs !== x.ms ? `${x.ms}/${x.adjMs}` : `${x.ms}`);
function table(rows) {
    const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? "").length)));
    return rows
        .map((r) => r.map((c, i) => (i < 2 || i === r.length - 1 ? pad(c, widths[i]) : String(c ?? "").padStart(widths[i]))).join("  "))
        .join("\n");
}

function report(data) {
    const o = data.overhead;
    print(`wheelhouse-git bench ${data.label ? `"${data.label}" ` : ""}· ${data.mod.dir} (${data.mod.hash}) · ${data.at}`);
    print(`local exec: ${data.localVia}${WIN ? `, sh on Herdr's PATH: ${data.shOnPath ?? "no"}` : ""} · WSL exec: ${data.wslVia}`);
    if (o.local?.medianMs != null) print(`overhead: local git --version ${o.local.medianMs} ms median`);
    if (o.wslExe)
        print(
            `overhead: wsl.exe -e true ${o.wslExe.medianMs} ms median (min ${o.wslExe.minMs}, n=${o.wslExe.n}), 8 at once ${o.wslExeParallel8Ms} ms · hc exec --on ${MACHINE} true ${o.hcExec?.medianMs} ms (on the machine ${o.hcExec?.coreMedianMs} ms) · remote git --version ${o.remoteGit?.medianMs} ms · subtracted per remote exec: ${typeof o.subtractedPerExecMs === "number" ? `${o.subtractedPerExecMs} ms` : o.subtractedPerExecMs}`,
        );
    print();
    print(
        "Reads: ms raw/adjusted (WSL: minus the per-exec overhead for each exec run one after another); execs per read. backstop: the 60 s read (refresh(cx, false, true)), git ms its execs' summed time; trigger: an event's read of the rows shown; refresh click: the header's Refresh",
    );
    const rows = [
        ["machine", "folder", "repos", "files", "cold", "execs", "+10s execs", "backstop", "execs", "git ms", "trigger", "execs", "refresh click", "execs", "one repo", "execs", "idle execs/min", "exec ms/min", "error"],
    ];
    for (const r of data.reads)
        rows.push([
            r.machine,
            r.folder,
            r.cold?.repos,
            r.cold?.files,
            ms2(r.cold),
            r.cold?.execs,
            r.afterOpen?.execs,
            ms2(r.warmFull),
            r.warmFull?.execs,
            r.warmFull?.execMs,
            ms2(r.warmVisible),
            r.warmVisible?.execs,
            ms2(r.user),
            r.user?.execs ?? "-",
            r.oneRepo?.skipped ? "-" : ms2(r.oneRepo),
            r.oneRepo?.execs ?? "-",
            r.idle ? +r.idle.execsPerMin.toFixed(1) : "-",
            r.idle
                ? r.idle.execAdjMsPerMin !== r.idle.execMsPerMin
                    ? `${r.idle.execMsPerMin}/${r.idle.execAdjMsPerMin}`
                    : r.idle.execMsPerMin
                : "-",
            String(r.error ?? r.cold?.error ?? "").slice(0, 70),
        ]);
    print(table(rows));
    if (data.reads.some((r) => r.render)) {
        print();
        print(
            `Render: one render() of the panel as the read left it, with every band and file drawn, and per keystroke of a filter matching nearly everything. node: the mod's own JavaScript with stand-in elements, median ms of ${RENDERS}, and the element builder calls one render makes. herdr: Herdr's engine and real elements through herdr-app check, median ms (first render)`,
        );
        const herdr = (r, k) => {
            const x = r.renderHerdr?.[k];
            return !x ? "-" : x.ms == null ? "over 40" : `${x.ms} (${x.first})`;
        };
        const rows3 = [["machine", "folder", "bands", "as opened", "calls", "herdr", "everything", "calls", "herdr", "filter", "calls", "herdr"]];
        for (const r of data.reads.filter((x) => x.render)) {
            const { open, everything, filter } = r.render;
            rows3.push([r.machine, r.folder, open?.bands, open?.ms, open?.calls, herdr(r, "open"), everything?.ms, everything?.calls, herdr(r, "everything"), filter?.ms, filter?.calls, herdr(r, "filter")]);
        }
        print(table(rows3));
    }
    if (data.actions.length) {
        print();
        print("Actions on a scratch repo: click until the panel shows the result (git command, then the one-repo read); median ms");
        const floorKey = { stage: "add", unstage: "restore", commit: "commit" };
        const rows2 = [["machine", "action", "total", "git part", "read part", "row shows", "execs", "ok", "git alone", "note"]];
        for (const a of data.actions) {
            if (a.skipped || a.error) {
                rows2.push([a.machine, "-", "-", "-", "-", "-", "-", "-", JSON.stringify(a.gitFloorMs ?? {}), String(a.skipped ?? a.error).slice(0, 80)]);
                continue;
            }
            for (const [name, s] of Object.entries(a.summary ?? {}))
                rows2.push([a.machine, name, ms2(s), s.actionMs, s.refreshMs, ms2({ ms: s.shownMs, adjMs: s.shownAdjMs }), s.execs, s.ok ? "yes" : "NO", a.gitFloorMs?.[floorKey[name]], String(s.note ?? "").slice(0, 70)]);
        }
        print(table(rows2));
    }
    for (const p of data.problems.slice(0, 10)) print(`problem: ${p}`);
}

function compare(data, old, file) {
    print();
    print(`Compared with ${fwd(file)} (${old.mod?.hash ?? "?"}${old.label ? `, "${old.label}"` : ""}): before → now, ms (adjusted on WSL)`);
    const ms = (x) => (x == null || x.skipped ? "-" : (x.adjMs ?? x.ms));
    for (const r of data.reads) {
        const b = old.reads?.find((x) => x.machine === r.machine && x.folder === r.folder);
        if (!b) continue;
        print(
            `${pad(r.machine, 7)} ${pad(r.folder, 28)} cold ${ms(b.cold)} → ${ms(r.cold)} · backstop ${ms(b.warmFull)} → ${ms(r.warmFull)} (execs ${b.warmFull?.execs ?? "-"} → ${r.warmFull?.execs ?? "-"}, git ms ${b.warmFull?.execMs ?? "-"} → ${r.warmFull?.execMs ?? "-"}) · refresh click ${ms(b.user)} → ${ms(r.user)} · one repo ${ms(b.oneRepo)} → ${ms(r.oneRepo)} · idle execs/min ${b.idle?.execsPerMin ?? "-"} → ${r.idle?.execsPerMin ?? "-"}, exec ms/min ${b.idle?.execMsPerMin ?? "-"} → ${r.idle?.execMsPerMin ?? "-"} · execs in the 10 s after opening ${b.afterOpen?.execs ?? "-"} → ${r.afterOpen?.execs ?? "-"}`,
        );
        if (r.render && b.render)
            for (const k of Object.keys(RENDER_CASES)) {
                const was = b.render?.[k],
                    now = r.render[k],
                    h = (x) => (x?.[k] ? (x[k].ms ?? "over 40") : "-");
                print(
                    `${pad("", 37)} render ${pad(k, 10)} node ${was?.ms ?? "-"} → ${now?.ms ?? "-"} · calls ${was?.calls ?? "-"} → ${now?.calls ?? "-"} · herdr ${h(b.renderHerdr)} → ${h(r.renderHerdr)}`,
                );
            }
    }
    for (const a of data.actions) {
        const b = old.actions?.find((x) => x.machine === a.machine);
        if (b) for (const key of ["stage", "unstage", "commit"])
            print(
                `${pad(a.machine, 7)} ${pad(key, 28)} ${ms(b.summary?.[key])} → ${ms(a.summary?.[key])} · row shows ${b.summary?.[key]?.shownAdjMs ?? "-"} → ${a.summary?.[key]?.shownAdjMs ?? "-"}`,
            );
    }
}

// ---- Run ----
await herdrEnvironment();
const overhead = await measureOverheads(WSL_FOLDERS.length > 0);
const reads = [];
for (const [machine, folders] of [
    ["windows", WIN_FOLDERS],
    ["wsl", WSL_FOLDERS],
])
    for (const folder of folders) {
        process.stderr.write(`reading ${machine} ${folder}\n`);
        try {
            reads.push(await benchFolder(machine, folder));
        } catch (e) {
            reads.push({ machine, folder, error: String(e?.stack ?? e).split("\n")[0] });
        }
    }
const actions = [];
if (ACTIONS)
    for (const [machine, wanted] of [
        ["windows", WIN_FOLDERS.length > 0],
        ["wsl", WSL_FOLDERS.length > 0],
    ]) {
        if (!wanted) continue;
        process.stderr.write(`actions on ${machine}\n`);
        try {
            actions.push(await benchActions(machine));
        } catch (e) {
            actions.push({ machine, error: String(e?.stack ?? e).split("\n")[0] });
        }
    }
const data = {
    label: LABEL,
    at: new Date(realNow()).toISOString(),
    node: process.version,
    mod: { dir: fwd(MOD), name: MOD_NAME, hash: MOD_HASH },
    localVia: LOCAL_VIA,
    wslVia: WSL_VIA,
    distro: DISTRO,
    machine: MACHINE,
    shOnPath: SH_ON_PATH && fwd(SH_ON_PATH),
    runs: RUNS,
    idleMinutes: IDLE_MINUTES,
    overhead,
    reads,
    actions,
    problems,
    modConsole: consoleLines,
    herdrCalls: CTX.outbox.slice(0, 50),
};
mkdirSync(path.dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(data, null, 2));
report(data);
for (const { file, data: old } of BEFORE) compare(data, old, file);
print();
print(`JSON: ${fwd(OUT)}`);
process.exit(0);
