import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../js/sessions.js", import.meta.url), "utf8");
const isolatedSource = source.replace('import { api } from "./api.js";', "const api = {};");
assert.notEqual(isolatedSource, source, "sessions.js should use the shared API client");
const { formatStudyDuration, initSessions, reportingDate } = await import(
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
    this.dataset = {};
    this.attributes = {};
    this.inert = false;
    this.hidden = false;
    this.disabled = false;
    this.value = "";
    this.className = "";
    this._textContent = "";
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
  get textContent() {
    return this._textContent + this.children.map((child) => child.textContent).join("");
  }
  set textContent(value) {
    this._textContent = String(value);
    this.children = [];
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._textContent = ""; this.children = [...nodes]; }
  addEventListener(type, callback) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(callback);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() {}
  querySelector(selector) {
    const matches = (element) => {
      if (selector.startsWith(".")) return (element.className || "").split(/\s+/).includes(selector.slice(1));
      const attribute = selector.match(/^\[data-session-id="([^"]+)"\]$/);
      return attribute && element.dataset.sessionId === attribute[1];
    };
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
    for (const callback of this.listeners.get("submit") || []) {
      await callback({ preventDefault() {}, currentTarget: this });
    }
  }
}

function createDocument() {
  const selectors = [
    "#sessions-card", "#sessions-toggle", "#sessions-content", "#sessions-count",
    "#sessions-loading", "#sessions-empty", "#sessions-list", "#sessions-error", "#sessions-retry",
  ];
  const elements = new Map(selectors.map((selector) => [selector, new FakeElement()]));
  elements.get("#sessions-card").className = "card sessions-card is-collapsed";
  elements.get("#sessions-toggle").attributes["aria-expanded"] = "false";
  elements.get("#sessions-content").inert = true;
  elements.get("#sessions-empty").textContent = "No sessions yet. Start the timer when you're ready to focus.";
  return {
    hidden: false,
    elements,
    listeners: new Map(),
    querySelector(selector) { return elements.get(selector); },
    createElement(tagName) { return new FakeElement(tagName); },
    createTextNode(value) { return new FakeText(value); },
    addEventListener(type, callback) { this.listeners.set(type, callback); },
  };
}

function createWindow(confirm = () => true) {
  return {
    confirm,
    setInterval(callback) { this.intervalCallback = callback; return 1; },
  };
}

function createSession(id, overrides = {}) {
  return {
    id,
    name: `Session ${id}`,
    status: "stopped",
    started_at: "2026-12-14T10:00:00.000Z",
    stopped_at: "2026-12-14T10:30:00.000Z",
    contribution_seconds: 1800,
    full_session_seconds: 1800,
    created_at: "2026-12-14T10:00:00.000Z",
    updated_at: "2026-12-14T10:30:00.000Z",
    legacy_unattributed: false,
    ...overrides,
  };
}

function createHarness(apiClient, options = {}) {
  const document = createDocument();
  const window = createWindow(options.confirm);
  let currentTime = options.currentTime ?? Date.parse("2026-12-14T19:00:00.000Z");
  const controller = initSessions(options.reportError, {
    document,
    window,
    apiClient,
    now: () => currentTime,
    refreshTimerStatus: options.refreshTimerStatus,
  });
  return {
    controller,
    document,
    window,
    setNow(value) { currentTime = value; },
    advance(milliseconds) { currentTime += milliseconds; },
    get now() { return currentTime; },
    get elements() { return document.elements; },
  };
}

function getRows(harness) {
  return harness.elements.get("#sessions-list").children;
}

test("reporting date uses Asia/Kolkata and duration labels are compact", () => {
  assert.equal(reportingDate(new Date("2026-12-14T19:00:00.000Z")), "2026-12-15");
  assert.equal(formatStudyDuration(1500), "25m");
  assert.equal(formatStudyDuration(4800), "1h 20m");
  assert.equal(formatStudyDuration(13500), "3h 45m");
});

test("today's sessions section follows the timer within the dashboard primary column", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const css = await readFile(new URL("../css/components.css", import.meta.url), "utf8");
  const primaryColumn = html.indexOf('class="dashboard-primary-column"');
  const timer = html.indexOf('class="card timer-card"');
  const sessions = html.search(/<section[^>]*class="card sessions-card/);
  const checklist = html.indexOf('class="card checklist-card"');
  assert.ok(primaryColumn >= 0 && timer > primaryColumn && sessions > timer && checklist > sessions);
  assert.match(html, /<button id="sessions-toggle"[^>]*aria-expanded="false"[^>]*aria-controls="sessions-content"/);
  assert.match(html, /id="sessions-content" class="sessions-content" inert/);
  assert.match(html, /class="sessions-chevron" aria-hidden="true"/);
  assert.match(css, /\.sessions-content \{[^}]*transition: grid-template-rows/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^}]*transition-duration: \.01ms/s);
});

