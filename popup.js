// ==============================
// Simple Session Manager — popup.js
// ==============================

// ---- Promise helpers for chrome.* callback APIs -----------------------------
const promisify = (fn, ctx = chrome) => (...args) =>
  new Promise((resolve, reject) => {
    try {
      fn.call(ctx, ...args, (res) => {
        const err = chrome.runtime?.lastError;
        if (err) reject(err);
        else resolve(res);
      });
    } catch (e) { reject(e); }
  });

const tabsQuery      = promisify(chrome.tabs.query, chrome.tabs);
const storageGet     = promisify(chrome.storage.local.get, chrome.storage.local);
const storageSet     = promisify(chrome.storage.local.set, chrome.storage.local);
const windowsCreate  = promisify(chrome.windows.create, chrome.windows);
const windowsUpdate  = promisify(chrome.windows.update, chrome.windows);

// Allowed URL schemes for opening tabs from an extension
const URL_OK = /^(https?:|file:)/i;

// ---- UI wiring (attach once) ------------------------------------------------
document.addEventListener("DOMContentLoaded", () => {
  // Buttons at the top
  const saveBtn = document.getElementById("saveBtn");
  if (saveBtn) saveBtn.addEventListener("click", saveSession);

  // Delegated handler for list actions (Open / Delete / Export)
  const container = document.getElementById("sessions");
  if (container) {
    container.addEventListener("click", async (e) => {
      const btn = e.target.closest("button");
      if (!btn) return;

      const id = btn.getAttribute("data-id");
      const action = btn.getAttribute("data-action");

      try {
        if (action === "restore") await restoreSession(id);
        if (action === "delete")  await deleteSession(id);
        if (action === "export")  await exportSession(id);
      } catch (err) {
        console.error(`Action ${action} failed:`, err);
        alert(`${action} failed: ${err?.message || err}`);
      }
    });
  }

  // Initial render
  loadSessions().catch(err => {
    console.error("loadSessions failed:", err);
    alert("Failed to load sessions: " + (err?.message || err));
  });
});

// ---- Rendering --------------------------------------------------------------
async function loadSessions() {
  const { sessions = [] } = await storageGet(["sessions"]);
  renderSessions(sessions);
}

function renderSessions(sessions) {
  const container = document.getElementById("sessions");
  if (!container) return;

  container.innerHTML = "";

  if (!sessions.length) {
    const p = document.createElement("p");
    p.className = "muted";
    p.textContent = "No saved sessions yet.";
    container.appendChild(p);
    return;
  }

  // Newest first
  sessions
    .slice()
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .forEach((s) => {
      const details = document.createElement("details");
      const count = (s.windows || []).reduce((sum, w) => sum + (w.tabs?.length || 0), 0);

      details.innerHTML = `
        <summary>${escapeHtml(s.name || "(unnamed)")}
          <span class="badge">${count} tab${count !== 1 ? "s" : ""}</span>
        </summary>
        <div class="muted">${new Date(s.savedAt).toLocaleString()}</div>
        <div class="actions">
          <button data-action="restore" data-id="${s.id}">Open</button>
          <button data-action="delete"  data-id="${s.id}">Delete</button>
          <button data-action="export"  data-id="${s.id}">Export</button>
        </div>
      `;
      container.appendChild(details);
    });
}

// ---- Actions ---------------------------------------------------------------
async function saveSession() {
  const name = document.getElementById("sessionName")?.value.trim() || "";

  // All tabs in all windows
  const allTabs = await tabsQuery({});

  // Group by windowId, skip internal pages
  const byWindow = new Map();
  for (const t of allTabs) {
    const u = t.url || "";
    if (u.startsWith("chrome://") || u.startsWith("edge://") || u.startsWith("chrome-extension://")) continue;

    if (!byWindow.has(t.windowId)) byWindow.set(t.windowId, []);
    byWindow.get(t.windowId).push({
      url: u,
      pinned: !!t.pinned,
      title: t.title || ""
    });
  }

  const windows = Array.from(byWindow.values()).map(tabs => ({ tabs }));

  // Persist
  const { sessions = [] } = await storageGet(["sessions"]);
  const newSession = {
    id: crypto.randomUUID(),
    name: name || `Session ${new Date().toLocaleString()}`,
    savedAt: Date.now(),
    windows
  };

  sessions.push(newSession);
  await storageSet({ sessions });

  const nameInput = document.getElementById("sessionName");
  if (nameInput) nameInput.value = "";

  await loadSessions();
}

async function restoreSession(id) {
  const { sessions = [] } = await storageGet(["sessions"]);
  const s = sessions.find(x => x.id === id);
  if (!s) return;

  // For each saved window: create a window, then add tabs
  for (const w of (s.windows || [])) {
    const urls = (w.tabs || [])
      .map(t => t.url)
      .filter(Boolean)
      .filter(u => URL_OK.test(u)); // skip chrome://, edge://, data:, blob:, etc.

    if (!urls.length) continue;

    // Create the window without stealing focus (popup can close mid-loop otherwise)
    const win = await windowsCreate({ url: "about:blank", focused: false, state: "minimized" });

    // Add tabs (first one active). Small delay to avoid any race conditions.
    for (let i = 0; i < urls.length; i++) {
      await promisify(chrome.tabs.create, chrome.tabs)({
        windowId: win.id,
        url: urls[i],
        active: i === 0
      });
      await delay(20);
    }

    // Bring the window to front after tabs are added
    await windowsUpdate(win.id, { state: "normal", focused: true });
  }
}

async function deleteSession(id) {
  const { sessions = [] } = await storageGet(["sessions"]);
  const next = sessions.filter(s => s.id !== id);
  await storageSet({ sessions: next });
  await loadSessions();
}

async function exportSession(id) {
  const { sessions = [] } = await storageGet(["sessions"]);
  const s = sessions.find(x => x.id === id);
  if (!s) return;

  const urls = (s.windows || []).flatMap(w => (w.tabs || []).map(t => t.url).filter(Boolean));
  const blob = new Blob([urls.join("\n")], { type: "text/plain" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = (s.name || "session") + ".txt";
  a.click();
  URL.revokeObjectURL(url);
}

// ---- Utilities -------------------------------------------------------------
function delay(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
