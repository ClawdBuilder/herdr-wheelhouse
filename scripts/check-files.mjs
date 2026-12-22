// Checks what Herdr would load from this repo, without Herdr: every JSON file parses, every mod script
// is valid ES module syntax, the Changes and PR & CI panels share one kit, and every patch in patches/
// applies to the upstream commit pinned in patches/upstream.json. Needs Node 22+, git, and network
// access to raw.githubusercontent.com.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
let bad = 0;
const fail = (what, why) => {
    console.log(`FAIL ${what}: ${why}`);
    bad++;
};

function files(dir, test) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...files(file, test));
        else if (test(entry.name)) out.push(file);
    }
    return out;
}

// 1. JSON parses.
for (const file of files(ROOT, (name) => name.endsWith(".json"))) {
    try {
        JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
        fail(path.relative(ROOT, file), error.message);
    }
}

// 2. The panels' shared files are one design: the same bytes in wheelhouse-git and wheelhouse-prs.
for (const shared of ["panel-kit.js", "panel-header.js", "refresh.js"]) {
    const [a, b] = ["wheelhouse-git", "wheelhouse-prs"].map((mod) => readFileSync(path.join(ROOT, "mods", mod, shared)));
    if (!a.equals(b)) fail(`mods/*/${shared}`, "differs between wheelhouse-git and wheelhouse-prs; copy one over the other");
}

// 3. Mod scripts are valid ES modules (syntax only; "herdr" and "gpui-kit" exist only inside Herdr).
const scratch = mkdtempSync(path.join(tmpdir(), "wheelhouse-check-"));
try {
    for (const file of files(path.join(ROOT, "mods"), (name) => name.endsWith(".js"))) {
        const copy = path.join(scratch, "syntax.mjs");
        writeFileSync(copy, readFileSync(file));
        try {
            execFileSync(process.execPath, ["--check", copy], { stdio: "pipe" });
        } catch (error) {
            fail(path.relative(ROOT, file), String(error.stderr).trim().split("\n").slice(-1)[0]);
        }
    }

    // 4. Patches apply to their pinned upstream files.
    const pins = JSON.parse(readFileSync(path.join(ROOT, "patches", "upstream.json"), "utf8"));
    for (const [patch, pin] of Object.entries(pins)) {
        const dir = path.join(scratch, patch);
        for (const rel of pin.files) {
            const url = `https://raw.githubusercontent.com/${pin.repo}/${pin.commit}/${pin.root}/${rel}`;
            const response = await fetch(url);
            if (!response.ok) {
                fail(patch, `${url} answered HTTP ${response.status}`);
                continue;
            }
            mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
            writeFileSync(path.join(dir, rel), Buffer.from(await response.arrayBuffer()));
        }
        try {
            execFileSync("git", ["-c", "core.autocrlf=false", "apply", "--check", "-p1", path.join(ROOT, "patches", patch)], {
                cwd: dir,
                stdio: "pipe",
            });
        } catch (error) {
            fail(patch, String(error.stderr).trim());
        }
        for (const source of Object.values(pin.add ?? {})) {
            try {
                readFileSync(path.join(ROOT, source));
            } catch {
                fail(patch, `${source} is missing`);
            }
        }
    }
} finally {
    rmSync(scratch, { recursive: true, force: true });
}

console.log(bad === 0 ? "files: JSON, mod syntax and patches OK" : `files: ${bad} problem(s)`);
process.exit(bad === 0 ? 0 : 1);
