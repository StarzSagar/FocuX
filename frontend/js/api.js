/** Shared JSON API client. All API errors are surfaced as readable Error messages. */
async function request(path, options = {}) {
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...options.headers },
    });
  } catch {
    throw new Error("Could not reach Focux. Check that the local server is running.");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The server returned an unexpected response (${response.status}).`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("The server returned an invalid API response.");
  }
  if (!response.ok || payload.success === false) {
    throw new Error(payload.error || `Request failed (${response.status}).`);
  }
  return payload;
}

const json = (method, body) => ({ method, body: JSON.stringify(body) });

export const api = {
  timerStatus: () => request("/api/timer/status"),
  timerAction: (action) => request(`/api/timer/${action}`, { method: "POST" }),
  timerSessions: (date) => request(`/api/timer/sessions?date=${encodeURIComponent(date)}`),
  renameSession: (id, name) => request(`/api/timer/sessions/${encodeURIComponent(id)}`, json("PATCH", { name })),
  deleteSession: (id) => request(`/api/timer/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),
  checklist: (date) => request(`/api/checklist?date=${encodeURIComponent(date)}`),
  addTask: (date, title) => request("/api/checklist", json("POST", { date, title })),
  updateTask: (id, changes) => request(`/api/checklist/${id}`, json("PATCH", changes)),
  deleteTask: (id) => request(`/api/checklist/${id}`, { method: "DELETE" }),
  reorderTasks: (date, taskIds) => request("/api/checklist/reorder", json("PATCH", { date, task_ids: taskIds })),
  statisticsToday: () => request("/api/statistics/today"),
  statisticsDay: (date) => request(`/api/statistics/day?date=${encodeURIComponent(date)}`),
  statisticsWeek: (date) => request(`/api/statistics/week?date=${encodeURIComponent(date)}`),
  statisticsMonth: (year, month) => request(`/api/statistics/month?year=${encodeURIComponent(year)}&month=${encodeURIComponent(month)}`),
  statisticsRange: (startDate, endDate) => request(`/api/statistics/range?start_date=${encodeURIComponent(startDate)}&end_date=${encodeURIComponent(endDate)}`),
  clientConfig: () => request("/api/client-config"),
};

