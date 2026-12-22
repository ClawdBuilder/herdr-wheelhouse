// The branch picker's reads and switch against real repositories, on this computer.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { execReal, mod } from "./support/harness.mjs";

const {
    baseFromState,
    cappedBranches,
    defaultBase,
    listBranches,
    PICKER_ROW_CAP,
    readBranchState,
    readSwitchState,
    switchBranch,
    switchRefusal,
    visibleBranches,
} = await mod("lib.js");

const fixture = (t: any) => {
    const dir = mkdtempSync(path.join(tmpdir(), "wheelhouse-picker-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: dir });
    git("init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a"), "x\n");
    git("add", "a");
    git("commit", "-qm", "seed");
    const refs = [];
    for (let i = 0; i < 1500; i++) refs.push(`create refs/remotes/origin/branch-${i} HEAD`);
    for (let i = 0; i < 60; i++) refs.push(`create refs/heads/local-${i} HEAD`);
    execFileSync("git", ["update-ref", "--stdin"], { cwd: dir, input: `${refs.join("\n")}\n` });
    return dir;
};
const realExec =
    (counter: { n: number }) =>
    (cmd: string, args: string[], options: any = {}) => {
        counter.n++;
        return execReal(cmd, args, { cwd: options.cwd, timeout: 30_000 });
    };

/** Herdr's exec run for real, counting its calls, their commands and the most in flight at once. A Windows folder
 *  spelled as Git's sh spells it (/c/Users/...) is run in that folder, as on a machine whose paths are POSIX. */
const counted = () => {
    const seen = { n: 0, cmds: [] as string[], inFlight: 0, most: 0 };
    const exec = async (cmd: string, args: string[], options: any = {}) => {
        seen.n++;
        seen.cmds.push(cmd);
        seen.most = Math.max(seen.most, ++seen.inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        try {
            return await execReal(cmd, args, { cwd: native(options.cwd), timeout: 30_000 });
        } finally {
            seen.inFlight--;
        }
    };
    return { seen, exec };
};
const windows = process.platform === "win32";
/** The folder as a POSIX path: on Windows, Git's sh spelling of it, which readBranchState takes for a Linux or WSL
 *  one. */
const posix = (dir: string) =>
    windows ? dir.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_m, drive) => `/${drive.toLowerCase()}`) : dir;
