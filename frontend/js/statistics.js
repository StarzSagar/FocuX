import { api, statisticsUtils as utils } from "./api.js";

const $ = (selector) => document.querySelector(selector);
const elements = {
  today: $("#today-heading"), todayCaption: $("#today-caption"), todayRetry: $("#today-retry"), todayDate: $("#stats-today-date"),
  weekRange: $("#week-range"), weekTotal: $("#week-total"), weekAverage: $("#week-average"), weekChart: $("#week-chart"),
  weekState: $("#week-state"), weekPrev: $("#week-prev"), weekNext: $("#week-next"), weekCurrent: $("#week-current"), weekDetail: $("#week-detail"),
  monthRange: $("#month-range"), monthTotal: $("#month-total"), monthAverage: $("#month-average"), monthBest: $("#month-best"), monthSessions: $("#month-sessions"),
  monthChart: $("#month-chart"), monthState: $("#month-state"), monthPrev: $("#month-prev"), monthNext: $("#month-next"), monthCurrent: $("#month-current"), monthDetail: $("#month-detail"),
  rangeForm: $("#range-form"), rangeStart: $("#range-start"), rangeEnd: $("#range-end"), rangeSubmit: $("#range-submit"), rangeState: $("#range-state"),
  rangeResult: $("#range-result"), rangeTotal: $("#range-total"), rangeAverage: $("#range-average"), rangeSessions: $("#range-sessions"), rangeLongest: $("#range-longest"), rangeDays: $("#range-days"),
  preview: $("#animation-preview"), previewStage: $("#preview-stage"),
};

let todayDate = utils.dateInTimezone(new Date(), "Asia/Kolkata");
let weekDate = todayDate;
let monthYear = Number(todayDate.slice(0, 4));
let monthNumber = Number(todayDate.slice(5, 7));
let weekRequest = 0;
let monthRequest = 0;
let todayRequest = 0;
let dayRequest = 0;
let rangeRequest = 0;
let weekData = null;
let monthData = null;
let selectedWeekDate = "";
let selectedMonthDate = "";
let lastRange = null;
const previewOptions = [
  { seconds: 7200, label: "Normal bar", date: "DEMO · under 3h" },
  { seconds: 21600, label: "Sparkle", date: "DEMO · 6h" },
  { seconds: 28800, label: "Energy", date: "DEMO · 8h" },
];

function formatLongDate(value) {
  return utils.formatDate(value, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}

function formatShortDate(value, options = { day: "numeric", month: "short" }) {
  return utils.formatDate(value, options);
}

function setState(element, message = "", kind = "info", retry = null) {
  element.replaceChildren();
  element.hidden = !message;
  element.classList.toggle("is-error", kind === "error");
  if (!message) return;
  element.append(document.createTextNode(message));
  if (retry) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Retry";
    button.addEventListener("click", retry, { once: true });
    element.append(button);
  }
}

function validateEnvelope(response, expected) {
  if (!utils.responseValid(response, expected ?? null)) {
    throw new Error("The server returned incomplete or invalid statistics. Please retry.");
  }
  return response.statistics;
}

function renderTodayLoading() {
  elements.today.dataset.state = "loading";
  elements.today.textContent = "Loading today’s progress…";
  elements.todayCaption.textContent = "Your daily progress";
  elements.todayRetry.hidden = true;
}

async function loadToday() {
  const requestId = ++todayRequest;
  renderTodayLoading();
  try {
    const response = await api.statisticsToday();
    const data = response?.statistics;
    if (!response?.success || !data || !Number.isFinite(data.total_seconds)) throw new Error("The server returned incomplete statistics. Please retry.");
    if (requestId !== todayRequest) return;
    elements.today.dataset.state = "ready";
    elements.today.textContent = utils.formatDuration(data.total_seconds);
    const sessions = Number.isFinite(data.completed_session_count) ? data.completed_session_count : 0;
    elements.todayCaption.textContent = sessions ? `${sessions} completed ${sessions === 1 ? "session" : "sessions"} · your daily progress` : "A fresh day to make your own";
    elements.todayRetry.hidden = true;
  } catch (error) {
    if (requestId !== todayRequest) return;
    elements.today.dataset.state = "error";
    elements.today.textContent = utils.errorMessage(error);
    elements.todayCaption.textContent = "Your progress couldn’t be loaded.";
    elements.todayRetry.hidden = false;
  }
}

function setWeekLoading() {
  elements.weekChart.setAttribute("aria-busy", "true");
  setState(elements.weekState, "Loading this week…");
}

