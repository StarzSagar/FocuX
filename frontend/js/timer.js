import { api } from "./api.js";

const $ = (selector) => document.querySelector(selector);
const els = {
  card: $(".timer-card"), readout: $("#focus-time"), daily: $("#daily-time"),
  status: $("#timer-status"), state: $("#session-state"), caption: $("#session-caption"),
  start: $("#timer-start"), pause: $("#timer-pause"), resume: $("#timer-resume"), stop: $("#timer-stop"),
};

let state = null;
let requestInFlight = false;
let lastServerSync = 0;
let focusAtSync = 0;
let dailyAtSync = 0;
let displayedDay = "";
let noticeError = () => {};
let syncPromise = null;
let lastSyncErrorAt = 0;
let sessionStateChanged = () => {};
const timerChannel = "BroadcastChannel" in window ? new BroadcastChannel("focux-timer-state") : null;

function focusSecondsAt(now = Date.now()) {
  if (!state) return 0;
  if (state.status !== "active" || !state.current_segment_started_at) return focusAtSync;
  return Math.max(0, focusAtSync + Math.max(0, Math.floor((now - lastServerSync) / 1000)));
}

function formatClock(totalSeconds) {
  const value = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const seconds = value % 60;
  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function formatCompact(totalSeconds) {
  const minutes = Math.floor(Math.max(0, totalSeconds) / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours && remainingMinutes) return `${hours}h ${remainingMinutes}m`;
  if (hours) return `${hours}h`;
  return `${minutes}m`;
}

function localDateKey() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function render() {
  if (!state) return;
  const day = localDateKey();
  if (displayedDay && day !== displayedDay) refreshStatus().catch((error) => noticeError(error.message));
  displayedDay = day;

  const focus = focusSecondsAt();
  const daily = Math.max(0, dailyAtSync + (state.status === "active" ? focus - focusAtSync : 0));
  els.readout.textContent = formatClock(focus);
  els.daily.textContent = formatCompact(daily);

  const active = state.status === "active";
  const paused = state.status === "paused";
  els.card.classList.toggle("is-active", active);
  els.card.classList.toggle("is-paused", paused);
  els.status.className = `status-pill status-${state.status || "idle"}`;
  els.status.replaceChildren();
  const statusIndicator = document.createElement("span");
  statusIndicator.className = "status-indicator";
  els.status.append(statusIndicator, document.createTextNode(active ? "Focusing" : paused ? "Paused" : "Ready"));
  els.state.textContent = active ? "In focus" : paused ? "Paused" : "Ready";
  els.caption.textContent = active ? `Started ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(new Date(state.current_segment_started_at))}` : paused ? "Take your time. Resume when ready." : "Ready when you are";
  els.start.disabled = requestInFlight || active || paused;
  els.pause.disabled = requestInFlight || !active;
  els.resume.disabled = requestInFlight || !paused;
  els.stop.disabled = requestInFlight || (!active && !paused);
}

function acceptStatus(timer) {
  if (!timer || !["active", "paused", "idle"].includes(timer.status)
      || !Number.isFinite(Number(timer.current_focus_seconds))
      || !Number.isFinite(Number(timer.total_daily_study_seconds))) {
    throw new Error("The server returned an invalid timer status.");
  }
  state = timer;
  lastServerSync = Date.now();
  focusAtSync = Number(timer.current_focus_seconds) || 0;
  dailyAtSync = Number(timer.total_daily_study_seconds) || 0;
  render();
  sessionStateChanged(state);
}

async function refreshStatus(force = false) {
  if (syncPromise) {
    if (!force) return syncPromise;
    await syncPromise.catch(() => {});
  }
  const operation = (async () => {
    try {
      const payload = await api.timerStatus();
      acceptStatus(payload.timer);
      lastSyncErrorAt = 0;
    } catch (error) {
      if (!lastSyncErrorAt || Date.now() - lastSyncErrorAt > 10000) noticeError(error.message);
      lastSyncErrorAt = Date.now();
      lastServerSync = Date.now();
      throw error;
    }
  })();
  syncPromise = operation;
  try {
    await operation;
  } finally {
    if (syncPromise === operation) syncPromise = null;
  }
}

async function act(action) {
  if (requestInFlight) return;
  requestInFlight = true;
  render();
  try {
    const payload = await api.timerAction(action);
    if (!payload.session || typeof payload.session !== "object") {
      throw new Error("The server returned an invalid timer transition response.");
    }
    try {
      await refreshStatus(true);
    } catch (syncError) {
      let reconciled = false;
      let reconcileFailed = false;
      try {
        const authoritative = await api.timerStatus();
        acceptStatus(authoritative.timer);
        reconciled = true;
      } catch { reconcileFailed = true; /* Keep the returned transition row as the latest persisted fact. */ }
      // The action was committed successfully. Reflect its returned persisted row,
      // then surface that status reconciliation is temporarily unavailable.
      if (reconciled) {
        noticeError(`Timer ${action} succeeded, but state refresh failed: ${syncError.message}`);
      } else {
        state = payload.session;
        if (!["active", "paused", "stopped"].includes(state.status)) {
          state = null;
          requestInFlight = false;
          els.start.disabled = true;
          els.pause.disabled = true;
          els.resume.disabled = true;
          els.stop.disabled = true;
          throw new Error("Timer action succeeded, but the server returned invalid session state.");
        }
        focusAtSync = Number(payload.session.current_focus_seconds ?? payload.session.accumulated_seconds) || 0;
        lastServerSync = Date.now();
        render();
        sessionStateChanged({
          status: state.status,
          session_id: state.id,
          current_focus_seconds: focusAtSync,
        });
        if (reconcileFailed) noticeError(`Timer ${action} succeeded, but state refresh failed: ${syncError.message}`);
      }
    }
    try { timerChannel?.postMessage({ type: "state-changed" }); } catch { /* Channel may be unavailable. */ }
    try { localStorage.setItem("focux-timer-state", String(Date.now())); } catch { /* Storage may be disabled. */ }
  } finally {
    requestInFlight = false;
    if (state) render();
  }
}

export function initTimer(showError, onStateChange = () => {}) {
  noticeError = showError;
  sessionStateChanged = onStateChange;
  els.start.disabled = true;
  els.pause.disabled = true;
  els.resume.disabled = true;
  els.stop.disabled = true;
  const bind = (element, action) => element.addEventListener("click", async () => {
    try { await act(action); } catch (error) { showError(error.message); }
  });
  bind(els.start, "start");
  bind(els.pause, "pause");
  bind(els.resume, "resume");
  bind(els.stop, "stop");

  timerChannel?.addEventListener("message", (event) => {
    if (event.data?.type === "state-changed") refreshStatus().catch(() => {});
  });
  window.addEventListener("storage", (event) => {
    if (event.key === "focux-timer-state") refreshStatus().catch(() => {});
  });

  refreshStatus().catch((error) => {
    showError(error.message);
  });

  window.setInterval(() => {
    if (state) render();
    // Reconcile regularly with persisted server values; never let a local interval
    // become the source of truth for elapsed study time.
    if (!syncPromise && Date.now() - lastServerSync >= 5000) {
      refreshStatus().catch((error) => showError(error.message));
    }
  }, 250);

  // BroadcastChannel is an optimization; polling also handles tabs without it.
  if (!timerChannel) window.setInterval(() => refreshStatus().catch(() => {}), 5000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshStatus().catch((error) => showError(error.message));
  });
  return refreshStatus;
}