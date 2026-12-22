// The panel's scan script against real repositories. Against the frozen old one it must read the same checkouts the
// same way, and add what the old one lacked: changed-line counts, and the linked worktrees it never found (it looked
// for a .git folder, which a linked worktree has as a file).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mod, SH } from "./support/harness.mjs";

const { SCRIPT: NEW, groupRepos, parseRepos } = await mod("lib.js");
// A checkout that turns LF into CRLF would break the scripts, so they are read with LF whatever the checkout did.
const fixture = (name: string) =>
    readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const OLD = fixture("git-scan-old.sh");
const sh = (script: string, root: string) =>
    execFileSync(SH, ["-c", script, "sh", root], { encoding: "utf8", timeout: 60_000 });
const parsed = (script: string, root: string) => parseRepos(sh(script, root), root);
const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Scan", "-c", "user.email=scan@example.com", ...args], {
        cwd,
        encoding: "utf8",
    });

/** A new scan as the old one read it: without the linked worktrees and the line counts it could not find. */
const asOld = (repos: any[]) =>
    repos
        .filter((repo) => !repo.linked)
        .map((repo) => ({
            ...repo,
            added: 0,
            removed: 0,
            files: repo.files.map((file: any) => ({ ...file, added: null, removed: null })),
        }));
/** Each checkout's changed lines, [added, removed] by checkout name and then by file. */
const lines = (repos: any[]) =>
    Object.fromEntries(
        repos.map((repo) => [
            repo.name,
            {
                total: [repo.added, repo.removed],
                ...Object.fromEntries(repo.files.map((file: any) => [file.path, [file.added, file.removed]])),
            },
        ]),
    );

test("the new scan reads the old one's checkouts alike, and counts their changed lines", (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "wheelhouse-scan-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    for (const name of ["one", "two"]) {
        const dir = path.join(root, name);
        mkdirSync(path.join(dir, "src"), { recursive: true });
        git(dir, "init", "-q", "-b", "main");
        writeFileSync(path.join(dir, "src/index.js"), "export const a = 1;\n");
        git(dir, "add", "-A");
        git(dir, "commit", "-qm", "seed");
        git(dir, "init", "--bare", "-q", path.join(root, `${name}.git`));
        git(dir, "remote", "add", "origin", path.join(root, `${name}.git`));
        git(dir, "push", "-q", "-u", "origin", "main");
        if (name === "two") {
            git(dir, "switch", "-qc", "feature/x");
            writeFileSync(path.join(dir, "src/feature.js"), "export const b = 2;\n");
            git(dir, "add", "-A");
            git(dir, "commit", "-qm", "feature");
        }
        writeFileSync(path.join(dir, "untracked.txt"), "x\n");
        writeFileSync(path.join(dir, "src/index.js"), "export const a = 2;\n");
    }
    const now = parsed(NEW, root);
    assert.deepEqual(asOld(now), parsed(OLD, root));
    assert.deepEqual(
        now.map((repo: any) => [repo.name, repo.linked]),
        [
            ["one", false],
            ["two", false],
        ],
    );
    const changed = { total: [2, 1], "src/index.js": [1, 1], "untracked.txt": [1, 0] };
    assert.deepEqual(lines(now), { one: changed, two: changed });
});

// Making the demo runs some 150 git commands through sh, which takes a minute or more under Git for Windows.
test("the new scan reads the demo repositories like the old one, plus their worktrees and line counts", {
    timeout: 300_000,
}, (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "wheelhouse-scan-demo-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    execFileSync(SH, ["-c", fixture("demo-repos.sh")], {
        env: { ...process.env, DEMO_ROOT: root.replaceAll("\\", "/") },
        timeout: 200_000,
    });
    const now = parsed(NEW, root);
    assert.deepEqual(asOld(now), parsed(OLD, root));

    // orders-api's two worktrees (one on a branch, one detached), under it once grouped.
    const worktrees = now.filter((repo: any) => repo.linked);
    assert.deepEqual(
        worktrees.map((repo: any) => [repo.name, repo.branch, repo.detached, repo.worktreeOf.split("/").pop()]),
        [
            ["orders-api-ready", "feature/orders-ready", false, "orders-api"],
            ["orders-api-worktree", "(detached)", true, "orders-api"],
        ],
    );
    const orders = groupRepos(now).find((group: any) => group.main.name === "orders-api");
    assert.deepEqual(
        orders.worktrees.map((repo: any) => repo.name),
        ["orders-api-ready", "orders-api-worktree"],
    );
    assert.equal(orders.worktrees[0].common, orders.main.common);

    assert.deepEqual(lines(now), {
        "billing-web": { total: [2, 0], "README.md": [1, 0], "staged.txt": [1, 0] },
        "docs-site": { total: [3, 0], "README.md": [2, 0], "draft.md": [1, 0] },
        "notifications-svc": { total: [0, 0] },
        "orders-api": { total: [4, 0], "src/index.js": [2, 0], "staged.txt": [1, 0], "scratch.txt": [1, 0] },
        "orders-api-ready": { total: [0, 0] },
        "orders-api-worktree": { total: [0, 0] },
    });
});