async function loadWeek(date) {
  weekDate = date;
  const requestId = ++weekRequest;
  setWeekLoading();
  try {
    const response = await api.statisticsWeek(date);
    const data = validateEnvelope(response, 7);
    if (requestId !== weekRequest) return;
    try { renderWeek(data); } catch (error) { throw error; }
    weekData = data;
    setState(elements.weekState);
  } catch (error) {
    if (requestId !== weekRequest) return;
    weekData = null;
    elements.weekChart.replaceChildren();
    elements.weekChart.setAttribute("aria-busy", "false");
    elements.weekRange.textContent = "Week unavailable";
    elements.weekTotal.textContent = "—";
    elements.weekAverage.textContent = "—";
    setState(elements.weekState, utils.errorMessage(error), "error", () => loadWeek(weekDate));
  }
}

function renderWeek(data) {
  const today = utils.dateInTimezone(new Date(), data.timezone || "Asia/Kolkata");
  const keyed = new Map(data.daily_breakdown.map((day) => [day.date, day]));
  const expectedDates = utils.weekDates(data.start_date);
  if (expectedDates.some((date) => !keyed.has(date))) throw new Error("The server returned dates out of the expected Monday–Sunday order.");
  const days = expectedDates.map((date) => keyed.get(date));
  elements.weekRange.textContent = `${formatShortDate(data.start_date, { day: "numeric", month: "long" })} – ${formatShortDate(data.end_date, { day: "numeric", month: "long", year: "numeric" })}`;
  elements.weekTotal.textContent = utils.formatDuration(data.total_seconds);
  elements.weekAverage.textContent = utils.formatDuration(data.daily_average_seconds);
  elements.weekNext.disabled = data.end_date >= today;
  elements.weekPrev.disabled = false;
  elements.weekChart.replaceChildren(...days.map((day) => makeWeekBar(day, today, data.daily_breakdown)));
  elements.weekChart.setAttribute("aria-busy", "false");
  if (selectedWeekDate && !days.some((day) => day.date === selectedWeekDate)) closeDetail(elements.weekDetail);
}

function makeWeekBar(day, today, days) {
  const future = day.date > today;
  const currentDay = day.date === today;
  const button = document.createElement("button");
  button.type = "button";
  button.className = `chart-day${future ? " is-future" : ""}${selectedWeekDate === day.date ? " is-selected" : ""}`;
  button.disabled = future;
  button.setAttribute("aria-label", `${formatLongDate(day.date)}: ${future ? "future date, no study duration available" : utils.formatDuration(day.total_seconds)}${selectedWeekDate === day.date ? ", selected" : ""}`);
  const stage = document.createElement("span");
  stage.className = "bar-stage";
  const bar = document.createElement("span");
  const max = Math.max(1, ...days.filter((item) => item.date <= today).map((item) => item.total_seconds));
  const model = utils.makeBarModel(day.total_seconds, day.date, today, max);
  bar.className = `study-bar level-${model.level}${model.today ? " is-today" : ""}${model.animation ? ` ${model.animation}` : ""}`;
  bar.style.height = `${model.height}px`;
  const value = document.createElement("span");
  value.className = "bar-value";
  value.textContent = model.label;
  bar.append(value);
  stage.append(bar);
  const weekday = document.createElement("span");
  weekday.className = "chart-label";
  weekday.textContent = formatShortDate(day.date, { weekday: "short" });
  const date = document.createElement("span");
  date.className = "chart-date";
  date.textContent = formatShortDate(day.date);
  button.append(stage, weekday, date);
  if (!future) button.addEventListener("click", () => selectDay(day.date, "week"));
  return button;
}

