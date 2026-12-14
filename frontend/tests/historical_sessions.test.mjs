import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../js/historical_sessions.js", import.meta.url), "utf8");
const isolatedSource = source.replace('import { api } from "./api.js";', "const api = {};");
assert.notEqual(isolatedSource, source, "historical_sessions.js should use the shared API client");
const { createHistoricalSessions } = await import(
  `data:text/javascript;base64,${Buffer.from(isolatedSource).toString("base64")}`
);

class FakeText {
  constructor(value) { this.textContent = String(value); }
}

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName;
    this.children = [];
    this.listeners = new Map();
    this.attributes = {};
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.className = "";
    this._textContent = "";
    this.inert = false;
    this.classList = {
      toggle: (className, force) => {
        const classes = new Set((this.className || "").split(/\s+/).filter(Boolean));
        if (force) classes.add(className);
        else classes.delete(className);
        this.className = [...classes].join(" ");
      },
      contains: (className) => (this.className || "").split(/\s+/).includes(className),
    };
  }
  get textContent() { return this._textContent + this.children.map((child) => child.textContent).join(""); }
  set textContent(value) { this._textContent = String(value); this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._textContent = ""; this.children = [...nodes]; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  focus() {}
  querySelector(selector) {
    const matches = (element) => selector.startsWith(".")
      && (element.className || "").split(/\s+/).includes(selector.slice(1));
    const visit = (element) => {
      for (const child of element.children || []) {
        if (matches(child)) return child;
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this);
  }
  async click() {
    if (this.disabled) return;
    for (const callback of this.listeners.get("click") || []) await callback({ currentTarget: this });
  }
  async submit() {
    for (const callback of this.listeners.get("submit") || []) await callback({ preventDefault() {} });
  }
}

function createDocument() {
  return {
    createElement(tagName) { return new FakeElement(tagName); },
    createTextNode(value) { return new FakeText(value); },
  };
}

function createHost() { return new FakeElement("div"); }

function createSession(id, overrides = {}) {
  return {
    id,
    name: `Session ${id}`,
    status: "stopped",
    started_at: "2026-12-13T18:00:00.000Z",
    stopped_at: "2026-12-13T20:00:00.000Z",
    contribution_seconds: 1800,
    full_session_seconds: 7200,
    created_at: "2026-12-13T18:00:00.000Z",
    updated_at: "2026-12-13T20:00:00.000Z",
    legacy_unattributed: false,
    ...overrides,
  };
}

function setup(apiClient, options = {}) {
  const host = createHost();
  const errors = [];
  const panel = createHistoricalSessions({
    document: createDocument(),
    apiClient,
    confirm: options.confirm ?? (() => true),
  });
  return { panel, host, errors };
}

function rows(host) {
  return host.querySelector(".historical-session-list")?.children ?? [];
}

function sessionRow(host, id) {
  return rows(host).find((row) => row.dataset.sessionId === String(id));
}

function textFor(host, selector) {
  return host.querySelector(selector)?.textContent ?? "";
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test("loads sessions for the selected date and exposes a loading indicator", async () => {
  const pending = deferred();
  const dates = [];
  const { panel, host } = setup({
    timerSessions(date) { dates.push(date); return pending.promise; },
  });
  const loading = panel.select("2026-12-13", host, "week");
  assert.match(host.textContent, /Loading sessions/);
  assert.equal(host.hidden, false);
  pending.resolve({ success: true, sessions: [createSession(11)] });
  await loading;
  assert.deepEqual(dates, ["2026-12-13"]);
  assert.match(host.textContent, /Study Sessions/);
  assert.match(host.textContent, /Session 11/);
  assert.match(sessionRow(host, 11).textContent, /Completed/);
  assert.match(sessionRow(host, 11).querySelector(".historical-session-times").textContent, /–/);
});

test("historical sessions panel starts collapsed and toggles without another request", async () => {
  const css = await readFile(new URL("../css/statistics.css", import.meta.url), "utf8");
  let requests = 0;
  const { panel, host } = setup({
    async timerSessions() { requests += 1; return { success: true, sessions: [createSession(13)] }; },
  });
  await panel.select("2026-12-14", host, "week");
  const section = host.querySelector(".historical-sessions");
  const toggle = host.querySelector(".historical-sessions-toggle");
  const content = host.querySelector(".historical-sessions-content");
  assert.equal(toggle.attributes["aria-expanded"], "false");
  assert.equal(content.inert, true);
  assert.equal(section.classList.contains("is-collapsed"), true);
  assert.match(css, /\.historical-sessions\.is-collapsed \.historical-sessions-content \{[^}]*grid-template-rows: 0fr/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^}]*transition-duration: \.01ms/s);
  assert.equal(host.querySelector(".historical-sessions-count").textContent, "1");
  await toggle.click();
  assert.equal(toggle.attributes["aria-expanded"], "true");
  assert.equal(content.inert, false);
  assert.equal(section.classList.contains("is-collapsed"), false);
  await toggle.click();
  assert.equal(toggle.attributes["aria-expanded"], "false");
  assert.equal(content.inert, true);
  assert.equal(requests, 1);
});

