// Defects a code review found in the Changes panel, each shown failing first: Discard all, merge conflicts, the reads a
// trigger starts, Windows folder names, long local writes, a git warning in the status, one fetch per repository, and Git
// for Windows' sh. Real repositories on this computer, except where the defect is in what the panel asks of git.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { context, execReal, flush, load, loadFile, mod, SH } from "./support/harness.mjs";

const lib = await mod("lib.js");
const { terminalFinished } = await mod("refresh.js");

const slashed = (file: string) => file.replace(/\\/g, "/");
const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const status = (cwd: string) => git(cwd, "status", "--porcelain").split("\n").filter(Boolean).sort();
const read = (file: string) => readFileSync(file, "utf8");

function scratch(t: any) {
    const dir = slashed(mkdtempSync(path.join(tmpdir(), "wheelhouse-review-")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}
/** A checkout with one commit of these files. */
function repo(dir: string, files: Record<string, string> = { "tracked.txt": "a\n" }) {
    mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, name), text);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "seed");
    return dir;
}
/** A checkout in the middle of a merge: c.txt and d.txt in conflict (markers in both), s.txt clean. */
function conflicted(dir: string) {
    repo(dir, { "c.txt": "base\n", "d.txt": "base\n", "s.txt": "s\n" });
    git(dir, "switch", "-qc", "other");
    writeFileSync(path.join(dir, "c.txt"), "theirs\n");
    writeFileSync(path.join(dir, "d.txt"), "theirs\n");
    git(dir, "commit", "-qam", "other");
    git(dir, "switch", "-q", "main");
    writeFileSync(path.join(dir, "c.txt"), "mine\n");
    writeFileSync(path.join(dir, "d.txt"), "mine\n");
    git(dir, "commit", "-qam", "mine");
    assert.throws(() => git(dir, "merge", "other"));
    return dir;
}
async function until(check: () => boolean, ms = 30_000) {
    for (const end = Date.now() + ms; !check() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 5));
}
/** The panel on this computer, reading `root` for real, once its first read has landed. */
async function panel(root: string) {
    const ctx: any = context(root);
    const { view, cx, timers } = await load();
    await until(() => view.loaded || Boolean(view.error));
    assert.equal(view.error, null);
    return { ctx, view, cx, timers };
}
const checkout = (view: any, dir: string) => view.repos.find((r: any) => slashed(r.path) === dir);
/** The text a render draws. */
function drawn(ctx: any, view: any, cx: any): string[] {
    ctx.drawn = [];
    view.render(cx);
    const said = ctx.drawn;
    delete ctx.drawn;
    return said;
}

// ---- 1. Discard all ----