test("session section starts collapsed and toggles accessibly without reloading", async () => {
  let listRequests = 0;
  const harness = createHarness({
    async timerSessions() { listRequests += 1; return { sessions: [createSession(6)] }; },
  });
  await harness.controller.ready;
  const toggle = harness.elements.get("#sessions-toggle");
  const content = harness.elements.get("#sessions-content");
  const card = harness.elements.get("#sessions-card");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(content.inert, true);
  assert.equal(card.classList.contains("is-collapsed"), true);
  assert.equal(listRequests, 1);
  await toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(content.inert, false);
  assert.equal(card.classList.contains("is-collapsed"), false);
  assert.equal(listRequests, 1);
  await toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(content.inert, true);
  assert.equal(listRequests, 1);
});

test("session list loads once per ID in newest-first order for the Kolkata date", async () => {
  const dates = [];
  const apiClient = {
    async timerSessions(date) {
      dates.push(date);
      return { sessions: [createSession(1), createSession(2, { started_at: "2026-12-14T12:00:00.000Z" }), createSession(1)] };
    },
  };
  const harness = createHarness(apiClient);
  assert.equal(harness.elements.get("#sessions-loading").hidden, false);
  await harness.controller.ready;
  assert.deepEqual(dates, ["2026-12-15"]);
  assert.deepEqual(getRows(harness).map((row) => row.dataset.sessionId), ["2", "1"]);
  assert.equal(harness.elements.get("#sessions-count").textContent, "2");
  assert.match(getRows(harness)[0].textContent, /Completed/);
  assert.match(getRows(harness)[0].textContent, /Ended/);
  await harness.controller.refresh();
  assert.deepEqual(getRows(harness).map((row) => row.dataset.sessionId), ["2", "1"]);
});

test("empty response renders an appropriate empty state", async () => {
  const harness = createHarness({ async timerSessions() { return { sessions: [] }; } });
  await harness.controller.ready;
  assert.equal(harness.elements.get("#sessions-empty").hidden, false);
  assert.equal(harness.elements.get("#sessions-list").hidden, true);
  assert.match(harness.elements.get("#sessions-empty").textContent, /No sessions yet/);
});

test("legacy active sessions remain unattributed instead of gaining invented live time", async () => {
  const session = createSession(8, {
    status: "active",
    stopped_at: null,
    contribution_seconds: null,
    full_session_seconds: null,
    legacy_unattributed: true,
  });
  const harness = createHarness({ async timerSessions() { return { sessions: [session] }; } }, {
    currentTime: Date.parse("2026-12-14T10:00:00.000Z"),
  });
  await harness.controller.ready;
  await harness.controller.onTimerState({ status: "active", session_id: 8, current_focus_seconds: 0 });
  harness.advance(120_000);
  harness.window.intervalCallback();
  assert.equal(getRows(harness)[0].querySelector(".session-duration").textContent, "Unattributed");
});

test("active duration advances, pauses freeze, and resume keeps the same session row", async () => {
  let session = createSession(7, {
    name: "Untitled session",
    status: "active",
    stopped_at: null,
    contribution_seconds: 60,
    full_session_seconds: 60,
  });
  const apiClient = { async timerSessions() { return { sessions: [session] }; } };
  const harness = createHarness(apiClient, { currentTime: Date.parse("2026-12-14T10:00:00.000Z") });
  await harness.controller.ready;
  await harness.controller.onTimerState({ status: "active", session_id: 7, current_focus_seconds: 60 });
  assert.match(getRows(harness)[0].textContent, /Active/);
  assert.equal(getRows(harness)[0].querySelector(".session-delete"), null);
  harness.advance(90_000);
  harness.window.intervalCallback();
  assert.equal(getRows(harness)[0].querySelector(".session-duration").textContent, "2m");

  session = { ...session, status: "paused", contribution_seconds: 60, full_session_seconds: 60 };
  await harness.controller.onTimerState({ status: "paused", session_id: 7, current_focus_seconds: 60 });
  harness.advance(120_000);
  harness.window.intervalCallback();
  assert.equal(getRows(harness)[0].querySelector(".session-duration").textContent, "1m");
  assert.match(getRows(harness)[0].textContent, /Paused/);

  session = { ...session, status: "active" };
  await harness.controller.onTimerState({ status: "active", session_id: 7, current_focus_seconds: 60 });
  harness.advance(65_000);
  harness.window.intervalCallback();
  assert.equal(getRows(harness).length, 1);
  assert.equal(getRows(harness)[0].dataset.sessionId, "7");
  assert.equal(getRows(harness)[0].querySelector(".session-duration").textContent, "2m");

  session = { ...session, status: "stopped", stopped_at: "2026-12-14T10:05:00.000Z", contribution_seconds: 120 };
  await harness.controller.onTimerState({ status: "idle", session_id: null, current_focus_seconds: 0 });
  assert.match(getRows(harness)[0].textContent, /Completed/);
  assert.match(getRows(harness)[0].textContent, /Ended/);
  assert.equal(getRows(harness)[0].querySelector(".session-duration").textContent, "2m");
});

