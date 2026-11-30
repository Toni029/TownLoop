import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmRemoval } from "../src/media/removalResult.ts";

test("reconciles a timed-out request with the durable result without repeating deletion", async () => {
  let calls = 0, checks = 0;
  await confirmRemoval(async () => {
    calls++;
    throw { code: "functions/deadline-exceeded" };
  }, async () => ({ status: ++checks === 1 ? "ready" : "removed" }));
  assert.equal(calls, 1);
  assert.equal(checks, 2);
});

test("a reopened screen will not start a new attempt while the previous one is active", async () => {
  await assert.rejects(confirmRemoval(async () => assert.fail("duplicate attempt"), async () => ({ status: "working" })), /still processing/);
});

test("unavailable deletion reports whether it is safe to retry after checking", async () => {
  await assert.rejects(confirmRemoval(async () => { throw { code: "functions/unavailable" }; }, async () => ({ status: "ready" })), /Tap Delete to try again/);
});

test("a protected or unauthorized item never reports success", async () => {
  await assert.rejects(confirmRemoval(async () => { throw { code: "functions/failed-precondition" }; }, async () => ({ status: "ready" })), /cannot be removed safely/);
  await assert.rejects(confirmRemoval(async () => assert.fail("attempt denied"), async () => { throw { code: "functions/permission-denied" }; }), /no longer have permission/);
});
