// Points the shared harness (tests/wheelhouse-git/support/harness.mjs) at wheelhouse-prs: import this first. The mod
// is read from WHEELHOUSE_PRS_DIR, by default this checkout.
import path from "node:path";

process.env.WHEELHOUSE_GIT_DIR =
    process.env.WHEELHOUSE_PRS_DIR || path.resolve(import.meta.dirname, "../../../mods/wheelhouse-prs");
