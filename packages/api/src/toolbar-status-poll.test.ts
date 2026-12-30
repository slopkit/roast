import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";

interface Status {
  phase: string;
}
interface StatusPoll {
  start(): Promise<void>;
  refresh(): Promise<void>;
  stop(): void;
}
const { createStatusPoll } = (await import(
  new URL("../../toolbar/status-poll.js", import.meta.url).href
)) as { createStatusPoll: (options: Record<string, unknown>) => StatusPoll };

function setup(t: TestContext, { hidden = false } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = Object.assign(new EventTarget(), { hidden });
  const requests: Array<{ answer(phase: string): Promise<void>; fail(): Promise<void> }> = [];
  const shown: string[] = [];
  const poll = createStatusPoll({
    document: doc,
    load: () => {
      const { promise, resolve, reject } = Promise.withResolvers<Status>();
      requests.push({
        answer: async (phase) => {
          resolve({ phase });
          await settled();
        },
        fail: async () => {
          reject(new Error("down"));
          await settled();
        },
      });
      return promise;
    },
    isFinal: (status: Status) => status.phase === "merged",
    onStatus: (status: Status) => shown.push(status.phase),
    onError: (error: Error) => shown.push(error.message),
  });
  return {
    poll,
    requests,
    shown,
    tick: (ms: number) => t.mock.timers.tick(ms),
    setHidden(value: boolean) {
      doc.hidden = value;
      doc.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

test("a slow answer delays the next poll instead of overlapping it", async (t) => {
  const { poll, requests, tick } = setup(t);
  void poll.start();
  tick(60_000);
  assert.equal(requests.length, 1);
  await requests[0].answer("idle");
  tick(4_999);
  assert.equal(requests.length, 1);
  tick(1);
  assert.equal(requests.length, 2);
});

test("a failed poll is followed by another one", async (t) => {
  const { poll, requests, shown, tick } = setup(t);
  void poll.start();
  await requests[0].fail();
  assert.deepEqual(shown, ["down"]);
  tick(5_000);
  assert.equal(requests.length, 2);
});

test("a hidden tab asks nothing and refreshes when it becomes visible", async (t) => {
  const { poll, requests, tick, setHidden } = setup(t);
  void poll.start();
  await requests[0].answer("idle");
  setHidden(true);
  tick(60_000);
  assert.equal(requests.length, 1);
  setHidden(false);
  assert.equal(requests.length, 2);

  // Hidden and shown again while the answer is on its way.
  setHidden(true);
  setHidden(false);
  assert.equal(requests.length, 2);

  // The answer arrives in a hidden tab: no new timer.
  setHidden(true);
  await requests[1].answer("idle");
  tick(60_000);
  assert.equal(requests.length, 2);
});

test("a tab opened in the background waits until it is visible", async (t) => {
  const { poll, requests, setHidden } = setup(t, { hidden: true });
  await poll.start();
  assert.equal(requests.length, 0);
  setHidden(false);
  assert.equal(requests.length, 1);
});

test("a closed change request keeps polling, a merged one ends it", async (t) => {
  const { poll, requests, shown, tick, setHidden } = setup(t);
  void poll.start();
  for (const [index, phase] of ["closed", "awaiting_approval", "merged"].entries()) {
    await requests[index].answer(phase);
    tick(5_000);
  }
  assert.deepEqual(shown, ["closed", "awaiting_approval", "merged"]);
  assert.equal(requests.length, 3);
  setHidden(true);
  setHidden(false);
  assert.equal(requests.length, 3);
});

test("a refresh during a poll drops the older answer and keeps one timer", async (t) => {
  const { poll, requests, shown, tick } = setup(t);
  void poll.start();
  void poll.refresh();
  assert.equal(requests.length, 2);
  await requests[1].answer("approved");
  await requests[0].answer("awaiting_approval");
  assert.deepEqual(shown, ["approved"]);
  tick(5_000);
  assert.equal(requests.length, 3);
});

test("stop drops the answer on its way and sets no timer", async (t) => {
  const { poll, requests, shown, tick, setHidden } = setup(t);
  void poll.start();
  poll.stop();
  await requests[0].answer("idle");
  tick(60_000);
  setHidden(true);
  setHidden(false);
  assert.deepEqual(shown, []);
  assert.equal(requests.length, 1);
});
