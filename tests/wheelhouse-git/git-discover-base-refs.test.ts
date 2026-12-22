// discover.js's background read keeps what a full read found while nothing shows a change, base refs included: a
// default branch other than develop, main or master (origin/HEAD naming origin/trunk, say) must count as a base ref, so
// that the background read sees it move and reads the base again, as SCRIPT in sh would.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mod } from "./support/harness.mjs";

const { readCheckouts } = await mod("discover.js");
const { parseRepos } = await mod("lib.js");
const skip = process.platform !== "win32" && "discover.js reads Windows folders";

/** Herdr's fs/promises: readdir, readFile, and exists. */
const fs = {
    readdir,
    readFile,
    exists: (file: string) =>
        access(file).then(
            () => true,
            () => false,
        ),
};
/** Herdr's exec, run for real; `ran` lists each call. */
const ran: string[][] = [];
const exec = (cmd: string, args: string[], options: any = {}) =>
    new Promise((resolve, reject) =>
        ran.push([cmd, ...args]) &&
        execFile(cmd, args, { cwd: options.cwd, encoding: "utf8", windowsHide: true }, (error: any, stdout, stderr) => {
            if (error && typeof error.code !== "number") reject(error);
            else resolve({ code: error ? error.code : 0, stdout, stderr });
        }),
    );
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
const slashed = (file: string) => file.replace(/\\/g, "/");

/** A clone whose origin's default branch is trunk (origin/HEAD names it, loose), on a feature branch one commit past it. */
function trunkClone(t: any) {
    const top = mkdtempSync(path.join(tmpdir(), "wheelhouse-base-refs-"));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const root = path.join(top, "home"),
        repo = path.join(root, "r"),
        remote = path.join(top, "remote.git");
    mkdirSync(root);
    git(top, "init", "-q", "--bare", "-b", "trunk", remote);
    git(top, "clone", "-q", remote, repo);
    git(repo, "switch", "-q", "-c", "trunk");
    writeFileSync(path.join(repo, "a.txt"), "a\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "seed");
    git(repo, "push", "-q", "-u", "origin", "trunk");
    git(repo, "remote", "set-head", "origin", "trunk");
    git(repo, "switch", "-q", "-c", "feature");
    writeFileSync(path.join(repo, "b.txt"), "b\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "feature");
    return { root: slashed(root), repo: slashed(repo) };
}

const readOf = async (readCheckouts: any, root: string, background: boolean) => {
    const r = await readCheckouts(exec, fs, root, "", null, background);
    assert.equal(r.code, 0, r.stderr);
    return parseRepos(r.stdout, root)[0];
};

test("a background read reads the base again when the branch origin/HEAD names moves, though it is not develop, main or master", {
    skip,
    timeout: 120_000,
}, async (t) => {
    const { root, repo } = trunkClone(t);
    const first = await readOf(readCheckouts, root, false);
    assert.deepEqual([first.base?.ref, first.base?.count], ["origin/trunk", 1]);

    // Nothing changed: the background read keeps the full read's findings and runs only the status.
    ran.length = 0;
    const kept = await readOf(readCheckouts, root, true);
    assert.deepEqual(kept, first);
    assert.deepEqual(
        ran.filter((call) => call[2] === repo).map((call) => (call.includes("status") ? "status" : call.slice(3).join(" "))),
        ["status"],
    );

    // origin/trunk moves to the feature branch's commit (a fetch after the feature merged): nothing is ahead of it now.
    git(repo, "update-ref", "refs/remotes/origin/trunk", "feature");
    const background = await readOf(readCheckouts, root, true);
    const { readCheckouts: fresh } = await mod("discover.js");
    const full = await readOf(fresh, root, false);
    assert.equal(full.base, null);
    assert.deepEqual(background, full);
});
