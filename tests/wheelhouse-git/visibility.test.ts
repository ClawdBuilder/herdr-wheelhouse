import { test } from "node:test";
import { checkVisibility } from "./support/visibility.mjs";

test("Changes only reads when shown", () => checkVisibility("wheelhouse-git"));