test("Discard all discards only what CHANGES lists, keeps every staged change, and says what it could not discard", async (t) => {
    const dir = repo(scratch(t) + "/r", { "tracked.txt": "a\n", "both.txt": "1\n", "edit.txt": "e\n" });
    writeFileSync(path.join(dir, "staged-new.txt"), "precious\n");
    git(dir, "add", "staged-new.txt");
    writeFileSync(path.join(dir, "tracked.txt"), "a\nb\n");
    git(dir, "add", "tracked.txt");
    writeFileSync(path.join(dir, "both.txt"), "1\n2\n");
    git(dir, "add", "both.txt");
    writeFileSync(path.join(dir, "both.txt"), "1\n2\n3\n");
    writeFileSync(path.join(dir, "edit.txt"), "edited\n");
    writeFileSync(path.join(dir, "untracked.txt"), "u\n");
    mkdirSync(path.join(dir, "newdir"));
    writeFileSync(path.join(dir, "newdir", "in.txt"), "x\n");
    const { ctx, view, cx } = await panel(dir);
    const r = checkout(view, dir);
    view.confirmAll(r, cx);
    await until(() => view.confirm?.key === `all:${r.path}`);
    const text = drawn(ctx, view, cx).find((line) => /DELETE/.test(line)) ?? "";
    assert.match(text, /2 files/, "the two tracked files it reverts");
    assert.match(text, /untracked\.txt/, "the new file it deletes, by name");
    assert.match(text, /newdir\//, "the folder it leaves");
    view.discardAll(r, cx);
    await until(() => Boolean(view.notes[r.path]));
    assert.equal(read(path.join(dir, "staged-new.txt")), "precious\n");
    assert.equal(git(dir, "show", ":staged-new.txt"), "precious\n");
    assert.equal(git(dir, "show", ":tracked.txt"), "a\nb\n");
    assert.equal(read(path.join(dir, "both.txt")), "1\n2\n", "an MM file loses only its unstaged part");
    assert.equal(read(path.join(dir, "edit.txt")), "e\n");
    assert.equal(existsSync(path.join(dir, "untracked.txt")), false);
    assert.equal(existsSync(path.join(dir, "newdir", "in.txt")), true);
    assert.deepEqual(status(dir), ["?? newdir/", "A  staged-new.txt", "M  both.txt", "M  tracked.txt"]);
    assert.equal(view.notes[r.path].ok, false);
    assert.match(view.notes[r.path].message, /^Discarded 3 of 4; newdir\/ could not be discarded: /);
});

test("Discard all respects Show all and never touches files past the 200 listed", async (t) => {
    const dir = repo(scratch(t) + "/r");
    for (let i = 0; i < 230; i++) writeFileSync(path.join(dir, `f${String(i).padStart(3, "0")}.txt`), "x\n");
    const { view, cx } = await panel(dir);
    const r = checkout(view, dir);
    assert.equal(r.files.length, lib.CAP);
    view.confirmAll(r, cx);
    await until(() => Boolean(view.confirm));
    assert.equal(view.confirm.plan.remove.length, lib.BAND_ROWS);
    view.fileAll.add(r.path);
    view.discardAll(r, cx);
    assert.equal(status(dir).length, 230, "changing the displayed rows cancels confirmation");
    view.confirmAll(r, cx);
    await until(() => view.confirm?.key === `all:${r.path}`);
    assert.equal(view.confirm.plan.remove.length, lib.CAP);
    view.discardAll(r, cx);
    await until(() => Boolean(view.notes[r.path]), 110_000);
    assert.deepEqual(status(dir), Array.from({ length: 30 }, (_, i) => `?? f${200 + i}.txt`));
    assert.equal(view.notes[r.path].ok, true, view.notes[r.path].message);
    assert.match(view.notes[r.path].message, /200/);
});

test("Discard all only acts on filter matches and cancels on a filter change", async (t) => {
    const dir = repo(scratch(t) + "/r");
    for (const file of ["shown.txt", "keep.txt"]) writeFileSync(path.join(dir, file), "new\n");
    const { view, cx } = await panel(dir);
    const filtered = (filter: string) => {
        view.filter = filter;
        view.rebuildView();
        return view.view.groups[0].main;
    };
    const first = filtered("shown.txt");
    view.confirmAll(first, cx);
    await until(() => Boolean(view.confirm));
    assert.deepEqual(view.confirm.plan.remove, ["shown.txt"]);
    filtered("keep.txt");
    assert.equal(view.confirm, null);
    const current = filtered("shown.txt");
    view.confirmAll(current, cx);
    await until(() => Boolean(view.confirm));
    view.discardAll(current, cx);
    await until(() => Boolean(view.notes[current.path]));
    assert.deepEqual(status(dir), ["?? keep.txt"]);
});

test("a single discard keeps staged contents for edited files and staged additions", async (t) => {
    const dir = repo(scratch(t) + "/r");
    for (const file of ["tracked.txt", "added.txt"]) {
        const full = path.join(dir, file);
        writeFileSync(full, "staged\n");
        git(dir, "add", file);
        writeFileSync(full, "unstaged\n");
        const result = await lib.discardFile(execReal, { checkout: dir, file, expect: "restore" });
        assert.equal(result.ok, true, result.message);
        assert.equal(read(full), "staged\n");
        assert.equal(git(dir, "show", ":" + file), "staged\n");
    }
});

// ---- 2. Merge conflicts ----

test("a conflicted file is neither staged nor a change: the band shows it once, under MERGE CHANGES", async (t) => {
    const dir = conflicted(scratch(t) + "/r");
    writeFileSync(path.join(dir, "s.txt"), "s\nmore\n");
    git(dir, "add", "s.txt");
    const { ctx, view, cx } = await panel(dir);
    const r = checkout(view, dir);
    const c = r.files.find((f: any) => f.path === "c.txt");
    assert.deepEqual([c.conflict, c.staged, c.unstaged], [true, false, false]);
    assert.equal(r.staged, 1, "s.txt only");
    const said = drawn(ctx, view, cx);
    assert.ok(said.includes("MERGE CHANGES"));
    assert.equal(said.filter((line) => line === "c.txt").length, 1);
});

test("Unstage all leaves a conflict in conflict", async (t) => {
    const dir = conflicted(scratch(t) + "/r");
    writeFileSync(path.join(dir, "s.txt"), "s\nmore\n");
    git(dir, "add", "s.txt");
    const r = await lib.unstageAll(execReal, { checkout: dir });
    assert.ok(r.ok, r.message);
    assert.deepEqual(status(dir), [" M s.txt", "UU c.txt", "UU d.txt"]);
});

test("Stage all leaves a conflict that still holds markers, says so, and stages the rest", async (t) => {
    const dir = conflicted(scratch(t) + "/r");
    writeFileSync(path.join(dir, "d.txt"), "mine and theirs\n");
    writeFileSync(path.join(dir, "s.txt"), "s\nmore\n");
    writeFileSync(path.join(dir, "new.txt"), "n\n");
    const r = await lib.stageAll(execReal, { checkout: dir });
    assert.deepEqual(status(dir), ["A  new.txt", "M  d.txt", "M  s.txt", "UU c.txt"]);
    assert.ok(r.ok, r.message);
    assert.match(r.message, /c\.txt/);
    assert.match(r.message, /conflict markers/);
});

test("a conflict row's Stage asks first while the file holds conflict markers, and marks it resolved once confirmed", async (t) => {
    const dir = conflicted(scratch(t) + "/r");
    writeFileSync(path.join(dir, "d.txt"), "mine and theirs\n");
    const { view, cx } = await panel(dir);
    const r = checkout(view, dir);
    const file = (name: string) => r.files.find((f: any) => f.path === name);
    view.resolveClick(cx, r, file("c.txt"));
    await until(() => view.confirm?.kind === "resolve");
    assert.equal(view.confirm.kind, "resolve");
    assert.deepEqual(status(dir), ["UU c.txt", "UU d.txt"]);
    view.resolveNow(cx, r, file("c.txt"));
    await until(() => Boolean(view.notes[r.path]));
    assert.equal(view.notes[r.path].message, "Marked c.txt resolved.");
    assert.deepEqual(status(dir), ["M  c.txt", "UU d.txt"]);
    // Without markers there is nothing to ask.
    view.confirm = null;
    view.resolveClick(cx, r, file("d.txt"));
    await until(() => status(dir).includes("M  d.txt"));
    assert.equal(view.confirm, null);
});

// ---- 3. Triggered reads ----

test("a triggered read reads a clean linked worktree again", async (t) => {
    const home = scratch(t);
    const app = repo(home + "/app");
    const worktree = home + "/app-agent";
    git(app, "worktree", "add", "-q", "-b", "agent", worktree);
    const { view, cx } = await panel(home);
    assert.equal(checkout(view, worktree)?.files.length, 0);
    writeFileSync(path.join(worktree, "tracked.txt"), "a\nchanged by an agent\n");
    view.refresh(cx);
    await flush();
    await until(() => !view.loading);
    assert.equal(checkout(view, worktree).files.length, 1);
});

// ---- 4. Windows folder names ----

test("a Windows folder matches whatever its letters' case and slashes", () => {
    const busy = [{ cwd: "c:\\users\\me\\projects\\app\\src", status: "working", name: "claude" }];
    assert.equal(lib.busyAgents("C:/Users/me/Projects/app", busy, []).length, 1);
    assert.equal(
        lib.focusedCheckout([{ path: "C:/Users/me/Projects" }, { path: "C:/Users/me/Projects/app" }], "c:/users/me/projects/app"),
        "C:/Users/me/Projects/app",
    );
    const before = [{ address: "t", cwd: "c:\\users\\me\\projects\\app", status: "working" }];
    const after = [{ ...before[0], status: "idle" }];
    assert.equal(terminalFinished(before, after, "C:/Users/me/Projects/app"), true);
    // A POSIX folder keeps its case: /home/me/App is not /home/me/app.
    assert.equal(lib.busyAgents("/home/me/App", [{ cwd: "/home/me/app", status: "working" }], []).length, 0);
    assert.equal(lib.focusedCheckout([{ path: "/home/me/App" }], "/home/me/app"), null);
});

// ---- 5. Long local writes ----

/** Herdr's exec as it limits a command: 30 s unless the caller gives a timeout, and a rejection when it is stopped. Here
 *  a commit's hook and a switch's checkout take `takes` ms. */
const herdrExec = (takes: number) => async (cmd: string, args: string[], options: any = {}) => {
    const limit = options.timeout ?? 30_000;
    if (cmd === "git" && (args.includes("commit") || args.includes("switch")) && takes > limit)
        throw new Error(`Process timed out after ${limit} ms`);
    return execReal(cmd, args, options);
};

test("a commit, a switch and a new branch whose hooks take 45 s are not stopped at Herdr's 30 s default", async (t) => {
    const root = scratch(t);
    git(root, "init", "--bare", "-q", "-b", "main", "remote.git");
    const dir = repo(root + "/local");
    git(dir, "remote", "add", "origin", root + "/remote.git");
    git(dir, "push", "-q", "origin", "main");
    git(dir, "branch", "other");
    const exec = lib.networkExec(herdrExec(45_000), null);
    writeFileSync(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    const committed = await lib.commit(exec, { checkout: dir, message: "slow hook" });
    assert.ok(committed.ok, committed.message);
    const switched = await lib.switchBranch(exec, { checkout: dir, branch: "other" });
    assert.ok(switched.ok, switched.message);
    const made = await lib.newBranch(exec, { checkout: dir, name: "feature/x", base: "main" });
    assert.ok(made.ok, made.message);
});

test("a commit stopped for taking too long says so, and does not blame the network", async (t) => {
    const dir = repo(scratch(t) + "/r");
    writeFileSync(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", "a.txt");
    const { ctx, view, cx } = await panel(dir);
    ctx.exec = herdrExec(600_000);
    const r = checkout(view, dir);
    view.act(cx, r, (exec: any) => lib.commit(exec, { checkout: r.path, message: "never ends" }));
    await until(() => Boolean(view.notes[r.path]));
    assert.match(view.notes[r.path].message, /took longer than 120 s/);
    assert.doesNotMatch(view.notes[r.path].message, /network/i);
});

test("the picker's new branch fetches with no prompt and the network timeout", async (t) => {
    const root = scratch(t);
    git(root, "init", "--bare", "-q", "-b", "main", "remote.git");
    const dir = repo(root + "/local");
    git(dir, "remote", "add", "origin", root + "/remote.git");
    git(dir, "push", "-q", "origin", "main");
    const ctx: any = context(dir);
    const calls: any[] = [];
    ctx.exec = (cmd: string, args: string[], options: any = {}) => {
        calls.push({ cmd, args, options });
        return execReal(cmd, args, options);
    };
    const { view, cx } = await loadFile("picker.js", "BranchPicker", { picker: { path: dir, on: null, others: [dir] } }, );
    await until(() => view.branches !== null || Boolean(view.message));
    view.nameInput = { value: () => "feature/new", set_value() {}, focus() {} };
    view.create(cx);
    await until(() => calls.some((c) => c.args.some((a: string) => /switch/.test(a))) && !view.working);
    const fetch = calls.find((c) => c.args.some((a: string) => /fetch/.test(a)));
    assert.ok(fetch, "a fetch ran");
    assert.match(fetch.args.join(" "), /GIT_TERMINAL_PROMPT='0'/);
    assert.ok(fetch.options.timeout >= 60_000, `timeout ${fetch.options.timeout}`);
    assert.equal(git(dir, "branch", "--show-current").trim(), "feature/new");
});

// ---- 7. A warning in the status ----

test("a git warning in the status does not hide the checkout's files", async (t) => {
    const home = scratch(t);
    const dir = repo(home + "/app");
    const secret = path.join(dir, "secret");
    mkdirSync(secret);
    writeFileSync(path.join(secret, "x.txt"), "x\n");
    writeFileSync(path.join(dir, "new.txt"), "n\n");
    if (process.platform !== "win32" && process.getuid?.() === 0) return t.skip("root reads every folder");
    const user = userInfo().username;
    const [deny, allow] =
        process.platform === "win32"
            ? [["icacls", [secret, "/deny", `${user}:(OI)(CI)(RX)`]], ["icacls", [secret, "/remove:d", user]]]
            : [["chmod", ["000", secret]], ["chmod", ["755", secret]]];
    execFileSync(deny[0] as string, deny[1] as string[], { stdio: "ignore" });
    let out: string;
    try {
        out = execFileSync(SH, ["-c", lib.SCRIPT, "sh", home, ""], { encoding: "utf8" });
    } finally {
        // Before the scratch folder goes: a folder nobody may read cannot be deleted.
        execFileSync(allow[0] as string, allow[1] as string[], { stdio: "ignore" });
    }
    const [r] = lib.parseRepos(out, home);
    assert.equal(r.error, null);
    assert.ok(r.files.some((f: any) => f.path === "new.txt"), JSON.stringify(r.files));
});

// ---- 9. One repository, several checkouts ----

const shared = (root: string) => `@@root ${root}
@@repo ${root}/app
@@git ${root}/app/.git\t${root}/app/.git
@@remote origin
## main...origin/main
=0
@@repo ${root}/app-agent
@@git ${root}/app/.git\t${root}/app/.git/worktrees/app-agent
@@remote origin
## agent...origin/agent
=0
`;

test("Fetch every repo fetches a repository once, not once per worktree", async () => {
    const root = "/tmp/git-review-fetch-all";
    const ctx: any = context(root, { machine: "wsl", platform: "linux" });
    let fetches = 0;
    ctx.exec = async (cmd: string, args: string[]) => {
        if (args.includes("fetch")) fetches++;
        return { code: 0, stdout: cmd === "sh" && args[1] === lib.SCRIPT ? shared(root) : "", stderr: "" };
    };
    const { view, cx } = await load();
    await until(() => view.loaded);
    assert.equal(view.repos.length, 2);
    view.fetchAll(cx);
    await until(() => !view.fetching);
    assert.equal(fetches, 1);
});

test("a network action holds every checkout of its repository", async () => {
    const root = "/tmp/git-review-fetch-lock";
    const ctx: any = context(root, { machine: "wsl", platform: "linux" });
    ctx.exec = (cmd: string, args: string[]) =>
        args.includes("fetch")
            ? new Promise(() => {})
            : Promise.resolve({ code: 0, stdout: cmd === "sh" && args[1] === lib.SCRIPT ? shared(root) : "", stderr: "" });
    const { view, cx } = await load();
    await until(() => view.loaded);
    const [main, worktree] = view.repos;
    view.syncNow(cx, main, "fetch");
    await flush(40);
    assert.ok(lib.lockOf(ctx.shared[lib.RUNNING_KEY], "wsl", main.path));
    assert.ok(lib.lockOf(ctx.shared[lib.RUNNING_KEY], "wsl", worktree.path), "the worktree is held too");
    let ran = false;
    view.syncNow(cx, worktree, "pull");
    view.act(cx, worktree, async () => ((ran = true), { ok: true, message: "" }));
    await flush(40);
    assert.equal(ran, false);
});

// ---- 10. Git for Windows' sh ----

test("gitShell looks again after a failed look, and keeps only a shell that starts", async () => {
    const { gitShell } = await mod("lib.js");
    let looks = 0;
    const flaky = async (cmd: string) => {
        if (cmd === "git") {
            if (++looks === 1) throw new Error("could not start git");
            return { code: 0, stdout: "C:/Git/mingw64/libexec/git-core\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
    };
    assert.equal(await gitShell(flaky, null), "sh");
    assert.equal(await gitShell(flaky, null), "C:/Git/bin/sh.exe");

    const fresh = await mod("lib.js");
    const minGit = async (cmd: string) => {
        if (cmd === "git") return { code: 0, stdout: "C:/MinGit/mingw64/libexec/git-core\n", stderr: "" };
        if (cmd === "C:/MinGit/bin/sh.exe") throw new Error("could not start C:/MinGit/bin/sh.exe");
        return { code: 0, stdout: "", stderr: "" };
    };
    assert.equal(await fresh.gitShell(minGit, null), "C:/MinGit/usr/bin/sh.exe");
});

test("a network command in Git's sh runs under Git's own timeout with System32 first on PATH", { skip: process.platform !== "win32" && "Git for Windows' sh" }, async () => {
    const usrSh = path.resolve(SH, "../../usr/bin/sh.exe");
    const system = process.env.SystemRoot ?? "C:\\Windows";
    const gitCmd = path.resolve(SH, "../../cmd");
    const env = { ...process.env, PATH: [`${system}\\System32`, system, gitCmd, path.dirname(usrSh)].join(";") };
    const r: any = await new Promise((resolve) =>
        execFile(usrSh, lib.gitShellArgs(lib.wrapperScript({}, 20_000), ["git", "--version"]), { env, encoding: "utf8" }, (error: any, stdout, stderr) =>
            resolve({ code: error ? error.code : 0, stdout, stderr }),
        ),
    );
    assert.equal(r.code, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /^git version/);
});
