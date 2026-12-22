// The changed lines parseRepos (lib.js) reads from SCRIPT's "@@n", "@@s" and "@@u" lines and their "@@nt" and "@@st"
// totals, as SCRIPT and discover.js both print them: each file's counts, a checkout's totals, and what git cannot
// count.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mod } from "./support/harness.mjs";

const { CAP, parseRepos } = await mod("lib.js");

/** One checkout's block of SCRIPT output, read. */
const scan = (...lines: string[]) =>
    parseRepos(["@@root /r", "@@repo /r/app", "@@git /r/app/.git\t/r/app/.git\t", ...lines, ""].join("\n"), "/r")[0];
/** The checkout's [added, removed] as "total", and each file's by path. */
const counts = (repo: any) => ({
    total: [repo.added, repo.removed],
    ...Object.fromEntries(repo.files.map((file: any) => [file.path, [file.added, file.removed]])),
});

test("a file's staged and unstaged lines add up; a binary file has no count and stays out of the totals", () => {
    const repo = scan(
        "## main",
        "MM both.txt",
        "M  staged.txt",
        " M work.txt",
        "M  logo.png",
        ' M "tab\\there.txt"',
        "=5",
        "@@n 4\t1\tboth.txt",
        "@@n 2\t0\twork.txt",
        '@@n 1\t0\t"tab\\there.txt"',
        "@@nt 7\t1",
        "@@s 3\t2\tboth.txt",
        "@@s 1\t1\tstaged.txt",
        "@@s -\t-\tlogo.png",
        "@@st 4\t3",
    );
    assert.deepEqual(counts(repo), {
        total: [11, 4],
        "both.txt": [7, 3],
        "staged.txt": [1, 1],
        "work.txt": [2, 0],
        "logo.png": [null, null],
        "tab\there.txt": [1, 0],
    });
});

test("a rename is a deletion and an addition, each with its own count (status and numstat run with --no-renames)", () => {
    const repo = scan(
        "## main",
        "D  old/name.js",
        "A  new/name.js",
        " D moved.txt",
        "?? moved-again.txt",
        "=4",
        "@@u moved-again.txt:3",
        "@@n 0\t3\tmoved.txt",
        "@@nt 0\t3",
        "@@s 0\t12\told/name.js",
        "@@s 12\t0\tnew/name.js",
        "@@st 12\t12",
    );
    assert.deepEqual(
        repo.files.map((file: any) => [file.status, file.path]),
        [
            ["D", "old/name.js"],
            ["A", "new/name.js"],
            ["D", "moved.txt"],
            ["??", "moved-again.txt"],
        ],
    );
    assert.deepEqual(counts(repo), {
        total: [15, 15],
        "old/name.js": [0, 12],
        "new/name.js": [12, 0],
        "moved.txt": [0, 3],
        "moved-again.txt": [3, 0],
    });
});

test("a new file counts its lines as added; a new binary or empty file and a new folder have no count", () => {
    const repo = scan(
        "## main",
        "?? notes.md",
        "?? blob.bin",
        "?? empty.txt",
        "?? drafts/",
        "?? time 10:30.txt",
        "?? naïve.txt",
        "=6",
        "@@u notes.md:4",
        "@@u time 10:30.txt:6",
        "@@u naïve.txt:1",
    );
    assert.deepEqual(counts(repo), {
        total: [11, 0],
        "notes.md": [4, 0],
        "blob.bin": [null, null],
        "empty.txt": [null, null],
        "drafts/": [null, null],
        "time 10:30.txt": [6, 0],
        "naïve.txt": [1, 0],
    });
});

test("the totals cover every changed file, also past the CAP listed ones", () => {
    const many = Array.from({ length: CAP + 50 }, (_, i) => `f${i}.txt`);
    const repo = scan(
        "## main",
        ...many.slice(0, CAP).map((name) => ` M ${name}`),
        `=${many.length}`,
        ...many.slice(0, CAP).map((name) => `@@n 2\t1\t${name}`),
        `@@nt ${2 * many.length}\t${many.length}`,
    );
    assert.equal(repo.files.length, CAP);
    assert.equal(repo.total, CAP + 50);
    assert.deepEqual(counts(repo).total, [2 * (CAP + 50), CAP + 50]);
    assert.ok(repo.files.every((file: any) => file.added === 2 && file.removed === 1));
});

test("a clean checkout counts no lines: zero, not unknown", () => {
    assert.deepEqual(counts(scan("## main...origin/main", "=0")), { total: [0, 0] });
});
