import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../js/api.js", import.meta.url), "utf8");
const { api, statisticsUtils } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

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

test("statistics API helpers call the five real backend paths", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };
  try {
    await api.statisticsToday();
    await api.statisticsDay("2026-12-05");
    await api.statisticsWeek("2026-12-05");
    await api.statisticsMonth(2026, 12);
    await api.statisticsRange("2026-12-01", "2026-12-31");
    assert.deepEqual(requests, [
      "/api/statistics/today",
      "/api/statistics/day?date=2026-12-05",
      "/api/statistics/week?date=2026-12-05",
      "/api/statistics/month?year=2026&month=12",
      "/api/statistics/range?start_date=2026-12-01&end_date=2026-12-31",
    ]);
  } finally { globalThis.fetch = originalFetch; }
});

test("client development flag uses a read-only config endpoint", async () => {
  const originalFetch = globalThis.fetch;
  let url = "";
  globalThis.fetch = async (value) => {
    url = value;
    return new Response(JSON.stringify({ success: true, development: true }), { status: 200 });
  };
  try {
    assert.deepEqual(await api.clientConfig(), { success: true, development: true });
    assert.equal(url, "/api/client-config");
  } finally { globalThis.fetch = originalFetch; }
});

test("study level thresholds use exact three, five and eight hour boundaries", () => {
  assert.equal(statisticsUtils.level(10799), "low");
  assert.equal(statisticsUtils.level(10800), "medium");
  assert.equal(statisticsUtils.level(17999), "medium");
  assert.equal(statisticsUtils.level(18000), "high");
  assert.equal(statisticsUtils.level(28799), "high");
  assert.equal(statisticsUtils.level(28800), "achievement");
});

test("week ordering and previous/current/next week navigation are Monday based", () => {
  assert.deepEqual(statisticsUtils.weekDates("2026-12-06"), [
    "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06",
  ]);
  assert.equal(statisticsUtils.canNavigateWeek("2026-12-06", "2026-12-06", -1), true);
  assert.equal(statisticsUtils.canNavigateWeek("2026-12-06", "2026-12-06", 1), false);
  assert.equal(statisticsUtils.isCurrentWeek("2026-12-06", "2026-12-01"), true);
  assert.equal(statisticsUtils.shiftDays("2026-11-30", 7), "2026-12-07");
});

test("monthly grid includes correct weekday offset and calendar day count", () => {
  assert.deepEqual(statisticsUtils.monthGrid(2026, 12), { leading: 1, days: 31, cells: 35 });
  assert.deepEqual(statisticsUtils.monthGrid(2024, 2), { leading: 3, days: 29, cells: 35 });
  assert.deepEqual(statisticsUtils.shiftMonth(2027, 1, -1), { year: 2026, month: 12 });
  assert.equal(statisticsUtils.canNavigateMonth(2027, 1, "2026-12-05"), false);
});

test("future days are distinct and only a current eight-hour day animates", () => {
  const today = statisticsUtils.makeBarModel(28800, "2026-12-05", "2026-12-05", 28800);
  const old = statisticsUtils.makeBarModel(28800, "2026-12-04", "2026-12-05", 28800);
  const future = statisticsUtils.makeBarModel(0, "2026-12-06", "2026-12-05", 28800);
  assert.equal(today.animation, "achievement-today");
  assert.equal(old.level, "achievement");
  assert.equal(old.animation, "");
  assert.equal(today.level, "achievement");
  assert.equal(future.future, true);
  assert.equal(future.label, "Upcoming");
  assert.equal(future.level, "future");
  assert.equal(statisticsUtils.makeBarModel(0, "2026-12-05", "2026-12-05", 1).height, 5);
});

test("animation preview samples map to existing bar states without API data", () => {
  assert.equal(statisticsUtils.level(7200), "low");
  assert.equal(statisticsUtils.animationClass(21600, "2026-12-05", "2026-12-05"), "subtle-achievement");
  assert.equal(statisticsUtils.animationClass(28800, "2026-12-05", "2026-12-05"), "achievement-today");
  assert.equal(statisticsUtils.animationClass(28800, "2026-12-04", "2026-12-05"), "");
});

test("animation preview is opt-in markup and reduced motion disables CSS animation", async () => {
  const html = await readFile(new URL("../statistics.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../css/statistics.css", import.meta.url), "utf8");
  assert.match(html, /id="animation-preview"[^>]*hidden/);
  assert.match(html, /data-preview-seconds="7200"/);
  assert.match(html, /data-preview-seconds="21600"/);
  assert.match(html, /data-preview-seconds="28800"/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /\.preview-reduced \.study-bar::before, \.preview-reduced \.study-bar::after \{ animation: none !important; \}/);
});

test("8-hour achievement CSS uses upward horizontal strips and no orbital paths", async () => {
  const css = await readFile(new URL("../css/statistics.css", import.meta.url), "utf8");
  assert.match(css, /\.study-bar\.level-achievement \{ background: #003b25/);
  assert.match(css, /\.study-bar\.level-achievement\.achievement-today:not\(\.level-future\)::before[^}]*repeating-linear-gradient\(to bottom/);
  assert.match(css, /\.study-bar\.level-achievement\.achievement-today:not\(\.level-future\)::after[^}]*animation: awakened-rise/);
  assert.match(css, /@keyframes awakened-rise \{ from \{ transform: translateY\(100%\); \} to \{ transform: translateY\(-100%\); \} \}/);
  assert.doesNotMatch(css, /awakened-orbit|repeating-conic-gradient/);
});

test("range validation, API response shape, history metadata and duration labels", () => {
  assert.equal(statisticsUtils.selectionError("2026-02-30", "2026-03-01"), "Choose a valid start and end date.");
  assert.equal(statisticsUtils.selectionError("2026-12-02", "2026-12-01"), "Start date must be on or before end date.");
  assert.equal(statisticsUtils.selectionError("2026-12-01", "2026-12-02"), "");
  assert.equal(statisticsUtils.responseValid({ success: true, statistics: { daily_breakdown: [{ date: "2026-12-01", total_seconds: 4 }] } }), true);
  assert.equal(statisticsUtils.responseValid({ success: true, statistics: { daily_breakdown: [{ date: "2026-02-30", total_seconds: 4 }] } }), false);
  assert.equal(statisticsUtils.responseValid({ success: true, statistics: { daily_breakdown: [] } }, 7), false);
  assert.equal(statisticsUtils.hasLegacyHistory({ historical_data: { unattributed_legacy_sessions_count: 2 } }), true);
  assert.equal(statisticsUtils.formatDuration(24120), "6h 42m");
});