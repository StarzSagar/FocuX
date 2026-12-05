import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../js/api.js", import.meta.url), "utf8");
const { api } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

test("relative API calls return decoded successful responses", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push([url, options]);
    return new Response(JSON.stringify({ success: true, tasks: [] }), {
      status: 200, headers: { "Content-Type": "application/json" },
    });
  };
  try {
    assert.deepEqual(await api.checklist("2026-12-05"), { success: true, tasks: [] });
    assert.equal(requests[0][0], "/api/checklist?date=2026-12-05");
    await api.timerAction("start");
    assert.equal(requests[1][0], "/api/timer/start");
  } finally { globalThis.fetch = originalFetch; }
});

test("network outage and invalid JSON responses reject instead of implying success", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new TypeError("network disconnected"); };
    await assert.rejects(api.timerStatus(), /Could not reach Focux/);
    globalThis.fetch = async () => new Response("not-json", { status: 200 });
    await assert.rejects(api.timerStatus(), /unexpected response/);
    globalThis.fetch = async () => new Response("[]", { status: 200 });
    await assert.rejects(api.timerStatus(), /invalid API response/);
  } finally { globalThis.fetch = originalFetch; }
});

test("HTTP errors and unsuccessful JSON payloads reject with server messages", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ success: false, error: "No active timer" }), { status: 409 });
    await assert.rejects(api.timerAction("pause"), /No active timer/);
    globalThis.fetch = async () => new Response(JSON.stringify({ success: true }), { status: 503 });
    await assert.rejects(api.timerStatus(), /503/);
  } finally { globalThis.fetch = originalFetch; }
});