function renderAnimationPreview(seconds) {
  const sample = previewOptions.find((option) => option.seconds === seconds);
  if (!sample) return;
  const previewDate = utils.dateInTimezone(new Date(), "Asia/Kolkata");
  const model = utils.makeBarModel(sample.seconds, previewDate, previewDate, sample.seconds);
  const stage = document.createElement("div");
  stage.className = `preview-stage${window.matchMedia("(prefers-reduced-motion: reduce)").matches ? " preview-reduced" : ""}`;
  stage.setAttribute("aria-label", `Development-only sample animation, ${sample.label}, ${utils.formatDuration(sample.seconds)}. This is not real statistics.`);
  const sampleBar = document.createElement("div");
  sampleBar.className = "preview-sample";
  const bar = document.createElement("span");
  bar.className = `study-bar level-${model.level} is-today${model.animation ? ` ${model.animation}` : ""}`;
  bar.style.height = "82px";
  bar.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "preview-sample-label";
  label.textContent = `${sample.label}: ${utils.formatDuration(sample.seconds)}`;
  sampleBar.append(bar, label);
  const disclaimer = document.createElement("span");
  disclaimer.className = "preview-note";
  disclaimer.textContent = `SAMPLE ONLY · ${sample.date}`;
  stage.append(sampleBar, disclaimer);
  elements.previewStage.replaceWith(stage);
  stage.id = "preview-stage";
  elements.previewStage = stage;
  elements.previewStage.hidden = false;
  elements.preview.dataset.previewSeconds = String(sample.seconds);
  elements.preview.querySelectorAll("[data-preview-seconds]").forEach((button) => {
    button.setAttribute("aria-pressed", String(Number(button.dataset.previewSeconds) === sample.seconds));
  });
}

async function enableAnimationPreviewIfDevelopment() {
  try {
    const config = await api.clientConfig();
    if (!config.success || config.development !== true) return;
    elements.preview.hidden = false;
    elements.preview.querySelectorAll("[data-preview-seconds]").forEach((button) => {
      button.addEventListener("click", () => renderAnimationPreview(Number(button.dataset.previewSeconds)));
    });
  } catch {
    // Hide the development-only control if the config endpoint is unavailable.
  }
}

function updateMonthControls() {
  const current = dateInTimezone(new Date(), "Asia/Kolkata").slice(0, 7);
  const selected = `${monthYear}-${String(monthNumber).padStart(2, "0")}`;
  elements.monthNext.disabled = selected >= current;
  elements.monthPrev.disabled = false;
}

function setMonthLoading() {
  elements.monthChart.setAttribute("aria-busy", "true");
  setState(elements.monthState, "Loading this month…");
}

async function loadMonth(year, month) {
  monthYear = year;
  monthNumber = month;
  updateMonthControls();
  const requestId = ++monthRequest;
  setMonthLoading();
  try {
    const response = await api.statisticsMonth(year, month);
    const dayCount = utils.monthDays(year, month);
    const data = validateEnvelope(response, dayCount);
    if (requestId !== monthRequest) return;
    renderMonth(data);
    monthData = data;
    setState(elements.monthState);
  } catch (error) {
    if (requestId !== monthRequest) return;
    monthData = null;
    elements.monthChart.replaceChildren();
    elements.monthChart.setAttribute("aria-busy", "false");
    elements.monthRange.textContent = "Month unavailable";
    [elements.monthTotal, elements.monthAverage, elements.monthBest, elements.monthSessions].forEach((item) => { item.textContent = "—"; });
    setState(elements.monthState, utils.errorMessage(error), "error", () => loadMonth(monthYear, monthNumber));
  }
}

function renderMonth(data) {
  const today = utils.dateInTimezone(new Date(), data.timezone || "Asia/Kolkata");
  const days = data.daily_breakdown;
  elements.monthRange.textContent = utils.monthTitle(data.year, data.month);
  elements.monthTotal.textContent = utils.formatDuration(data.total_seconds);
  elements.monthAverage.textContent = utils.formatDuration(data.daily_average_seconds);
  elements.monthSessions.textContent = String(data.completed_session_count ?? 0);
  elements.monthBest.textContent = data.best_study_day ? `${formatShortDate(data.best_study_day.date, { day: "numeric", month: "short" })} · ${utils.formatDuration(data.best_study_day.total_seconds)}` : "—";
  elements.monthChart.replaceChildren();
  const { leading } = utils.monthGrid(data.year, data.month);
  for (let i = 0; i < leading; i += 1) {
    const blank = document.createElement("span");
    blank.className = "month-day is-outside";
    blank.setAttribute("aria-hidden", "true");
    elements.monthChart.append(blank);
  }
  const max = Math.max(1, ...days.filter((day) => day.date <= today).map((day) => day.total_seconds));
  for (const day of days) {
    const future = day.date > today;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `month-day${future ? " is-future" : ""}${day.date === today ? " is-today" : ""}${selectedMonthDate === day.date ? " is-selected" : ""}`;
    button.disabled = future;
    button.setAttribute("aria-label", `${formatLongDate(day.date)}: ${future ? "future date, no study duration available" : utils.formatDuration(day.total_seconds)}`);
    const dayNumber = document.createElement("span");
    dayNumber.className = "month-day-number";
    dayNumber.textContent = String(Number(day.date.slice(-2)));
    button.append(dayNumber);
    const model = utils.monthBarModel(day.total_seconds, day.date, today, max);
    if (!model.future) {
      const time = document.createElement("span");
      time.className = "month-day-time";
      time.textContent = utils.formatDuration(day.total_seconds);
      const bar = document.createElement("span");
      const animation = utils.animationClass(day.total_seconds, day.date, today);
      bar.className = `study-bar level-${model.level}${day.date === today ? " is-today" : ""}${animation ? ` ${animation}` : ""}`;
      bar.style.height = `${model.heightPercent}%`;
      button.append(time, bar);
      button.addEventListener("click", () => selectDay(day.date, "month"));
    } else {
      const futureBar = document.createElement("span");
      futureBar.className = "study-bar level-future";
      futureBar.style.height = `${model.heightPercent}%`;
      button.append(futureBar);
    }
    elements.monthChart.append(button);
  }
  const cells = utils.monthGrid(data.year, data.month).cells;
  while (elements.monthChart.childElementCount < cells) {
    const blank = document.createElement("span");
    blank.className = "month-day is-outside";
    blank.setAttribute("aria-hidden", "true");
    elements.monthChart.append(blank);
  }
  elements.monthChart.setAttribute("aria-busy", "false");
  if (selectedMonthDate && !days.some((day) => day.date === selectedMonthDate)) closeDetail(elements.monthDetail);
}

