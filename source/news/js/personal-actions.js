import { STORAGE_KEYS } from "./storage.js";

// Local reading preferences only. Archived reports have no server writes.
export function installPersonalActions(root, { storage, rerender }) {
  root.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    if (button.dataset.action === "retry-misses") return rerender();
    if (button.dataset.action !== "restore-hidden") return;
    const hidden = storage.get(STORAGE_KEYS.hidden);
    for (const ref of Object.keys(hidden)) {
      if (ref.startsWith(button.dataset.date + ":")) delete hidden[ref];
    }
    storage.set(STORAGE_KEYS.hidden, hidden);
    rerender();
  });
}
