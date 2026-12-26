import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDocs } from "../scripts/check-docs.mjs";

test("the docs name real pages, anchors, commands and flags", () => {
  assert.deepEqual(checkDocs(), []);
});
