import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PowerRequest, activity, requested, GRACE_MS } from "../../mods/wheelhouse-controls/power.js";

test("the layout resolves its bundled theme, controls, helper and icons", () => {
    const json = (file) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
    const layout = json("layouts/wheelhouse.json");
    assert.equal(layout.theme, "wheelhouse");
    assert.equal(json("themes/" + layout.theme + ".json").ansi.length, 16);
    function blocks(node) { return [node, ...(node.children ?? []).flatMap(blocks)]; }
    const nodes = blocks(layout);
    for (const id of ["keep-awake", "window-buttons"])
        assert.equal(nodes.find(node => node.id === id).content.mod, "wheelhouse-controls");
    for (const file of ["main.js", "hold.ps1", "icons/sun.svg", "icons/gauge.svg"])
        assert.ok(existsSync(new URL("../../mods/wheelhouse-controls/" + file, import.meta.url)));
    assert.equal(json("mods/wheelhouse-controls/mod.json").place, "none");
});

test("agent mode waits five minutes from the end of work, including blocked agents", () => {
    assert.equal(requested("on", false, 0, 1), true);
    assert.equal(requested("off", true, 4000, 1), false);
    let state = activity(null, ["idle"], 10);
    assert.equal(requested("agents", state.busy, state.until, 10), false);
    for (const status of ["working", "blocked"]) {
        state = activity(state, [status], 100);
        assert.equal(requested("agents", state.busy, state.until, 100), true);
    }
    state = activity(state, ["done"], 600_000);
    state = activity(state, ["idle"], 600_012);
    assert.equal(GRACE_MS, 300_000);
    assert.equal(requested("agents", state.busy, state.until, 899_999), true);
    assert.equal(requested("agents", state.busy, state.until, 900_000), false);
});

function fixture() {
    const files = new Map(), jobs = [], warnings = [];
    const cx = { spawn(fn) { void fn(cx); }, notify() {} };
    const power = new PowerRequest({
        home: "C:/Sample Home",
        exec: (program, args, options) => new Promise(resolve => jobs.push({ program, args, options, resolve })),
        warn: message => warnings.push(message),
        read: async key => files.get(key) ?? null,
        write: async (key, value, expected) => {
            if ((files.get(key) ?? null) !== expected) throw new Error("stale");
            files.set(key, value);
        },
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const update = async (wanted, screen = true) => { power.update(cx, wanted, screen); await flush(); };
    return { power, files, jobs, warnings, update, flush };
}

test("the control remains idle until requested, waits for Windows, and updates the screen in place", async () => {
    const { power, files, jobs, update } = fixture();
    await update(false);
    assert.equal(files.size, 0);
    assert.equal(jobs.length, 0);
    await update(true);
    assert.equal(power.active, false);
    assert.equal(jobs[0].program, "powershell.exe");
    assert.ok(jobs[0].args.includes("C:/Sample Home/mods/wheelhouse-controls/hold.ps1"));
    files.set(power.path + ".ready", "stale");
    await update(true);
    assert.equal(power.active, false);
    files.set(power.path + ".ready", power.session);
    await update(true);
    assert.equal(power.active, true);
    await update(true, false);
    assert.equal(JSON.parse(files.get(power.path)).screen, false);
    assert.equal(jobs.length, 1);
    await update(false);
    assert.equal(files.get(power.path), "{}");
    assert.equal(power.active, false);
});

test("a late exit cannot revoke a replacement request and close respects a newer lease", async () => {
    const { power, files, jobs, update, flush, warnings } = fixture();
    await update(true);
    await update(false);
    await update(true);
    const replacement = power.session;
    jobs[0].resolve({ code: 1 });
    await flush();
    assert.ok(replacement);
    assert.equal(power.session, replacement);
    assert.equal(warnings.length, 0);
    files.set(power.path, "new window");
    await power.close();
    assert.equal(files.get(power.path), "new window");
});

test("helper failures revoke the lease and pause retries", async () => {
    const { power, files, jobs, update, flush, warnings } = fixture();
    await update(true);
    jobs[0].resolve({ code: 1 });
    await flush();
    assert.equal(files.get(power.path), "{}");
    assert.equal(warnings.length, 1);
    assert.ok(power.retryAt > Date.now());
    await update(true);
    assert.equal(jobs.length, 1);
    await update(false);
    await update(true);
    assert.equal(jobs.length, 2);
});