test("rename trims names, rejects empty input, and supports cancellation", async () => {
  let session = createSession(3);
  const renameCalls = [];
  const apiClient = {
    async timerSessions() { return { sessions: [session] }; },
    async renameSession(id, name) {
      renameCalls.push([id, name]);
      session = { ...session, name };
      return {
        session: {
          id,
          name,
          status: session.status,
          started_at: session.started_at,
          stopped_at: session.stopped_at,
          created_at: session.created_at,
          updated_at: session.updated_at,
          accumulated_seconds: session.full_session_seconds,
        },
      };
    },
  };
  const harness = createHarness(apiClient);
  await harness.controller.ready;
  await getRows(harness)[0].querySelector(".session-rename").click();
  let input = harness.elements.get("#sessions-list").querySelector(".session-edit-input");
  assert.ok(input);
  input.value = "   ";
  await harness.elements.get("#sessions-list").querySelector(".session-save").click();
  assert.deepEqual(renameCalls, []);
  assert.match(harness.elements.get("#sessions-error").textContent, /cannot be empty/i);

  input = harness.elements.get("#sessions-list").querySelector(".session-edit-input");
  input.value = "  Mathematics - Calculus  ";
  await harness.elements.get("#sessions-list").querySelector(".session-save").click();
  assert.deepEqual(renameCalls, [[3, "Mathematics - Calculus"]]);
  assert.match(getRows(harness)[0].textContent, /Mathematics - Calculus/);

  await getRows(harness)[0].querySelector(".session-rename").click();
  await harness.elements.get("#sessions-list").querySelector(".session-cancel").click();
  assert.equal(harness.elements.get("#sessions-list").querySelector(".session-edit-input"), null);
});

test("completed session deletion confirms, refreshes the list and timer status", async () => {
  let sessions = [createSession(4), createSession(5)];
  const calls = [];
  const apiClient = {
    async timerSessions() { return { sessions }; },
    async deleteSession(id) {
      calls.push(["delete", id]);
      sessions = sessions.filter((session) => session.id !== id);
    },
  };
  const harness = createHarness(apiClient, {
    refreshTimerStatus: async (force) => calls.push(["timer-status", force]),
  });
  await harness.controller.ready;
  await getRows(harness)[0].querySelector(".session-delete").click();
  assert.deepEqual(calls, [["delete", 4], ["timer-status", true]]);
  assert.deepEqual(getRows(harness).map((row) => row.dataset.sessionId), ["5"]);
});

test("failed list loads preserve the last known sessions and show retry", async () => {
  let fail = false;
  const apiClient = {
    async timerSessions() {
      if (fail) throw new Error("Session service unavailable");
      return { sessions: [createSession(9)] };
    },
    async renameSession() { throw new Error("Rename service unavailable"); },
    async deleteSession() { throw new Error("Delete service unavailable"); },
  };
  const harness = createHarness(apiClient);
  await harness.controller.ready;
  await getRows(harness)[0].querySelector(".session-rename").click();
  const input = harness.elements.get("#sessions-list").querySelector(".session-edit-input");
  input.value = "Updated name";
  await harness.elements.get("#sessions-list").querySelector(".session-save").click();
  assert.match(getRows(harness)[0].textContent, /Session 9/);
  assert.match(harness.elements.get("#sessions-error").textContent, /Rename service unavailable/);
  await harness.elements.get("#sessions-list").querySelector(".session-cancel").click();
  await getRows(harness)[0].querySelector(".session-delete").click();
  assert.deepEqual(getRows(harness).map((row) => row.dataset.sessionId), ["9"]);
  assert.match(harness.elements.get("#sessions-error").textContent, /Delete service unavailable/);
  fail = true;
  await harness.controller.refresh();
  assert.deepEqual(getRows(harness).map((row) => row.dataset.sessionId), ["9"]);
  assert.match(harness.elements.get("#sessions-error").textContent, /Session service unavailable/);
  assert.equal(harness.elements.get("#sessions-retry").hidden, false);
  fail = false;
  await harness.elements.get("#sessions-retry").click();
  assert.equal(harness.elements.get("#sessions-error").hidden, true);
});
