import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceMonotonicStatus,
  getProgressTarget,
  getSessionProgressTarget,
  isParticipantAComplete,
} from "./session-state.js";

function makeSession(initialStatus) {
  let status = initialStatus;
  const readStatus = async () => status;
  const compareAndSet = async (expected, next) => {
    if (status !== expected) return false;
    status = next;
    return true;
  };
  return {
    readStatus,
    compareAndSet,
    getStatus: () => status,
  };
}

test("A duplicate retry after B starts does not regress status", async () => {
  const session = makeSession("participant_b_capturing");
  let updates = 0;
  const compareAndSet = async (...args) => {
    updates += 1;
    return session.compareAndSet(...args);
  };

  const status = await advanceMonotonicStatus(
    "waiting_for_participant_b",
    session.readStatus,
    compareAndSet,
  );

  assert.equal(status, "participant_b_capturing");
  assert.equal(session.getStatus(), "participant_b_capturing");
  assert.equal(updates, 0);
});

test("A duplicate retry after completion preserves completed status", async () => {
  const session = makeSession("completed");
  const status = await advanceMonotonicStatus(
    "waiting_for_participant_b",
    session.readStatus,
    session.compareAndSet,
  );

  assert.equal(status, "completed");
  assert.equal(session.getStatus(), "completed");
});

test("A duplicate retry repairs a missed A progress transition", async () => {
  const session = makeSession("participant_a_capturing");
  const status = await advanceMonotonicStatus(
    getProgressTarget("A", 4, 4),
    session.readStatus,
    session.compareAndSet,
  );

  assert.equal(status, "waiting_for_participant_b");
  assert.equal(session.getStatus(), "waiting_for_participant_b");
});

test("B retrying after completion remains idempotently completed", async () => {
  const session = makeSession("completed");
  const status = await advanceMonotonicStatus(
    getProgressTarget("B", 4, 4),
    session.readStatus,
    session.compareAndSet,
  );

  assert.equal(status, "completed");
  assert.equal(session.getStatus(), "completed");
});

test("concurrent progress updates converge without regression", async () => {
  const session = makeSession("participant_a_capturing");
  const compareAndSet = async (...args) => {
    await new Promise((resolve) => setImmediate(resolve));
    return session.compareAndSet(...args);
  };

  await Promise.all([
    advanceMonotonicStatus("waiting_for_participant_b", session.readStatus, compareAndSet),
    advanceMonotonicStatus("participant_b_capturing", session.readStatus, compareAndSet),
    advanceMonotonicStatus("completed", session.readStatus, compareAndSet),
  ]);

  assert.equal(session.getStatus(), "completed");
});

test("normal A-to-B progress follows each state in order", async () => {
  const session = makeSession("created");
  const advance = (participant, submitted, total) =>
    advanceMonotonicStatus(
      getProgressTarget(participant, submitted, total),
      session.readStatus,
      session.compareAndSet,
    );

  assert.equal(await advance("A", 0, 4), "participant_a_capturing");
  assert.equal(await advance("A", 4, 4), "waiting_for_participant_b");
  assert.equal(await advance("B", 1, 4), "participant_b_capturing");
  assert.equal(await advance("B", 4, 4), "completed");
  assert.equal(session.getStatus(), "completed");
});

test("B is not eligible until every A photo is submitted", () => {
  assert.equal(isParticipantAComplete(3, 4), false);
  assert.equal(isParticipantAComplete(4, 4), true);
});

test("session refresh reconciliation follows submitted A and B records", () => {
  assert.equal(getSessionProgressTarget(2, 0, 4), "participant_a_capturing");
  assert.equal(getSessionProgressTarget(4, 0, 4), "waiting_for_participant_b");
  assert.equal(getSessionProgressTarget(4, 1, 4), "participant_b_capturing");
  assert.equal(getSessionProgressTarget(4, 4, 4), "completed");
});
