// The Terminal/Space choice: per space, Terminal by default.
import assert from "node:assert/strict";
import { test } from "node:test";
import { mod } from "./support/harness.mjs";

const { pickRoot, readFollow, writeFollow } = await mod("lib.js");

test("the follow choice is per space and defaults to Terminal", () => {
    const store = new Map();
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    assert.equal(readFollow("s1"), true);
    writeFollow("s1", false);
    assert.equal(readFollow("s1"), false);
    assert.equal(readFollow("s2"), true);
});

test("Terminal lists the focused terminal's folder first, Space the space's folder", () => {
    const where = { focusedCwd: "/t", spaceFolder: "/s", first: "/f" };
    assert.equal(pickRoot({ follow: true, ...where }), "/t");
    assert.equal(pickRoot({ follow: false, ...where }), "/s");
    assert.equal(pickRoot({ follow: true, focusedCwd: null, spaceFolder: null, first: "/f" }), "/f");
});
