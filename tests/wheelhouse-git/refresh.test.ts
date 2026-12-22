// The panel's refresh rules (refresh.js): when it reads, when it shows busy, how it runs a command and words a failure.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { context, execReal, flush, load, MOD_DIR, mod } from "./support/harness.mjs";

const {
    BUSY_AFTER_MS,
    DEBOUNCE_MS,
    focusRegained,
    friendlyError,
    MIN_REFRESH_SECONDS,
    parseRefreshConfig,
    RefreshScheduler,
    RefreshState,
    refreshSeconds,
    run,
    terminalFinished,
} = await mod("refresh.js");
const main = readFileSync(path.join(MOD_DIR, "main.js"), "utf8");

test("a background refresh never shows its busy state", () => {
    const state = new RefreshState();
    let notices = 0;
    assert.equal(state.start(), true);
    assert.equal(state.busy, false);
    state.tick(Date.now() + BUSY_AFTER_MS + 50, () => notices++);
    assert.equal(state.busy, false);
    assert.equal(notices, 0);
    assert.equal(state.finish(), false);
});

test("a user refresh shows busy only after the delay", () => {
    const state = new RefreshState();
    state.start({ user: true });
    assert.equal(state.busy, false);
    state.tick(state.startedAt + BUSY_AFTER_MS - 1);
    assert.equal(state.busy, false);
    state.tick(state.startedAt + BUSY_AFTER_MS);
    assert.equal(state.busy, true);
    state.finish();
    assert.equal(state.busy, false);
});

test("a user refresh shorter than the delay never shows busy", () => {
    const state = new RefreshState();
    state.start({ user: true });
    state.tick(state.startedAt + BUSY_AFTER_MS / 2);
    assert.equal(state.busy, false);
    state.finish();
    assert.equal(state.busy, false);
});

test("a click during a refresh queues exactly one more run", () => {
    const state = new RefreshState();
    state.start({ user: true });
    assert.equal(state.start({ user: true }), false);
    assert.equal(state.start({ user: true }), false);
    assert.equal(state.finish(), true);
    assert.equal(state.finish(), false);
});

