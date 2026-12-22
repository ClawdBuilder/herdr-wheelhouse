// Loads wheelhouse-git with Herdr and GPUI stubbed. The test drives live data, exec replies, timers and notify through
// globalThis.__CTX (see context()). Test this checkout unless WHEELHOUSE_GIT_DIR overrides it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MOD_DIR =
    process.env.WHEELHOUSE_GIT_DIR || path.resolve(import.meta.dirname, "../../../mods/wheelhouse-git");

/** What Herdr's window() reports on this computer. */
export const HOST = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";

/** A POSIX sh for the mod's shell scripts: on Windows, Git for Windows' own, which need not be on PATH. */
export const SH =
    process.platform === "win32"
        ? path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/sh.exe")
        : "sh";

/** One file of the mod, imported fresh so each load gets its own module state. */
export const mod = (file) => import(`${pathToFileURL(path.join(MOD_DIR, file)).href}?load=${Math.random()}`);

/** Herdr's exec, run for real here: "sh" is SH, and a non-zero exit is a result, as in Herdr. */
export async function execReal(cmd, args, options = {}) {
    try {
        const stdout = execFileSync(cmd === "sh" ? SH : cmd, args, {
            cwd: options.cwd ?? undefined,
            timeout: options.timeout,
            encoding: "utf8",
            stdio: "pipe",
        });
        return { code: 0, stdout, stderr: "" };
    } catch (error) {
        return { code: error.status ?? 1, stdout: error.stdout ?? "", stderr: error.stderr || String(error) };
    }
}

/**
 * A fresh live state for one test: one active space "s" whose folder and focused terminal are `root`, exec run for real.
 * `machine` is the space's machine (the mod's `on`) and `platform` what window() reports. The mod picks how it reads
 * git from them, so a test that fakes one path's output names that path's machine and platform rather than take the host's.
 */
export function context(root, { machine = null, platform = HOST } = {}) {
    const ctx = globalThis.__CTX;
    for (const key of Object.keys(ctx)) delete ctx[key];
    return Object.assign(ctx, {
        folder: root,
        machine,
        platform,
        focused: { pane: "p", cwd: root, terminal: "t", space: "s" },
        panes: [{ pane: "p", cwd: root }],
        agents: [],
        shared: {},
        runs: [],
        exec: execReal,
    });
}
globalThis.__CTX = {};

// The strict element stubs throw on a method Herdr's GPUI lacks, as Herdr does. The list is from Herdr's gpui-kit.d.ts
// (regenerate with support/element-methods.ts).
const methods = JSON.parse(readFileSync(new URL("./element-methods.json", import.meta.url), "utf8"));

// Every other name the typings export, so a new import in the mod links: an element for GPUI, a no-op for Herdr.
const typings = path.join(MOD_DIR, "gpui-kit.d.ts");
const declared = (text, name) => {
    const start = text.indexOf(`declare module "${name}" {`);
    if (start < 0) return [];
    const end = text.indexOf('\ndeclare module "', start + 1);
    const block = text.slice(start, end < 0 ? undefined : end);
    return [...block.matchAll(/^ {2}export\s+(?:declare\s+)?(?:const|let|function|class|abstract class)\s+([\w$]+)/gm)].map(
        (m) => m[1],
    );
};
const text = existsSync(typings) ? readFileSync(typings, "utf8") : "";
const gpuiNames = [...declared(text, "gpui-kit"), ...declared(text, "gpui-base")];
const herdrNames = declared(text, "herdr");

