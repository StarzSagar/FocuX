import { api } from "./api.js";

const TIME_ZONE = "Asia/Kolkata";
const STATUS_LABELS = { active: "Active", paused: "Paused", stopped: "Completed" };

function validSession(session) {
  return session && (typeof session.id === "number" || typeof session.id === "string")
    && typeof session.name === "string"
    && ["active", "paused", "stopped"].includes(session.status)
    && typeof session.started_at === "string"
    && (session.contribution_seconds === null || Number.isFinite(Number(session.contribution_seconds)));
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return "Duration unavailable";
  const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
  const hours = Math.floor(minutes / 60);
  const remaining = minutes % 60;
  if (hours && remaining) return `${hours}h ${remaining}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function formatTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat(undefined, {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function createHistoricalSessions(options = {}) {
  const doc = options.document ?? document;
  const apiClient = options.apiClient ?? api;
  const confirm = options.confirm ?? ((message) => window.confirm(message));
  const cache = new Map();
  let requestId = 0;
  let activeDate = "";
  let activeHost = null;
  let activeSource = "";
  let expanded = false;
  let editingId = null;
  let editingValue = "";
  const pendingIds = new Set();
  let activeError = "";
  let activeLoading = false;

  function isCurrent(id, date, host) {
    return id === requestId && date === activeDate && host === activeHost;
  }

  function actionButton(label, className, text, callback, disabled = false) {
    const button = doc.createElement("button");
    button.className = `button button-secondary historical-session-action ${className}`;
    button.type = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.disabled = disabled;
    button.addEventListener("click", callback);
    return button;
  }

  function renderRow(session, date, host, onDelete) {
    const row = doc.createElement("article");
    row.className = "historical-session-row";
    row.dataset.sessionId = String(session.id);

    const details = doc.createElement("div");
    details.className = "historical-session-main";
    const name = doc.createElement("p");
    name.className = "historical-session-name";
    name.textContent = session.name;
    const times = doc.createElement("p");
    times.className = "historical-session-times";
    const start = formatTime(session.started_at);
    const end = formatTime(session.stopped_at);
    times.textContent = end ? `${start} – ${end}` : `Started ${start}`;
    details.append(name, times);

    const status = doc.createElement("span");
    status.className = `historical-session-status historical-session-status--${session.status}`;
    const dot = doc.createElement("span");
    dot.className = "historical-session-dot";
    dot.setAttribute("aria-hidden", "true");
    status.append(dot, doc.createTextNode(STATUS_LABELS[session.status]));

    const duration = doc.createElement("span");
    duration.className = "historical-session-duration";
    duration.textContent = formatDuration(session.contribution_seconds);
    row.append(details, status, duration);

    if (editingId !== null && String(editingId) === String(session.id)) {
      const form = doc.createElement("form");
      form.className = "historical-session-edit";
      const input = doc.createElement("input");
      input.type = "text";
      input.maxLength = 200;
      input.className = "historical-session-input";
      input.value = editingValue;
      input.setAttribute("aria-label", "Session name");
      input.addEventListener("input", () => { editingValue = input.value; });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") cancelRename(date, host, onDelete);
      });
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        saveRename(session, input.value, date, host, onDelete);
      });
      form.append(
        input,
        actionButton("Save session name", "historical-session-save", "Save", () => saveRename(session, input.value, date, host, onDelete)),
        actionButton("Cancel session rename", "historical-session-cancel", "Cancel", () => cancelRename(date, host, onDelete)),
      );
      row.append(form);
      return row;
    }

    const actions = doc.createElement("div");
    actions.className = "historical-session-actions";
    actions.append(actionButton(
      `Rename ${session.name}`,
      "historical-session-rename",
      "Rename",
      () => beginRename(session, date, host, onDelete),
      editingId !== null || pendingIds.has(String(session.id)),
    ));
    if (session.status === "stopped") {
      actions.append(actionButton(
        `Delete ${session.name}`,
        "historical-session-delete",
        "Delete",
        () => deleteSession(session, date, host, onDelete),
        editingId !== null || pendingIds.has(String(session.id)),
      ));
    }
    row.append(actions);
    return row;
  }

  function render(host, date, onDelete) {
    const sessions = cache.get(date) ?? [];
    const contentId = `historical-sessions-content-${activeSource}`;
    const toggleId = `historical-sessions-toggle-${activeSource}`;
    const section = doc.createElement("section");
    section.className = `historical-sessions${expanded ? "" : " is-collapsed"}`;
    section.setAttribute("aria-labelledby", toggleId);
    section.setAttribute("aria-busy", String(activeLoading));
    const toggle = doc.createElement("button");
    toggle.className = "historical-sessions-toggle";
    toggle.type = "button";
    toggle.id = toggleId;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.setAttribute("aria-controls", contentId);
    const heading = doc.createElement("span");
    heading.className = "historical-sessions-heading";
    heading.setAttribute("role", "heading");
    heading.setAttribute("aria-level", "3");
    heading.textContent = "Study Sessions";
    const count = doc.createElement("span");
    count.className = "historical-sessions-count";
    count.textContent = String(sessions.length);
    count.setAttribute("aria-label", `${sessions.length} sessions`);
    const chevron = doc.createElement("span");
    chevron.className = "historical-sessions-chevron";
    chevron.setAttribute("aria-hidden", "true");
    toggle.append(heading, count, chevron);
    const content = doc.createElement("div");
    content.className = "historical-sessions-content";
    content.id = contentId;
    content.inert = !expanded;
    const inner = doc.createElement("div");
    inner.className = "historical-sessions-content-inner";
    content.append(inner);
    toggle.addEventListener("click", () => {
      expanded = !expanded;
      toggle.setAttribute("aria-expanded", String(expanded));
      section.classList.toggle("is-collapsed", !expanded);
      content.inert = !expanded;
    });

    section.append(toggle, content);
    if (activeLoading) {
      const loading = doc.createElement("p");
      loading.className = "historical-sessions-message";
      loading.setAttribute("role", "status");
      loading.textContent = sessions.length ? "Refreshing sessions…" : "Loading sessions…";
      inner.append(loading);
    }
    if (activeError) {
      const error = doc.createElement("p");
      error.className = "historical-sessions-error";
      error.setAttribute("role", "alert");
      error.textContent = activeError;
      const retry = doc.createElement("button");
      retry.className = "button button-secondary historical-sessions-retry";
      retry.type = "button";
      retry.textContent = "Retry";
      retry.addEventListener("click", () => select(date, host, activeSource, onDelete));
      inner.append(error, retry);
    }
    if (!activeLoading && !sessions.length && !activeError) {
      const empty = doc.createElement("p");
      empty.className = "historical-sessions-empty";
      empty.textContent = "No study sessions for this day.";
      inner.append(empty);
    }
    if (sessions.length) {
      const list = doc.createElement("div");
      list.className = "historical-session-list";
      list.setAttribute("aria-label", `Study sessions for ${date}`);
      list.append(...sessions.map((session) => renderRow(session, date, host, onDelete)));
      inner.append(list);
    }
    host.replaceChildren(section);
    host.hidden = false;
  }

  function beginRename(session, date, host, onDelete) {
    editingId = session.id;
    editingValue = session.name;
    activeError = "";
    render(host, date, onDelete);
    host.querySelector(".historical-session-input")?.focus();
  }

  function cancelRename(date, host, onDelete) {
    editingId = null;
    editingValue = "";
    render(host, date, onDelete);
  }

  async function saveRename(session, rawName, date, host, onDelete) {
    const name = String(rawName).trim();
    if (!name) {
      activeError = "Session name cannot be empty.";
      render(host, date, onDelete);
      host.querySelector(".historical-session-input")?.focus();
      return;
    }
    const idKey = String(session.id);
    if (pendingIds.has(idKey)) return;
    pendingIds.add(idKey);
    activeError = "";
    render(host, date, onDelete);
    try {
      const response = await apiClient.renameSession(session.id, name);
      if (String(response?.session?.id) !== idKey || typeof response.session.name !== "string") {
        throw new Error("The server returned an invalid renamed session.");
      }
      const updated = (cache.get(date) ?? []).map((item) => String(item.id) === idKey
        ? { ...item, name: response.session.name }
        : item);
      cache.set(date, updated);
      if (date === activeDate && host === activeHost) {
        editingId = null;
        editingValue = "";
        render(host, date, onDelete);
      }
    } catch (error) {
      if (date === activeDate && host === activeHost) {
        activeError = error.message;
        render(host, date, onDelete);
      }
    } finally {
      pendingIds.delete(idKey);
      if (date === activeDate && host === activeHost) render(host, date, onDelete);
    }
  }

  async function deleteSession(session, date, host, onDelete) {
    if (session.status !== "stopped") return;
    const idKey = String(session.id);
    const source = date === activeDate && host === activeHost ? activeSource : "";
    if (pendingIds.has(idKey) || editingId !== null) return;
    if (!confirm(`Delete "${session.name}"? This cannot be undone.`)) return;
    pendingIds.add(idKey);
    activeError = "";
    try {
      await apiClient.deleteSession(session.id);
      cache.set(date, (cache.get(date) ?? []).filter((item) => String(item.id) !== idKey));
      if (date === activeDate && host === activeHost) render(host, date, onDelete);
      try {
        await onDelete?.(date, source);
      } catch (error) {
        if (date === activeDate && host === activeHost) {
          activeError = `Session deleted, but statistics could not be refreshed: ${error.message}`;
          render(host, date, onDelete);
        }
      }
    } catch (error) {
      if (date === activeDate && host === activeHost) {
        activeError = error.message;
        render(host, date, onDelete);
      }
    } finally {
      pendingIds.delete(idKey);
      if (date === activeDate && host === activeHost) render(host, date, onDelete);
    }
  }

  async function select(date, host, source, onDelete = options.onDelete) {
    activeDate = date;
    activeHost = host;
    activeSource = source;
    const id = ++requestId;
    activeError = "";
    activeLoading = true;
    if (editingId !== null) {
      editingId = null;
      editingValue = "";
    }
    render(host, date, onDelete);
    try {
      const response = await apiClient.timerSessions(date);
      if (!response || !Array.isArray(response.sessions) || !response.sessions.every(validSession)) {
        throw new Error("The server returned an invalid session list.");
      }
      if (!isCurrent(id, date, host)) return false;
      const unique = new Map(response.sessions.map((session) => [String(session.id), session]));
      const sessions = [...unique.values()].sort((first, second) => Date.parse(second.started_at) - Date.parse(first.started_at));
      cache.set(date, sessions);
      activeError = "";
      activeLoading = false;
      render(host, date, onDelete);
      return true;
    } catch (error) {
      if (!isCurrent(id, date, host)) return false;
      activeError = error.message;
      activeLoading = false;
      render(host, date, onDelete);
      return false;
    }
  }

  function hide(host) {
    if (host === activeHost) {
      requestId += 1;
      activeHost = null;
      activeDate = "";
      activeLoading = false;
    }
    host.hidden = true;
  }

  return { select, hide };
}