test("statistics day selectors feed the matching panel and deletion refreshes visible periods", async () => {
  const statistics = await readFile(new URL("../js/statistics.js", import.meta.url), "utf8");
  assert.match(statistics, /loadStudySessions\(date, source\);/);
  assert.match(statistics, /loadStudySessions\(date, "heatmap"\);/);
  assert.match(statistics, /loadWeek\(weekDate\),\s*loadMonth\(monthYear, monthNumber\),\s*loadHeatmap\(\)/);
  assert.match(statistics, /await selectDay\(date, source\)/);
  assert.match(statistics, /await selectHeatmapDay\(date, day\)/);
});

test("switches between selected dates without carrying sessions to another date", async () => {
  const dates = [];
  const { panel, host } = setup({
    async timerSessions(date) {
      dates.push(date);
      return { success: true, sessions: [createSession(date.endsWith("13") ? 1 : 2)] };
    },
  });
  await panel.select("2026-12-13", host, "week");
  await panel.select("2026-12-14", host, "month");
  assert.deepEqual(dates, ["2026-12-13", "2026-12-14"]);
  assert.deepEqual(rows(host).map((row) => row.dataset.sessionId), ["2"]);
  assert.match(host.textContent, /Session 2/);
  assert.doesNotMatch(host.textContent, /Session 1/);
});

test("renders an empty state for dates without sessions", async () => {
  const { panel, host } = setup({ async timerSessions() { return { success: true, sessions: [] }; } });
  await panel.select("2026-12-14", host, "month");
  assert.match(host.textContent, /No study sessions for this day/);
});

test("failed refresh preserves the last successful list and retry reloads it", async () => {
  let shouldFail = false;
  let requests = 0;
  const { panel, host } = setup({
    async timerSessions() {
      requests += 1;
      if (shouldFail) throw new Error("Session history unavailable");
      return { success: true, sessions: [createSession(8)] };
    },
  });
  await panel.select("2026-12-14", host, "heatmap");
  shouldFail = true;
  await panel.select("2026-12-14", host, "heatmap");
  assert.equal(rows(host).length, 1);
  assert.match(host.textContent, /Session history unavailable/);
  assert.ok(host.querySelector(".historical-sessions-retry"));
  shouldFail = false;
  await host.querySelector(".historical-sessions-retry").click();
  assert.equal(requests, 3);
  assert.equal(host.querySelector(".historical-sessions-retry"), null);
});

test("rename trims the name and updates the selected historical list", async () => {
  const renamed = [];
  const { panel, host } = setup({
    async timerSessions() { return { success: true, sessions: [createSession(7)] }; },
    async renameSession(id, name) {
      renamed.push([id, name]);
      return { success: true, session: { id, name } };
    },
  });
  await panel.select("2026-12-14", host, "week");
  await sessionRow(host, 7).querySelector(".historical-session-rename").click();
  const input = host.querySelector(".historical-session-input");
  input.value = "  Mathematics - Calculus  ";
  await host.querySelector(".historical-session-save").click();
  assert.deepEqual(renamed, [[7, "Mathematics - Calculus"]]);
  assert.match(sessionRow(host, 7).textContent, /Mathematics - Calculus/);
});

test("rejects empty rename without calling the API", async () => {
  let renameCalls = 0;
  const { panel, host } = setup({
    async timerSessions() { return { success: true, sessions: [createSession(6)] }; },
    async renameSession() { renameCalls += 1; },
  });
  await panel.select("2026-12-14", host, "week");
  await sessionRow(host, 6).querySelector(".historical-session-rename").click();
  host.querySelector(".historical-session-input").value = " \t ";
  await host.querySelector(".historical-session-save").click();
  assert.equal(renameCalls, 0);
  assert.match(host.textContent, /Session name cannot be empty/);
});