async function selectDay(date, source) {
  const id = ++dayRequest;
  const target = source === "week" ? elements.weekDetail : elements.monthDetail;
  if (source === "week") selectedWeekDate = date;
  else selectedMonthDate = date;
  closeDetail(target, false);
  target.hidden = false;
  target.textContent = "Loading day details…";
  if (source === "week" && weekData) renderWeek(weekData);
  if (source === "month" && monthData) renderMonth(monthData);
  try {
    const response = await api.statisticsDay(date);
    const data = response?.statistics;
    if (id !== dayRequest) return;
    if (!response?.success || !data || !Number.isFinite(data.total_seconds)) throw new Error("The server returned incomplete day details.");
    renderDayDetail(target, data);
  } catch (error) {
    if (id !== dayRequest) return;
    target.replaceChildren();
    target.hidden = false;
    const copy = document.createElement("p");
    copy.className = "detail-note";
    copy.setAttribute("role", "alert");
    copy.textContent = utils.errorMessage(error);
    const retry = document.createElement("button");
    retry.className = "button button-secondary";
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => selectDay(date, source));
    target.append(copy, retry);
  }
}

function renderDayDetail(target, data) {
  target.replaceChildren();
  target.hidden = false;
  const title = document.createElement("h3");
  title.textContent = formatLongDate(data.start_date);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "detail-close";
  close.setAttribute("aria-label", "Close day details");
  close.textContent = "×";
  close.addEventListener("click", () => closeDetail(target));
  const metrics = document.createElement("div");
  metrics.className = "detail-metrics";
  const values = [
    ["STUDY TIME", utils.formatDuration(data.total_seconds)],
    ["COMPLETED SESSIONS", String(data.completed_session_count ?? 0)],
    ["LONGEST SESSION", utils.formatDuration(data.longest_individual_study_session_seconds ?? data.longest_session_seconds ?? 0)],
    ["AVERAGE SESSION", utils.formatDuration(data.average_session_duration_seconds ?? data.average_session_seconds ?? 0)],
  ];
  for (const [label, value] of values) {
    const item = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = label;
    const metric = document.createElement("strong");
    metric.textContent = value;
    item.append(name, metric);
    metrics.append(item);
  }
  target.append(title, close, metrics);
  const historical = data.historical_data;
  if (historical?.limitation && utils.hasLegacyHistory(data)) {
    const note = document.createElement("p");
    note.className = "detail-note";
    note.textContent = `${historical.unattributed_legacy_sessions_count} historical session(s) have no segment records. ${historical.limitation}`;
    target.append(note);
  }
}

function closeDetail(target, resetSelection = true) {
  if (resetSelection) dayRequest += 1;
  target.hidden = true;
  target.replaceChildren();
  if (!resetSelection) return;
  if (target === elements.weekDetail) selectedWeekDate = "";
  if (target === elements.monthDetail) selectedMonthDate = "";
  if (weekData) renderWeek(weekData);
  if (monthData) renderMonth(monthData);
}