const defined = {
    h_flex: "element",
    v_flex: "element",
    h_resizable: "element",
    resizable_panel: "element",
    v_virtual_list: "element",
    div: "element",
    svg: "element",
    image: "element",
};
const source = `
const allowed = new Set(${JSON.stringify(methods.NativeElement)});
const element = new Proxy(function () {}, {
    get: (_t, k) => {
        if (k === "then") return undefined;
        if (typeof k !== "string") return undefined;
        if (!allowed.has(k)) throw new TypeError(k + " is not a function");
        // A test that sets __CTX.drawn draws what each when() adds too, and collects every text child.
        const drawn = globalThis.__CTX.drawn;
        if (drawn && k === "when") return (condition, then) => (condition ? then(element) : element);
        if (drawn && k === "child") return (child) => (typeof child === "string" && drawn.push(child), element);
        return element;
    },
    apply: () => element,
});
${Object.keys(defined).map((name) => `export const ${name} = element;`).join("\n")}
const state = (allowed) => new Proxy({}, { get: (_t, k) => {
    if (k === "then") return undefined;
    if (typeof k !== "string") return undefined;
    if (k === "value") return () => "";
    if (k === "is_focused") return () => true;
    if (!allowed.includes(k)) throw new TypeError(k + " is not a function");
    return () => state(allowed);
}});
export class View { constructor() {} }
export class Input { static new() { return element; } }
export class Textarea { static new() { return element; } }
export class InputState { static new() { return state(${JSON.stringify(methods.InputState)}); } }
export class TextareaState { static new() { return state(${JSON.stringify(methods.TextareaState)}); } }
export class Editor { static new() { return element; } }
export class EditorState { static new() { return state(${JSON.stringify(methods.EditorState)}); } }
export class Scrollbar { static vertical() { return element; } }
export class TextView { static markdown() { return element; } }
const noop = () => {};
const C = () => globalThis.__CTX;
export const agents = () => C().agents ?? [];
export const appHome = () => "/tmp";
export const checking = () => false;
export const closeOverlay = noop;
export const exec = (cmd, args, options) => C().exec(cmd, args, options);
export const focused = () => C().focused;
export const hc = async () => ({ code: 0, stdout: "", stderr: "" });
export const home = "/tmp";
export const layout = () => C().layout ?? (
    C().shown
        ? {
              type: "stack",
              id: "panel-body",
              active: C().shown,
              children: [{ id: C().shown, type: "block", content: { mod: C().shown } }],
          }
        : { children: [] });
export const nextCommand = () => new Promise(() => {});
export const notify = noop;
export const openOverlay = noop;
export const panes = () => C().panes;
export const props = () => ({});
export const readTextFile = (file) => import("node:fs/promises").then((fs) => fs.readFile(file, "utf8")).catch(() => null);
export const run = async (name, args) => {
    C().runs?.push([name, args]);
    return {};
};
export const setShared = (key, value) => {
    C().shared = C().shared ?? {};
    C().shared[key] = value;
};
export const settings = () => ({ ui_font_size: 13 });
export const shared = (key) => C().shared?.[key];
export const spaces = () =>
    C().spaces ?? [{ active: true, id: "s", folder: C().folder, machine: C().machine ?? null, tabs: C().tabs ?? [] }];
export const terminals = () => [];
export const theme = () => new Proxy(() => {}, { get: (_t, k) => (k === "then" ? undefined : "#808080") });
export const watchFolder = () => new Promise(() => {});
export const window = () => ({ active: C().active ?? true, visible: C().visible ?? true, platform: C().platform ?? "linux" });
export const writeTextFile = async () => {};
`;
const taken = new Set([...source.matchAll(/export (?:const|class) (\w+)/g)].map((m) => m[1]));
const extra = new Map();
for (const name of gpuiNames) if (!taken.has(name)) extra.set(name, "element");
for (const name of herdrNames) if (!taken.has(name) && !extra.has(name)) extra.set(name, "noop");
const exports = [...extra].map(([name, value]) => `export const ${name} = ${value};`);
const stub = `data:text/javascript,${encodeURIComponent(`${source}\n${exports.join("\n")}`)}`;
// Herdr's fs/promises is Node's, plus exists().
const fsStub = `data:text/javascript,${encodeURIComponent(
    'export * from "node:fs/promises"; import { access } from "node:fs/promises"; export const exists = (p) => access(p).then(() => true, () => false);',
)}`;
const bare = new Set(["herdr", "gpui-base", "gpui-kit"]);
registerHooks({
    resolve(specifier, context, next) {
        if (bare.has(specifier)) return { url: stub, shortCircuit: true };
        if (specifier === "fs/promises") return { url: fsStub, shortCircuit: true };
        return next(specifier, context);
    },
});
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

function makeCx() {
    const timers = [];
    const notifies = { count: 0 };
    const cx = {
        timer: { every: (ms, fn) => timers.push({ ms, fn }), after: (ms, fn) => timers.push({ ms, fn }) },
        spawn: (fn) =>
            void Promise.resolve()
                .then(() => fn(cx))
                .catch((e) => {
                    throw e;
                }),
        notify: () => notifies.count++,
        focus_handle: () => ({ focus() {}, blur() {}, is_focused: () => true }),
        write_to_clipboard: () => {},
    };
    return { cx, timers, notifies };
}

/** The panel: main.js's view, constructed and initialised as Herdr does. */
export async function load(props = {}) {
    const module = await mod("main.js");
    const { cx, timers, notifies } = makeCx();
    const view = new module.default(props, cx);
    await view.init(props, cx);
    return { view, cx, timers, notifies };
}

/** One of the mod's overlay classes (the branch picker, the push dialog), constructed from its file's export `name`. */
export async function loadFile(file, name, props = {}) {
    const module = await mod(file);
    const { cx, timers, notifies } = makeCx();
    const view = new module[name](props, cx);
    return { module, view, cx, timers, notifies };
}

/** Lets queued promise callbacks run: the mod's cx.spawn work and the exec replies it awaits. */
export async function flush(n = 12) {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}