test("cancel rename leaves the original name unchanged", async () => {
  const { panel, host } = setup({
    async timerSessions() { return { success: true, sessions: [createSession(5)] }; },
  });
  await panel.select("2026-12-14", host, "week");
  await sessionRow(host, 5).querySelector(".historical-session-rename").click();
  host.querySelector(".historical-session-input").value = "Changed";
  await host.querySelector(".historical-session-cancel").click();
  assert.match(sessionRow(host, 5).textContent, /Session 5/);
  assert.doesNotMatch(host.textContent, /Changed/);
});

test("completed deletion requires confirmation before calling the API", async () => {
  let deleteCalls = 0;
  let confirmCalls = 0;
  const { panel, host } = setup({
    async timerSessions() { return { success: true, sessions: [createSession(4)] }; },
    async deleteSession() { deleteCalls += 1; },
  }, { confirm: () => { confirmCalls += 1; return false; } });
  await panel.select("2026-12-14", host, "week");
  await sessionRow(host, 4).querySelector(".historical-session-delete").click();
  assert.equal(confirmCalls, 1);
  assert.equal(deleteCalls, 0);
  assert.equal(rows(host).length, 1);
});

test("successful deletion removes the session and refreshes statistics", async () => {
  let sessions = [createSession(3), createSession(2)];
  const calls = [];
  const { panel, host } = setup({
    async timerSessions() { return { success: true, sessions }; },
    async deleteSession(id) {
      calls.push(["delete", id]);
      sessions = sessions.filter((session) => session.id !== id);
    },
  });
  await panel.select("2026-12-14", host, "month", async (date, source) => {
    calls.push(["refresh-statistics", date, source]);
  });
  await sessionRow(host, 3).querySelector(".historical-session-delete").click();
  assert.deepEqual(calls, [
    ["delete", 3],
    ["refresh-statistics", "2026-12-14", "month"],
  ]);
  assert.deepEqual(rows(host).map((row) => row.dataset.sessionId), ["2"]);
});

test("midnight-split contributions use API values for the same session ID", async () => {
  const { panel, host } = setup({
    async timerSessions(date) {
      return {
        success: true,
        sessions: [createSession(77, {
          name: "Mathematics",
          started_at: "2026-12-13T18:00:00.000Z",
          stopped_at: "2026-12-13T20:00:00.000Z",
          contribution_seconds: date === "2026-12-13" ? 1800 : 5400,
          full_session_seconds: 7200,
        })],
      };
    },
  });
  await panel.select("2026-12-13", host, "week");
  assert.equal(sessionRow(host, 77).dataset.sessionId, "77");
  assert.match(sessionRow(host, 77).querySelector(".historical-session-duration").textContent, /30m/);
  await panel.select("2026-12-14", host, "heatmap");
  assert.equal(sessionRow(host, 77).dataset.sessionId, "77");
  assert.match(sessionRow(host, 77).querySelector(".historical-session-duration").textContent, /1h 30m/);
});

test("duration is derived from contribution_seconds, never full_session_seconds", async () => {
  const { panel, host } = setup({
    async timerSessions() {
      return { success: true, sessions: [createSession(12, { contribution_seconds: 90, full_session_seconds: 7200 })] };
    },
  });
  await panel.select("2026-12-14", host, "week");
  assert.equal(sessionRow(host, 12).querySelector(".historical-session-duration").textContent, "1m");
});

test("late response from a previous date cannot replace the current selection", async () => {
  const monday = deferred();
  const tuesday = deferred();
  const { panel, host } = setup({
    timerSessions(date) { return date.endsWith("14") ? monday.promise : tuesday.promise; },
  });
  const mondayRequest = panel.select("2026-12-14", host, "week");
  const tuesdayRequest = panel.select("2026-12-15", host, "week");
  tuesday.resolve({ success: true, sessions: [createSession(15)] });
  await tuesdayRequest;
  monday.resolve({ success: true, sessions: [createSession(14)] });
  await mondayRequest;
  assert.deepEqual(rows(host).map((row) => row.dataset.sessionId), ["15"]);
  assert.match(host.textContent, /Session 15/);
  assert.doesNotMatch(host.textContent, /Session 14/);
});

test("active and paused sessions do not expose a delete action", async () => {
  const { panel, host } = setup({
    async timerSessions() {
      return { success: true, sessions: [
        createSession(1, { status: "active", stopped_at: null }),
        createSession(2, { status: "paused", stopped_at: null }),
      ] };
    },
  });
  await panel.select("2026-12-14", host, "week");
  assert.equal(sessionRow(host, 1).querySelector(".historical-session-delete"), null);
  assert.equal(sessionRow(host, 2).querySelector(".historical-session-delete"), null);
});
