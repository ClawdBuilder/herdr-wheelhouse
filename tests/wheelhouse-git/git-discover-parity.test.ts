// The Windows read (discover.js: Herdr's file reads and direct git calls) against SCRIPT run in Git for Windows' sh, on
// the same real checkouts on this computer: the same checkouts, branches, bases, files and changed lines. sh spells the
// root its own way (/tmp/..., /c/...), so its root is put back as Windows spells it before the two are compared.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { access, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mod, SH } from "./support/harness.mjs";

const { readCheckouts } = await mod("discover.js");
const { SCRIPT, groupRepos, parseRepos } = await mod("lib.js");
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
/** Herdr's exec, run for real and asynchronously, so calls made side by side run side by side; `ran` lists each call. */
const ran: string[][] = [];
const exec = (cmd: string, args: string[], options: any = {}) =>
    new Promise((resolve, reject) =>
        ran.push([cmd, ...args]) &&
        execFile(
            cmd,
            args,
            { cwd: options.cwd, timeout: options.timeout, encoding: "utf8", maxBuffer: 1 << 26, windowsHide: true },
            (error: any, stdout, stderr) => {
                if (error && typeof error.code !== "number") reject(error);
                else resolve({ code: error ? error.code : 0, stdout, stderr });
            },
        ),
    );
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });
const put = (file: string, text: string | Buffer) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
};
const numbered = (n: number, word: string) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}\n`).join("");
const byPath = (repos: any[]) => [...repos].sort((a, b) => (a.path < b.path ? -1 : 1));
const slashed = (file: string) => file.replace(/\\/g, "/");

/** Both reads of `root` (or of the checkouts named in `targets`), compared; the Windows one is returned. `background`
 *  makes the Windows one a read nobody asked for, which keeps what it can of the read before. */
async function bothRead(root: string, targets = "", background = false) {
    const here = await readCheckouts(exec, fs, root, targets, null, background);
    assert.equal(here.code, 0, here.stderr);
    // Git's sh splits an argument at its newlines unless it is quoted, and Node quotes only one with a space in it: the
    // checkouts reach SCRIPT through a file instead.
    const list = mkdtempSync(path.join(tmpdir(), "wheelhouse-parity-list-"));
    writeFileSync(path.join(list, "targets"), targets);
    const said = execFileSync(
        SH,
        ["-c", `set -- "$1" "$(cat "$2")"\n${SCRIPT}`, "sh", root, path.join(list, "targets")],
        {
            encoding: "utf8",
            timeout: 200_000,
        },
    );
    rmSync(list, { recursive: true, force: true });
    const shRoot = /^@@root (.*)$/m.exec(said)?.[1] ?? "",
        winRoot = slashed(root);
    const asWindows = said
        .split(`${shRoot}/`)
        .join(`${winRoot}/`)
        .replace(/^@@root .*$/m, `@@root ${winRoot}`);
    const read = parseRepos(here.stdout, winRoot);
    assert.deepEqual(byPath(read), byPath(parseRepos(asWindows, winRoot)));
    return read;
}

/** Two checkouts and a linked worktree with every kind of change, one checkout three folders down, and checkouts
 *  neither read finds: four down, in node_modules, in a dot folder, inside a checkout. */
function fixture(t: any) {
    const top = mkdtempSync(path.join(tmpdir(), "wheelhouse-parity-"));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const root = path.join(top, "home"),
        remotes = path.join(top, "remotes");
    mkdirSync(root);
    mkdirSync(remotes);

    // alpha: a feature branch over origin/main (no origin/HEAD), its worktree beside it.
    const alpha = path.join(root, "alpha"),
        wt = path.join(root, "alpha-wt");
    mkdirSync(alpha);
    git(alpha, "init", "-q", "-b", "main");
    put(`${alpha}/a.txt`, numbered(3, "a"));
    put(`${alpha}/both.txt`, numbered(4, "both"));
    put(`${alpha}/gone.txt`, numbered(4, "gone"));
    put(`${alpha}/old.txt`, numbered(7, "old"));
    put(`${alpha}/moved.txt`, numbered(2, "moved"));
    put(`${alpha}/logo.bin`, Buffer.from([0, 1, 2, 3, 0, 255]));
    git(alpha, "add", "-A");
    git(alpha, "commit", "-qm", "seed");
    git(alpha, "init", "-q", "--bare", path.join(remotes, "alpha.git"));
    git(alpha, "remote", "add", "origin", path.join(remotes, "alpha.git"));
    git(alpha, "push", "-q", "-u", "origin", "main");
    git(alpha, "switch", "-qc", "feature/x");
    put(`${alpha}/feature.txt`, "f\n");
    git(alpha, "add", "-A");
    git(alpha, "commit", "-qm", "feature");
    git(alpha, "worktree", "add", "-q", "-b", "wt", wt);
    // Staged: a change, a change with more on top unstaged, a rename, a binary change.
    put(`${alpha}/a.txt`, numbered(5, "a"));
    put(`${alpha}/both.txt`, numbered(5, "both"));
    git(alpha, "add", "a.txt", "both.txt");
    put(`${alpha}/both.txt`, numbered(7, "both"));
    git(alpha, "mv", "old.txt", "renamed.txt");
    put(`${alpha}/logo.bin`, Buffer.from([0, 9, 9, 0]));
    git(alpha, "add", "logo.bin");
    // Unstaged: a deletion, and a rename (a deletion and a new file to git).
    rmSync(`${alpha}/gone.txt`);
    renameSync(`${alpha}/moved.txt`, `${alpha}/moved-again.txt`);
    // New: text named with a space and a non-ASCII letter, binary, empty, a folder, a checkout inside this one.
    put(`${alpha}/new file ü.txt`, numbered(3, "new"));
    put(`${alpha}/blob.bin`, Buffer.from([0, 0, 7]));
    put(`${alpha}/empty.txt`, "");
    put(`${alpha}/newdir/inside.txt`, numbered(2, "inside"));
    mkdirSync(`${alpha}/vendor/inner`, { recursive: true });
    git(`${alpha}/vendor/inner`, "init", "-q");
    put(`${wt}/a.txt`, `${numbered(3, "a")}wt\n`);
    put(`${wt}/wt-note.txt`, numbered(2, "note"));

    // group/beta: a clone (origin/HEAD set), two commits ahead of origin/main, a staged new file, an unstaged change.
    const seed = path.join(top, "seed"),
        beta = path.join(root, "group", "beta");
    mkdirSync(seed);
    git(seed, "init", "-q", "-b", "main");
    put(`${seed}/README.md`, numbered(2, "readme"));
    git(seed, "add", "-A");
    git(seed, "commit", "-qm", "seed");
    git(seed, "init", "-q", "--bare", path.join(remotes, "beta.git"));
    git(seed, "push", "-q", path.join(remotes, "beta.git"), "main");
    git(top, "clone", "-q", path.join(remotes, "beta.git"), beta);
    git(beta, "switch", "-qc", "feature/y");
    for (const n of [1, 2]) {
        put(`${beta}/step${n}.txt`, "x\n");
        git(beta, "add", "-A");
        git(beta, "commit", "-qm", `step ${n}`);
    }
    put(`${beta}/added.txt`, numbered(4, "added"));
    git(beta, "add", "added.txt");
    put(`${beta}/README.md`, numbered(3, "readme"));

    // group/sub/gamma: three down, detached and clean. The rest no read may find.
    for (const dir of ["group/sub/gamma", "group/sub/deeper/delta", "node_modules/pkg", ".hidden/repo"]) {
        const at = path.join(root, dir);
        mkdirSync(at, { recursive: true });
        git(at, "init", "-q", "-b", "main");
        put(`${at}/f.txt`, "f\n");
        git(at, "add", "-A");
        git(at, "commit", "-qm", "seed");
    }
    git(path.join(root, "group/sub/gamma"), "switch", "-q", "--detach");
    return { root, alpha, beta, wt };
}

const lines = (repo: any) => ({
    total: [repo.added, repo.removed],
    ...Object.fromEntries(repo.files.map((file: any) => [`${file.xy} ${file.path}`, [file.added, file.removed]])),
});

test("a search reads the same checkouts, files and line counts as SCRIPT in Git's sh", {
    skip,
    timeout: 300_000,
}, async (t) => {
    const { root, alpha } = fixture(t);
    const read = await bothRead(root);
    const named = Object.fromEntries(read.map((repo: any) => [repo.name, repo]));
    assert.deepEqual(Object.keys(named).sort(), ["alpha", "alpha-wt", "group/beta", "group/sub/gamma"]);

    assert.deepEqual(lines(named.alpha), {
        total: [17, 13],
        "M  a.txt": [2, 0],
        "MM both.txt": [3, 0],
        "M  logo.bin": [null, null],
        "D  old.txt": [0, 7],
        "A  renamed.txt": [7, 0],
        " D gone.txt": [0, 4],
        " D moved.txt": [0, 2],
        "?? blob.bin": [null, null],
        "?? empty.txt": [null, null],
        "?? moved-again.txt": [2, 0],
        "?? new file ü.txt": [3, 0],
        "?? newdir/": [null, null],
        "?? vendor/": [null, null],
    });
    assert.deepEqual(lines(named["alpha-wt"]), { total: [3, 0], " M a.txt": [1, 0], "?? wt-note.txt": [2, 0] });
    assert.deepEqual(lines(named["group/beta"]), { total: [5, 0], "A  added.txt": [4, 0], " M README.md": [1, 0] });
    assert.deepEqual(lines(named["group/sub/gamma"]), { total: [0, 0] });

    assert.deepEqual(
        [named.alpha.branch, named.alpha.upstream, named.alpha.base?.ref, named.alpha.base?.count],
        ["feature/x", null, "origin/main", 1],
    );
    assert.deepEqual(
        [named["group/beta"].branch, named["group/beta"].base?.ref, named["group/beta"].base?.count],
        ["feature/y", "origin/main", 2],
    );
    assert.deepEqual([named["group/sub/gamma"].detached, named["group/sub/gamma"].base], [true, null]);
    const group = groupRepos(read).find((g: any) => g.main.name === "alpha");
    assert.deepEqual(
        group.worktrees.map((repo: any) => [repo.name, repo.branch, repo.worktreeOf]),
        [["alpha-wt", "wt", slashed(alpha)]],
    );
});

test("named checkouts and a root inside a checkout read the same as SCRIPT in Git's sh", {
    skip,
    timeout: 300_000,
}, async (t) => {
    const { root, alpha, beta } = fixture(t);
    const named = await bothRead(root, [alpha, beta, path.join(root, "gone")].map(slashed).join("\n"));
    assert.deepEqual(
        named.map((repo: any) => repo.name),
        ["alpha", "group/beta"],
    );
    const inside = await bothRead(path.join(alpha, "newdir"));
    assert.deepEqual(
        inside.map((repo: any) => repo.path),
        [slashed(alpha)],
    );
});

// Making the demo runs some 150 git commands through sh, which takes a minute or more under Git for Windows.
test("the demo repositories read the same as SCRIPT in Git's sh", { skip, timeout: 300_000 }, async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), "wheelhouse-parity-demo-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const demo = readFileSync(new URL("fixtures/demo-repos.sh", import.meta.url), "utf8").replace(/\r\n/g, "\n");
    execFileSync(SH, ["-c", demo], { env: { ...process.env, DEMO_ROOT: slashed(root) }, timeout: 200_000 });
    const read = await bothRead(root);
    assert.deepEqual(read.map((repo: any) => repo.name).sort(), [
        "billing-web",
        "docs-site",
        "notifications-svc",
        "orders-api",
        "orders-api-ready",
        "orders-api-worktree",
    ]);
});

test("a background read, with nothing changed and after changes, reads the same as SCRIPT in Git's sh", {
    skip,
    timeout: 300_000,
}, async (t) => {
    const { root, alpha, beta, wt } = fixture(t);
    const gamma = path.join(root, "group/sub/gamma");
    await bothRead(root);
    ran.length = 0;
    await bothRead(root, "", true);
    // Its status and the diffs its status asks for: three for alpha and beta (staged and unstaged changes), two for the
    // worktree, one for clean gamma.
    const ranIn = (dir: string) => ran.filter((call) => call[0] === "git" && call[2] === slashed(dir)).length;
    assert.deepEqual([alpha, beta, wt, gamma].map(ranIn), [3, 3, 2, 1]);

    put(`${alpha}/both.txt`, numbered(9, "both"));
    git(beta, "commit", "-qm", "added");
    put(`${wt}/later.txt`, numbered(3, "later"));
    git(alpha, "pack-refs", "--all");
    git(alpha, "update-ref", "refs/remotes/origin/main", "feature/x");
    git(gamma, "switch", "-q", "main");
    const read = await bothRead(root, "", true);
    const named = Object.fromEntries(read.map((repo: any) => [repo.name, repo]));
    assert.deepEqual(lines(named.alpha)["MM both.txt"], [5, 0]);
    assert.equal(named.alpha.base, null);
    assert.equal(named["group/beta"].head.subject, "added");
    assert.deepEqual(lines(named["alpha-wt"])["?? later.txt"], [3, 0]);
    assert.deepEqual([named["group/sub/gamma"].branch, named["group/sub/gamma"].detached], ["main", false]);
});

test("a folder Herdr may not list, named with what Git's sh would expand, is searched there as named", {
    skip,
    timeout: 300_000,
}, async (t) => {
    const top = mkdtempSync(path.join(tmpdir(), "wheelhouse-parity-"));
    t.after(() => rmSync(top, { recursive: true, force: true }));
    const root = path.join(top, "x{a,b}'s[1]"),
        repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    const unlisted = { ...fs, readdir: async () => Promise.reject(new Error("EPERM: operation not permitted")) };
    const r = await readCheckouts(exec, unlisted, root, "", null);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(
        parseRepos(r.stdout, slashed(root)).map((found: any) => found.path),
        [slashed(repo)],
    );
});