async function submitRange(event) {
  event.preventDefault();
  const id = ++rangeRequest;
  const start = elements.rangeStart.value;
  const end = elements.rangeEnd.value;
  const validationError = utils.selectionError(start, end);
  if (validationError) {
    elements.rangeSubmit.disabled = false;
    elements.rangeResult.hidden = true;
    setState(elements.rangeState, validationError, "error");
    return;
  }
  lastRange = { start, end };
  elements.rangeSubmit.disabled = true;
  elements.rangeResult.hidden = true;
  setState(elements.rangeState, "Loading your date range…");
  try {
    const response = await api.statisticsRange(start, end);
    const data = validateEnvelope(response);
    if (id !== rangeRequest) return;
    renderRange(data);
    setState(elements.rangeState);
  } catch (error) {
    if (id !== rangeRequest) return;
    setState(elements.rangeState, utils.errorMessage(error), "error", () => {
      if (lastRange) { elements.rangeStart.value = lastRange.start; elements.rangeEnd.value = lastRange.end; submitRange(new Event("submit")); }
    });
  } finally {
    if (id === rangeRequest) elements.rangeSubmit.disabled = false;
  }
}

function renderRange(data) {
  elements.rangeResult.hidden = false;
  elements.rangeTotal.textContent = utils.formatDuration(data.total_seconds);
  elements.rangeAverage.textContent = utils.formatDuration(data.daily_average_seconds);
  elements.rangeSessions.textContent = String(data.completed_session_count ?? 0);
  elements.rangeLongest.textContent = utils.formatDuration(data.longest_session_seconds ?? 0);
  const entries = data.daily_breakdown.filter((day) => day.total_seconds > 0);
  if (!entries.length) {
    const empty = document.createElement("li");
    empty.className = "range-empty";
    empty.textContent = "No recorded study time in this date range.";
    elements.rangeDays.replaceChildren(empty);
    return;
  }
  elements.rangeDays.replaceChildren(...entries.map((day) => {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = formatLongDate(day.date);
    const value = document.createElement("strong");
    value.textContent = utils.formatDuration(day.total_seconds);
    row.append(label, value);
    return row;
  }));
}

function currentWeekDate() { return utils.dateInTimezone(new Date(), "Asia/Kolkata"); }
function navigateWeek(offset) {
  if (!utils.canNavigateWeek(weekDate, currentWeekDate(), offset)) return;
  loadWeek(utils.shiftDays(utils.weekDates(weekDate)[0], offset * 7));
}

function navigateMonth(offset) {
  const next = utils.shiftMonth(monthYear, monthNumber, offset);
  if (!utils.canNavigateMonth(next.year, next.month, currentWeekDate())) return;
  loadMonth(next.year, next.month);
}

function refreshCurrentDate() {
  const nextToday = currentWeekDate();
  elements.todayDate.textContent = formatLongDate(nextToday);
  if (nextToday !== todayDate) {
    todayDate = nextToday;
    weekDate = todayDate;
    monthYear = Number(todayDate.slice(0, 4));
    monthNumber = Number(todayDate.slice(5, 7));
    loadToday();
    loadWeek(weekDate);
    loadMonth(monthYear, monthNumber);
  } else {
    loadToday();
    if (utils.isCurrentWeek(weekDate, todayDate)) loadWeek(weekDate);
    if (utils.isCurrentMonth(monthYear, monthNumber, todayDate)) loadMonth(monthYear, monthNumber);
  }
}

elements.todayRetry.addEventListener("click", loadToday);
elements.weekPrev.addEventListener("click", () => navigateWeek(-1));
elements.weekNext.addEventListener("click", () => navigateWeek(1));
elements.weekCurrent.addEventListener("click", () => loadWeek(currentWeekDate()));
elements.monthPrev.addEventListener("click", () => navigateMonth(-1));
elements.monthNext.addEventListener("click", () => navigateMonth(1));
elements.monthCurrent.addEventListener("click", () => {
  const current = currentWeekDate();
  loadMonth(Number(current.slice(0, 4)), Number(current.slice(5, 7)));
});
elements.rangeForm.addEventListener("submit", submitRange);
enableAnimationPreviewIfDevelopment();
window.addEventListener("focus", refreshCurrentDate);
document.addEventListener("visibilitychange", () => { if (!document.hidden) refreshCurrentDate(); });

elements.todayDate.textContent = formatLongDate(todayDate);
loadToday();
loadWeek(weekDate);
loadMonth(monthYear, monthNumber);