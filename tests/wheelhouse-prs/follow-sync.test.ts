// PR & CI and Changes show the same folder: one Terminal/Space choice in Herdr's shared state, and Windows folders
// written with slashes, as Changes writes them.
import "./support/use-prs.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, mod } from "../wheelhouse-git/support/harness.mjs";

test("a Windows folder comes with slashes, so the folder button names its last part", async () => {
    context("C:\\Users\\me\\Projects\\app");
    const { location } = await mod("follow.js");
    assert.equal(location(true).root, "C:/Users/me/Projects/app");
});

test("a Linux or WSL folder is left as it is", async () => {
    context("/home/me/app");
    const { location } = await mod("follow.js");
    assert.equal(location(true).root, "/home/me/app");
});

test("the Terminal/Space choice is the one Changes made, and a flip here is seen by Changes", async () => {
    const ctx: any = context("/w");
    const { readFollow, writeFollow } = await mod("follow.js");
    assert.equal(readFollow("s"), true, "Terminal by default");
    ctx.shared["wheelhouse.follow"] = { s: false };
    assert.equal(readFollow("s"), false, "Changes chose Space");
    assert.equal(readFollow("other"), true, "per space");
    writeFollow("s", true);
    assert.deepEqual(ctx.shared["wheelhouse.follow"], { s: true });
});
