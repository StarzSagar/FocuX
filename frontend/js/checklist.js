import { api } from "./api.js";

const $ = (selector) => document.querySelector(selector);
const elements = {
  form: $("#task-form"), input: $("#task-input"), list: $("#task-list"),
  empty: $("#checklist-empty"), count: $("#task-count"), error: $("#checklist-error"),
};
let currentDate = "";
let tasks = [];
let lastLoadError = "";
let announceError = () => {};

function showError(message) {
  elements.error.textContent = message;
  elements.error.hidden = false;
}

function clearError() {
  elements.error.hidden = true;
  elements.error.textContent = "";
}

async function moveTask(id, direction) {
  const index = tasks.findIndex((task) => task.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= tasks.length) return;
  const reordered = [...tasks];
  [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
  clearError();
  try {
    const response = await api.reorderTasks(currentDate, reordered.map((task) => task.id));
    applyTasks(response.tasks);
    lastLoadError = "";
  } catch (error) {
    showError(error.message);
    announceError(error.message);
    lastLoadError = error.message;
    await load();
  }
}

function render() {
  elements.list.replaceChildren();
  elements.count.textContent = String(tasks.length);
  elements.empty.hidden = tasks.length > 0;
  for (const task of tasks) {
    const row = document.createElement("article");
    row.className = `task-row${task.is_completed ? " is-complete" : ""}`;
    row.dataset.id = String(task.id);
    const checkbox = document.createElement("input");
    checkbox.className = "task-checkbox";
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(task.is_completed);
    checkbox.setAttribute("aria-label", `Mark ${task.title} complete`);
    checkbox.addEventListener("change", (event) => update(task.id, { is_completed: event.currentTarget.checked }));
    const title = document.createElement("span");
    title.className = "task-title";
    title.textContent = task.title;
    const actions = document.createElement("div");
    actions.className = "task-actions";
    const actionButton = (className, label, titleText, glyph, disabled = false, callback = () => {}) => {
      const button = document.createElement("button");
      button.className = `icon-button ${className}`;
      button.type = "button";
      button.setAttribute("aria-label", label);
      button.title = titleText;
      button.textContent = glyph;
      button.disabled = disabled;
      button.addEventListener("click", callback);
      return button;
    };
    actions.append(
      actionButton("move-up-button", `Move ${task.title} up`, "Move up", "↑", tasks[0]?.id === task.id, () => moveTask(task.id, -1)),
      actionButton("move-down-button", `Move ${task.title} down`, "Move down", "↓", tasks.at(-1)?.id === task.id, () => moveTask(task.id, 1)),
      actionButton("edit-button", `Edit ${task.title}`, "Edit", "✎", false, () => beginEdit(row, task)),
      actionButton("delete-button", `Delete ${task.title}`, "Delete", "×", false, () => remove(task.id)),
    );
    row.append(checkbox, title, actions);
    elements.list.append(row);
  }
}

function applyTasks(nextTasks) {
  tasks = nextTasks;
  render();
}

async function load() {
  try {
    const response = await api.checklist(currentDate);
    applyTasks(response.tasks);
    lastLoadError = "";
    clearError();
  } catch (error) {
    lastLoadError = error.message;
    showError(lastLoadError);
    announceError(lastLoadError);
  }
  return !lastLoadError;
}

async function update(id, changes) {
  clearError();
  try {
    const response = await api.updateTask(id, changes);
    applyTasks(tasks.map((task) => task.id === id ? response.task : task));
    lastLoadError = "";
  } catch (error) {
    showError(error.message);
    announceError(error.message);
    lastLoadError = error.message;
    if (await load()) {
      showError(error.message);
      announceError(error.message);
    }
  }
}

async function remove(id) {
  clearError();
  try {
    await api.deleteTask(id);
    applyTasks(tasks.filter((task) => task.id !== id));
    lastLoadError = "";
  } catch (error) {
    showError(error.message);
    announceError(error.message);
  }
}

function beginEdit(row, task) {
  const title = row.querySelector(".task-title");
  const input = document.createElement("input");
  input.className = "task-edit";
  input.value = task.title;
  input.maxLength = 250;
  input.setAttribute("aria-label", "Edit task title");
  title.replaceWith(input);
  row.querySelector(".task-actions").hidden = true;
  input.focus();
  input.select();
  let finished = false;
  const finish = async (save) => {
    if (finished) return;
    finished = true;
    const value = input.value.trim();
    if (save && value && value !== task.title) await update(task.id, { title: value });
    else render();
  };
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") { event.preventDefault(); finish(true); }
    if (event.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

export function initChecklist(date, reportError = () => {}) {
  currentDate = date;
  announceError = reportError;
  elements.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = elements.input.value.trim();
    if (!title) { showError("Please enter a task before adding it."); elements.input.focus(); return; }
    clearError();
    const button = elements.form.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      const response = await api.addTask(currentDate, title);
      applyTasks([...tasks, response.task]);
      lastLoadError = "";
      elements.input.value = "";
      elements.input.focus();
    } catch (error) {
      showError(error.message);
      announceError(error.message);
      lastLoadError = error.message;
    } finally { button.disabled = false; }
  });
  load();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) load();
  });
  window.setInterval(() => {
    if (lastLoadError && !document.hidden) load();
  }, 10000);
}