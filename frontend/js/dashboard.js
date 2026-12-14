import { initChecklist } from "./checklist.js";
import { initSessions } from "./sessions.js";
import { initTimer } from "./timer.js";

const notice = document.querySelector("#app-notice");
let noticeTimeout;

let noticeEvents;

function showError(message) {
  notice.textContent = message;
  notice.classList.add("is-error");
  notice.hidden = false;
  window.clearTimeout(noticeTimeout);
  noticeTimeout = window.setTimeout(() => { notice.hidden = true; }, 6500);
  try { noticeEvents?.postMessage({ message }); } catch { /* Notification channels may be unavailable. */ }
}

export { showError };

function dateInKolkata() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

let currentChecklistDate = "";

function renderDate() {
  const now = new Date();
  const full = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long", year: "numeric",
  }).format(now);
  const short = new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short",
  }).format(now);
  const time = document.querySelector("#today-date");
  time.dateTime = dateInKolkata();
  time.textContent = full;
  document.querySelector("#date-short").textContent = short;
  const nextDate = dateInKolkata();
  if (currentChecklistDate && currentChecklistDate !== nextDate) {
    currentChecklistDate = nextDate;
    initChecklist(currentChecklistDate, showError);
  }
}

renderDate();
try { noticeEvents = "BroadcastChannel" in window ? new BroadcastChannel("focux-notifications") : null; }
catch { noticeEvents = null; }
noticeEvents?.addEventListener("message", (event) => showError(event.data?.message || "An operation failed."));
const sessions = initSessions(showError);
sessions.setTimerRefresh(initTimer(showError, sessions.onTimerState));
currentChecklistDate = dateInKolkata();
initChecklist(currentChecklistDate, showError);
window.setInterval(renderDate, 60000);