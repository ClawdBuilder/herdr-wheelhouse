// What goes through Git for Windows' sh on its command line, which that sh reads itself: there it splits an argument at a
// newline, and expands quotes, braces and wildcards in one with no space. A network command's arguments must reach git
// as they were sent; a commit message, which may hold a newline, never goes through it.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mod } from "./support/harness.mjs";

const skip = process.platform !== "win32" && "Git for Windows' sh";

/** Herdr's exec, run for real: Node, like Herdr, quotes an argument only when it has a space (or a quote) in it. */
const exec = (cmd: string, args: string[], options: any = {}) =>
    new Promise((resolve) =>
        execFile(cmd, args, { cwd: options.cwd, encoding: "utf8", windowsHide: true }, (error: any, stdout, stderr) =>
            resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr }),
        ),
    );
const slashed = (file: string) => file.replace(/\\/g, "/");
const scratch = (t: any) => {
    const dir = mkdtempSync(path.join(tmpdir(), "wheelhouse-shell-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return slashed(dir);
};

/** Each one changes on the way through that sh when it is an argument of its own. */
const WORDS = ["two\nlines", "it's", "x{y,z}", "a*", 'say "hi"', "back\\slash\\\\", "ü €", "@file", "", "-n", "$HOME"];

test("a network command on Windows reaches Git's sh as one script, its words inside it", async () => {
    const { networkExec } = await mod("lib.js");
    const calls: any[] = [];
    const fake = async (cmd: string, args: string[]) => {
        calls.push([cmd, args]);
        return { code: 0, stdout: cmd === "git" ? "C:/Program Files/Git/mingw64/libexec/git-core\n" : "", stderr: "" };
    };
    await networkExec(fake, null)("git", ["push", ...WORDS], { cwd: "C:/r", env: {}, timeout: 5000 });
    const [shell, args] = calls.at(-1);
    assert.equal(shell, "C:/Program Files/Git/bin/sh.exe");
    assert.equal(args.length, 2);
    assert.equal(args[0], "-c");
    const [set] = args[1].split("\n");
    assert.match(set, /^set --( \$'(?:[A-Za-z0-9]|\\[0-7]{3})*')+$/);
    assert.equal(set.split(" ").length, 2 + 2 + WORDS.length);

    calls.length = 0;
    await networkExec(fake, "wsl")("git", ["push", "x"], { cwd: "/home/me/r", env: {}, timeout: 5000 });
    assert.deepEqual(calls[0][1].slice(2), ["sh", "git", "push", "x"]);
});

test("in Git's sh the words come out as they went in", { skip, timeout: 60_000 }, async (t) => {
    const { networkExec } = await mod("lib.js");
    const r: any = await networkExec(exec, null)("printf", ["%s|", ...WORDS], {
        cwd: scratch(t),
        env: {},
        timeout: 30_000,
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, WORDS.map((word) => `${word}|`).join(""));
});

test("a commit message with lines and no space reaches git whole: it does not go through sh", { skip, timeout: 60_000 }, async (t) => {
    const { commit, networkExec } = await mod("lib.js");
    const dir = scratch(t);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    git("init", "-q", "-b", "main");
    writeFileSync(path.join(dir, "a.txt"), "a\n");
    git("add", "a.txt");
    const calls: string[] = [];
    const watched = (cmd: string, args: string[], options: any) => (calls.push(cmd), exec(cmd, args, options));
    const r = await commit(networkExec(watched, null), { checkout: dir, message: "first\nsecond" });
    assert.ok(r.ok, r.message);
    assert.equal(git("log", "-1", "--format=%B"), "first\nsecond\n\n");
    assert.deepEqual([...new Set(calls)], ["git"]);
});