const native = (dir?: string) =>
    windows && dir ? dir.replace(/^\/([a-z])\//, (_m, drive) => `${drive.toUpperCase()}:/`) : dir;

test("on a POSIX path (Linux, WSL) open reads the same branches/base in 1 sh exec instead of 7, a switch precheck in 1 instead of 3", async (t) => {
    const dir = fixture(t);
    const old = { n: 0 };
    const oldExec = realExec(old);
    const before = await listBranches(oldExec, dir);
    const oldBase = await defaultBase(oldExec, dir, {});
    await switchRefusal(oldExec, dir, []);
    assert.equal(old.n, 7);

    const now = counted();
    const state = await readBranchState(now.exec, posix(dir));
    assert.deepEqual(now.seen.cmds, ["sh"]);
    assert.equal(state.ok, true, state.message);
    assert.equal(baseFromState(state, {}), oldBase);
    assert.deepEqual(state.branches, before.branches);

    const switcher = counted();
    const precheck = await readSwitchState(switcher.exec, posix(dir), "local-0");
    assert.deepEqual(switcher.seen.cmds, ["sh"]);
    assert.equal(precheck.ok, true, precheck.message);
});

test("on a Windows path open reads with git alone, 5 calls side by side (6 for a switch precheck), the same state as the sh read", {
    skip: !windows && "a Windows path needs this computer to be Windows",
}, async (t) => {
    const dir = fixture(t);
    const now = counted();
    const state = await readBranchState(now.exec, dir);
    assert.deepEqual(now.seen.cmds, ["git", "git", "git", "git", "git"]);
    assert.equal(now.seen.most, 5);
    assert.equal(state.ok, true, state.message);
    assert.deepEqual(state, await readBranchState(counted().exec, posix(dir)));

    const switcher = counted();
    const precheck = await readSwitchState(switcher.exec, dir, "local-0");
    assert.equal(switcher.seen.n, 6);
    assert.equal(switcher.seen.most, 6);
    assert.equal(precheck.ok, true, precheck.message);
    assert.deepEqual(precheck, await readSwitchState(counted().exec, posix(dir), "local-0"));
});

/** git's answers on Windows, by command (read flags left out), for readBranchState's own calls; anything else fails. */
const answering = (top: string, said: Record<string, { code?: number; stdout?: string; stderr?: string }>) => {
    const calls: Array<{ cmd: string; args: string[]; options: any }> = [];
    let inFlight = 0,
        most = 0;
    const exec = async (cmd: string, args: string[], options: any = {}) => {
        calls.push({ cmd, args, options });
        most = Math.max(most, ++inFlight);
        await new Promise((resolve) => setImmediate(resolve));
        inFlight--;
        const key = args.filter((a, i) => a !== "--no-optional-locks" && a !== "-c" && args[i - 1] !== "-c").join(" ");
        const answer = said[key] ?? { code: 1, stderr: `unexpected: ${cmd} ${key}` };
        return { code: answer.code ?? 0, stdout: answer.stdout ?? "", stderr: answer.stderr ?? "" };
    };
    return { exec, calls, most: () => most, top };
};
const windowsRepo = (said: Record<string, any> = {}) =>
    answering("C:/r/app", {
        "rev-parse --show-toplevel": { stdout: "C:/r/app\n" },
        "symbolic-ref -q --short HEAD": { stdout: "feature/login\n" },
        "for-each-ref --format=%(refname)%09%(worktreepath) refs/heads refs/remotes/origin": {
            stdout: [
                "refs/heads/feature/login\tC:/r/app",
                "refs/heads/main\t",
                "refs/heads/wt\tC:/r/app-wt",
                "refs/remotes/origin/HEAD\t",
                "refs/remotes/origin/main\t",
                "refs/remotes/origin/only-remote\t",
                "",
            ].join("\n"),
        },
        "symbolic-ref -q --short refs/remotes/origin/HEAD": { stdout: "origin/main\n" },
        "status --porcelain": { stdout: " M a.js\n?? b.txt\n" },
        "check-ref-format --branch wt": { stdout: "wt\n" },
        "check-ref-format --branch only-remote": { stdout: "only-remote\n" },
        "check-ref-format --branch bad.lock": { code: 128, stderr: "fatal: 'bad.lock' is not a valid branch name" },
        ...said,
    });

test("a Windows read puts git's answers together: branches, worktrees in use, origin's HEAD, dirty files", async () => {
    const git = windowsRepo();
    const state = await readBranchState(git.exec, "C:/r/app");
    assert.deepEqual(state, {
        ok: true,
        message: "",
        top: "C:/r/app",
        current: "feature/login",
        originHead: "origin/main",
        hasMain: true,
        hasMaster: false,
        dirty: 2,
        statusError: false,
        checkedName: "",
        validName: false,
        invalidName: false,
        branches: [
            { name: "feature/login", remote: false, current: true, inUse: null },
            { name: "main", remote: false, current: false, inUse: null },
            { name: "wt", remote: false, current: false, inUse: "app-wt" },
            { name: "only-remote", remote: true, current: false, inUse: null },
        ],
    });
    assert.equal(baseFromState(state, {}), "main");
    assert.equal(git.calls.length, 5);
    assert.equal(git.most(), 5);
    for (const call of git.calls) {
        assert.equal(call.cmd, "git");
        assert.equal(call.options.cwd, "C:/r/app");
    }
    const status = git.calls.find((call) => call.args.includes("status"));
    assert.deepEqual(status?.args.slice(0, 3), ["--no-optional-locks", "-c", "core.fsmonitor=false"]);
});

test("a Windows switch precheck checks the name with git and refuses a worktree's branch, a bad name and dirty files", async () => {
    const inUse = await readSwitchState(windowsRepo().exec, "C:/r/app", "wt");
    assert.equal(inUse.ok, false);
    assert.equal(inUse.validName, true);
    assert.equal(inUse.message, "wt is checked out in app-wt; switch there instead.");

    const bad = await readSwitchState(windowsRepo().exec, "C:/r/app", "bad.lock");
    assert.equal(bad.ok, false);
    assert.equal(bad.invalidName, true);
    assert.equal(bad.message, '"bad.lock" is not a valid branch name.');

    const dirty = await readSwitchState(windowsRepo().exec, "C:/r/app", "only-remote");
    assert.equal(dirty.ok, false);
    assert.match(dirty.message, /^2 files with uncommitted changes here/);

    const clean = windowsRepo({ "status --porcelain": { stdout: "" } });
    const ready = await readSwitchState(clean.exec, "C:/r/app", "only-remote");
    assert.equal(ready.ok, true, ready.message);
    assert.deepEqual(ready.target, { name: "only-remote", remote: true, current: false, inUse: null });
    assert.equal(clean.calls.length, 6);
    assert.equal(clean.most(), 6);
});

test("a Windows read that git cannot make is not a checkout, and an unreadable status refuses a switch", async () => {
    const outside = windowsRepo({
        "rev-parse --show-toplevel": {
            code: 128,
            stderr: "fatal: not a git repository (or any of the parent directories): .git",
        },
    });
    assert.deepEqual(await readBranchState(outside.exec, "C:/r/app"), {
        ok: false,
        message: "Not a git checkout.",
        branches: [],
    });

    const broken = windowsRepo({ "status --porcelain": { code: 128, stderr: "fatal: index file corrupt" } });
    const state = await readBranchState(broken.exec, "C:/r/app");
    assert.equal(state.ok, true);
    assert.equal(state.statusError, true);
    assert.equal(state.dirty, 0);
    const precheck = await readSwitchState(broken.exec, "C:/r/app", "only-remote");
    assert.equal(precheck.ok, false);
    assert.match(precheck.message, /Cannot read the checkout's status/);
});

test("the picker caps 1,000 origin matches at 50 rows", () => {
    const branches = Array.from({ length: 1000 }, (_, i) => ({
        name: `feature/thing-${i}`,
        remote: true,
        current: false,
        inUse: null,
    }));
    assert.equal(visibleBranches(branches, "thing").length, 1000);
    assert.equal(cappedBranches(branches, "thing").length, PICKER_ROW_CAP);
    assert.equal(PICKER_ROW_CAP, 50);
});

test("switch precheck refuses names, dirty trees and unreadable status without reaching git switch", async (t) => {
    const dir = fixture(t);
    const run = realExec({ n: 0 });
    const before = headOf(dir);
    for (const name of ["", "-f", "+x", "@{-1}", "HEAD", "a..b"]) {
        const r = await readSwitchState(run, dir, name);
        assert.equal(r.ok, false, name);
        assert.equal(headOf(dir), before, name);
    }
    writeFileSync(path.join(dir, "dirty.txt"), "x");
    const dirty = await readSwitchState(run, dir, "local-0");
    assert.equal(dirty.ok, false);
    assert.match(dirty.message, /uncommitted/);
    assert.equal(headOf(dir), before);
    writeFileSync(path.join(dir, ".git/index"), "not an index");
    const broken = await readSwitchState(run, dir, "local-0");
    assert.equal(broken.ok, false);
    assert.match(broken.message, /Cannot read the checkout's status/);
    assert.equal(headOf(dir), before);
    const busy = await switchBranch(run, {
        checkout: dir,
        branch: "local-0",
        busy: [{ name: "A", status: "working", cwd: dir }],
    });
    assert.equal(busy.ok, false);
    assert.equal(headOf(dir), before);
});

const headOf = (dir: string) =>
    execFileSync("git", ["-C", dir, "symbolic-ref", "--short", "HEAD"], { encoding: "utf8" }).trim();
const gitIn = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
        cwd: dir,
        encoding: "utf8",
    });

test("switchBranch switches clean local and remote-only branches and leaves HEAD on every refusal", async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "wheelhouse-switch-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", dir]);
    writeFileSync(path.join(dir, "a"), "x\n");
    gitIn(dir, "add", "a");
    gitIn(dir, "commit", "-qm", "seed");
    gitIn(dir, "branch", "feature/local");
    const bare = path.join(root, "origin.git");
    execFileSync("git", ["init", "-q", "--bare", bare]);
    gitIn(dir, "remote", "add", "origin", bare);
    gitIn(dir, "push", "-q", "-u", "origin", "main");
    gitIn(dir, "push", "-q", "origin", "main:refs/heads/remote-only");
    const run = realExec({ n: 0 });

    const local = await switchBranch(run, { checkout: dir, branch: "feature/local" });
    assert.equal(local.ok, true, local.message);
    assert.equal(headOf(dir), "feature/local");

    const remote = await switchBranch(run, { checkout: dir, branch: "remote-only" });
    assert.equal(remote.ok, true, remote.message);
    assert.equal(headOf(dir), "remote-only");
    assert.equal(
        gitIn(dir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"),
        "origin/remote-only\n",
    );

    const before = headOf(dir);
    const missing = await switchBranch(run, { checkout: dir, branch: "missing" });
    assert.equal(missing.ok, false);
    assert.equal(headOf(dir), before);

    const current = await switchBranch(run, { checkout: dir, branch: "remote-only" });
    assert.equal(current.ok, false);
    assert.equal(headOf(dir), before);

    gitIn(dir, "switch", "-q", "main");
    gitIn(dir, "branch", "feature/in-use");
    gitIn(dir, "worktree", "add", "-q", path.join(root, "other"), "feature/in-use");
    const atMain = headOf(dir);
    const inUse = await switchBranch(run, { checkout: dir, branch: "feature/in-use" });
    assert.equal(inUse.ok, false, inUse.message);
    assert.equal(headOf(dir), atMain);
});
