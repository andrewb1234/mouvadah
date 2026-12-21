// Pure event routing: no browser fixture or network required.
import { test, expect } from "@playwright/test";
import { affectsSummary, deliverEvent, invalidateCachedReads } from "../src/hooks/liveEvents";
import { clearAsyncCache, fetchCached } from "../src/hooks/queryCache";
import type { SSEPayload } from "../src/types";

const ticket: SSEPayload = {
  action: "TICKET_CREATED",
  entity: "ticket",
  entity_id: 42,
  project_id: 7,
  parent_id: 99,
  workspace_id: 1,
};

test("a ticket arriving before its new subproject is listed refreshes the right summary", () => {
  expect(affectsSummary(ticket, 7)).toBe(true);
  expect(affectsSummary(ticket, 99)).toBe(false);
  expect(affectsSummary({ ...ticket, project_id: undefined }, 7)).toBe(true);
  expect(affectsSummary({ ...ticket, project_id: null }, 7)).toBe(true);
});

test("a throwing listener cannot starve later consumers or leak the payload", () => {
  const received: SSEPayload[] = [];
  const errors: unknown[][] = [];
  const original = console.error;
  try {
    console.error = (...args) => errors.push(args);
    deliverEvent(ticket, [
      () => { throw new Error("Sensitive detail"); },
      (event) => received.push(event),
    ]);
  } finally {
    console.error = original;
  }
  expect(received).toEqual([ticket]);
  expect(errors).toEqual([["SSE listener failed"]]);
});

test.afterEach(() => clearAsyncCache());

for (const key of ["control-room:7", "board:7:99"]) {
  test(`${key} coalesces a burst into one trailing read without losing freshness`, async () => {
    let reads = 0;
    let revision = 1;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const request = async () => {
      const response = revision;
      if (++reads === 1) await gate;
      return response;
    };
    const refresh = () => fetchCached(key, request, true, 30_000);
    const first = refresh();
    await Promise.resolve();
    const waiting = [];
    for (let i = 0; i < 10; i++) {
      revision++;
      invalidateCachedReads(ticket);
      waiting.push(refresh());
      await Promise.resolve();
    }
    invalidateCachedReads({
      ...ticket, action: "PROJECT_ACCESS_CHANGED", entity: "project",
      entity_id: 8, project_id: 8,
    });
    expect(reads).toBe(1);
    release();
    expect(await first).toBe(1);
    expect(await Promise.all(waiting)).toEqual(Array(10).fill(11));
    expect(await fetchCached(key, request, false, 30_000)).toBe(11);
    expect(reads).toBe(2);
  });
}

test("clearing identity cancels queued reads without warming a new user's cache", async () => {
  const key = "control-room:7";
  let reads = 0;
  const request = async () => ++reads;
  const first = fetchCached(key, request, true, 30_000);
  await Promise.resolve();
  invalidateCachedReads(ticket);
  const queued = fetchCached(key, request, true, 30_000);
  clearAsyncCache();
  const next = fetchCached(key, request, false, 30_000);
  await expect(queued).rejects.toThrow("Read invalidated");
  expect(await first).toBe(1);
  expect(await next).toBe(2);
  expect(reads).toBe(2);
});