test("the panel calls the refresh helper, with no inline copy", () => {
    assert.match(main, /from "\.\/refresh\.js"/, "import");
    assert.match(main, /this\.refreshState = new RefreshState\(\)/, "state");
    assert.match(main, /this\.refreshState\.start\(/, "start");
    assert.match(main, /this\.refreshState\.busy/, "busy");
    assert.match(main, /new RefreshScheduler\(/, "scheduler");
    assert.match(main, /this\.refreshScheduler\.trigger\(/, "trigger");
    assert.match(main, /this\.refreshScheduler\.due\(/, "due");
    assert.match(main, /refreshSeconds\(this\.config/, "config");
    assert.match(main, /timeout|timedCommand|runCommand/, "shell timeout");
    assert.match(main, /refreshState\.finish\(\)/, "finish");
    const finish = main.indexOf("refreshState.finish()");
    assert.ok(main.indexOf("refreshScheduler.trigger()", finish) > finish, "queued trigger");
    assert.doesNotMatch(main, /EVERY\s*=\s*5000|BUSY_AFTER_MS|setTimeout\([^)]*400/, "inline timer");
});

test("the panel starts its first read from the constructor, not the timer", () => {
    assert.match(main, /this\.initialRead\(cx\);/, "constructor call");
    assert.match(main, /initialRead\(cx\)\s*\{[\s\S]*?cx\.spawn\(/, "spawn");
    assert.match(main, /this\.seen = true;/, "no second shown trigger");
});

test("no sweep happens without a trigger before the backstop, and the backstop sweeps once", () => {
    const now = 0;
    const scheduler = new RefreshScheduler({ seconds: 60, now: () => now });
    assert.equal(scheduler.due(59_000), false);
    assert.equal(scheduler.due(60_000), true);
    scheduler.sweep(60_000);
    assert.equal(scheduler.due(119_000), false);
});

test("a burst of five triggers inside the debounce makes one sweep", () => {
    const now = 0;
    const scheduler = new RefreshScheduler({ seconds: 60, now: () => now });
    for (const at of [0, 100, 200, 300, 400]) scheduler.trigger(at);
    assert.equal(scheduler.due(DEBOUNCE_MS - 1), false);
    assert.equal(scheduler.due(DEBOUNCE_MS), true);
    scheduler.sweep(DEBOUNCE_MS);
    assert.equal(scheduler.due(DEBOUNCE_MS + 1), false);
});

test("a terminal outside the folder is ignored; one inside that goes working to idle or done sweeps", () => {
    const outside = [{ address: "other", cwd: "/elsewhere", status: "working" }];
    assert.equal(terminalFinished(outside, [{ address: "other", cwd: "/elsewhere", status: "idle" }], "/repo"), false);
    const inside = [{ address: "here", cwd: "/repo/worktree", status: "working" }];
    assert.equal(terminalFinished(inside, [{ address: "here", cwd: "/repo/worktree", status: "idle" }], "/repo"), true);
    assert.equal(terminalFinished(inside, [{ address: "here", cwd: "/repo/worktree", status: "done" }], "/repo"), true);
    assert.equal(
        terminalFinished(
            [{ address: "here", cwd: "/repo", status: "working" }],
            [{ address: "here", cwd: "/repo", status: "blocked" }],
            "/repo",
        ),
        false,
    );
});

test("focus regained is one trigger", () => {
    assert.equal(focusRegained(false, true), true);
    assert.equal(focusRegained(true, true), false);
    assert.equal(focusRegained(true, false), false);
});

test("refreshSeconds clamps at 15 and reads the config object", () => {
    assert.equal(refreshSeconds(9), MIN_REFRESH_SECONDS);
    assert.equal(refreshSeconds({ refreshSeconds: 20 }), 20);
    assert.equal(refreshSeconds({}), 60);
    assert.equal(refreshSeconds({ refreshSeconds: 1 }, 180), 15);
});

test("run hands Herdr the command itself, never a shell around it, and reads its exit 124 as a timeout", async () => {
    const calls: Array<{ cmd: string; args: string[]; options: any }> = [];
    const fake = async (cmd: string, args: string[], options: any) => {
        calls.push({ cmd, args, options });
        return { code: 124, stdout: "", stderr: "" };
    };
    const timed = await run(fake, "git", ["fetch", "origin"], { cwd: "/repo", on: "box", seconds: 60 });
    assert.deepEqual(calls, [
        { cmd: "git", args: ["fetch", "origin"], options: { cwd: "/repo", on: "box", timeout: 60000 } },
    ]);
    assert.equal(timed.code, 124);
    assert.equal(timed.timedOut, true);
    assert.equal(timed.cmd, "git");
    assert.equal(
        friendlyError(timed),
        "Reading took too long and was stopped (60 s). Check the connection, or try in a terminal.",
    );
});

test("friendlyError maps timeout, no repo, missing tools and gh classes", async () => {
    assert.equal(
        friendlyError({ code: 124, seconds: 60 }),
        "Reading took too long and was stopped (60 s). Check the connection, or try in a terminal.",
    );
    assert.equal(
        friendlyError({ stderr: "fatal: not a git repository (or any of the parent directories)" }, { follow: true }),
        "No git repo in this folder. Open a terminal in one, or switch to Space.",
    );
    assert.equal(friendlyError({ code: 127, cmd: "git" }), "git isn't installed on this machine.");
    assert.equal(
        friendlyError({ code: 127, cmd: "gh" }),
        "The GitHub CLI (gh) isn't installed here. Install it, then run gh auth login.",
    );
    assert.equal(friendlyError({ code: 127, cmd: "rg" }), "rg isn't installed on this machine.");
    assert.equal(
        friendlyError({ cmd: "git", stderr: "fatal: repository 'https://github.com/x/y' not found" }),
        "fatal: repository 'https://github.com/x/y' not found",
    );
    assert.equal(
        friendlyError({ cmd: "git", stderr: "ssh: connect to host example.com port 22: Connection timed out" }),
        "Network error: ssh: connect to host example.com port 22: Connection timed out",
    );
    assert.equal(
        friendlyError({ cmd: "git", stderr: "fatal: Authentication failed for 'https://example.com/x/y'" }),
        "Sign-in to the remote failed. Check your credentials in a terminal.",
    );
    assert.equal(
        friendlyError({ cmd: "gh", stderr: "gh auth login required" }),
        "gh is not logged in on this machine (run gh auth login).",
    );
    assert.equal(
        friendlyError({ cmd: "gh", stderr: "API rate limit exceeded" }),
        "GitHub rate limit reached; try again later.",
    );
    assert.match(friendlyError({ stderr: "could not resolve host: github.com" }), /^Network error: /);
    assert.equal(friendlyError({ stderr: "fatal: bad revision" }), "fatal: bad revision");
});

test("parseRefreshConfig has a 15 s minimum and no maximum", async () => {
    assert.deepEqual(parseRefreshConfig('{ "refreshSeconds": 10 }', 60).seconds, 15);
    assert.match(parseRefreshConfig('{ "refreshSeconds": 10 }', 60).problems[0], /15/);
    assert.equal(parseRefreshConfig('{ "refreshSeconds": 1000000 }', 60).seconds, 1000000);
    assert.equal(parseRefreshConfig("{", 60).seconds, 60);
    assert.match(parseRefreshConfig("{", 60).problems[0], /not valid JSON/);
});

test("run uses direct exec with cwd, on and a plain Herdr deadline, and reads a missing git as 127", async () => {
    const calls: Array<{ cmd: string; args: string[]; options: any }> = [];
    const fake = async (cmd: string, args: string[], options: any) => {
        calls.push({ cmd, args, options });
        return { code: 0, stdout: "ok", stderr: "" };
    };
    const result = await run(fake, "git", ["status"], { cwd: "/repo", on: "box", seconds: 60 });
    assert.deepEqual(calls, [{ cmd: "git", args: ["status"], options: { cwd: "/repo", on: "box", timeout: 60000 } }]);
    assert.equal(result.cmd, "git");
    const missing = await run(
        async () => {
            throw new Error("spawn git ENOENT");
        },
        "git",
        ["status"],
        { cwd: "/repo", on: "box" },
    );
    assert.equal(missing.code, 127);
    assert.equal(friendlyError(missing), "git isn't installed on this machine.");
});

test("direct exec classifies a rejection within one second of the deadline as a timeout", async () => {
    const realNow = Date.now;
    let clock = 0;
    Date.now = () => clock;
    try {
        for (const [elapsed, code] of [
            [19_000, 124],
            [19_999, 124],
            [20_000, 124],
            [500, 1],
        ] as const) {
            clock = 0;
            const result = await run(
                async () => {
                    clock = elapsed;
                    throw new Error("exec rejected");
                },
                "git",
                ["status"],
                { seconds: 20 },
            );
            assert.equal(result.code, code, `${elapsed} ms`);
            assert.equal(result.timedOut, code === 124, `${elapsed} ms timedOut`);
        }
    } finally {
        Date.now = realNow;
    }
});

test("cancel lets a new context start at once", () => {
    const state = new RefreshState();
    assert.equal(state.start({ first: true }), true);
    state.cancel();
    assert.equal(state.loading, false);
    assert.equal(state.start({ first: false }), true);
    assert.equal(state.loading, true);
});

test("on Windows a backstop read runs a clean checkout's status alone; a click, an action and a branch switch read it all", {
    skip: process.platform !== "win32" && "the read without sh is Windows'",
    timeout: 60_000,
}, async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "wheelhouse-refresh-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const root = dir.replace(/\\/g, "/");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.txt"), "a\n");
    git("add", "a.txt");
    git("commit", "-qm", "one");
    const ctx: any = context(root, { machine: null, platform: "windows" });
    const words: string[] = [];
    ctx.exec = (cmd: string, args: string[], options: any) => {
        // The first word after git's own flags: the command.
        let at = args[0] === "-C" ? 2 : 0;
        while (args[at]?.startsWith("-")) at += args[at] === "-c" ? 2 : 1;
        if (cmd === "git") words.push(args[at]);
        return execReal(cmd, args, options);
    };
    const { view, cx, timers } = await load();
    const read = async (start: () => void) => {
        words.length = 0;
        start();
        for (let i = 0; i < 100 && (view.loading || !view.loaded); i++) await flush();
        return [...words].sort();
    };
    const FULL = ["for-each-ref", "log", "remote", "rev-parse", "status"];
    assert.deepEqual(await read(() => {}), FULL);
    assert.equal(view.repos.length, 1);
    assert.deepEqual(await read(() => view.refresh(cx, false, true)), ["status"]);
    assert.deepEqual(await read(() => view.refresh(cx, true, true)), FULL);
    assert.deepEqual(await read(() => view.refresh(cx, false, false, root)), FULL);
    const tick = timers.find((timer: any) => timer.ms === 1000);
    ctx.shared["wheelhouse-git.done"] = { path: root, message: "Switched to main.", at: Date.now() + 1000 };
    assert.deepEqual(await read(() => tick.fn(cx)), FULL);
    assert.deepEqual(await read(() => view.refresh(cx, false, true)), ["status"]);
});
