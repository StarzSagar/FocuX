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
  checklist: (date) => request(`/api/checklist?date=${encodeURIComponent(date)}`),
  addTask: (date, title) => request("/api/checklist", json("POST", { date, title })),
  updateTask: (id, changes) => request(`/api/checklist/${id}`, json("PATCH", changes)),
  deleteTask: (id) => request(`/api/checklist/${id}`, { method: "DELETE" }),
  reorderTasks: (date, taskIds) => request("/api/checklist/reorder", json("PATCH", { date, task_ids: taskIds })),
};