import { api } from "./api.js";

const REPORTING_TIME_ZONE = "Asia/Kolkata";
const STATUS_LABELS = { active: "Active", paused: "Paused", stopped: "Completed" };

export function reportingDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: REPORTING_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function formatStudyDuration(seconds) {
  const minutes = Math.floor(Math.max(0, Number(seconds) || 0) / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours && remainingMinutes) return `${hours}h ${remainingMinutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function validSession(session) {
  return session && (typeof session.id === "number" || typeof session.id === "string")
    && typeof session.name === "string"
    && ["active", "paused", "stopped"].includes(session.status)
    && typeof session.started_at === "string"
    && (session.contribution_seconds === null || Number.isFinite(Number(session.contribution_seconds)));
}

export function initSessions(reportError = () => {}, options = {}) {
  const doc = options.document ?? document;
  const win = options.window ?? window;
  const apiClient = options.apiClient ?? api;
  const now = options.now ?? Date.now;
  let refreshTimerStatus = options.refreshTimerStatus ?? null;
  const elements = {
    card: doc.querySelector("#sessions-card"),
    toggle: doc.querySelector("#sessions-toggle"),
    content: doc.querySelector("#sessions-content"),
    count: doc.querySelector("#sessions-count"),
    loading: doc.querySelector("#sessions-loading"),
    empty: doc.querySelector("#sessions-empty"),
    list: doc.querySelector("#sessions-list"),
    error: doc.querySelector("#sessions-error"),
    retry: doc.querySelector("#sessions-retry"),
  };
  let sessions = [];
  let loaded = false;
  let loading = false;
  let editingId = null;
  let editingValue = "";
  let errorMessage = "";
  let timerState = null;
  let fetchedAt = now();
  let currentDate = reportingDate(new Date(now()));
  let expanded = elements.toggle.getAttribute("aria-expanded") === "true";
  let loadPromise = null;
  let requestVersion = 0;
  const pendingIds = new Set();

  function displayDuration(session) {
    if (session.contribution_seconds === null) return "Unattributed";
    let seconds = Number(session.contribution_seconds) || 0;
    if (!session.legacy_unattributed && session.status === "active" && timerState?.status === "active"
        && String(timerState.session_id) === String(session.id)) {
      seconds += Math.max(0, Math.floor((now() - fetchedAt) / 1000));
    }
    return formatStudyDuration(seconds);
  }

  function updateDurationLabels() {
    for (const session of sessions) {
      const row = elements.list.querySelector(`[data-session-id="${String(session.id)}"]`);
      const duration = row?.querySelector(".session-duration");
      if (duration) duration.textContent = displayDuration(session);
    }
  }

  function actionButton(label, className, text, callback, disabled = false) {
    const button = doc.createElement("button");
    button.className = `button button-secondary session-action ${className}`;
    button.type = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.disabled = disabled;
    button.addEventListener("click", callback);
    return button;
  }

  function renderRow(session) {
    const row = doc.createElement("article");
    row.className = "session-row";
    row.dataset.sessionId = String(session.id);

    const main = doc.createElement("div");
    main.className = "session-main";
    const name = doc.createElement("p");
    name.className = "session-name";
    name.textContent = session.name;
    main.append(name);

    const times = doc.createElement("div");
    times.className = "session-times";
    const timeFormatter = new Intl.DateTimeFormat(undefined, {
      timeZone: REPORTING_TIME_ZONE,
      hour: "numeric",
      minute: "2-digit",
    });
    const startTime = doc.createElement("p");
    startTime.className = "session-time";
    startTime.textContent = `Started ${timeFormatter.format(new Date(session.started_at))}`;
    times.append(startTime);
    if (session.status === "stopped" && session.stopped_at) {
      const endTime = doc.createElement("p");
      endTime.className = "session-time";
      endTime.textContent = `Ended ${timeFormatter.format(new Date(session.stopped_at))}`;
      times.append(endTime);
    }
    main.append(times);

    const status = doc.createElement("span");
    status.className = `session-status session-status--${session.status}`;
    const indicator = doc.createElement("span");
    indicator.className = "status-indicator";
    indicator.setAttribute("aria-hidden", "true");
    status.append(indicator, doc.createTextNode(STATUS_LABELS[session.status]));

    const duration = doc.createElement("span");
    duration.className = "session-duration";
    duration.textContent = displayDuration(session);

    row.append(main, status, duration);
    const actions = doc.createElement("div");
    actions.className = "session-actions";
    if (editingId === session.id) {
      const form = doc.createElement("form");
      form.className = "session-edit-form";
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        saveRename(session.id, input.value);
      });
      const input = doc.createElement("input");
      input.className = "session-edit-input";
      input.type = "text";
      input.maxLength = 200;
      input.value = editingValue;
      input.setAttribute("aria-label", "Session name");
      input.addEventListener("input", () => { editingValue = input.value; });
      input.addEventListener("keydown", (event) => {
        if (event.key === "Escape") cancelRename();
      });
      const save = actionButton(`Save name for ${session.name}`, "session-save", "Save", () => saveRename(session.id, input.value));
      const cancel = actionButton("Cancel session rename", "session-cancel", "Cancel", cancelRename);
      form.append(input, save, cancel);
      row.append(actions, form);
      input.focus();
      return row;
    }

    const editing = editingId !== null;
    actions.append(actionButton(`Rename ${session.name}`, "session-rename", "Rename", () => beginRename(session), editing || pendingIds.has(session.id)));
    if (session.status === "stopped") {
      actions.append(actionButton(`Delete ${session.name}`, "session-delete", "Delete", () => deleteSession(session), editing || pendingIds.has(session.id)));
    }
    row.append(actions);
    return row;
  }

  function render() {
    elements.count.textContent = String(sessions.length);
    elements.loading.hidden = loaded || !loading;
    elements.empty.hidden = !loaded || sessions.length > 0;
    elements.list.hidden = !loaded || sessions.length === 0;
    elements.error.hidden = !errorMessage;
    elements.error.textContent = errorMessage;
    elements.retry.hidden = !errorMessage;
    if (editingId !== null && elements.list.querySelector(`[data-session-id="${String(editingId)}"]`)) {
      updateDurationLabels();
      return;
    }
    elements.list.replaceChildren(...sessions.map(renderRow));
  }

  function toggleExpanded() {
    expanded = !expanded;
    elements.toggle.setAttribute("aria-expanded", String(expanded));
    elements.card.classList.toggle("is-collapsed", !expanded);
    elements.content.inert = !expanded;
  }

  function beginRename(session) {
    if (editingId !== null) return;
    editingId = session.id;
    editingValue = session.name;
    errorMessage = "";
    elements.list.replaceChildren();
    render();
  }

  function cancelRename() {
    editingId = null;
    editingValue = "";
    errorMessage = "";
    render();
  }

  function invalidatePendingListRead() {
    requestVersion += 1;
    loadPromise = null;
  }

  async function refresh() {
    currentDate = reportingDate(new Date(now()));
    if (loadPromise) return loadPromise;
    const version = ++requestVersion;
    loading = true;
    if (!loaded) errorMessage = "";
    render();
    const operation = (async () => {
      try {
        const response = await apiClient.timerSessions(currentDate);
        if (!response || !Array.isArray(response.sessions) || !response.sessions.every(validSession)) {
          throw new Error("The server returned an invalid session list.");
        }
        if (version !== requestVersion) return false;
        const unique = new Map(response.sessions.map((session) => [String(session.id), session]));
        sessions = [...unique.values()].sort((first, second) => Date.parse(second.started_at) - Date.parse(first.started_at));
        fetchedAt = now();
        loaded = true;
        errorMessage = "";
        if (editingId !== null && !sessions.some((session) => session.id === editingId)) {
          editingId = null;
          editingValue = "";
        }
        return true;
      } catch (error) {
        if (version === requestVersion) errorMessage = error.message;
        return false;
      } finally {
        if (version === requestVersion) {
          loading = false;
          render();
        }
      }
    })();
    loadPromise = operation;
    try {
      return await operation;
    } finally {
      if (loadPromise === operation) loadPromise = null;
    }
  }

  async function saveRename(id, rawName) {
    const name = String(rawName).trim();
    if (!name) {
      errorMessage = "Session name cannot be empty.";
      render();
      elements.list.querySelector(".session-edit-input")?.focus();
      return;
    }
    if (pendingIds.has(id)) return;
    pendingIds.add(id);
    errorMessage = "";
    try {
      const response = await apiClient.renameSession(id, name);
      if (response?.session?.id !== id || typeof response.session.name !== "string") {
        throw new Error("The server returned an invalid renamed session.");
      }
      sessions = sessions.map((session) => session.id === id ? { ...session, name: response.session.name } : session);
      editingId = null;
      editingValue = "";
      invalidatePendingListRead();
      loaded = true;
      render();
      await refresh();
    } catch (error) {
      errorMessage = error.message;
      reportError(error.message);
      render();
    } finally {
      pendingIds.delete(id);
      render();
    }
  }

  async function deleteSession(session) {
    if (session.status !== "stopped" || pendingIds.has(session.id) || editingId !== null) return;
    if (!win.confirm(`Delete "${session.name}"? This cannot be undone.`)) return;
    pendingIds.add(session.id);
    errorMessage = "";
    try {
      await apiClient.deleteSession(session.id);
      sessions = sessions.filter((item) => item.id !== session.id);
      invalidatePendingListRead();
      loaded = true;
      render();
      await refresh();
      if (refreshTimerStatus) {
        try {
          await refreshTimerStatus(true);
        } catch (error) {
          errorMessage = `Session deleted, but today's study total could not be refreshed: ${error.message}`;
          reportError(errorMessage);
          render();
        }
      }
    } catch (error) {
      errorMessage = error.message;
      reportError(error.message);
      render();
    } finally {
      pendingIds.delete(session.id);
      render();
    }
  }

  function onTimerState(timer) {
    timerState = timer;
    return refresh().catch((error) => {
      errorMessage = error.message;
      render();
    });
  }

  elements.toggle.addEventListener("click", toggleExpanded);
  elements.retry.addEventListener("click", () => refresh());
  doc.addEventListener("visibilitychange", () => {
    if (!doc.hidden) refresh();
  });
  win.setInterval(() => {
    const nextDate = reportingDate(new Date(now()));
    if (nextDate !== currentDate) {
      currentDate = nextDate;
      refresh();
    } else {
      render();
    }
  }, 1000);
  const ready = refresh();
  return {
    ready,
    refresh,
    onTimerState,
    setTimerRefresh(callback) { refreshTimerStatus = callback; },
  };
}
