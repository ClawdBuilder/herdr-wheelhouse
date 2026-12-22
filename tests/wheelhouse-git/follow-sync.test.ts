// Changes and PR & CI share one Terminal/Space choice per space, in Herdr's shared state "wheelhouse.follow".
import "./support/git-env.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { context, flush, load } from "./support/harness.mjs";

test("Changes follows a choice PR & CI made, and its own flip reaches PR & CI", async () => {
    const ctx: any = context("/nowhere/app");
    const { view, cx } = await load();
    await flush();
    view.render(cx);
    assert.equal(view.follow, true, "Terminal by default");
    ctx.shared["wheelhouse.follow"] = { s: false };
    view.render(cx);
    assert.equal(view.follow, false, "PR & CI chose Space; Changes reads it on its next draw");
    view.setFollow(true, cx);
    assert.deepEqual(ctx.shared["wheelhouse.follow"], { s: true });
});