export const statisticsUtils = {
  formatDuration(seconds) {
    const value = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds))) : 0;
    const hours = Math.floor(value / 3600), minutes = Math.floor((value % 3600) / 60);
    return hours ? `${hours}h ${minutes}m` : minutes ? `${minutes}m` : `${value}s`;
  },
  level(seconds) {
    if (seconds >= 28800) return "achievement";
    if (seconds >= 18000) return "high";
    if (seconds >= 10800) return "medium";
    return "low";
  },
  mondayOf(date) {
    const result = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    result.setUTCDate(result.getUTCDate() - ((result.getUTCDay() + 6) % 7));
    return result;
  },
  weekDates(dateString) {
    const monday = this.mondayOf(new Date(`${dateString}T00:00:00Z`));
    return Array.from({ length: 7 }, (_, index) => {
      const day = new Date(monday);
      day.setUTCDate(day.getUTCDate() + index);
      return day.toISOString().slice(0, 10);
    });
  },
  shiftDays(dateString, days) {
    const result = new Date(`${dateString}T00:00:00Z`);
    result.setUTCDate(result.getUTCDate() + days);
    return result.toISOString().slice(0, 10);
  },
  canNavigateWeek(selectedDate, currentDate, offset) {
    const selected = this.mondayOf(new Date(`${selectedDate}T00:00:00Z`));
    const current = this.mondayOf(new Date(`${currentDate}T00:00:00Z`));
    selected.setUTCDate(selected.getUTCDate() + offset * 7);
    return selected.getTime() <= current.getTime();
  },
  isCurrentWeek(selectedDate, currentDate) {
    return this.mondayOf(new Date(`${selectedDate}T00:00:00Z`)).getTime()
      === this.mondayOf(new Date(`${currentDate}T00:00:00Z`)).getTime();
  },
  canNavigateMonth(year, month, currentDate) {
    return year * 12 + month <= Number(currentDate.slice(0, 4)) * 12 + Number(currentDate.slice(5, 7));
  },
  isCurrentMonth(year, month, currentDate) {
    return year === Number(currentDate.slice(0, 4)) && month === Number(currentDate.slice(5, 7));
  },
  shiftMonth(year, month, delta) {
    const value = new Date(Date.UTC(year, month - 1 + delta, 1));
    return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1 };
  },
  monthDays(year, month) { return new Date(Date.UTC(year, month, 0)).getUTCDate(); },
  monthlyGraphDays(dailyBreakdown, year, month) {
    const count = this.monthDays(year, month);
    if (!Array.isArray(dailyBreakdown) || dailyBreakdown.length !== count) {
      throw new Error("The server returned an incomplete monthly breakdown.");
    }
    const daysByDate = new Map(dailyBreakdown.map((day) => [day.date, day]));
    return Array.from({ length: count }, (_, index) => {
      const date = `${year}-${String(month).padStart(2, "0")}-${String(index + 1).padStart(2, "0")}`;
      const day = daysByDate.get(date);
      if (!day || !Number.isFinite(day.total_seconds)) {
        throw new Error(`The server omitted ${date} from the monthly breakdown.`);
      }
      return day;
    });
  },
  graphScale(maxSeconds) {
    const hours = Math.max(0, Number(maxSeconds) || 0) / 3600;
    const stepHours = hours <= 12 ? 2 : hours <= 24 ? 4 : hours <= 48 ? 8 : 12;
    const maximumHours = Math.max(stepHours, Math.ceil(hours / stepHours) * stepHours);
    return {
      stepHours,
      maximumHours,
      maximumSeconds: maximumHours * 3600,
      ticksHours: Array.from(
        { length: maximumHours / stepHours + 1 },
        (_, index) => maximumHours - index * stepHours,
      ),
    };
  },
  scaledBarHeight(seconds, maximumSeconds) {
    const value = Math.max(0, Number(seconds) || 0);
    const maximum = Math.max(0, Number(maximumSeconds) || 0);
    if (maximum === 0) return 0;
    return Math.max(0, Math.min(100, value / maximum * 100));
  },
  monthGraphBarModel(seconds, day, today, maximumSeconds) {
    const future = day > today;
    return {
      future,
      level: future ? "future" : this.level(seconds),
      heightPercent: future ? 4 : this.scaledBarHeight(seconds, maximumSeconds),
      animation: future ? "" : this.animationClass(seconds, day, today),
    };
  },
  monthGrid(year, month) {
    const leading = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
    const days = this.monthDays(year, month);
    return { leading, days, cells: Math.ceil((leading + days) / 7) * 7 };
  },
  heatmapRange(monthCount, currentDate) {
    const count = Math.min(12, Math.max(1, Math.trunc(Number(monthCount) || 1)));
    const year = Number(currentDate.slice(0, 4));
    const month = Number(currentDate.slice(5, 7));
    const start = this.shiftMonth(year, month, 1 - count);
    return {
      months: count,
      startDate: `${start.year}-${String(start.month).padStart(2, "0")}-01`,
      endDate: `${year}-${String(month).padStart(2, "0")}-${this.monthDays(year, month)}`,
    };
  },
  heatLevel(seconds) {
    const hours = Math.max(0, Number(seconds) || 0) / 3600;
    if (hours === 0) return 0;
    if (hours <= 1) return 1;
    if (hours <= 3) return 2;
    if (hours <= 6) return 3;
    if (hours <= 9) return 4;
    if (hours <= 12) return 5;
    return 6;
  },
  heatShade(seconds) {
    const hours = Math.max(0, Number(seconds) || 0) / 3600;
    const level = this.heatLevel(seconds);
    if (level === 0 || level === 6) return { level, shade: 0 };
    const fraction = level === 1 ? hours : level === 2 ? (hours - 1) / 2 : level === 3 ? (hours - 3) / 3
      : level === 4 ? (hours - 6) / 3 : (hours - 9) / 3;
    return { level, shade: Math.max(0, Math.min(1, fraction)) };
  },
  heatmapWeeks(startDate, endDate) {
    const start = new Date(`${startDate}T00:00:00Z`);
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    const end = new Date(`${endDate}T00:00:00Z`);
    const weeks = [];
    for (let cursor = new Date(start); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 7)) {
      weeks.push(Array.from({ length: 7 }, (_, index) => {
        const day = new Date(cursor);
        day.setUTCDate(day.getUTCDate() + index);
        return day.toISOString().slice(0, 10);
      }));
    }
    return weeks;
  },
  heatmapMonthLabels(startDate, endDate) {
    const weeks = this.heatmapWeeks(startDate, endDate);
    const seenMonths = new Set();
    return weeks.map((week, index) => {
      const current = week.find((date) => date >= startDate && date <= endDate);
      const month = current?.slice(0, 7);
      const monthStarts = week.filter((date) => date >= startDate && date <= endDate && date.slice(-2) === "01");
      const monthStartLabel = monthStarts[0]?.slice(0, 7);
      const label = monthStartLabel && !seenMonths.has(monthStartLabel)
        ? monthStartLabel : month && !seenMonths.has(month) ? month : "";
      if (label) seenMonths.add(label);
      return label;
    });
  },
  heatmapDates(startDate, endDate) {
    const dates = [];
    for (let cursor = new Date(`${startDate}T00:00:00Z`), end = new Date(`${endDate}T00:00:00Z`); cursor <= end; cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      dates.push(cursor.toISOString().slice(0, 10));
    }
    return dates;
  },
  canNavigateMonth(year, month, currentDate) {
    return year * 12 + month <= Number(currentDate.slice(0, 4)) * 12 + Number(currentDate.slice(5, 7));
  },
  dateRangeError(start, end) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return "Choose a valid start and end date.";
    if (!this.validDate(start) || !this.validDate(end)) return "Choose a valid start and end date.";
    return start > end ? "Start date must be on or before end date." : "";
  },
  validDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  },
  selectionError(start, end) { return this.dateRangeError(start, end); },
  responseValid(response, expectedLength = null) {
    const data = response?.statistics;
    return Boolean(response?.success && data && Array.isArray(data.daily_breakdown)
      && (expectedLength === null || data.daily_breakdown.length === expectedLength)
      && data.daily_breakdown.every((day) => day && this.validDate(day.date) && Number.isFinite(day.total_seconds)));
  },
  formatDate(dateString, options = { day: "numeric", month: "short" }) {
    return new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...options }).format(new Date(`${dateString}T00:00:00Z`));
  },
  monthTitle(year, month) {
    return new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)));
  },
  dateInTimezone(now, zone) {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map(({ type, value }) => [type, value]));
    return `${values.year}-${values.month}-${values.day}`;
  },
  isAchievementAnimated(seconds, day, today) { return day === today && seconds >= 28800; },
  isSubtleAchievement(seconds) { return seconds >= 18000 && seconds < 28800; },
  animationClass(seconds, day, today) {
    if (this.isAchievementAnimated(seconds, day, today)) return "achievement-today";
    if (this.isSubtleAchievement(seconds)) return "subtle-achievement";
    return "";
  },
  makeBarModel(seconds, day, today, maximum) {
    const future = day > today;
    return { future, today: day === today, level: future ? "future" : this.level(seconds),
      height: future ? 5 : seconds === 0 ? 5 : Math.max(9, Math.round(seconds / Math.max(1, maximum) * 145)),
      label: future ? "Upcoming" : this.formatDuration(seconds),
      animation: future ? "" : this.animationClass(seconds, day, today) };
  },
  monthBarModel(seconds, day, today, maximum) {
    const future = day > today;
    return { future, level: future ? "future" : this.level(seconds),
      heightPercent: future ? 7 : seconds === 0 ? 7 : Math.max(9, Math.round(seconds / Math.max(1, maximum) * 58)) };
  },
  hasLegacyHistory(data) { return Number(data?.historical_data?.unattributed_legacy_sessions_count || 0) > 0; },
  errorMessage(error) {
    return typeof error?.message === "string" && error.message.trim()
      ? error.message : "Statistics are temporarily unavailable. Please try again.";
  },
};
