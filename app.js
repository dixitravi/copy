"use strict";
/* =========================================================
   CONFIG
========================================================= */
const API_URL = "https://bold-bar-31d0.dixitravi.workers.dev";
const PARAMS = new URLSearchParams(location.search);
const MOCK = PARAMS.has("mock");                 // ?mock=1 keeps all data in this browser for safe testing
const NS = MOCK ? "sp-mock-" : "sp-";            // localStorage prefix for drafts and UI state
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const KEY_LIMIT_BYTES = 24 * 1024 * 1024;        // Cloudflare KV stores at most 25 MB per key
const ROOMS_KEY = "__rooms__", LAYOUT_KEY = "__layout__", META_KEY = "__meta__";
const SIDE_PREFIXES = ["image_", "files_", "history_"];
const HISTORY_LIMIT = 25;
const HISTORY_MAX_BYTES = 2 * 1024 * 1024;
const SNAPSHOT_EVERY = 10 * 60 * 1000;
const POLL_VISIBLE = 3000, POLL_HIDDEN = 30000;
const AUTOSAVE_DELAY = 1500;
const NAMES_KEY = "__names__";                   // page id -> name shown (pages made before have their name as id)
const LOCKS_KEY = "__locks__";                   // password locks, shared with index.html / app.js
const LOCK_PREFIX = "ENC1:";
const CHECK_TEXT = "shared-paste-check";
const PAGE_MIN = 8;                              // page / folder passwords
const RECOVERY_KEY = "__recovery__";            // master recovery password
const MASTER_MIN = 12, MASTER_ITER = 600000;
const QR_LIB = "https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js";

/* =========================================================
   SMALL HELPERS
========================================================= */
const $ = id => document.getElementById(id);
const ATTR_ONLY = new Set(["form", "list", "role"]);
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k in el && !ATTR_ONLY.has(k) && !k.includes("-")) el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : String(kid));
  }
  return el;
}
const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
class UserError extends Error {}
const errText = e => e instanceof UserError ? e.message : "Couldn't reach the server. Check your connection and try again.";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
const isTyping = el => el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
const lsGet = (k, fallback = null) => { try { const v = localStorage.getItem(k); return v === null ? fallback : v; } catch { return fallback; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
const lsDel = k => { try { localStorage.removeItem(k); } catch {} };

function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
function timeAgo(t) {
  const s = (Date.now() - new Date(t).getTime()) / 1000;
  if (!isFinite(s)) return "";
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}
function timeLeft(t) {
  const s = (Date.parse(t) - Date.now()) / 1000;
  if (s <= 0) return "now";
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
function bytesToB64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const b64ToBytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const dataUrlBytes = url => Math.round((url.length - url.indexOf(",") - 1) * 3 / 4);

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    const ta = h("textarea", { value: text, style: "position:fixed;opacity:0" });
    document.body.append(ta); ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    document.head.append(h("script", { src, onload: resolve, onerror: reject }));
  });
}

/* =========================================================
   BACKEND  (same Worker and data format as index.html)
========================================================= */
function mockRead(key) { try { return JSON.parse(localStorage.getItem("sp-mock:" + key)); } catch { return null; } }
function mockSeed() {
  if (localStorage.getItem("sp-mock:" + ROOMS_KEY)) return;
  const at = new Date(Date.now() - 3600e3).toISOString();
  const put = (k, c) => localStorage.setItem("sp-mock:" + k, JSON.stringify({ content: c, updatedBy: "Demo bot", updatedAt: at }));
  localStorage.setItem("sp-mock:" + ROOMS_KEY, JSON.stringify(["default", "Meeting notes", "Snippets", "Links"]));
  put(LAYOUT_KEY, JSON.stringify([{ folder: "Work", items: ["Meeting notes", "Snippets"] }, "default", "Links"]));
  put("default", "Welcome to Shared Paste 1.0 (mock mode).\n\nEverything here is stored only in this browser, so you can try every feature safely.\nRemove ?mock=1 from the address to use the real shared server.");
  put("Meeting notes", "# Weekly sync\n\n- [x] Ship the new editor\n- [ ] Review **version history**\n- [ ] Share the QR code with the team\n\n> Decisions are final once written here.\n\n| Owner | Task |\n|---|---|\n| Ravi | Release |\n| Neha | Testing |");
  put("Snippets", "## Handy snippets\n\n```js\n// debounce helper\nconst debounce = (fn, ms = 300) => {\n  let t;\n  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };\n};\n```\n\nInline `code` works too.");
  put("Links", "Docs: https://developers.cloudflare.com/kv/\nMarkdown guide: [CommonMark](https://commonmark.org/help/)");
}
async function apiGet(key) {
  if (MOCK) {
    await sleep(120);
    if (key === ROOMS_KEY) return mockRead(key) || [];
    const d = mockRead(key);
    return { room: key, content: d?.content || "", updatedBy: d?.updatedBy || null, updatedAt: d?.updatedAt || null };
  }
  const res = await fetch(`${API_URL}?room=${encodeURIComponent(key)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`GET failed: ${res.status}`);
  return res.json();
}
async function apiPost(key, payload) {
  if (MOCK) {
    await sleep(120);
    if (payload.type === "rooms-update") localStorage.setItem("sp-mock:" + ROOMS_KEY, JSON.stringify(payload.rooms));
    else if (!lsSet("sp-mock:" + key, JSON.stringify(payload))) throw new UserError("Mock storage is full (browser limit is about 5 MB).");
    return;
  }
  const url = key ? `${API_URL}?room=${encodeURIComponent(key)}` : API_URL;
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  if (!res.ok) throw new Error(`POST failed: ${res.status}`);
}
/* Cloudflare KV can keep returning the previous value for up to about a minute after a save.
   Each browser remembers what it saved recently; while that window lasts, a read that returns
   the exact value it replaced is treated as out of date and what was saved is used instead.
   (Without this, a deleted page could come back, or its name still look taken.) */
const STALE_MS = 90000;
const recentWrites = new Map();   // key -> { wrote, by, at, replaced: Set, until }
const lastSeen = new Map();       // key -> raw value last read here
function noteWrite(key, raw, by = null, at = null) {
  const now = Date.now(), w = recentWrites.get(key);
  const replaced = new Set(w && now < w.until ? w.replaced : []);
  if (w && now < w.until && w.wrote !== raw) replaced.add(w.wrote);
  if (lastSeen.has(key) && lastSeen.get(key) !== raw) replaced.add(lastSeen.get(key));
  replaced.delete(raw);
  recentWrites.set(key, { wrote: raw, by, at, replaced, until: now + STALE_MS });
  lastSeen.set(key, raw);
}
function freshRead(key, raw) {
  const w = recentWrites.get(key);
  const stale = !!w && Date.now() < w.until && w.replaced.has(raw);
  const value = stale ? w.wrote : raw;
  lastSeen.set(key, value);
  return { value, stale, w };
}
async function getDoc(key) {
  const d = await apiGet(key);
  const raw = d?.content || "";
  const { value, stale, w } = freshRead(key, raw);
  if (stale) return { content: value, by: w.by, at: w.at };
  return { content: raw, by: d?.updatedBy || null, at: d?.updatedAt || null };
}
async function putDoc(key, content, by = userName(), at = new Date().toISOString()) {
  await apiPost(key, { type: "content-update", content, updatedBy: by, updatedAt: at });
  noteWrite(key, content, by, at);
  return at;
}
async function getRooms() {
  const d = await apiGet(ROOMS_KEY);
  const list = Array.isArray(d) ? d.filter(x => typeof x === "string") : [];
  return JSON.parse(freshRead(ROOMS_KEY, JSON.stringify(list)).value);
}
const putRooms = async rooms => {
  await apiPost(null, { type: "rooms-update", rooms });
  noteWrite(ROOMS_KEY, JSON.stringify(rooms));
};
function parseJSON(raw, fallback) {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
const parseArr = raw => { const a = parseJSON(raw, []); return Array.isArray(a) ? a : []; };
async function getJSON(key, fallback) { return parseJSON((await getDoc(key)).content, fallback); }

/* =========================================================
   STATE
========================================================= */
const S = {
  rooms: [], layout: [], meta: {}, names: {}, treeSig: "",
  room: null, seq: 0, mode: "text",
  loading: true, locked: false, encrypted: false,
  serverRaw: "", serverPlain: "", serverBy: null, serverAt: null,
  remoteRaw: null, remotePlain: null, remoteBy: null, remoteAt: null,
  saveState: "saved", saving: false, saveGen: 0, retryTimer: null, autosave: null,
  recentOld: [],              // values we just replaced; ignore stale reads of them for 60 s
  forceSnap: false, lastSnap: {},
  online: true,
  images: [], files: [], imagesRaw: "", filesRaw: "", filesLoaded: false, filesLoading: false, filesError: false, filesGen: 0,
  open: new Set(parseJSON(lsGet(NS + "open-folders"), [])),
  drag: null, expiring: new Set(), contentCache: new Map(), locks: {}, selecting: false, selected: new Set(),
  tick: null, tickN: 0, ticking: false, treeBusy: false
};
const editor = $("editor");
const userName = () => lsGet("username") || `User (${navigator.platform || "web"})`;
const saveOpen = () => lsSet(NS + "open-folders", JSON.stringify([...S.open]));

/* =========================================================
   TOASTS, BANNERS, MENUS, MODALS
========================================================= */
function toast(msg, { type = "info", action, timeout = 3500 } = {}) {
  const el = h("div", { class: `toast ${type}`, role: "status" }, h("span", {}, msg));
  let timer;
  const remove = () => { clearTimeout(timer); el.classList.remove("in"); setTimeout(() => el.remove(), 200); };
  if (action) el.append(h("button", { class: "toast-action", onclick: () => { remove(); action.fn(); } }, action.label));
  el.append(h("button", { class: "toast-x", "aria-label": "Dismiss", onclick: remove }, "✕"));
  $("toasts").append(el);
  requestAnimationFrame(() => el.classList.add("in"));
  timer = setTimeout(remove, action ? Math.max(timeout, 7000) : timeout);
}

const banners = new Map();
function setBanner(key, { type = "info", text, actions = [] }) {
  clearBanner(key);
  const el = h("div", { class: `banner ${type}` },
    h("div", { class: "b-text" }, text),
    h("div", { class: "b-actions" }, actions.map(a =>
      h("button", { class: `btn sm ${a.primary ? "primary" : ""}`, onclick: a.fn }, a.label))));
  banners.set(key, el);
  $("banners").append(el);
}
function clearBanner(key) { banners.get(key)?.remove(); banners.delete(key); }
function clearAllBanners() { [...banners.keys()].forEach(clearBanner); }

const menuEl = $("menu");
let menuAnchor = null;
function showMenu(anchor, items) {
  if (menuAnchor === anchor && !menuEl.classList.contains("hidden")) return closeMenu();
  menuEl.innerHTML = "";
  for (const it of items) {
    if (!it) continue;
    if (it.sep) { menuEl.append(h("div", { class: "m-sep" })); continue; }
    if (it.label && !it.fn) { menuEl.append(h("div", { class: "m-label" }, it.label)); continue; }
    menuEl.append(h("button", {
      class: it.danger ? "danger" : "", disabled: !!it.disabled, role: "menuitem",
      onclick: () => { closeMenu(); it.fn(); }
    }, h("span", { class: "m-ico" }, it.icon || ""), it.text));
  }
  menuEl.classList.remove("hidden");
  menuAnchor = anchor;
  const r = anchor.getBoundingClientRect();
  const mw = menuEl.offsetWidth, mh = menuEl.offsetHeight;
  let left = Math.min(r.right - mw, innerWidth - mw - 8);
  if (left < 8) left = Math.min(r.left, innerWidth - mw - 8);
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  menuEl.style.left = `${Math.max(8, left)}px`;
  menuEl.style.top = `${top}px`;
  menuEl.querySelector("button:not(:disabled)")?.focus();
}
function closeMenu() { menuEl.classList.add("hidden"); menuAnchor = null; }
document.addEventListener("mousedown", e => {
  if (!menuEl.classList.contains("hidden") && !menuEl.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu();
});
addEventListener("resize", closeMenu);

const modals = [];
function openModal({ title, body, actions = [], size = "", top = false, onClose, dismissable = true }) {
  let closed = false;
  const card = h("div", { class: `modal-card ${size}`, role: "dialog", "aria-modal": "true", "aria-label": title },
    h("div", { class: "modal-head" },
      h("h3", {}, title),
      h("button", { class: "icon-btn plain", "aria-label": "Close", onclick: () => close() }, "✕")),
    h("div", { class: "modal-body" }, body),
    actions.length ? h("div", { class: "modal-foot" }, actions) : null);
  const wrap = h("div", { class: `modal-wrap ${top ? "top" : ""}` }, card);
  wrap.addEventListener("mousedown", e => { if (e.target === wrap && dismissable) close(); });
  const entry = { wrap, card, close, dismissable };
  function close(result) {
    if (closed) return;
    closed = true;
    wrap.remove();
    modals.splice(modals.indexOf(entry), 1);
    onClose?.(result);
  }
  modals.push(entry);
  $("modalRoot").append(wrap);
  requestAnimationFrame(() => {
    (card.querySelector("[autofocus]") || card.querySelector(".modal-body input, .modal-body select") || card.querySelector(".btn.primary"))?.focus();
  });
  return entry;
}
function shakeEl(el) { el.classList.remove("shake"); void el.offsetWidth; el.classList.add("shake"); }

/* Full-page spinner with a message; nested calls are counted */
let busyCount = 0;
function showBusy(text = "Please wait…") {
  busyCount++;
  $("busyText").textContent = text;
  $("busyDetail").textContent = "";
  $("busy").classList.remove("hidden");
  document.activeElement?.blur?.();
}
function setBusyDetail(text) { $("busyDetail").textContent = text; }
function hideBusy() {
  busyCount = Math.max(0, busyCount - 1);
  if (!busyCount) $("busy").classList.add("hidden");
}
async function withBusy(text, fn) {
  showBusy(text);
  try { return await fn(); } finally { hideBusy(); }
}

/* Password box with a 👁 button that shows or hides what's typed */
function pwWrap(input) {
  const eye = h("button", {
    class: "pw-eye", type: "button", title: "Show password", "aria-label": "Show password", "aria-pressed": "false",
    onclick: () => {
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      eye.textContent = show ? "🙈" : "👁";
      eye.title = show ? "Hide password" : "Show password";
      eye.setAttribute("aria-label", eye.title);
      eye.setAttribute("aria-pressed", String(show));
      input.focus();
    }
  }, "👁");
  return h("div", { class: "pw-wrap" }, input, eye);
}

function confirmDialog({ title, message, okLabel = "OK", danger = false }) {
  return new Promise(resolve => {
    let ok = false;
    const m = openModal({
      title, body: h("p", { class: "muted-p" }, message),
      actions: [
        h("button", { class: "btn ghost", onclick: () => m.close() }, "Cancel"),
        h("button", { class: `btn ${danger ? "danger" : "primary"}`, autofocus: true, onclick: () => { ok = true; m.close(); } }, okLabel)
      ],
      onClose: () => resolve(ok)
    });
  });
}

/* Generic form dialog. onSubmit may throw UserError to keep the dialog open with a message. */
function formDialog({ title, fields, okLabel = "Save", danger = false, note, noteType = "", onSubmit }) {
  return new Promise(resolve => {
    let result = null;
    const inputs = {};
    const err = h("div", { class: "field-error hidden" });
    const okBtn = h("button", { class: `btn ${danger ? "danger" : "primary"}`, type: "submit" }, okLabel);
    const form = h("form", { class: "form", novalidate: true },
      note ? h("div", { class: `note ${noteType}` }, note) : null,
      fields.map((f, i) => {
        let input;
        if (f.type === "select") {
          input = h("select", { class: "input", name: f.name }, f.options.map(o =>
            h("option", { value: o.value, selected: o.value === f.value, disabled: !!o.disabled }, o.label)));
        } else if (f.type === "checkbox") {
          input = h("input", { type: "checkbox", name: f.name, checked: !!f.value });
          inputs[f.name] = input;
          return h("div", { class: "field" }, h("label", { class: "check" }, input, h("span", {}, f.label)));
        } else {
          input = h("input", {
            class: "input", name: f.name, type: f.type || "text", value: f.value ?? "",
            placeholder: f.placeholder || "", autocomplete: "off", maxLength: f.maxLength || 200,
            autofocus: i === 0 || f.autofocus
          });
        }
        inputs[f.name] = input;
        if (f.type === "password") input.dataset.secret = "1";   // never trimmed, even while shown as text
        return h("div", { class: "field" },
          f.label ? h("label", { class: "lbl" }, f.label) : null,
          f.type === "password" ? pwWrap(input) : input,
          f.hint ? h("div", { class: "hint" }, f.hint) : null);
      }),
      err,
      h("div", { class: "modal-foot" },
        h("button", { class: "btn ghost", type: "button", onclick: () => m.close() }, "Cancel"),
        okBtn));
    form.addEventListener("input", () => err.classList.add("hidden"));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      const values = {};
      for (const [k, el] of Object.entries(inputs)) {
        values[k] = el.type === "checkbox" ? el.checked : el.dataset.secret ? el.value : el.value.trim();
      }
      okBtn.disabled = true;
      try {
        const r = onSubmit ? await onSubmit(values) : undefined;
        result = r === undefined ? values : r;
        m.close();
      } catch (ex) {
        err.textContent = errText(ex);
        err.classList.remove("hidden");
        shakeEl(m.card);
      } finally { okBtn.disabled = false; }
    });
    const m = openModal({ title, body: form, onClose: () => resolve(result) });
  });
}

/* =========================================================
   THEME, USER, SETTINGS
========================================================= */
function renderTheme() {
  const light = document.documentElement.dataset.theme === "light";
  $("themeBtn").textContent = light ? "🌞" : "🌙";
  document.querySelector("meta[name=theme-color]")?.setAttribute("content", light ? "#ffffff" : "#10162a");   // phone browser bar colour
}
function toggleTheme() {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  lsSet("theme", next);
  renderTheme();
}
function renderUser() {
  const name = userName();
  $("userName").textContent = name;
  $("avatar").textContent = (name.match(/[A-Za-z0-9]/)?.[0] || "U").toUpperCase();
}
async function changeName(first = false) {
  const r = await formDialog({
    title: first ? "👋 Welcome! What's your name?" : "Your display name",
    note: "Shown to others as “Last edited by …”. Saved on this device only.",
    fields: [{ name: "name", label: "Display name", value: lsGet("username") || "", placeholder: "e.g. Ravi (laptop)", maxLength: 40 }],
    okLabel: "Save",
    onSubmit: v => { if (!v.name) throw new UserError("Enter a name"); }
  });
  lsSet(NS + "name-asked", "1");
  if (r?.name) { lsSet("username", r.name); renderUser(); toast(`You'll appear as “${r.name}”`, { type: "success" }); }
}
async function toggleNotifications() {
  if (lsGet(NS + "notify") === "1") { lsDel(NS + "notify"); return toast("Desktop notifications off"); }
  if (!("Notification" in window)) return toast("This browser doesn't support notifications", { type: "error" });
  const p = await Notification.requestPermission();
  if (p === "granted") { lsSet(NS + "notify", "1"); toast("You'll be notified when someone edits the open page while this tab is hidden", { type: "success", timeout: 5000 }); }
  else toast("Notifications are blocked in your browser settings", { type: "warn" });
}
function notify(text) {
  if (document.hidden && lsGet(NS + "notify") === "1" && "Notification" in window && Notification.permission === "granted") {
    try { new Notification("Shared Paste", { body: text }); } catch {}
  }
}
function toggleFont() {
  const next = document.documentElement.dataset.font === "sans" ? "mono" : "sans";
  document.documentElement.dataset.font = next;
  lsSet("sp-font", next);
}
function userMenu() {
  const notifOn = lsGet(NS + "notify") === "1";
  showMenu($("userBtn"), [
    { label: `Signed in as ${userName()}` },
    { icon: "✎", text: "Change display name", fn: () => changeName() },
    { icon: notifOn ? "🔕" : "🔔", text: notifOn ? "Turn off desktop notifications" : "Desktop notifications", fn: toggleNotifications },
    { icon: "Aa", text: document.documentElement.dataset.font === "sans" ? "Editor font: monospace" : "Editor font: proportional", fn: toggleFont },
    { icon: "🌓", text: "Switch theme", fn: toggleTheme },
    { icon: "👥", text: "Manage guests…", fn: manageGuests },
    { icon: "🛡", text: "Master recovery password…", fn: () => masterDialog() },
    { icon: "🔐", text: "Lock everything now", disabled: keyCache.size === 0, fn: lockEverything },
    { sep: true },
    { icon: "⌨", text: "Keyboard shortcuts", fn: openShortcuts },
    { icon: "ℹ", text: "About", fn: openAbout }
  ]);
}

/* =========================================================
   PASSWORD LOCKS  (same format as app.js / index.html)
   "__locks__" maps a page or folder name to { id, salt, wrap } (older locks:
   { id, salt, check }). A page uses its own lock, otherwise the nearest locked
   folder above it. Locked text and images are stored as "ENC1:<lockId>:<iv>:<data>".
   Keys never leave this browser.
========================================================= */
const te = new TextEncoder(), td = new TextDecoder();
const keyCache = new Map();                      // lock id -> CryptoKey, this session only
const rawCache = new Map();                      // lock id -> raw content key (base64), when known this session
const isEnc = raw => typeof raw === "string" && raw.startsWith(LOCK_PREFIX);
const hasOwn = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const lockOf = (map, name) => hasOwn(map, name) ? map[name] : null;
const randomHex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, "0")).join("");

async function deriveKey(password, salt, iterations = 250000) {
  const base = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
async function sealWith(key, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(text));
  return `${bytesToB64(iv)}:${bytesToB64(new Uint8Array(data))}`;
}
async function openWith(key, sealed) {
  const [iv, data] = sealed.split(":");
  return td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64ToBytes(iv) }, key, b64ToBytes(data)));
}
async function checkKey(key, check) {
  try { return (await openWith(key, check)) === CHECK_TEXT; } catch { return false; }
}
const importMaster = rawB64 => crypto.subtle.importKey("raw", b64ToBytes(rawB64), "AES-GCM", false, ["encrypt", "decrypt"]);
function rememberKey(id, key, raw, role) {
  keyCache.set(id, key);
  if (raw) rawCache.set(id, raw);
  if (role) roles.set(id, role);
}

/* A new lock: a random content key wrapped by the password (and by the master recovery key, if set up) */
async function createLockRecord(password) {
  const master = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const raw = bytesToB64(new Uint8Array(await crypto.subtle.exportKey("raw", master)));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const record = { id: randomHex(8), salt: bytesToB64(salt), wrap: await sealWith(await deriveKey(password, salt), raw) };
  const sealed = await sealToRecovery(raw).catch(() => null);
  if (sealed) Object.assign(record, sealed);
  rememberKey(record.id, master, raw, { role: "owner" });
  return { record, raw };
}
/* Same content key behind a new password; stored content is not touched */
async function rewrapLock(record, password, raw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { ...record, salt: bytesToB64(salt), wrap: await sealWith(await deriveKey(password, salt), raw) };
}
/* Returns { key, raw } for a password (raw is null for older locks); throws if wrong */
async function openWithPassword(record, password, { ownerOnly = false } = {}) {
  const key = await deriveKey(password, b64ToBytes(record.salt));
  if (!record.wrap) {
    if (!(await checkKey(key, record.check))) throw new Error("Wrong password");
    return { key, raw: null, role: { role: "owner" } };
  }
  try {
    const raw = await openWith(key, record.wrap);
    return { key: await importMaster(raw), raw, role: { role: "owner" } };
  } catch (ex) {
    if (ownerOnly) throw ex;
    const g = await openAsGuest(record, password);   // not the owner password: maybe a guest password
    if (!g) throw ex;
    return {
      key: await importMaster(g.raw), raw: g.raw, guest: g.guest,
      role: { role: "guest", gid: g.guest.gid, access: g.guest.access === "read" ? "read" : "edit", label: g.guest.label }
    };
  }
}
function recordById(id, ...maps) {
  for (const m of [S.locks, ...maps]) {
    for (const r of Object.values(m || {})) if (r && r.id === id) return r;
  }
  return null;
}
async function getLocks() {
  const m = await getJSON(LOCKS_KEY, {});
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}
/* Re-reads the lock list and updates one record, so other people's lock changes are kept */
async function saveLockRecord(id, makeNext) {
  const fresh = await getLocks();
  const n = Object.keys(fresh).find(k => fresh[k]?.id === id);
  if (!n) throw new UserError("This lock was removed by someone else");
  fresh[n] = await makeNext(fresh[n]);
  await putDoc(LOCKS_KEY, JSON.stringify(fresh));
  S.locks = fresh;
}

/* =========================================================
   MASTER RECOVERY PASSWORD
   "__recovery__" = { pub, priv, salt, iter }: an RSA key pair whose private half is
   locked with the master password. Each lock stores its content key sealed with the
   public half ("mwrap"), so any device can add it without knowing the master password,
   and only the master password can open it. Changing the master password only
   re-locks the private half.
========================================================= */
const RSA = { name: "RSA-OAEP", hash: "SHA-256" };
const PIN_KEY = NS + "recovery-pin";
let recoveryWarned = false;

async function getRecovery() {
  const r = await getJSON(RECOVERY_KEY, null);
  return r && typeof r.pub === "string" && typeof r.priv === "string" && typeof r.salt === "string" ? r : null;
}
async function fingerprint(pubB64) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", b64ToBytes(pubB64)));
  return Array.from(d.slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
}
/* The recovery key this device trusts. A replaced key (e.g. written straight to the server)
   is not used for new locks until someone confirms it with its master password. */
async function trustedRecovery() {
  const rec = await getRecovery();
  if (!rec) return null;
  const fp = await fingerprint(rec.pub);
  const pin = lsGet(PIN_KEY);
  if (!pin) { lsSet(PIN_KEY, fp); return { rec, fp }; }
  if (pin === fp) return { rec, fp };
  if (!recoveryWarned) {
    recoveryWarned = true;
    toast("The master recovery password was replaced on another device. Confirm it before new locks use it.", {
      type: "warn", timeout: 10000, action: { label: "Confirm", fn: trustRecoveryDialog }
    });
  }
  return null;
}
async function sealToRecovery(rawB64) {
  const t = await trustedRecovery();
  if (!t) return null;
  const pub = await crypto.subtle.importKey("spki", b64ToBytes(t.rec.pub), RSA, false, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, b64ToBytes(rawB64));
  return { mwrap: bytesToB64(new Uint8Array(ct)), mfp: t.fp };
}
/* Adds (or refreshes) the master-password copy of a lock's key; best-effort, never blocks */
async function ensureMasterWrap(record, rawB64) {
  if (!rawB64 || !record) return;
  try {
    const t = await trustedRecovery();
    if (!t || (record.mwrap && record.mfp === t.fp)) return;
    const sealed = await sealToRecovery(rawB64);
    if (sealed) await saveLockRecord(record.id, r => ({ ...r, ...sealed }));
  } catch {}
}
async function openRecoveryPrivate(password, rec) {
  const pkcs8 = await openWith(await deriveKey(password, b64ToBytes(rec.salt), rec.iter || MASTER_ITER), rec.priv);
  return { pkcs8, key: await crypto.subtle.importKey("pkcs8", b64ToBytes(pkcs8), RSA, false, ["decrypt"]) };
}
async function createRecovery(password) {
  const kp = await crypto.subtle.generateKey({ ...RSA, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]) }, true, ["encrypt", "decrypt"]);
  const pub = bytesToB64(new Uint8Array(await crypto.subtle.exportKey("spki", kp.publicKey)));
  const pkcs8 = bytesToB64(new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey)));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return {
    v: 1, alg: "RSA-OAEP-3072", iter: MASTER_ITER, pub, salt: bytesToB64(salt),
    priv: await sealWith(await deriveKey(password, salt, MASTER_ITER), pkcs8),
    setBy: userName(), setAt: new Date().toISOString()
  };
}
/* Give every lock that's open in this session a master-password copy */
async function wrapOpenLocks() {
  for (const [id, raw] of rawCache) {
    const rec = recordById(id);
    if (rec) await ensureMasterWrap(rec, raw);
  }
}

async function masterDialog({ fromSetPassword = false } = {}) {
  if (!window.crypto?.subtle) return toast("This needs the page to be opened over https:// (or localhost).", { type: "error" });
  let existing;
  try { existing = await getRecovery(); } catch (ex) { return toast(errText(ex), { type: "error" }); }
  if (!existing) {
    const v = await formDialog({
      title: "🛡 Create a master recovery password",
      note: `One password that can reset any forgotten page or folder password — no recovery codes to keep track of. Use something long you'll remember (${MASTER_MIN}+ characters). Anyone who knows it can open every protected item, and it can't be reset itself.`,
      noteType: "warn",
      fields: [
        { name: "pw", label: "Master password", type: "password", placeholder: `At least ${MASTER_MIN} characters` },
        { name: "pw2", label: "Repeat master password", type: "password" }
      ],
      okLabel: "Create master password",
      onSubmit: async v => {
        checkPw(v, MASTER_MIN);
        if (await getRecovery()) throw new UserError("Someone else just set up a master password. Close this and use it instead.");
        const rec = await withBusy("Creating the master recovery password…", () => createRecovery(v.pw));
        await putDoc(RECOVERY_KEY, JSON.stringify(rec));
        lsSet(PIN_KEY, await fingerprint(rec.pub));
      }
    });
    if (!v) {
      if (fromSetPassword) toast("No master password, so this password can't be reset if it's forgotten. You can add one later from your name menu.", { type: "warn", timeout: 8000 });
      return false;
    }
    await wrapOpenLocks();
    toast("Master recovery password created. Forgotten passwords can now be reset with it.", { type: "success", timeout: 6000 });
    return true;
  }
  // Already set up: change it (needs the current one)
  const v = await formDialog({
    title: "🛡 Change master recovery password",
    note: `Set up by ${existing.setBy || "someone"}${existing.setAt ? ` on ${new Date(existing.setAt).toLocaleDateString()}` : ""}. Changing it doesn't touch any page or folder password.`,
    fields: [
      { name: "cur", label: "Current master password", type: "password" },
      { name: "pw", label: "New master password", type: "password", placeholder: `At least ${MASTER_MIN} characters` },
      { name: "pw2", label: "Repeat new master password", type: "password" }
    ],
    okLabel: "Change master password",
    onSubmit: async v => {
      const rec = await getRecovery();
      if (!rec) throw new UserError("The master password was removed. Close this and set it up again.");
      let opened;
      try { opened = await withBusy("Checking the master password…", () => openRecoveryPrivate(v.cur, rec)); } catch { throw new UserError("The current master password isn't right."); }
      checkPw(v, MASTER_MIN);
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const next = { ...rec, iter: MASTER_ITER, salt: bytesToB64(salt), priv: await sealWith(await deriveKey(v.pw, salt, MASTER_ITER), opened.pkcs8), setBy: userName(), setAt: new Date().toISOString() };
      await putDoc(RECOVERY_KEY, JSON.stringify(next));
      lsSet(PIN_KEY, await fingerprint(next.pub));
    }
  });
  if (v) toast("Master recovery password changed", { type: "success" });
  return !!v;
}
/* After the recovery key was replaced elsewhere: trust it only if the user knows its master password */
async function trustRecoveryDialog() {
  const v = await formDialog({
    title: "Confirm the master recovery password",
    note: "The master recovery setup was replaced on another device. Enter its master password to start using it here.",
    fields: [{ name: "m", label: "Master password", type: "password" }],
    okLabel: "Confirm",
    onSubmit: async v => {
      const rec = await getRecovery();
      if (!rec) throw new UserError("There's no master password set up any more.");
      let opened;
      try { opened = await withBusy("Checking the master password…", () => openRecoveryPrivate(v.m, rec)); } catch { throw new UserError("That master password isn't right."); }
      // make sure the public half really belongs to this private half
      const pub = await crypto.subtle.importKey("spki", b64ToBytes(rec.pub), RSA, false, ["encrypt"]);
      const probe = crypto.getRandomValues(new Uint8Array(16));
      const back = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, opened.key, await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, probe)));
      if (bytesToB64(back) !== bytesToB64(probe)) throw new UserError("This master setup is damaged. Set up a new one.");
      lsSet(PIN_KEY, await fingerprint(rec.pub));
    }
  });
  if (v) { recoveryWarned = false; await wrapOpenLocks(); toast("Master recovery password confirmed", { type: "success" }); }
}

/* Forgot password: unlock with the master password, then choose a new password */
async function masterResetDialog({ name, folder, record }) {
  let rec;
  try { rec = await getRecovery(); } catch (ex) { toast(errText(ex), { type: "error" }); return null; }
  if (!rec) { toast("No master recovery password is set up, so this password can't be reset.", { type: "error", timeout: 6000 }); return null; }
  let raw = null, priv = null;
  await formDialog({
    title: `Reset the password for “${pname(name)}”`,
    note: `Enter the master recovery password to unlock this ${folder ? "folder" : "page"}. You'll then choose a new password for it.`,
    fields: [{ name: "m", label: "Master recovery password", type: "password" }],
    okLabel: "Unlock",
    onSubmit: async v => {
      try { priv = (await withBusy("Checking the master password…", () => openRecoveryPrivate(v.m, rec))).key; } catch { throw new UserError("That master password isn't right."); }
      try { raw = bytesToB64(new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, b64ToBytes(record.mwrap)))); }
      catch { throw new UserError("This lock was made with an earlier master password, so it can't be reset with this one."); }
    }
  });
  if (!raw) return null;
  rememberKey(record.id, await importMaster(raw), raw, { role: "owner" });
  const np = await formDialog({
    title: `New password for “${pname(name)}”`,
    note: "It's unlocked. Choose a new password for it.",
    fields: pwFields("New password"),
    okLabel: "Save new password",
    onSubmit: async v => {
      checkPw(v);
      await saveLockRecord(record.id, async r => {
        const next = await rewrapLock(r, v.pw, raw);
        if (r.guests?.length) {   // guest passwords were also sealed to the master key
          const newK = await ownerKey(v.pw, next);
          next.guests = await resealGuests(r.guests, newK, async g =>
            g.pw_m ? td.decode(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, priv, b64ToBytes(g.pw_m))) : null);
        }
        return next;
      });
    }
  });
  toast(np ? "Password reset. It's unlocked for this session." : "Unlocked for this session. The password wasn't changed.", { type: np ? "success" : "info", timeout: 5000 });
  renderAll();
  return { raw, recovered: true };
}

/* =========================================================
   GUEST PASSWORDS
   A lock can have guests: { gid, label, access: "edit" | "read", salt, wrap,
   pw_o, pw_m, createdAt, by }. A guest password opens the same content key
   ("wrap"), so guests can read (and, with "edit", change text and images).
   Only the owner password (or the master password) can change or remove the
   lock, manage guests, or rename / move / delete protected items.
   pw_o = the guest password sealed with the owner's password key, so the
   owner can re-issue it when the lock is re-keyed; pw_m = the same sealed
   to the master recovery key, so it survives a master-password reset.
   Usage log: "__guests__" = { gid: { name, at } } (who used which guest password).
========================================================= */
const GUESTS_LOG_KEY = "__guests__";
const OWNER_ONLY = "Only the owner can do this. You opened it with a guest password.";
const READ_ONLY = "You have read-only access to this page.";
const roles = new Map();                         // lock id -> { role: "owner" | "guest", gid, access, label }

function forgetKey(id) { keyCache.delete(id); rawCache.delete(id); roles.delete(id); }

/* What the current person may do with a page: "owner" (everything), "edit" (guest who can
   change text and images), "read" (guest, view only) or "locked" (not open here) */
function accessFor(room) {
  if (!room) return "owner";
  let access = "owner";
  for (const e of chainFor(room)) {
    const r = roles.get(e.record.id);
    if (!keyCache.has(e.record.id) || !r) return "locked";
    if (r.role === "guest") access = r.access === "read" ? "read" : (access === "read" ? "read" : "edit");
  }
  return access;
}
const ownsLock = rec => !rec || roles.get(rec.id)?.role === "owner";
const canManagePage = room => chainFor(room).every(e => ownsLock(e.record));
const canManageFolder = name => !name || [...folderPath(name), name].every(n => ownsLock(lockOf(S.locks, n)));
function assertManagePage(room) { if (!canManagePage(room)) throw new UserError(OWNER_ONLY); }
function assertManageFolder(name) { if (!canManageFolder(name)) throw new UserError(OWNER_ONLY); }
const canWrite = room => { const a = accessFor(room); return a === "owner" || a === "edit"; };

/* Name shown next to a guest's edits, e.g. "Emily (guest)" */
const guestNameKey = gid => NS + "guest-name:" + gid;
function editorName(room) {
  const g = room ? chainFor(room).map(e => roles.get(e.record.id)).find(r => r?.role === "guest") : null;
  if (!g) return userName();
  return `${lsGet(guestNameKey(g.gid)) || g.label || "Guest"} (guest)`;
}

/* Guest password → { raw, guest } or null */
async function openAsGuest(record, password) {
  for (const g of record.guests || []) {
    try { return { raw: await openWith(await deriveKey(password, b64ToBytes(g.salt)), g.wrap), guest: g }; } catch {}
  }
  return null;
}

/* First time a guest password is used on this device, the guest says who they are */
async function ensureGuestName(entry, guest) {
  let name = lsGet(guestNameKey(guest.gid));
  if (!name) {
    const preset = lsGet("username") || "";
    const r = await formDialog({
      title: `👋 Opening “${pname(entry.name)}” as a guest`,
      note: `${guest.access === "read" ? "You can read this " : "You can read and edit this "}${entry.folder ? "folder" : "page"}. Tell the owner who you are — your name is shown next to your changes.`,
      fields: [{ name: "name", label: "Your name", value: preset, placeholder: "e.g. Emily", maxLength: 40 }],
      okLabel: "Continue",
      onSubmit: v => { if (!v.name) throw new UserError("Enter your name"); }
    });
    if (!r?.name) return false;
    name = r.name;
    lsSet(guestNameKey(guest.gid), name);
    if (!lsGet("username")) { lsSet("username", name); renderUser(); }
  }
  logGuestUse(guest.gid, name);
  return true;
}
async function logGuestUse(gid, name) {
  try {
    const log = await getJSON(GUESTS_LOG_KEY, {});
    const map = log && typeof log === "object" && !Array.isArray(log) ? log : {};
    const prev = map[gid];
    if (prev && prev.name === name && Date.now() - Date.parse(prev.at || 0) < 60 * 60 * 1000) return;
    map[gid] = { name, at: new Date().toISOString() };
    await putDoc(GUESTS_LOG_KEY, JSON.stringify(map));
  } catch {}
}

/* Owner key (derived from the owner password) seals each guest password */
const ownerKey = (password, rec) => deriveKey(password, b64ToBytes(rec.salt));
async function sealGuestPassword(ownerK, guestPw) {
  const out = { pw_o: await sealWith(ownerK, guestPw) };
  try {
    const t = await trustedRecovery();
    if (t) {
      const pub = await crypto.subtle.importKey("spki", b64ToBytes(t.rec.pub), RSA, false, ["encrypt"]);
      out.pw_m = bytesToB64(new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, te.encode(guestPw))));
    }
  } catch {}
  return out;
}
/* After the owner password changes: re-seal every guest password with the new owner key.
   getGuestPw(g) returns the guest's password (or null if it can't be recovered). */
async function resealGuests(guests, newOwnerK, getGuestPw) {
  const out = [];
  for (const g of guests || []) {
    const pw = await getGuestPw(g).catch(() => null);
    out.push(pw ? { ...g, pw_o: await sealWith(newOwnerK, pw) } : { ...g, pw_o: null });
  }
  return out;
}
/* Owner changes their password: same content key, guests keep working */
async function rewrapOwner(rec, oldPw, newPw, raw) {
  const next = await rewrapLock(rec, newPw, raw);
  if (rec.guests?.length) {
    const oldK = await ownerKey(oldPw, rec), newK = await ownerKey(newPw, next);
    next.guests = await resealGuests(rec.guests, newK, async g => g.pw_o ? openWith(oldK, g.pw_o) : null);
  }
  return next;
}

/* Admin dialog: list guests, change read / edit, add, remove */
/* Name menu → "Manage guests…": pick a locked page or folder, then manage its guests */
function manageGuests() {
  const isF = n => !S.rooms.includes(n);
  // only items you can see (not hidden inside a locked folder), folders first
  const items = Object.keys(S.locks)
    .filter(n => isF(n) ? !lockedAbove(folderPath(n)) && !!findFolder(S.layout, n) : S.rooms.includes(n) && !hiddenPage(n))
    .sort((a, b) => (isF(b) - isF(a)) || pname(a).localeCompare(pname(b)));
  const row = n => {
    const rec = S.locks[n];
    const count = (rec.guests || []).length;
    const guestHere = roles.get(rec.id)?.role === "guest";
    const where = isF(n) ? placeLabel(n) : [...pathOfPage(n), pname(n)].join(" › ");
    const sub = guestHere ? "You opened this as a guest — only the owner can manage it"
      : !rec.wrap ? "Older lock — change its password once to add guests"
      : count ? `${count} guest${count > 1 ? "s" : ""}: ${rec.guests.map(g => `${g.label} (${g.access === "read" ? "read" : "edit"})`).join(", ")}`
      : "No guests yet";
    return h("button", {
      class: "choice", disabled: guestHere || !rec.wrap,
      onclick: () => { m.close(); guestDialog(n); }
    },
      h("span", { class: "c-ico" }, isF(n) ? "📁" : "📄"),
      h("div", { style: "min-width:0" }, h("strong", {}, where), h("span", {}, sub)),
      h("span", { class: "guest-count", title: `${count} guest${count === 1 ? "" : "s"}` }, String(count)));
  };
  const m = openModal({
    title: "👥 Manage guests",
    body: items.length
      ? h("div", {},
          h("div", { class: "note" }, "Pick a password-protected page or folder. You'll be asked for its owner password, then you can add guests, switch them between read only and edit, or remove them."),
          h("div", { class: "choice-list" }, items.map(row)))
      : h("div", { class: "note" }, "Nothing is password protected yet. Set a password on a page or folder first (⋯ menu → Set password…), then you can give guests access to it.")
  });
}

async function guestDialog(name) {
  const entry = lockEntry(name);
  if (!entry) return;
  if (!ownsLock(entry.record) && keyCache.has(entry.record.id)) return toast(OWNER_ONLY, { type: "warn" });
  if (!entry.record.wrap) return toast("This lock was made by an older version. Change its password once, then guests can be added.", { type: "warn", timeout: 6000 });
  const auth = await passwordDialog(entry, {
    title: "Owner password", ownerOnly: true, okLabel: "Continue",
    message: `Enter the owner password for “${pname(name)}” to manage its guest passwords.`
  });
  if (!auth) return;
  if (auth.recovered) return toast("Password reset. Open Guest passwords again with your new password.", { type: "info", timeout: 5000 });
  const ownerPw = auth.password;
  let raw = auth.raw;

  const listEl = h("div", { class: "guest-list" });
  const label = h("input", { class: "input", placeholder: "e.g. Emily, Office laptop", maxLength: 40, "aria-label": "Guest label" });
  const access = h("select", { class: "input", "aria-label": "Access" },
    h("option", { value: "edit" }, "Can read & edit"), h("option", { value: "read" }, "Read only"));
  const gpw = h("input", { class: "input", type: "password", autocomplete: "off", placeholder: `Guest password (${PAGE_MIN}+ characters)` });
  const gpw2 = h("input", { class: "input", type: "password", autocomplete: "off", placeholder: "Repeat guest password" });
  const err = h("div", { class: "field-error hidden" });
  const addBtn = h("button", { class: "btn primary", type: "submit" }, "＋ Add guest");
  const form = h("form", { class: "form guest-add" },
    h("h4", {}, "Add a guest password"),
    h("div", { class: "guest-add-row" }, h("div", { class: "field" }, h("label", { class: "lbl" }, "Who is it for?"), label),
      h("div", { class: "field" }, h("label", { class: "lbl" }, "Access"), access)),
    h("div", { class: "field" }, pwWrap(gpw)), h("div", { class: "field" }, pwWrap(gpw2)), err,
    h("div", { class: "modal-foot", style: "padding-top:4px" }, addBtn));
  const body = h("div", {},
    h("div", { class: "note" }, `Give each person their own guest password. Guests can open “${pname(name)}” but can't change or remove its password, manage guests, or rename, move or delete it. Removing a guest re-encrypts the ${entry.folder ? "folder" : "page"} so their password stops working.`),
    listEl, form);
  const m = openModal({ title: `👥 Guest passwords · ${pname(name)}`, body, size: "wide" });

  const fresh = async () => {
    const all = await getLocks();
    const rec = all[name];
    if (!rec) throw new UserError("This lock was removed by someone else");
    return { all, rec };
  };
  async function render() {
    let rec, log = {};
    try { ({ rec } = await fresh()); log = (await getJSON(GUESTS_LOG_KEY, {})) || {}; } catch (ex) { listEl.replaceChildren(h("div", { class: "p-empty" }, errText(ex))); return; }
    S.locks[name] = rec;
    const guests = rec.guests || [];
    if (!guests.length) { listEl.replaceChildren(h("div", { class: "p-empty" }, "No guest passwords yet.")); return; }
    listEl.replaceChildren(...guests.map(g => {
      const used = log[g.gid];
      const sel = h("select", { class: "input sm", "aria-label": `Access for ${g.label}` },
        h("option", { value: "edit", selected: g.access !== "read" }, "Can read & edit"),
        h("option", { value: "read", selected: g.access === "read" }, "Read only"));
      sel.onchange = () => setAccess(g.gid, sel.value);
      return h("div", { class: "guest-row" },
        h("div", { class: "guest-ico" }, "👤"),
        h("div", { class: "guest-info" },
          h("div", { class: "guest-name" }, g.label),
          h("div", { class: "guest-sub" }, used ? `Used by ${used.name} · ${timeAgo(used.at)}` : "Not used yet",
            g.pw_o ? "" : " · ⚠ password can't be re-issued")),
        sel,
        h("button", { class: "btn sm danger", onclick: () => removeGuest(g) }, "Remove"));
    }));
  }
  async function setAccess(gid, value) {
    try {
      const { rec } = await fresh();
      await saveLockRecord(rec.id, r => ({ ...r, guests: (r.guests || []).map(g => g.gid === gid ? { ...g, access: value } : g) }));
      toast(value === "read" ? "Changed to read only" : "Changed to read & edit", { type: "success" });
      renderAll();
    } catch (ex) { toast(errText(ex), { type: "error" }); }
    render();
  }
  form.addEventListener("input", () => err.classList.add("hidden"));
  form.addEventListener("submit", async e => {
    e.preventDefault();
    addBtn.disabled = true;
    try {
      const who = label.value.trim();
      if (!who) throw new UserError("Say who this guest password is for");
      if (gpw.value.length < PAGE_MIN) throw new UserError(`Use at least ${PAGE_MIN} characters`);
      if (gpw.value !== gpw2.value) throw new UserError("The passwords don't match");
      if (gpw.value === ownerPw) throw new UserError("Use a different password from your owner password");
      await withBusy(`Adding guest “${who}”…`, async () => {
        const { all, rec } = await fresh();
        const oK = await ownerKey(ownerPw, rec);
        if ((await openWith(oK, rec.wrap).catch(() => null)) !== raw) throw new UserError("The owner password was changed elsewhere. Close this and open it again.");
        if (await openAsGuest(rec, gpw.value)) throw new UserError("Another guest already uses that password");
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const g = {
          gid: randomHex(6), label: who, access: access.value,
          salt: bytesToB64(salt), wrap: await sealWith(await deriveKey(gpw.value, salt), raw),
          ...(await sealGuestPassword(oK, gpw.value)),
          createdAt: new Date().toISOString(), by: userName()
        };
        all[name] = { ...rec, guests: [...(rec.guests || []), g] };
        await putDoc(LOCKS_KEY, JSON.stringify(all));
        S.locks = all;
      });
      toast(`Guest password added for “${who}”. Share it with them separately.`, { type: "success", timeout: 5000 });
      label.value = gpw.value = gpw2.value = "";
      render();
    } catch (ex) {
      err.textContent = errText(ex);
      err.classList.remove("hidden");
      shakeEl(m.card);
    } finally { addBtn.disabled = false; }
  });

  /* Removing a guest re-keys the lock: new content key, every page re-encrypted,
     owner and remaining guests re-wrapped, so the removed password stops working. */
  async function removeGuest(g) {
    const ok = await confirmDialog({
      title: `Remove guest “${g.label}”?`,
      message: `Their password stops working. “${pname(name)}” is re-encrypted with a new key, so anything they saved from before can't be opened again. Other guests keep their passwords.`,
      okLabel: "Remove guest", danger: true
    });
    if (!ok) return;
    try {
      const { rec } = await fresh();
      const oldK = await ownerKey(ownerPw, rec);
      if ((await openWith(oldK, rec.wrap).catch(() => null)) !== raw) throw new UserError("The owner password was changed elsewhere. Close this and open it again.");
      showBusy(`Removing guest “${g.label}”…`);
      try {
        const master = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
        const newRaw = bytesToB64(new Uint8Array(await crypto.subtle.exportKey("raw", master)));
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const next = { id: randomHex(8), salt: bytesToB64(salt), wrap: await sealWith(await deriveKey(ownerPw, salt), newRaw) };
        const sealed = await sealToRecovery(newRaw).catch(() => null);
        if (sealed) Object.assign(next, sealed);
        const newK = await ownerKey(ownerPw, next);
        const dropped = [];
        next.guests = [];
        for (const o of rec.guests || []) {
          if (o.gid === g.gid) continue;
          const pw = o.pw_o ? await openWith(oldK, o.pw_o).catch(() => null) : null;
          if (!pw) { dropped.push(o.label); continue; }
          const s = crypto.getRandomValues(new Uint8Array(16));
          next.guests.push({ ...o, salt: bytesToB64(s), wrap: await sealWith(await deriveKey(pw, s), newRaw), ...(await sealGuestPassword(newK, pw)) });
        }
        rememberKey(next.id, master, newRaw, { role: "owner" });
        // every page under this lock is re-encrypted from the old key to the new one
        await commitTree(ctx => {
          if (!lockOf(ctx.locks, name)) throw new UserError("This lock was removed by someone else");
          ctx.locks[name] = next;
        }, { busy: `Removing guest “${g.label}”…` });
        forgetKey(rec.id);
        raw = newRaw;
        try {
          const log = (await getJSON(GUESTS_LOG_KEY, {})) || {};
          if (log[g.gid]) { delete log[g.gid]; await putDoc(GUESTS_LOG_KEY, JSON.stringify(log)); }
        } catch {}
        toast(`Removed “${g.label}”${dropped.length ? `. These guests need a new password: ${dropped.join(", ")}` : ""}`, { type: dropped.length ? "warn" : "success", timeout: 6000 });
      } finally { hideBusy(); }
      renderAll();
      render();
    } catch (ex) { toast(errText(ex), { type: "error" }); }
  }
  render();
}

/* Which locks guard a page */
function recordFor(room, tree = S.layout, map = S.locks) {
  const path = locate(tree, isPage(room))?.path || [];
  for (const n of [room, ...[...path].reverse()]) { const r = lockOf(map, n); if (r) return r; }
  return null;
}
/* Every lock on the way to a page, outermost folder first; all must be open to read it */
function chainFor(room, tree = S.layout, map = S.locks) {
  const path = locate(tree, isPage(room))?.path || [];
  const list = path.map(n => ({ name: n, folder: true, record: lockOf(map, n) })).filter(x => x.record);
  const own = lockOf(map, room);
  return own ? [...list, { name: room, folder: false, record: own }] : list;
}
const firstClosed = room => chainFor(room).find(x => !keyCache.has(x.record.id)) || null;
const chainLocked = room => !!firstClosed(room);
const folderClosed = name => { const r = lockOf(S.locks, name); return !!r && !keyCache.has(r.id); };
const lockedAbove = path => path.some(folderClosed);
const hiddenPage = name => lockedAbove(pathOfPage(name));
const lockEntry = name => {
  const record = lockOf(S.locks, name);
  return record ? { name, folder: !S.rooms.includes(name), record } : null;
};

/* Stored content <-> plain text */
async function encodeContent(record, text) {
  if (!record) return text;
  const key = keyCache.get(record.id);
  if (!key) throw new UserError("Unlock this page first. Nothing was changed.");
  return `${LOCK_PREFIX}${record.id}:${await sealWith(key, text)}`;
}
/* Plain text, or null when the lock that sealed it isn't open here (or is missing) */
async function decodeContent(raw, ...maps) {
  if (!isEnc(raw)) return raw;
  const [, id, iv, data] = raw.split(":");
  const record = recordById(id, ...maps);
  const key = record && keyCache.get(record.id);
  if (!key) return null;
  try { return await openWith(key, `${iv}:${data}`); } catch { return null; }
}
const toPlain = (room, raw) => decodeContent(raw);

/* Re-stores a page's text and images under another lock (or as plain text when `to` is null) */
async function recodePage(room, to, ...maps) {
  const [t, i] = await Promise.all([getDoc(room), getDoc("image_" + room)]);
  const [text, imgs] = await Promise.all([decodeContent(t.content, ...maps), decodeContent(i.content, ...maps)]);
  if (text === null || imgs === null) throw new Error("locked");
  const [textOut, imgsOut] = await Promise.all([encodeContent(to, text), encodeContent(to, imgs || "[]")]);
  await Promise.all([
    putDoc(room, textOut),
    putDoc("image_" + room, imgsOut),
    // older versions were sealed with the previous lock (or were plain text), so they go
    putDoc("history_" + room, "").catch(() => {})
  ]);
}
/* Runs task(item) for every item, a few at a time; calls onDone after each one */
async function runLimited(items, limit, task, onDone) {
  const queue = [...items];
  const worker = async () => { while (queue.length) { const item = queue.shift(); await task(item); onDone?.(); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/* Password prompt; "Forgot password?" resets it with the master recovery password.
   Resolves { raw, recovered? } on success or null if cancelled. */
function passwordDialog(entry, { title, message, okLabel = "Unlock", danger = false, step, ownerOnly = false } = {}) {
  const { name, folder, record } = entry;
  return new Promise(resolve => {
    let settled = false, switching = false;
    const finish = v => { if (!settled) { settled = true; resolve(v); } };
    const pw = h("input", { class: "input", type: "password", autocomplete: "off", autofocus: true, placeholder: "Password", "aria-label": "Password" });
    const err = h("div", { class: "field-error hidden" });
    const okBtn = h("button", { class: `btn ${danger ? "danger" : "primary"}`, type: "submit" }, okLabel);
    const canReset = !!(record.wrap && record.mwrap);
    const forgot = canReset
      ? h("button", { class: "link-btn", type: "button", onclick: async () => { switching = true; m.close(); finish(await masterResetDialog(entry)); } }, "Forgot password?")
      : h("span", { class: "hint", style: "font-size:12px;color:var(--muted)", title: record.wrap
          ? "Reset is added automatically the next time it's unlocked with its password, once a master recovery password is set up."
          : "Locks made by an older version can't be reset. After unlocking, use Change password once to enable it." },
          "Can't be reset yet ⓘ");
    const form = h("form", { class: "form" },
      step ? h("div", { class: "hint", style: "margin:-4px 0 8px" }, step) : null,
      h("p", { class: "muted-p", style: "margin-bottom:12px" }, message || `Enter the password for ${folder ? "folder" : "page"} “${pname(name)}”.`),
      h("div", { class: "field" }, pwWrap(pw)), err,
      h("div", { class: "modal-foot", style: "justify-content:space-between;align-items:center" },
        forgot,
        h("span", { style: "display:flex;gap:8px" },
          h("button", { class: "btn ghost", type: "button", onclick: () => m.close() }, "Cancel"), okBtn)));
    pw.addEventListener("input", () => err.classList.add("hidden"));
    form.addEventListener("submit", async e => {
      e.preventDefault();
      if (!pw.value) return;
      okBtn.disabled = true;
      try {
        const typed = pw.value;
        const res = await openWithPassword(record, typed, { ownerOnly });
        rememberKey(record.id, res.key, res.raw, res.role);
        if (res.guest) {
          switching = true;
          m.close();
          if (!(await ensureGuestName(entry, res.guest))) { forgetKey(record.id); finish(null); return; }
          finish({ raw: res.raw, password: typed, role: res.role });
          return;
        }
        ensureMasterWrap(record, res.raw);         // quietly makes this lock resettable
        finish({ raw: res.raw, password: typed, role: res.role });   // before close(): closing reports "cancelled"
        m.close();
      } catch {
        err.textContent = ownerOnly ? "That isn't the owner password." : "Wrong password. Try again.";
        err.classList.remove("hidden");
        shakeEl(m.card);
        pw.select();
      } finally { okBtn.disabled = false; }
    });
    const m = openModal({ title: title || `🔒 ${folder ? "Folder" : "Page"} “${pname(name)}”`, body: form, onClose: () => { if (!switching) finish(null); } });
  });
}
const pwFields = (label = "Password") => [
  { name: "pw", label, type: "password", placeholder: `At least ${PAGE_MIN} characters` },
  { name: "pw2", label: "Repeat password", type: "password" }
];
function checkPw(v, min = PAGE_MIN) {
  if (v.pw.length < min) throw new UserError(`Use at least ${min} characters`);
  if (v.pw !== v.pw2) throw new UserError("The passwords don't match");
}
/* Opens a lock if it isn't open yet; throws when the user cancels */
async function ensureKey(entry) {
  if (keyCache.has(entry.record.id)) return;
  if (!(await passwordDialog(entry))) throw new UserError("Password needed. Nothing was changed.");
}
/* Asks for every closed lock on the way to a page; false if cancelled */
async function openChain(room) {
  const closed = chainFor(room).filter(e => !keyCache.has(e.record.id));
  for (let i = 0; i < closed.length; i++) {
    const step = closed.length > 1 ? `Step ${i + 1} of ${closed.length}` : null;
    if (!(await passwordDialog(closed[i], { step }))) return false;
  }
  return true;
}
/* Deleting or unlocking protected content asks for its password again, even when open (as in app.js) */
async function confirmPassword(entry, opts) {
  const r = await passwordDialog(entry, { ...opts, ownerOnly: true });
  if (!r) throw new UserError("Password needed. Nothing was changed.");
  return r;
}

/* =========================================================
   LAYOUT TREE HELPERS  (format shared with index.html)
========================================================= */
function reconcileLayout(saved, rooms) {
  const placed = new Set();
  const clean = items => (Array.isArray(items) ? items : []).reduce((out, item) => {
    if (typeof item === "string") {
      if (rooms.includes(item) && !placed.has(item)) { placed.add(item); out.push(item); }
    } else if (item && typeof item.folder === "string") {
      out.push({ folder: item.folder, items: clean(item.items) });
    }
    return out;
  }, []);
  const root = clean(saved);
  rooms.forEach(r => { if (!placed.has(r)) root.push(r); });
  return root;
}
const isPage = name => it => it === name;
const isFolder = name => it => typeof it !== "string" && it.folder === name;
function locate(items, pred, path = []) {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (pred(it)) return { arr: items, idx: i, path };
    if (typeof it !== "string") {
      const r = locate(it.items, pred, [...path, it.folder]);
      if (r) return r;
    }
  }
  return null;
}
function removeItem(items, pred) { const l = locate(items, pred); return l ? l.arr.splice(l.idx, 1)[0] : null; }
const findFolder = (items, name) => { const l = locate(items, isFolder(name)); return l ? l.arr[l.idx] : null; };
const allFolderNames = items => items.flatMap(it => typeof it === "string" ? [] : [it.folder, ...allFolderNames(it.items)]);
const allPages = items => items.flatMap(it => typeof it === "string" ? [it] : allPages(it.items));
const countPages = items => items.reduce((n, it) => n + (typeof it === "string" ? 1 : countPages(it.items)), 0);
const pathOfPage = name => locate(S.layout, isPage(name))?.path || [];
const folderPath = name => locate(S.layout, isFolder(name))?.path || [];
/* Folder choices for a "Move to" / "Location" list.
   excludeFolder: a folder being moved (it and everything inside it are left out).
   skip: the place the item is already in ("" = top level), so it isn't offered as a destination. */
function folderOptions(excludeFolder, { skip } = {}) {
  const opts = skip === "" ? [] : [{ value: "", label: "Top level" }];
  const walk = (items, depth) => items.forEach(it => {
    if (typeof it === "string" || it.folder === excludeFolder) return;
    const closed = folderClosed(it.folder);
    if (it.folder !== skip) {
      opts.push({ value: it.folder, label: "   ".repeat(depth) + (lockOf(S.locks, it.folder) ? "🔒 " : "📁 ") + it.folder });
    }
    if (!closed) walk(it.items, depth + 1);
  });
  walk(S.layout, 0);
  return opts;
}
/* "Top level" or the folder's full path, e.g. "Work › Projects" */
const placeLabel = folder => folder ? [...folderPath(folder), folder].join(" › ") : "Top level";

/* ---------- Page names ----------
   A page is stored under its id. Pages made before this change use their name as id;
   new pages get an id like "pg-1a2b3c4d5e" and their name is kept in "__names__".
   So two folders can each have a page called "Notes", but one folder can't have two. */
const pname = id => (S.names && S.names[id]) || id;                  // the name shown for a page id
const nameIn = (ctx, id) => ctx.names[id] || id;
async function getNames() {
  const m = await getJSON(NAMES_KEY, {});
  return m && typeof m === "object" && !Array.isArray(m) ? m : {};
}
function newPageId(rooms) {
  let id;
  do { id = "pg-" + randomHex(5); } while (rooms.includes(id));
  return id;
}
function basicName(name) {
  if (!name) throw new UserError("Enter a name");
  if (name.length > 40) throw new UserError("Keep the name under 40 characters");
  if (name.includes("/")) throw new UserError("Names can't contain /");
}
/* A page name only has to be unique among the pages in the same folder (capital letters ignored) */
function checkPageName(name, ctx, items, exceptId) {
  basicName(name);
  const low = name.toLowerCase();
  const clash = items.find(it => typeof it === "string" && it !== exceptId && nameIn(ctx, it).toLowerCase() === low);
  if (clash) {
    const where = items === ctx.tree ? "at the top level" : "in this folder";
    throw new UserError(`There's already a page called “${nameIn(ctx, clash)}” ${where}. Pick a different name, or put it in another folder.`);
  }
}
/* Folder names stay unique everywhere (folder passwords are kept by folder name) */
function checkFolderName(name, ctx, except) {
  basicName(name);
  const low = name.toLowerCase(), exceptLow = (except || "").toLowerCase();
  if (low === exceptLow) return;
  const folder = allFolderNames(ctx.tree).find(n => n.toLowerCase() === low);
  if (folder) throw new UserError(`There's already a folder called “${folder}”. Pick a different name.`);
  if ([...SIDE_PREFIXES, "__"].some(p => low.startsWith(p))) throw new UserError("Folder names can't start with image_, files_, history_ or __");
  const page = ctx.rooms.find(id => id.toLowerCase() === low);   // older pages are stored under their name
  if (page) throw new UserError(`“${pname(name)}” is used inside the app by an existing page. Pick a different folder name.`);
}
/* The first free name among a folder's pages: "Notes", else "Notes_1", "Notes_2", … */
function freeName(ctx, items, base, exceptId) {
  const taken = new Set(items.filter(it => typeof it === "string" && it !== exceptId).map(it => nameIn(ctx, it).toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let i = 1;
  while (taken.has(`${base}_${i}`.toLowerCase())) i++;
  return `${base}_${i}`;
}
/* After moving a page into items: rename it if that folder already has a page with its name */
function renameIfTaken(ctx, items, id, renamed) {
  const was = nameIn(ctx, id), now = freeName(ctx, items, was, id);
  if (now !== was) { ctx.names[id] = now; renamed.push({ from: was, to: now }); }
}
function renameNotice(renamed, where) {
  if (!renamed.length) return;
  const list = renamed.map(r => `“${r.from}” → “${r.to}”`).join(", ");
  toast(`Renamed ${list}, because ${where} already had a page with that name.`, { type: "warn", timeout: 9000 });
}
function renameKey(map, from, to) {
  if (!hasOwn(map, from) || from === to) return map;
  const next = { ...map, [to]: map[from] };
  delete next[from];
  return next;
}

/* Re-read pages, layout and locks; apply a change; re-encrypt every page whose lock changes.
   All needed passwords are asked for before anything is written (same order as app.js). */
async function commitTree(fn, { busy } = {}) {
  if (isDirty()) await save({ silent: true });
  S.treeBusy = true;
  let moves = [];
  let busyShown = false;
  try {
    const [rooms, layoutDoc, locks, names] = await Promise.all([getRooms(), getDoc(LAYOUT_KEY), getLocks(), getNames()]);
    const base = rooms.length ? rooms : ["default"];
    const oldTree = reconcileLayout(parseJSON(layoutDoc.content, []), base);
    const ctx = { rooms: [...base], tree: structuredClone(oldTree), locks: { ...locks }, names: { ...names } };
    await fn(ctx);
    const newTree = reconcileLayout(ctx.tree, ctx.rooms);
    for (const id of Object.keys(ctx.names)) if (!ctx.rooms.includes(id) || ctx.names[id] === id) delete ctx.names[id];

    for (const room of ctx.rooms) {
      if (!base.includes(room)) continue;          // new or renamed pages keep their stored form
      const from = recordFor(room, oldTree, locks), to = recordFor(room, newTree, ctx.locks);
      if ((from?.id ?? null) !== (to?.id ?? null)) moves.push({ room, from, to });
    }
    const nameOf = rec => Object.keys(locks).find(k => locks[k]?.id === rec.id) || Object.keys(ctx.locks).find(k => ctx.locks[k]?.id === rec.id) || "this item";
    for (const { from, to } of moves) {
      for (const rec of [from, to]) {
        if (rec) await ensureKey({ name: nameOf(rec), folder: !base.includes(nameOf(rec)), record: rec });
      }
    }

    // Every password has been asked for; from here on just wait, so cover the page with a spinner
    if (busy || moves.length) { showBusy(busy || "Updating protected pages…"); busyShown = true; }
    const addsLock = Object.values(ctx.locks).some(r => !Object.values(locks).some(o => o?.id === r?.id));
    const locksChanged = JSON.stringify(ctx.locks) !== JSON.stringify(locks);
    if (JSON.stringify(ctx.names) !== JSON.stringify(names)) await putDoc(NAMES_KEY, JSON.stringify(ctx.names));   // names first, so new pages never show as ids
    if (JSON.stringify(ctx.rooms) !== JSON.stringify(rooms)) await putRooms(ctx.rooms);
    if (JSON.stringify(newTree) !== JSON.stringify(oldTree) || !layoutDoc.content) await putDoc(LAYOUT_KEY, JSON.stringify(newTree));
    if (addsLock) await putDoc(LOCKS_KEY, JSON.stringify(ctx.locks));   // new keys must exist before pages use them
    const failed = [];
    let done = 0;
    if (moves.length > 1) setBusyDetail(`Updating pages… 0 of ${moves.length}`);
    await runLimited(moves, 4, async ({ room, to }) => {
      try { await recodePage(room, to, locks, ctx.locks); } catch { failed.push(room); }
    }, () => { done++; if (moves.length > 1) setBusyDetail(`Updating pages… ${done} of ${moves.length}`); });
    if (locksChanged) await putDoc(LOCKS_KEY, JSON.stringify(ctx.locks));

    S.rooms = ctx.rooms; S.layout = newTree; S.locks = ctx.locks; S.names = ctx.names;
    S.treeSig = JSON.stringify([S.rooms, S.layout, S.names]);
    if (failed.length) toast(`Couldn't re-lock: ${failed.map(pname).join(", ")}. Try again later.`, { type: "error", timeout: 8000 });
  } finally {
    S.treeBusy = false;
    if (busyShown) hideBusy();
  }
  renderTree();
  renderPageHead();
  if (S.room && moves.some(x => x.room === S.room)) await loadText(S.seq);
  return moves;
}

async function mutateMeta(fn) {
  const m = await getJSON(META_KEY, {});
  const meta = m && typeof m === "object" && !Array.isArray(m) ? m : {};
  fn(meta);
  for (const k of Object.keys(meta)) if (!S.rooms.includes(k)) delete meta[k];
  await putDoc(META_KEY, JSON.stringify(meta));
  S.meta = meta;
  renderTree();
  renderPageHead();
}

/* =========================================================
   SIDEBAR TREE
========================================================= */
function renderTree() {
  const tree = $("tree");
  const filter = $("treeFilter").value.trim().toLowerCase();
  const frag = document.createDocumentFragment();
  // Folders are listed before pages at every level (display only; the saved order is unchanged)
  const foldersFirst = items => [...items.filter(it => typeof it !== "string"), ...items.filter(it => typeof it === "string")];
  const build = (items, depth, parent) => {
    for (const it of foldersFirst(items)) {
      if (typeof it === "string") {
        if (!filter || pname(it).toLowerCase().includes(filter)) parent.append(pageRow(it, depth));
        continue;
      }
      const closed = folderClosed(it.folder);       // a locked folder shows nothing inside until unlocked
      const kids = document.createDocumentFragment();
      if (!closed) build(it.items, depth + 1, kids);
      const nameHit = filter && it.folder.toLowerCase().includes(filter);
      if (filter && !kids.childNodes.length && !nameHit) continue;
      const open = !closed && (filter ? true : S.open.has(it.folder));
      parent.append(folderRow(it, depth, open, closed));
      if (open) parent.append(kids);
    }
  };
  build(S.layout, 0, frag);
  if (!frag.childNodes.length) frag.append(h("div", { class: "tree-empty" }, filter ? "No pages match that filter." : "No pages yet."));
  tree.replaceChildren(frag);
  $("pageCount").textContent = S.rooms.length;
  updateBulkBar();
}

function pageRow(name, depth) {
  const exp = S.meta[name]?.expiresAt;
  const guarded = chainFor(name).length > 0;
  const row = h("div", {
    class: "tree-row page" + (name === S.room ? " active" : ""),
    style: `--depth:${depth}`, draggable: true, tabIndex: 0, title: pname(name),
    role: "button", "aria-current": name === S.room ? "page" : null
  },
    S.selecting
      ? h("input", { type: "checkbox", class: "tree-check", checked: S.selected.has(name), tabIndex: -1, "aria-label": `Select ${name}`, onclick: e => e.preventDefault() })
      : h("span", { class: "tree-caret" }),
    h("span", { class: "tree-icon", title: guarded ? (chainLocked(name) ? "Locked" : "Unlocked for this session") : null },
      guarded ? (chainLocked(name) ? "🔒" : "🔓") : "📄"),
    h("span", { class: "tree-name" }, pname(name)),
    exp ? h("span", { class: "tree-badge", title: `Auto-clears in ${timeLeft(exp)}` }, "⏳") : null,
    h("button", {
      class: "tree-more", "aria-label": `Options for ${name}`,
      onclick: e => { e.stopPropagation(); showMenu(e.currentTarget, pageMenu(name)); }
    }, "⋯"));
  if (S.selecting && S.selected.has(name)) row.classList.add("selected");
  const activate = () => { if (S.selecting) toggleSelected(name); else { openRoom(name); closeSidebar(); } };
  row.addEventListener("click", activate);
  row.addEventListener("keydown", e => { if ((e.key === "Enter" || (S.selecting && e.key === " ")) && e.target === row) { e.preventDefault(); activate(); } });
  row.addEventListener("dblclick", e => { e.preventDefault(); renamePage(name); });
  addDragSource(row, { type: "page", name });
  return row;
}

function folderRow(f, depth, open, closed) {
  const locked = !!lockOf(S.locks, f.folder);
  const row = h("div", {
    class: "tree-row folder", style: `--depth:${depth}`, draggable: true, tabIndex: 0,
    role: "button", "aria-expanded": String(open), title: closed ? `${f.folder} — enter password to open` : f.folder
  },
    h("span", { class: `tree-caret ${open ? "open" : ""}` }, "▶"),
    h("span", { class: "tree-icon" }, locked ? (closed ? "🔒" : "🔓") : open ? "📂" : "📁"),
    h("span", { class: "tree-name" }, f.folder),
    h("span", { class: "tree-sub", title: closed ? null : "Pages in this folder" }, closed ? "" : String(countPages(f.items))),
    h("button", {
      class: "tree-more", "aria-label": `Options for folder ${f.folder}`,
      onclick: e => { e.stopPropagation(); showMenu(e.currentTarget, folderMenu(f.folder)); }
    }, "⋯"));
  const toggle = async () => {
    if (closed) {
      if (!(await passwordDialog(lockEntry(f.folder)))) return;
      S.open.add(f.folder);
    } else if (S.open.has(f.folder)) S.open.delete(f.folder);
    else S.open.add(f.folder);
    saveOpen(); renderTree();
    if (S.room && S.locked && !chainLocked(S.room)) loadText(S.seq);
  };
  row.addEventListener("click", toggle);
  row.addEventListener("keydown", e => { if (e.key === "Enter" && e.target === row) toggle(); });
  addDragSource(row, { type: "folder", name: f.folder });
  if (!closed) addDropTarget(row, f.folder);
  return row;
}

/* Drag pages and folders in the sidebar */
function addDragSource(row, payload) {
  row.addEventListener("dragstart", e => {
    S.drag = payload;
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", payload.name);
    row.classList.add("dragging");
    $("rootDrop").classList.remove("hidden");
  });
  row.addEventListener("dragend", () => {
    S.drag = null;
    row.classList.remove("dragging");
    $("rootDrop").classList.add("hidden");
  });
}
function addDropTarget(el, folder) {
  el.addEventListener("dragover", e => { if (!S.drag) return; e.preventDefault(); el.classList.add("drop"); });
  el.addEventListener("dragleave", () => el.classList.remove("drop"));
  el.addEventListener("drop", e => {
    if (!S.drag) return;
    e.preventDefault(); e.stopPropagation();
    el.classList.remove("drop");
    const d = S.drag; S.drag = null;
    $("rootDrop").classList.add("hidden");
    moveItem(d, folder).catch(ex => toast(errText(ex), { type: "error" }));
  });
}

function lockMenuItems(name) {
  const rec = lockOf(S.locks, name);
  const isF = !S.rooms.includes(name);
  const manage = isF ? canManageFolder(name) : canManagePage(name);
  if (!rec) return [{ icon: "🔑", text: "Set password…", disabled: !manage, fn: () => setPassword(name) }];
  const role = roles.get(rec.id);
  if (keyCache.has(rec.id) && role?.role === "guest") {
    return [
      { label: `Guest access · ${role.access === "read" ? "read only" : "can edit"}` },
      { icon: "🔒", text: "Lock now", fn: () => lockNow(name) }
    ];
  }
  return [
    keyCache.has(rec.id) ? { icon: "🔒", text: "Lock now", fn: () => lockNow(name) } : { icon: "🔓", text: "Unlock…", fn: () => unlockItem(name) },
    { icon: "👥", text: "Guest passwords…", disabled: !manage, fn: () => guestDialog(name) },
    { icon: "🔑", text: "Change password…", disabled: !manage, fn: () => changePassword(name) },
    { icon: "🚫", text: "Remove password…", disabled: !manage, fn: () => removePassword(name) }
  ];
}
function pageMenu(name) {
  return [
    { icon: "↗", text: "Open", fn: () => openRoom(name) },
    { icon: "✎", text: "Rename…", disabled: !canManagePage(name), fn: () => renamePage(name) },
    { icon: "📁", text: "Move to…", disabled: !canManagePage(name), fn: () => moveDialog("page", name) },
    { icon: "🔗", text: "Copy share link", fn: async () => { await copyText(shareUrl(name)); toast("Link copied", { type: "success" }); } },
    { icon: "⏳", text: "Auto-clear…", disabled: !canManagePage(name), fn: () => expiryDialog(name) },
    { sep: true },
    ...lockMenuItems(name),
    { sep: true },
    { icon: "🗑", text: "Delete page", danger: true, disabled: S.rooms.length <= 1 || !canManagePage(name), fn: () => deletePage(name) }
  ];
}
function folderMenu(name) {
  const closed = folderClosed(name);
  const manage = canManageFolder(name);
  return [
    { icon: "📄", text: "New page here", disabled: closed || !manage, fn: () => createItem("page", name) },
    { icon: "📁", text: "New folder here", disabled: closed || !manage, fn: () => createItem("folder", name) },
    { sep: true },
    { icon: "✎", text: "Rename…", disabled: !manage, fn: () => renameFolder(name) },
    { icon: "↪", text: "Move to…", disabled: !manage, fn: () => moveDialog("folder", name) },
    { sep: true },
    ...lockMenuItems(name),
    { sep: true },
    { icon: "🗑", text: "Delete folder", danger: true, disabled: !manage, fn: () => deleteFolder(name) }
  ];
}

/* =========================================================
   BULK SELECT  (tick several pages, then move or delete them together)
========================================================= */
const selectablePages = () => S.rooms.filter(r => !hiddenPage(r));
function setSelecting(on) {
  S.selecting = on;
  if (!on) S.selected.clear();
  $("sidebar").classList.toggle("selecting", on);
  $("selectBtn").setAttribute("aria-pressed", String(on));
  $("selectBtn").classList.toggle("lock-on", on);
  renderTree();
}
function toggleSelected(name) {
  if (S.selected.has(name)) S.selected.delete(name); else S.selected.add(name);
  renderTree();
}
function selectAllVisible() {
  const all = selectablePages();
  const everything = all.every(r => S.selected.has(r));
  if (everything) S.selected.clear(); else all.forEach(r => S.selected.add(r));
  renderTree();
}
function updateBulkBar() {
  // drop pages that were deleted, renamed or hidden behind a locked folder
  const ok = new Set(selectablePages());
  for (const n of [...S.selected]) if (!ok.has(n)) S.selected.delete(n);
  const n = S.selected.size;
  $("bulkBar").classList.toggle("hidden", !S.selecting);
  $("bulkCount").textContent = n ? `${n} page${n > 1 ? "s" : ""} selected` : "Tick pages to select them";
  $("bulkAllBtn").textContent = ok.size && [...ok].every(r => S.selected.has(r)) ? "Select none" : "Select all";
  $("bulkMoveBtn").disabled = $("bulkDeleteBtn").disabled = !n;
}

async function bulkMove() {
  const names = [...S.selected];
  if (!names.length) return;
  const blocked = names.filter(n => !canManagePage(n));
  if (blocked.length) return toast(`${OWNER_ONLY} (${blocked.map(pname).join(", ")})`, { type: "warn", timeout: 6000 });
  // where the pages are now, e.g. "Work (2), Top level (1)"
  const from = new Map();
  for (const n of names) { const f = pathOfPage(n).at(-1) || ""; from.set(f, (from.get(f) || 0) + 1); }
  const fromText = [...from].map(([f, c]) => from.size > 1 ? `${placeLabel(f)} (${c})` : placeLabel(f)).join(", ");
  // when they all share one folder, that folder isn't offered as a destination
  const options = folderOptions(null, from.size === 1 ? { skip: [...from.keys()][0] } : {});
  if (!options.length) return toast("There's no other folder to move these pages to.", { type: "info" });
  const shown = names.map(pname);
  const list = shown.length <= 6 ? shown.join(", ") : `${shown.slice(0, 5).join(", ")} and ${shown.length - 5} more`;
  const renamed = [];
  const r = await formDialog({
    title: `Move ${names.length} page${names.length > 1 ? "s" : ""}`,
    note: `Moving from: ${fromText} — ${list}`,
    fields: [{ name: "dest", label: "Move to", type: "select", value: options[0].value, options }],
    okLabel: "Move",
    onSubmit: async v => {
      const dest = v.dest || null;
      if (dest && folderClosed(dest)) await ensureKey(lockEntry(dest));
      // pages that change lock are re-encrypted by commitTree (passwords are asked for first)
      await commitTree(ctx => {
        const target = dest ? findFolder(ctx.tree, dest)?.items : ctx.tree;
        if (!target) throw new UserError("That folder no longer exists");
        for (const name of names) {
          const here = locate(ctx.tree, isPage(name));
          if (!here) continue;                                  // deleted elsewhere meanwhile
          if (here.arr === target) continue;                    // already there
          removeItem(ctx.tree, isPage(name));
          target.push(name);
          renameIfTaken(ctx, target, name, renamed);
        }
      }, { busy: `Moving ${names.length} page${names.length > 1 ? "s" : ""}…` });
    }
  });
  if (!r) return;
  if (r.dest) { S.open.add(r.dest); saveOpen(); }
  setSelecting(false);
  toast(`Moved ${names.length} page${names.length > 1 ? "s" : ""} to ${r.dest ? `“${r.dest}”` : "top level"}`, { type: "success" });
  renameNotice(renamed, r.dest ? `“${r.dest}”` : "the top level");
}

async function bulkDelete() {
  const names = [...S.selected];
  if (!names.length) return;
  const blocked = names.filter(n => !canManagePage(n));
  if (blocked.length) return toast(`${OWNER_ONLY} (${blocked.map(pname).join(", ")})`, { type: "warn", timeout: 6000 });
  if (S.rooms.filter(r => !names.includes(r)).length < 1) return toast("You need to keep at least one page", { type: "warn" });
  const ok = await confirmDialog({
    title: `Delete ${names.length} page${names.length > 1 ? "s" : ""}?`,
    message: `${names.length <= 6 ? names.map(pname).join(", ") : `${names.slice(0, 5).map(pname).join(", ")} and ${names.length - 5} more`} — their text, images, files and history are removed for everyone. This can't be undone.`,
    okLabel: `Delete ${names.length}`, danger: true
  });
  if (!ok) return;
  try {
    // protected pages need their password(s) again, even when open (same rule as app.js)
    await confirmLocksFor(names.flatMap(n => chainFor(n)), `${names.length} page${names.length > 1 ? "s" : ""}`);
    showBusy(`Deleting ${names.length} page${names.length > 1 ? "s" : ""}…`);
    try {
      await commitTree(ctx => {
        for (const name of names) {
          removeItem(ctx.tree, isPage(name));
          delete ctx.locks[name];
        }
        ctx.rooms = ctx.rooms.filter(r => !names.includes(r));
        if (!ctx.rooms.length) throw new UserError("You need to keep at least one page");
      });
      let done = 0;
      await runLimited(names, 4, name => Promise.all(["", ...SIDE_PREFIXES].map(p => putDoc(p + name, p === "image_" ? "[]" : ""))).catch(() => {}),
        () => { done++; setBusyDetail(`Clearing pages… ${done} of ${names.length}`); });
    } finally { hideBusy(); }
    if (names.some(n => S.meta[n])) mutateMeta(m => names.forEach(n => delete m[n])).catch(() => {});
    names.forEach(n => lsDel(NS + "draft:" + n));
    setSelecting(false);
    if (names.includes(S.room)) {
      clearTimeout(S.autosave);
      S.room = null;                       // so nothing is saved back to a deleted page
      await openRoom(S.rooms[0]);
    }
    toast(`Deleted ${names.length} page${names.length > 1 ? "s" : ""}`, { type: "success" });
  } catch (ex) { toast(errText(ex), { type: "error" }); }
}

function closeSidebar() { $("sidebar").classList.remove("open"); $("backdrop").classList.add("hidden"); }
function openSidebar() { $("sidebar").classList.add("open"); $("backdrop").classList.remove("hidden"); }

/* =========================================================
   PASSWORDS  (set / change / remove / lock again — same rules as app.js)
========================================================= */
const lockNote = isF => `Text and images${isF ? " of every page in this folder" : ""} are encrypted in your browser with this password, so the server only stores scrambled data. If it's forgotten, it can be reset with the master recovery password. Other files and old versions in History aren't kept for protected pages.`;

async function setPassword(name) {
  if (!window.crypto?.subtle) return toast("Passwords need the page to be opened over https:// (or localhost).", { type: "error", timeout: 6000 });
  if (lockOf(S.locks, name)) return toast("This already has a password. Use Change password.", { type: "warn" });
  const isF = !S.rooms.includes(name);
  const v = await formDialog({
    title: `🔑 Set a password for “${pname(name)}”`, note: lockNote(isF), noteType: "warn",
    fields: pwFields(), okLabel: "Set password", onSubmit: v => checkPw(v)
  });
  if (!v) return;
  // The first lock offers to create the master recovery password, so it can be reset later
  const busyMsg = `Setting the password for “${pname(name)}”…`;
  showBusy(busyMsg);
  let record = null;
  try {
    try { if (!(await getRecovery())) await masterDialog({ fromSetPassword: true }); } catch {}
    $("busyText").textContent = busyMsg;
    ({ record } = await createLockRecord(v.pw));
    await commitTree(ctx => {
      const exists = isF ? !!findFolder(ctx.tree, name) : ctx.rooms.includes(name);
      if (!exists) throw new UserError("It was renamed or deleted by someone else");
      if (lockOf(ctx.locks, name)) throw new UserError("Someone else just set a password on it");
      ctx.locks[name] = record;
    }, { busy: `Setting the password for “${pname(name)}”…` });
    // Close it straight away, so it shows as locked now instead of only after a refresh
    forgetKey(record.id);
    afterLock();
    toast(`🔒 “${pname(name)}” is now password protected and locked${record.mwrap ? "" : " (no master reset)"}`, { type: "success" });
  } catch (ex) {
    if (record) forgetKey(record.id);
    toast(errText(ex), { type: "error" });
  } finally { hideBusy(); }
}

async function changePassword(name) {
  const entry = lockEntry(name);
  if (!entry) return;
  const cur = await passwordDialog(entry, { title: "Current password", message: `Enter the current owner password for “${pname(name)}”.`, okLabel: "Continue", ownerOnly: true });
  if (!cur || cur.recovered) { renderAll(); return; }     // the master reset already asked for a new password
  const v = await formDialog({
    title: `New password for “${pname(name)}”`, fields: pwFields("New password"), okLabel: "Change password",
    onSubmit: async v => {
      checkPw(v);
      if (entry.record.wrap) await saveLockRecord(entry.record.id, r => rewrapOwner(r, cur.password, v.pw, cur.raw));
    }
  });
  if (!v) return;
  if (!entry.record.wrap) {
    // Lock from an older version: move the content under a new lock, which can be reset with the master password
    const { record } = await createLockRecord(v.pw);
    try {
      await commitTree(ctx => {
        if (!lockOf(ctx.locks, name)) throw new UserError("This lock was removed by someone else");
        ctx.locks[name] = record;
      }, { busy: `Changing the password for “${pname(name)}”…` });
    } catch (ex) { return toast(errText(ex), { type: "error" }); }
  }
  renderAll();
  toast("Password changed", { type: "success" });
}

async function removePassword(name) {
  const entry = lockEntry(name);
  if (!entry) return;
  if (!(await passwordDialog(entry, { title: "Current password", message: `Enter the owner password for “${pname(name)}” to remove it. Its guest passwords stop working too.`, okLabel: "Continue", ownerOnly: true }))) return;
  const ok = await confirmDialog({
    title: `Remove the password from “${pname(name)}”?`,
    message: "Its text and images will be stored as plain text again, readable by anyone with the link.",
    okLabel: "Remove password", danger: true
  });
  if (!ok) return;
  showBusy(`Removing the password from “${pname(name)}”…`);
  try {
    await commitTree(ctx => { delete ctx.locks[name]; }, { busy: `Removing the password from “${pname(name)}”…` });
    forgetKey(entry.record.id);
    renderAll();
    toast("Password removed", { type: "success" });
  } catch (ex) { toast(errText(ex), { type: "error" }); }
  finally { hideBusy(); }
}

async function unlockItem(name) {
  const entry = lockEntry(name);
  if (!entry || !(await passwordDialog(entry))) return;
  S.open.add(name); saveOpen();
  renderTree();
  if (S.room && S.locked && !chainLocked(S.room)) await loadText(S.seq);
}
async function lockNow(name) {
  const rec = lockOf(S.locks, name);
  if (!rec) return;
  if (isDirty()) await save({ silent: true });
  forgetKey(rec.id);
  afterLock();
  toast(`🔒 “${pname(name)}” locked`);
}
async function lockEverything() {
  if (isDirty()) await save({ silent: true });
  keyCache.clear(); rawCache.clear(); roles.clear();
  afterLock();
  toast("🔒 Everything is locked again");
}
/* If the open page is locked now, hide its content until the password is entered again */
function afterLock() {
  S.contentCache.clear();
  if (S.room && chainLocked(S.room)) {
    clearTimeout(S.autosave);
    Object.assign(S, { locked: true, serverPlain: "", remoteRaw: null, remotePlain: null });
    editor.value = "";
    clearDraft(S.room);
    clearBanner("conflict");
    S.images = []; S.files = []; S.filesLoaded = false;
    renderFiles();
  }
  renderAll();
}

/* =========================================================
   PAGE & FOLDER OPERATIONS
========================================================= */
async function createItem(kind, parent) {
  const isFolderKind = kind === "folder";
  const here = parent !== undefined ? parent : (S.room ? pathOfPage(S.room).at(-1) || "" : "");
  const r = await formDialog({
    title: isFolderKind ? "New folder" : "New page",
    fields: [
      { name: "name", label: "Name", placeholder: isFolderKind ? "e.g. Projects" : "e.g. Meeting notes", maxLength: 40 },
      { name: "parent", label: "Location", type: "select", value: folderClosed(here) ? "" : here || "", options: folderOptions() }
    ],
    okLabel: "Create",
    onSubmit: async v => {
      if (v.parent && folderClosed(v.parent)) await ensureKey(lockEntry(v.parent));
      if (v.parent) assertManageFolder(v.parent);
      await commitTree(ctx => {
        const target = v.parent ? findFolder(ctx.tree, v.parent)?.items : ctx.tree;
        if (!target) throw new UserError("That folder no longer exists");
        if (isFolderKind) {
          checkFolderName(v.name, ctx);
          target.push({ folder: v.name, items: [] });
        } else {
          checkPageName(v.name, ctx, target);       // only pages in the same folder must have different names
          const id = newPageId(ctx.rooms);
          target.push(id);
          ctx.rooms.push(id);
          ctx.names[id] = v.name;
          v.id = id;
        }
      });
    }
  });
  if (!r) return;
  if (r.parent) S.open.add(r.parent);
  if (isFolderKind) { S.open.add(r.name); saveOpen(); renderTree(); toast(`Folder “${r.name}” created`, { type: "success" }); }
  else {
    saveOpen();
    await openRoom(r.id);
    if (S.mode !== "text") await setMode("text");
    toast(`Page “${r.name}” created`, { type: "success" });
    editor.focus();
  }
}

async function copyKey(from, to) {
  const d = await getDoc(from);
  if (d.content) await putDoc(to, d.content, d.by || userName(), d.at || new Date().toISOString());
  return !!d.content;
}

async function renamePage(id) {
  if (!canManagePage(id)) return toast(OWNER_ONLY, { type: "warn" });
  const oldName = pname(id);
  // renaming only changes the name shown; the page's data stays where it is
  const r = await formDialog({
    title: "Rename page",
    fields: [{ name: "name", label: "New name", value: oldName, maxLength: 40 }],
    okLabel: "Rename",
    onSubmit: async v => {
      if (v.name === oldName) return;
      await commitTree(ctx => {
        const l = locate(ctx.tree, isPage(id));
        if (!l) throw new UserError("This page was deleted by someone else");
        checkPageName(v.name, ctx, l.arr, id);
        ctx.names[id] = v.name;
      });
    }
  });
  if (!r || r.name === oldName) return;
  renderTree(); renderPageHead();
  toast(`Renamed to “${r.name}”`, { type: "success" });
}

async function renameFolder(old) {
  if (!canManageFolder(old)) return toast(OWNER_ONLY, { type: "warn" });
  const r = await formDialog({
    title: "Rename folder",
    fields: [{ name: "name", label: "New name", value: old, maxLength: 40 }],
    okLabel: "Rename",
    onSubmit: async v => {
      if (v.name === old) return;
      await commitTree(ctx => {
        checkFolderName(v.name, ctx, old);
        const f = findFolder(ctx.tree, old);
        if (!f) throw new UserError("This folder no longer exists");
        f.folder = v.name;
        ctx.locks = renameKey(ctx.locks, old, v.name);
      });
    }
  });
  if (!r || r.name === old) return;
  if (S.open.delete(old)) { S.open.add(r.name); saveOpen(); renderTree(); }
  toast(`Folder renamed to “${r.name}”`, { type: "success" });
}

function folderContains(ancestor, name) {
  const f = findFolder(S.layout, ancestor);
  return !!f && allFolderNames(f.items).includes(name);
}
/* Moving can put pages under a different lock; commitTree re-encrypts them (asking for passwords first) */
async function moveItem({ type, name }, dest) {
  if (type === "page" ? !canManagePage(name) : !canManageFolder(name)) throw new UserError(OWNER_ONLY);
  if (dest && !canManageFolder(dest)) throw new UserError(OWNER_ONLY);
  if (type === "folder" && dest && (dest === name || folderContains(name, dest))) {
    throw new UserError("A folder can't be moved inside itself");
  }
  const current = type === "page" ? pathOfPage(name).at(-1) || null : (folderPath(name).at(-1) || null);
  if ((current || null) === (dest || null)) return;
  const label = type === "page" ? pname(name) : name;
  const renamed = [];
  await commitTree(ctx => {
    const item = removeItem(ctx.tree, type === "page" ? isPage(name) : isFolder(name));
    if (!item) throw new UserError("It was already moved or deleted");
    const target = dest ? findFolder(ctx.tree, dest)?.items : ctx.tree;
    if (!target) throw new UserError("That folder no longer exists");
    target.push(item);
    if (type === "page") renameIfTaken(ctx, target, name, renamed);   // "Notes" → "Notes_1" if the folder has one
  });
  if (dest) { S.open.add(dest); saveOpen(); renderTree(); }
  toast(`Moved “${label}” to ${dest ? `“${dest}”` : "top level"}`, { type: "success" });
  renameNotice(renamed, dest ? `“${dest}”` : "the top level");
}
async function moveDialog(type, name) {
  if (type === "page" ? !canManagePage(name) : !canManageFolder(name)) return toast(OWNER_ONLY, { type: "warn" });
  const current = type === "page" ? pathOfPage(name).at(-1) || "" : (folderPath(name).at(-1) || "");
  const exclude = type === "folder" ? name : null;
  // the place it's already in isn't offered; it's shown as "Moving from" instead
  const options = folderOptions(exclude, { skip: current });
  if (!options.length) return toast(`There's no other folder to move “${pname(name)}” to.`, { type: "info" });
  await formDialog({
    title: `Move “${pname(name)}”`,
    note: `Moving from: ${placeLabel(current)}`,
    fields: [{ name: "dest", label: "Move to", type: "select", value: options[0].value, options }],
    okLabel: "Move",
    onSubmit: v => moveItem({ type, name }, v.dest || null)
  });
}

/* Deleting protected content asks for each password that guards it, even when already open */
async function confirmLocksFor(entries, what) {
  const seen = new Set();
  for (const e of entries) {
    if (!e || seen.has(e.record.id)) continue;
    seen.add(e.record.id);
    await confirmPassword(e, { title: "Confirm delete", message: `Enter the password for ${e.folder ? "folder" : "page"} “${pname(e.name)}” to delete ${what}.`, okLabel: "Delete", danger: true });
  }
}

async function deletePage(name) {
  if (!canManagePage(name)) return toast(OWNER_ONLY, { type: "warn" });
  const shownName = pname(name);
  if (S.rooms.length <= 1) return toast("You can't delete the only page", { type: "warn" });
  const ok = await confirmDialog({
    title: `Delete “${pname(name)}”?`,
    message: "Its text, images, files and version history are removed for everyone. This can't be undone.",
    okLabel: "Delete page", danger: true
  });
  if (!ok) return;
  try {
    await confirmLocksFor(chainFor(name), `“${pname(name)}”`);
    await commitTree(ctx => {
      removeItem(ctx.tree, isPage(name));
      ctx.rooms = ctx.rooms.filter(r => r !== name);
      if (!ctx.rooms.length) throw new UserError("You can't delete the only page");
      delete ctx.locks[name];
    });
    await Promise.all(["", ...SIDE_PREFIXES].map(p => putDoc(p + name, p === "image_" ? "[]" : ""))).catch(() => {});
    if (S.meta[name]) mutateMeta(m => delete m[name]).catch(() => {});
    lsDel(NS + "draft:" + name);
    if (S.room === name) {
      clearTimeout(S.autosave);
      S.room = null;                       // so nothing is saved back to the deleted page
      await openRoom(S.rooms[0]);
    }
    toast(`Deleted “${shownName}”`, { type: "success" });
  } catch (ex) { toast(errText(ex), { type: "error" }); }
}

async function deleteFolder(name) {
  if (!canManageFolder(name)) return toast(OWNER_ONLY, { type: "warn" });
  const f = findFolder(S.layout, name);
  const n = f ? countPages(f.items) : 0;
  const parent = folderPath(name).at(-1);
  const ok = await confirmDialog({
    title: `Delete folder “${pname(name)}”?`,
    message: n ? `The ${n} page${n > 1 ? "s" : ""} inside will move to ${parent ? `“${parent}”` : "the top level"}. No pages are deleted.` : "The folder is empty.",
    okLabel: "Delete folder", danger: true
  });
  if (!ok) return;
  try {
    await confirmLocksFor([lockEntry(name), ...(f ? allPages(f.items).flatMap(p => chainFor(p)) : [])], `folder “${pname(name)}”`);
    const renamed = [];
    await commitTree(ctx => {
      const l = locate(ctx.tree, isFolder(name));
      if (!l) return;
      const moved = l.arr[l.idx].items;
      l.arr.splice(l.idx, 1, ...moved);
      for (const it of moved) if (typeof it === "string") renameIfTaken(ctx, l.arr, it, renamed);
      delete ctx.locks[name];
    });
    S.open.delete(name); saveOpen();
    toast(`Folder “${pname(name)}” deleted`, { type: "success" });
    renameNotice(renamed, parent ? `“${parent}”` : "the top level");
  } catch (ex) { toast(errText(ex), { type: "error" }); }
}

/* =========================================================
   AUTO-CLEAR (expiring pages)
========================================================= */
const isExpired = room => { const e = S.meta[room]?.expiresAt; return !!e && Date.parse(e) <= Date.now(); };
async function expireRoom(room) {
  if (S.expiring.has(room)) return false;
  S.expiring.add(room);
  try {
    const m = await getJSON(META_KEY, {});
    const exp = m?.[room]?.expiresAt;
    if (!exp || Date.parse(exp) > Date.now()) return false;
    await Promise.all(["", ...SIDE_PREFIXES].map(p => putDoc(p + room, p === "image_" ? "[]" : "")));
    delete m[room];
    await putDoc(META_KEY, JSON.stringify(m));
    S.meta = m;
    lsDel(NS + "draft:" + room);
    return true;
  } catch { return false; }
  finally { S.expiring.delete(room); }
}
async function sweepExpired() {
  for (const room of Object.keys(S.meta)) {
    if (room === S.room || !isExpired(room)) continue;
    await expireRoom(room);
  }
  if (S.room && isExpired(S.room) && await expireRoom(S.room)) {
    toast(`“${pname(S.room)}” reached its auto-clear time and was cleared`, { type: "warn" });
    await loadText(S.seq);
    if (S.mode === "files") await loadFiles(S.seq);
  }
  renderTree(); renderPageHead();
}
async function expiryDialog(room = S.room) {
  if (!canManagePage(room)) return toast(OWNER_ONLY, { type: "warn" });
  const exp = S.meta[room]?.expiresAt;
  await formDialog({
    title: `Auto-clear “${pname(room)}”`,
    note: exp
      ? `Currently set to clear in ${timeLeft(exp)} (${new Date(exp).toLocaleString()}).`
      : "Good for passwords or one-time content. The page itself stays; its contents are wiped.",
    fields: [{
      name: "after", label: "Clear this page's text, images and files after", type: "select", value: "",
      options: [
        { value: "", label: exp ? "Keep current timer" : "Never" },
        { value: "3600000", label: "1 hour" }, { value: "86400000", label: "1 day" },
        { value: "604800000", label: "7 days" }, { value: "2592000000", label: "30 days" },
        ...(exp ? [{ value: "off", label: "Turn off auto-clear" }] : [])
      ]
    }],
    okLabel: "Save",
    onSubmit: async v => {
      if (!v.after) return;
      await mutateMeta(m => {
        if (v.after === "off") delete m[room];
        else m[room] = { ...(m[room] || {}), expiresAt: new Date(Date.now() + Number(v.after)).toISOString(), setBy: userName() };
      });
      toast(v.after === "off" ? "Auto-clear turned off" : `“${pname(room)}” will clear in ${timeLeft(S.meta[room].expiresAt)}`, { type: "success" });
    }
  });
}

/* =========================================================
   OPEN / LOAD A PAGE
========================================================= */
/* ?page=<name> opens a page directly (same as index.html; ?room= also works) */
function shareUrl(room) {
  const u = new URL(location.href);
  u.search = ""; u.hash = "";
  if (MOCK) u.searchParams.set("mock", "1");
  u.searchParams.set("page", room);
  return u.toString();
}
function updateUrl() { try { history.replaceState(null, "", shareUrl(S.room)); } catch {} }
const isProtected = room => !!recordFor(room);

/* Save the page being left. Returns false if the user chose to stay. */
async function leaveCurrent() {
  clearTimeout(S.autosave);
  if (!isDirty()) return true;
  if (await save({ silent: true })) return true;
  if (!isProtected(S.room)) { toast("Couldn't save yet. Your edits are kept as a draft on this device.", { type: "warn", timeout: 5000 }); return true; }
  return confirmDialog({
    title: "Leave without saving?",
    message: "Your latest edits to this protected page couldn't be saved, and protected pages don't keep drafts on this device.",
    okLabel: "Leave and discard", danger: true
  });
}

function resetPageState() {
  clearTimeout(S.autosave); clearTimeout(S.retryTimer);
  Object.assign(S, {
    serverRaw: "", serverPlain: "", serverBy: null, serverAt: null,
    remoteRaw: null, remotePlain: null, remoteBy: null, remoteAt: null,
    encrypted: false, locked: false, saveState: "saved", forceSnap: false,
    images: [], files: [], imagesRaw: "", filesRaw: "", filesLoaded: false, filesError: false
  });
  clearAllBanners();
  S.presenceText = "";
  $("filesCount").textContent = "";
}

async function openRoom(name, { force = false } = {}) {
  if (!name || (name === S.room && !force)) return;
  if (S.room && S.room !== name && !(await leaveCurrent())) return;
  if (S.room !== name) clearEditing();
  const seq = ++S.seq;
  S.room = name;
  lsSet(NS + "last-room", name);
  resetPageState();
  pathOfPage(name).forEach(f => S.open.add(f)); saveOpen();
  updateUrl(); renderTree(); renderPageHead(); updateViews();
  await loadText(seq);
  if (seq === S.seq && S.mode === "files") await loadFiles(seq);
}

function showState(kind, message, retry) {
  const card = h("div", { class: "screen-card" },
    kind === "loading" ? h("div", { class: "spinner" }) : h("div", { class: "screen-icon" }, kind === "error" ? "⚠️" : "ℹ️"),
    kind === "error" ? h("h3", {}, "Something went wrong") : null,
    h("p", {}, message),
    retry ? h("button", { class: "btn primary", onclick: retry }, "Try again") : null);
  $("stateScreen").replaceChildren(card);
  $("stateScreen").classList.remove("hidden");
}
const hideState = () => $("stateScreen").classList.add("hidden");

/* Decode, refreshing the lock list once if the content uses a lock we haven't seen yet */
async function decodeFresh(raw) {
  let plain = await decodeContent(raw);
  if (plain === null && isEnc(raw) && !recordById(raw.split(":")[1])) {
    try { S.locks = await getLocks(); } catch {}
    plain = await decodeContent(raw);
  }
  return plain;
}

async function loadText(seq = S.seq) {
  const room = S.room;
  S.loading = true;
  editor.disabled = true;
  if (S.mode !== "files") showState("loading", "Loading page…");
  updateStatus();
  let d;
  try {
    const pre = S.prefetch?.room === room ? await S.prefetch.promise : null;   // fetched during startup
    S.prefetch = null;
    d = pre || await getDoc(room);
    setOnline(true);
  }
  catch {
    if (seq !== S.seq) return;
    setOnline(false);
    showState("error", "Couldn't load this page. Check your connection.", () => loadText(S.seq));
    return;
  }
  if (seq !== S.seq) return;
  if (isExpired(room) && await expireRoom(room)) {
    d = { content: "", by: null, at: null };
    toast("This page reached its auto-clear time and was cleared", { type: "warn" });
  }
  S.serverRaw = d.content; S.serverBy = d.by; S.serverAt = d.at;
  S.encrypted = isProtected(room) || isEnc(d.content);
  const plain = chainLocked(room) ? null : await decodeFresh(d.content);
  if (seq !== S.seq) return;
  S.loading = false;
  hideState();
  if (plain === null) {
    S.locked = true; S.serverPlain = ""; editor.value = "";
  } else {
    S.locked = false; S.serverPlain = plain; editor.value = plain;
    editor.disabled = false;
    checkDraft();
  }
  editor.scrollTop = 0;
  renderAll();
  if (S.locked && S.mode !== "files") setTimeout(() => $("unlockInput").focus(), 50);
}

/* =========================================================
   AUTOMATIC MERGE  (two devices edited the same page)
   Three-way, line by line: base = the text both started from, mine = this
   device, theirs = the version saved elsewhere. Changes to different lines are
   combined; if both changed the same lines differently, nothing is merged and
   the conflict banner asks which to keep (the other one goes to History).
========================================================= */
/* Differences from a to b as hunks: a[start, end) is replaced by `lines` (null if too big to compare) */
function diffHunks(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf), B = b.slice(pre, b.length - suf);
  if (!A.length && !B.length) return [];
  if (!A.length || !B.length) return [{ start: pre, end: pre + A.length, lines: B }];
  const n = A.length, m = B.length;
  if (n * m > 4e6) return null;                       // very large rewrites: don't guess
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));   // longest common subsequence
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const hunks = [];
  let i = 0, j = 0, open = null;
  const close = (ai, bj) => { if (open) { hunks.push({ start: pre + open.i, end: pre + ai, lines: B.slice(open.j, bj) }); open = null; } };
  while (i < n && j < m) {
    if (A[i] === B[j]) { close(i, j); i++; j++; }
    else { if (!open) open = { i, j }; if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++; }
  }
  if ((i < n || j < m) && !open) open = { i, j };
  close(n, m);
  return hunks;
}
/* Combined text, or null when both sides changed the same lines differently */
function merge3(base, mine, theirs) {
  if (mine === theirs) return mine;
  if (base === mine) return theirs;
  if (base === theirs) return mine;
  const B = base.split("\n");
  const hm = diffHunks(B, mine.split("\n")), ht = diffHunks(B, theirs.split("\n"));
  if (!hm || !ht) return null;
  const all = [...hm.map(x => ({ ...x, side: "m" })), ...ht.map(x => ({ ...x, side: "t" }))]
    .sort((x, y) => x.start - y.start || x.end - y.end);
  const isIns = x => x.start === x.end;
  const touches = (x, y) => (x.start < y.end && y.start < x.end) || x.start === y.start ||
    (isIns(x) && x.start > y.start && x.start < y.end) || (isIns(y) && y.start > x.start && y.start < x.end);
  const groups = [];
  for (const hk of all) {
    const g = groups[groups.length - 1];
    if (g && g.items.some(o => touches(o, hk))) { g.items.push(hk); g.end = Math.max(g.end, hk.end); }
    else groups.push({ start: hk.start, end: hk.end, items: [hk] });
  }
  const render = (g, items) => {
    const out = []; let p = g.start;
    for (const x of items) { out.push(...B.slice(p, x.start), ...x.lines); p = x.end; }
    out.push(...B.slice(p, g.end));
    return out;
  };
  const result = []; let pos = 0;
  for (const g of groups) {
    let lines;
    if (new Set(g.items.map(x => x.side)).size === 1) lines = render(g, g.items);
    else {
      const a = render(g, g.items.filter(x => x.side === "m")), b = render(g, g.items.filter(x => x.side === "t"));
      if (a.length !== b.length || a.some((l, k) => l !== b[k])) return null;   // same lines, different edits
      lines = a;
    }
    result.push(...B.slice(pos, g.start), ...lines);
    pos = g.end;
  }
  result.push(...B.slice(pos));
  return result.join("\n");
}
/* Someone else saved while you were typing: combine both when they changed different lines.
   On success the editor holds the merged text and their version becomes the new base. */
function mergeRemote() {
  if (S.remoteRaw === null || S.remotePlain === null) return null;
  const merged = merge3(S.serverPlain, editor.value, S.remotePlain);
  if (merged === null) return null;
  const who = S.remoteBy || "another device";
  Object.assign(S, { serverRaw: S.remoteRaw, serverPlain: S.remotePlain, serverBy: S.remoteBy, serverAt: S.remoteAt, remoteRaw: null, remotePlain: null });
  if (editor.value !== merged) setEditorValueKeepCursor(merged);
  clearBanner("conflict");
  if (merged !== S.serverPlain) toast(`Merged ${who}'s changes with yours`, { type: "success", timeout: 4000 });
  return merged;
}

/* =========================================================
   SAVING
========================================================= */
const isDirty = () => !!S.room && !S.loading && !S.locked && editor.value !== S.serverPlain;
const canEdit = () => !!S.room && !S.loading && !S.locked && canWrite(S.room);

async function save({ silent = false, force = false, reason = null } = {}) {
  clearTimeout(S.autosave); clearTimeout(S.retryTimer);
  if (!canEdit() || editor.value === S.serverPlain) { updateStatus(); return true; }
  if (S.remoteRaw !== null && !force && mergeRemote() === null) { showConflict(); return false; }
  if (S.saving) { await sleep(200); return save({ silent, force, reason }); }

  const room = S.room, seq = S.seq;
  const t0 = performance.now();
  S.saving = true; S.saveGen++;
  setSaveState("saving");
  try {
    // Check the server first, so a change someone made since our last poll is never overwritten silently
    const latest = await getDoc(room);
    if (seq !== S.seq) { S.saving = false; return false; }
    const echo = S.recentOld.some(x => x.until > Date.now() && x.raw === latest.content);
    if (latest.content !== S.serverRaw && latest.content !== S.remoteRaw && !echo) {
      Object.assign(S, { remoteRaw: latest.content, remotePlain: await decodeFresh(latest.content), remoteBy: latest.by, remoteAt: latest.at });
      if (!force && mergeRemote() === null) {
        S.saving = false;
        setSaveState("saved");
        showConflict();
        return false;
      }
    }
    const plain = editor.value;                 // includes anything merged just now
    const raw = await encodeContent(recordFor(room), plain);
    const snap = takeSnapshot(room, reason);    // the version being replaced, if one is due
    const replaced = S.remoteRaw ?? S.serverRaw;
    const at = await putDoc(room, raw, editorName(room));
    S.lastSaveMs = Math.round(performance.now() - t0);
    setOnline(true);
    if (snap) pushHistory(room, snap).catch(() => {});   // after the save, in the background, so it never slows it down
    S.recentOld = [...S.recentOld.filter(x => x.until > Date.now()), { raw: replaced, until: Date.now() + 60000 }];
    if (seq === S.seq) {
      Object.assign(S, { serverRaw: raw, serverPlain: plain, serverBy: editorName(room), serverAt: at, remoteRaw: null, remotePlain: null, encrypted: isEnc(raw) });
      clearBanner("conflict");
      if (editor.value === plain) clearDraft(room); else saveDraft();
      S.contentCache.delete(room);
    }
    S.saving = false;
    setSaveState("saved");
    $("saveState").title = `Last save took ${(S.lastSaveMs / 1000).toFixed(1)} s`;
    return true;
  } catch (ex) {
    S.saving = false;
    if (!(ex instanceof UserError)) setOnline(false);
    setSaveState("error");
    if (!silent) toast(ex instanceof UserError ? ex.message : "Couldn't save. Your edits are kept on this device and will retry.", { type: "error" });
    S.retryTimer = setTimeout(() => { if (S.remoteRaw === null) save({ silent: true }); }, 8000);
    return false;
  }
}
function scheduleSave() {
  clearTimeout(S.autosave);
  S.autosave = setTimeout(() => { if (S.remoteRaw === null) save({ silent: true }); }, AUTOSAVE_DELAY);
}
const savedTime = () => (S.serverAt ? new Date(S.serverAt) : new Date()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const saveTook = () => S.lastSaveMs ? ` · took ${(S.lastSaveMs / 1000).toFixed(1)} s` : "";
async function manualSave() {
  if (S.locked) return toast("Unlock the page first", { type: "warn" });
  if (!isDirty()) {
    // autosave already did it: still confirm, so it's clear the text is safe on the server
    flashSaveButton();
    return toast(`✓ Everything is saved (last saved ${savedTime()}${saveTook()})`, { type: "success", timeout: 3000 });
  }
  if (await save({ force: S.remoteRaw !== null ? false : true })) {
    toast(`✓ Saved at ${savedTime()}${saveTook()}`, { type: "success", timeout: 3000 });
  }
}

/* The Save button itself shows what's happening: "Saving…", then a green "✓ Saved" */
let saveBtnTimer = null;
function flashSaveButton() {
  const btn = $("saveBtn");
  clearTimeout(saveBtnTimer);
  btn.classList.remove("saving", "failed");
  btn.classList.add("saved");
  btn.textContent = "✓ Saved";
  saveBtnTimer = setTimeout(() => { btn.classList.remove("saved"); btn.textContent = "Save"; }, 2200);
}
function showSaveButtonState(state) {
  const btn = $("saveBtn");
  if (state === "saving") {
    clearTimeout(saveBtnTimer);
    btn.classList.remove("saved", "failed");
    btn.classList.add("saving");
    btn.textContent = "Saving…";
  } else if (state === "error") {
    clearTimeout(saveBtnTimer);
    btn.classList.remove("saved", "saving");
    btn.classList.add("failed");
    btn.textContent = "Retry save";
  } else if (state === "saved" && btn.classList.contains("saving")) {
    flashSaveButton();
  }
}

/* =========================================================
   VERSION HISTORY  (protected pages keep encrypted versions only)
========================================================= */
async function pushHistory(room, entry) {
  const list = parseArr((await getDoc("history_" + room)).content);
  if (list.length && list[list.length - 1].content === entry.content) return;
  list.push(entry);
  while (list.length > HISTORY_LIMIT) list.shift();
  while (list.length > 1 && JSON.stringify(list).length > HISTORY_MAX_BYTES) list.shift();
  await putDoc("history_" + room, JSON.stringify(list));
}
/* The version a save is about to replace, when one is due (every 10 minutes, or always for
   clear / restore / overwrite). Protected pages only ever keep the encrypted form. */
function takeSnapshot(room, reason) {
  if (S.meta[room]?.expiresAt) return null;                 // auto-clearing pages keep no history
  const theirs = S.remoteRaw !== null;
  const raw = theirs ? S.remoteRaw : S.serverRaw;
  if (!raw || isProtected(room) !== isEnc(raw)) return null; // never a readable copy of a protected page
  if (!reason && !S.forceSnap && Date.now() - (S.lastSnap[room] || 0) < SNAPSHOT_EVERY) return null;
  S.forceSnap = false;
  S.lastSnap[room] = Date.now();
  return {
    content: raw,
    by: (theirs ? S.remoteBy : S.serverBy) || "Unknown",
    at: (theirs ? S.remoteAt : S.serverAt) || new Date().toISOString(),
    reason: reason || "auto"
  };
}

/* =========================================================
   "ALSO EDITING ON …"  (who else is typing on this page right now)
   "__presence__" = { deviceId: { room, name, device, at } }, written at most
   every 45 s while typing; entries older than 2 minutes are ignored.
========================================================= */
const PRESENCE_KEY = "__presence__";
const PRESENCE_EVERY = 45000, PRESENCE_FRESH = 120000;
const DEVICE_ID = lsGet(NS + "device-id") || (() => { const id = randomHex(6); lsSet(NS + "device-id", id); return id; })();
const deviceLabel = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android phone"
    : /Macintosh/.test(ua) ? "Mac" : /Windows/.test(ua) ? "Windows PC" : /Linux/.test(ua) ? "Linux PC" : "browser";
};
let presenceSent = 0, presenceRoom = null;
async function writePresence(room) {
  try {
    const map = (await getJSON(PRESENCE_KEY, {})) || {};
    const now = Date.now();
    for (const [id, p] of Object.entries(map)) if (!p || now - Date.parse(p.at) > 5 * 60000) delete map[id];
    if (room) map[DEVICE_ID] = { room, name: editorName(room), device: deviceLabel(), at: new Date().toISOString() };
    else delete map[DEVICE_ID];
    await putDoc(PRESENCE_KEY, JSON.stringify(map));
  } catch {}
}
function markEditing() {
  if (!S.room || Date.now() - presenceSent < PRESENCE_EVERY) return;
  presenceSent = Date.now();
  presenceRoom = S.room;
  writePresence(S.room);
}
/* Leaving a page you were just typing in: take your name off it */
function clearEditing() {
  if (presenceRoom && Date.now() - presenceSent < PRESENCE_FRESH) writePresence(null);
  presenceRoom = null; presenceSent = 0;
}
async function checkPresence() {
  if (!S.room || S.locked) return clearBanner("presence");
  let map;
  try { map = (await getJSON(PRESENCE_KEY, {})) || {}; } catch { return; }
  const now = Date.now();
  const others = Object.entries(map)
    .filter(([id, p]) => id !== DEVICE_ID && p && p.room === S.room && now - Date.parse(p.at) < PRESENCE_FRESH)
    .map(([, p]) => `${p.name}${p.device ? ` on ${p.device}` : ""}`);
  const text = others.length
    ? `✎ Also being edited by ${others.join(", ")}. Changes to different lines are merged automatically.`
    : "";
  if (text === S.presenceText) return;
  S.presenceText = text;
  if (text) setBanner("presence", { type: "info", text }); else clearBanner("presence");
}

async function openHistory() {
  if (!S.room) return;
  const room = S.room;
  const prot = isProtected(room);
  const list = h("div", { class: "h-list" }, h("div", { class: "p-empty" }, "Loading…"));
  const pre = h("pre", {}, "Pick a version on the left.");
  const info = h("span", {}, "");
  const restoreBtn = h("button", { class: "btn primary sm", disabled: true }, "Restore this version");
  const copyBtn = h("button", { class: "btn sm", disabled: true }, "Copy");
  const snapBtn = h("button", { class: "btn sm" }, "＋ Save current version");
  const wipeBtn = h("button", { class: "btn sm ghost hidden" }, "🗑 Delete old versions");
  const body = h("div", {},
    h("div", { class: "note" }, prot
      ? "Versions of this protected page are stored encrypted with its password, so nothing readable is kept outside the lock. They're kept automatically (at most every 10 minutes while editing) and always before Clear, Restore or overwriting someone's changes. The last 25 are kept."
      : "Versions are kept automatically (at most every 10 minutes while editing) and always before Clear, Restore or overwriting someone's changes. The last 25 are kept."),
    h("div", { class: "history" }, list,
      h("div", { class: "h-preview" }, h("div", { class: "h-bar" }, info, h("span", { style: "display:flex;gap:6px" }, copyBtn, restoreBtn)), pre)));
  const m = openModal({ title: `History · ${pname(room)}`, body, size: "wide", actions: [wipeBtn, snapBtn] });

  let entries = [];
  let chosen = null;
  async function load() {
    try { entries = parseArr((await getDoc("history_" + room)).content).reverse(); }
    catch { list.replaceChildren(h("div", { class: "p-empty" }, "Couldn't load history.")); return; }
    wipeBtn.classList.toggle("hidden", !(prot && entries.some(e => !isEnc(e.content))));
    if (!entries.length) {
      list.replaceChildren(h("div", { class: "p-empty" }, S.meta[room]?.expiresAt ? "Auto-clearing pages don't keep history." : prot ? "No old versions stored." : "No saved versions yet."));
      return;
    }
    list.replaceChildren(...entries.map((e, i) => {
      const btn = h("button", { class: "h-item" },
        h("strong", {}, new Date(e.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
        h("span", {}, `${e.by || "Unknown"} · ${isEnc(e.content) ? "🔒 locked" : `${e.content.length} chars`}${e.reason && e.reason !== "auto" ? ` · before ${e.reason}` : ""}`));
      btn.onclick = () => pick(i, btn);
      return btn;
    }));
    list.querySelector(".h-item").click();
  }
  async function pick(i, btn) {
    list.querySelectorAll(".h-item").forEach(b => b.classList.toggle("active", b === btn));
    const e = entries[i];
    const plain = await decodeContent(e.content);
    chosen = plain;
    pre.textContent = plain === null ? "🔒 This version is locked with a password that isn't open here." : (plain || "(empty page)");
    info.textContent = `${timeAgo(e.at)} by ${e.by || "Unknown"}`;
    restoreBtn.disabled = copyBtn.disabled = plain === null || S.locked || room !== S.room;
    if (!canEdit()) restoreBtn.disabled = true;
  }
  copyBtn.onclick = async () => { if (chosen !== null) { await copyText(chosen); toast("Copied", { type: "success" }); } };
  restoreBtn.onclick = async () => {
    if (chosen === null || room !== S.room || S.locked) return;
    editor.value = chosen;
    m.close();
    if (await save({ force: true, reason: "restore" })) { renderAll(); toast("Version restored. The previous text was saved in History.", { type: "success" }); }
  };
  snapBtn.onclick = async () => {
    snapBtn.disabled = true;
    try {
      if (room === S.room && isDirty()) await save({ silent: true });
      const d = await getDoc(room);
      if (!d.content) { toast("This page is empty"); return; }
      await pushHistory(room, { content: d.content, by: d.by || userName(), at: d.at || new Date().toISOString(), reason: "manual" });
      toast("Current version saved", { type: "success" });
      await load();
    } catch (ex) { toast(errText(ex), { type: "error" }); }
    finally { snapBtn.disabled = false; }
  };
  wipeBtn.onclick = async () => {
    if (!(await confirmDialog({ title: "Delete unencrypted old versions?", message: "They were saved before this page was protected and can be read by anyone with the link. Encrypted versions are kept.", okLabel: "Delete", danger: true }))) return;
    try {
      const keep = parseArr((await getDoc("history_" + room)).content).filter(e => isEnc(e.content));
      await putDoc("history_" + room, keep.length ? JSON.stringify(keep) : "");
      toast("Unencrypted old versions deleted", { type: "success" });
      await load();
    }
    catch (ex) { toast(errText(ex), { type: "error" }); }
  };
  load();
}

/* =========================================================
   REMOTE CHANGES & CONFLICTS
========================================================= */
function showConflict() {
  const prot = isProtected(S.room);
  setBanner("conflict", {
    type: "warn",
    text: `⚠️ ${S.remoteBy || "Someone"} changed this page while you were editing. Your edits are safe — choose which version to keep.`,
    actions: [
      { label: "Compare", fn: compareDialog },
      { label: "Load their version", fn: loadTheirs },
      { label: "Keep mine", primary: true, fn: async () => { if (await save({ force: true, reason: "overwrite" })) toast("Saved your version. Theirs is in History.", { type: "success" }); } }
    ]
  });
  updateStatus();
}
async function loadTheirs() {
  const room = S.room;
  const prot = isProtected(room);
  if (!S.meta[room]?.expiresAt && editor.value) {   // keep my edits in history first (encrypted on protected pages)
    try {
      const mine = prot ? await encodeContent(recordFor(room), editor.value) : editor.value;
      await pushHistory(room, { content: mine, by: editorName(room), at: new Date().toISOString(), reason: "discard" });
    } catch {}
  }
  Object.assign(S, { serverRaw: S.remoteRaw, serverBy: S.remoteBy, serverAt: S.remoteAt, encrypted: prot || isEnc(S.remoteRaw) });
  if (S.remotePlain === null) { S.locked = true; S.serverPlain = ""; editor.value = ""; }
  else { S.serverPlain = S.remotePlain; editor.value = S.remotePlain; }
  S.remoteRaw = S.remotePlain = null;
  clearDraft(room);
  clearBanner("conflict");
  renderAll();
  toast("Loaded their version. Yours was saved in History.", { type: "success" });
}
function compareDialog() {
  const theirs = S.remotePlain === null ? "🔒 Their version is locked with a password that isn't open here." : S.remotePlain;
  openModal({
    title: "Compare versions", size: "wide",
    body: h("div", { class: "compare" },
      h("div", {}, h("h5", {}, `Theirs · ${S.remoteBy || "Someone"}`), h("pre", {}, theirs || "(empty)")),
      h("div", {}, h("h5", {}, "Yours (unsaved)"), h("pre", {}, editor.value || "(empty)")))
  });
}

function setEditorValueKeepCursor(v) {
  const { selectionStart: a, selectionEnd: b, scrollTop } = editor;
  editor.value = v;
  editor.setSelectionRange(Math.min(a, v.length), Math.min(b, v.length));
  editor.scrollTop = scrollTop;
  updateLivePreview(true);
}

async function refreshText() {
  if (!S.room || S.loading || S.saving) return;
  const room = S.room, seq = S.seq, gen = S.saveGen;
  let d;
  try { d = await getDoc(room); setOnline(true); } catch { setOnline(false); return; }
  if (seq !== S.seq || gen !== S.saveGen || S.loading || S.saving) return;
  if (d.content === S.serverRaw) {
    if (S.remoteRaw !== null) { S.remoteRaw = S.remotePlain = null; clearBanner("conflict"); updateStatus(); }
    return;
  }
  // Cloudflare KV can briefly return the value we just replaced; ignore that echo
  if (S.recentOld.some(x => x.until > Date.now() && x.raw === d.content)) return;
  if (d.content === S.remoteRaw) return;

  const plain = chainLocked(room) ? null : await decodeFresh(d.content);
  if (seq !== S.seq || gen !== S.saveGen) return;
  const clean = S.locked || editor.value === S.serverPlain;
  if (clean) {
    const wasLocked = S.locked;
    Object.assign(S, { serverRaw: d.content, serverBy: d.by, serverAt: d.at, encrypted: isProtected(room) || isEnc(d.content) });
    if (plain === null) {
      if (!wasLocked) toast(`${d.by || "Someone"} protected this page with a password`, { type: "warn" });
      S.locked = true; S.serverPlain = ""; editor.value = "";
    } else {
      S.locked = false; S.serverPlain = plain;
      editor.disabled = false;
      setEditorValueKeepCursor(plain);
      $("content").classList.remove("flash"); void $("content").offsetWidth; $("content").classList.add("flash");
      if (!wasLocked) notify(`“${pname(room)}” was updated by ${d.by || "someone"}`);
    }
    renderAll();
  } else {
    Object.assign(S, { remoteRaw: d.content, remotePlain: plain, remoteBy: d.by, remoteAt: d.at });
    // changed different lines from you? combine both and save; otherwise ask
    if (mergeRemote() !== null) { renderAll(); scheduleSave(); return; }
    showConflict();
    notify(`“${pname(room)}” was changed by ${d.by || "someone"} while you were editing`);
  }
}

async function refreshTree() {
  if (S.treeBusy) return;
  let rooms, layoutDoc, meta, locks, names;
  try { [rooms, layoutDoc, meta, locks, names] = await Promise.all([getRooms(), getDoc(LAYOUT_KEY), getJSON(META_KEY, {}), getLocks(), getNames()]); }
  catch { return; }
  if (S.treeBusy) return;
  const locksChanged = JSON.stringify(locks) !== JSON.stringify(S.locks);
  S.locks = locks;
  const base = rooms.length ? rooms : ["default"];
  const layout = reconcileLayout(parseJSON(layoutDoc.content, []), base);
  const sig = JSON.stringify([base, layout, names]);
  const metaChanged = JSON.stringify(meta) !== JSON.stringify(S.meta);
  S.meta = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
  if (sig !== S.treeSig) {
    const openName = pname(S.room);
    S.rooms = base; S.layout = layout; S.names = names; S.treeSig = sig;
    renderTree(); renderPageHead();
    if (S.room && !base.includes(S.room)) {
      toast(`“${openName}” was deleted by someone else`, { type: "warn", timeout: 6000 });
      clearTimeout(S.autosave);
      S.room = null;
      openRoom(base[0]);
      return;
    }
  } else if (metaChanged || locksChanged) { renderTree(); renderPageHead(); }
  // A lock added or removed elsewhere changes what the open page needs
  if (locksChanged && S.room && !isDirty()) {
    if (chainLocked(S.room) && !S.locked) afterLock();
    else if (!chainLocked(S.room) && S.locked) loadText(S.seq);
    else updateViews();
  }
  if (Object.keys(S.meta).some(isExpired)) sweepExpired();
}

/* =========================================================
   LOCAL DRAFTS (offline safety net; never for protected pages)
========================================================= */
function saveDraft() {
  if (!S.room || S.locked || isProtected(S.room)) return;
  if (editor.value === S.serverPlain) return clearDraft(S.room);
  lsSet(NS + "draft:" + S.room, JSON.stringify({ content: editor.value, base: S.serverPlain, at: Date.now() }));
}
const clearDraft = room => lsDel(NS + "draft:" + room);
function checkDraft() {
  const d = parseJSON(lsGet(NS + "draft:" + S.room), null);
  if (!d) return;
  if (isProtected(S.room) || d.content === S.serverPlain) return clearDraft(S.room);
  if (d.base === S.serverPlain) {
    editor.value = d.content;
    S.forceSnap = true;
    scheduleSave();
    toast("Restored unsaved edits from your last visit", { type: "info" });
    return;
  }
  setBanner("draft", {
    type: "info",
    text: `📝 You have unsaved edits on this device from ${timeAgo(d.at)}, but the page has changed since then.`,
    actions: [
      { label: "Discard my draft", fn: () => { clearDraft(S.room); clearBanner("draft"); } },
      { label: "Restore my draft", primary: true, fn: () => { editor.value = d.content; S.forceSnap = true; clearBanner("draft"); onEditorInput(); } }
    ]
  });
}

/* =========================================================
   LOCK SCREEN & LOCK BUTTON
========================================================= */
/* Fills the lock screen for the next closed lock on the way to the open page */
function renderLockScreen() {
  const entry = S.room ? firstClosed(S.room) : null;
  const eye = $("unlockInput").parentNode.querySelector(".pw-eye");
  if (!$("unlockInput").value && $("unlockInput").type !== "password" && eye) eye.click();   // start hidden again
  const missing = !entry && S.locked;                  // sealed with a lock that no longer exists
  $("lockTitle").textContent = missing ? "Can't open this page"
    : entry ? `${entry.folder ? "Folder" : "Page"} “${pname(entry.name)}” is locked` : "Locked";
  const all = S.room ? chainFor(S.room).filter(e => !keyCache.has(e.record.id)) : [];
  $("lockText").textContent = missing
    ? "Its text was locked with a password record that isn't in the lock list any more (it may have been removed in another app)."
    : `Enter its password to read and edit this page.${all.length > 1 ? ` (${all.length} passwords needed — folder first.)` : ""} Passwords stay on this device.`;
  $("unlockForm").classList.toggle("hidden", missing || !entry);
  const extra = $("lockExtra");
  extra.replaceChildren();
  if (entry) {
    if (entry.record.wrap && entry.record.mwrap) {
      extra.append(h("button", { class: "link-btn", type: "button", onclick: async () => {
        if (await masterResetDialog(entry)) afterUnlock();
      } }, "Forgot password? Reset it with the master password"));
    } else {
      extra.append(h("span", { class: "hint" }, entry.record.wrap
        ? "This lock can't be reset yet: it gets a master-password copy the next time it's unlocked here."
        : "This older lock can't be reset. After unlocking, use Change password once to enable reset."));
    }
  }
}
function afterUnlock() {
  S.contentCache.clear();
  renderTree();
  if (S.room && !chainLocked(S.room)) {
    loadText(S.seq).then(() => {
      toast("Unlocked for this session", { type: "success" });
      if (S.mode === "files") loadFiles(S.seq);
      else if (S.mode === "text") editor.focus();
    });
  } else renderAll();
}
{ // give the lock screen's password box a show/hide button
  const ui = $("unlockInput");
  const parent = ui.parentNode, next = ui.nextSibling;   // read before pwWrap moves the box
  parent.insertBefore(pwWrap(ui), next);
}
$("unlockForm").addEventListener("submit", async e => {
  e.preventDefault();
  const entry = S.room && firstClosed(S.room);
  const pw = $("unlockInput").value;
  if (!entry || !pw) return;
  try {
    const res = await openWithPassword(entry.record, pw);
    rememberKey(entry.record.id, res.key, res.raw, res.role);
    if (res.guest) {
      if (!(await ensureGuestName(entry, res.guest))) { forgetKey(entry.record.id); return; }
    } else ensureMasterWrap(entry.record, res.raw);
    $("unlockInput").value = "";
    $("unlockError").classList.add("hidden");
    afterUnlock();
  } catch {
    $("unlockError").classList.remove("hidden");
    shakeEl($("lockScreen").querySelector(".screen-card"));
    $("unlockInput").select();
  }
});

/* Toolbar "Lock" button: everything about passwords for the open page */
async function openLockDialog() {
  if (!S.room) return;
  if (S.locked) { if (S.mode === "files") await setMode("text"); $("unlockInput").focus(); return; }
  if (!window.crypto?.subtle) return toast("Passwords need the page to be opened over https:// (or localhost).", { type: "error", timeout: 6000 });
  const room = S.room;
  const own = lockOf(S.locks, room);
  const folderLocks = chainFor(room).filter(e => e.folder);
  const guestLocks = chainFor(room).filter(e => roles.get(e.record.id)?.role === "guest");
  if (guestLocks.length) {
    const acc = accessFor(room);
    const gm = openModal({
      title: `🔐 Passwords · ${pname(room)}`,
      body: h("div", { class: "choice-list" },
        h("div", { class: "note" }, `You opened this with a guest password (${acc === "read" ? "read only" : "can read and edit"}). Only the owner can change its password or guests.`),
        ...chainFor(room).filter(e => keyCache.has(e.record.id)).map(e =>
          h("button", { class: "choice", onclick: () => { gm.close(); lockNow(e.name); } },
            h("span", { class: "c-ico" }, "🔒"), h("div", {}, h("strong", {}, `Lock ${e.folder ? "folder" : "page"} “${pname(e.name)}” now`), h("span", {}, "Close it on this device"))))) });
    return;
  }
  const parent = pathOfPage(room).at(-1);
  const choice = (ico, title, sub, fn, danger) =>
    h("button", { class: `choice ${danger ? "danger" : ""}`, onclick: () => { m.close(); fn(); } },
      h("span", { class: "c-ico" }, ico), h("div", {}, h("strong", {}, title), h("span", {}, sub)));
  const items = [];
  if (folderLocks.length) {
    items.push(h("div", { class: "note" }, `This page is protected by folder ${folderLocks.map(e => `“${pname(e.name)}”`).join(" and ")}.`));
  }
  if (own) {
    items.push(
      choice("🔒", "Lock now", "Close it on this device until the password is entered again", () => lockNow(room)),
      choice("👥", "Guest passwords", "Let others open it with their own password — read only or edit", () => guestDialog(room)),
      choice("🔑", "Change password", "Needs the current password (or the master password)", () => changePassword(room)),
      choice("🚫", "Remove password", "Store this page's text and images as plain text again", () => removePassword(room), true));
  } else {
    items.push(choice("🔑", folderLocks.length ? "Add a password just for this page" : "Set a password for this page",
      "Text and images are encrypted in your browser", () => setPassword(room)));
    if (parent && !lockOf(S.locks, parent)) {
      items.push(choice("📁", `Set a password for folder “${parent}”`, "Protects every page inside it", () => setPassword(parent)));
    }
  }
  for (const e of folderLocks) {
    items.push(choice("👥", `Guest passwords for folder “${pname(e.name)}”`, "Read only or edit access, one password per person", () => guestDialog(e.name)));
    items.push(choice("🔒", `Lock folder “${pname(e.name)}” now`, "Close it on this device", () => lockNow(e.name)));
  }
  items.push(choice("🛡", "Master recovery password", "One password that can reset any forgotten password", () => masterDialog()));
  const m = openModal({ title: `🔐 Passwords · ${pname(room)}`, body: h("div", { class: "choice-list" }, items) });
}

/* =========================================================
   MARKDOWN PREVIEW  (all text is escaped; only safe links)
========================================================= */
const KW = new Set(("const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof instanceof in of true false null undefined this def elif lambda pass None True False self public private protected static void int string bool fn struct impl use mod pub select insert update delete where join and or not then fi echo").split(" "));
function highlight(code) {
  const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<=^|\s)#[^\n]*)|("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/gm;
  let out = "", last = 0, m;
  while ((m = re.exec(code))) {
    out += escapeHtml(code.slice(last, m.index));
    const [tok, com, str, num, word] = m;
    if (com) out += `<span class="tk-c">${escapeHtml(tok)}</span>`;
    else if (str) out += `<span class="tk-s">${escapeHtml(tok)}</span>`;
    else if (num) out += `<span class="tk-n">${tok}</span>`;
    else if (KW.has(word)) out += `<span class="tk-k">${tok}</span>`;
    else out += escapeHtml(tok);
    last = m.index + tok.length;
  }
  return out + escapeHtml(code.slice(last));
}
const safeUrl = u => /^(https?:\/\/|mailto:)/i.test(u);
function inlineMd(text) {
  const slots = [];
  const keep = html => `\u0000${slots.push(html) - 1}\u0000`;
  let s = String(text).replace(/\u0000/g, "");
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${escapeHtml(c)}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (all, label, url) =>
    safeUrl(url) ? keep(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`) : all);
  s = s.replace(/\bhttps?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]]/g, url =>
    keep(`<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>`));
  s = escapeHtml(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_\n]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~\n]+)~~/g, "<del>$1</del>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => slots[i]);
}
const RE_FENCE = /^```\s*([\w+#.-]*)\s*$/, RE_HEAD = /^(#{1,6})\s+(.*)$/, RE_HR = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const RE_QUOTE = /^>\s?/, RE_LIST = /^\s*([-*+]|\d+[.)])\s+/, RE_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const startsBlock = l => /^```/.test(l) || RE_HEAD.test(l) || RE_HR.test(l) || RE_QUOTE.test(l) || RE_LIST.test(l);
function codeBlock(code, lang) {
  return `<div class="code-block"><div class="code-head"><span>${escapeHtml(lang || "code")}</span><button type="button" class="btn sm ghost code-copy">Copy</button></div><pre><code>${highlight(code)}</code></pre></div>`;
}
function renderMarkdown(src) {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0, m;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if ((m = line.match(RE_FENCE))) {
      const buf = []; i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(codeBlock(buf.join("\n"), m[1]));
      continue;
    }
    if ((m = line.match(RE_HEAD))) { const n = m[1].length; out.push(`<h${n}>${inlineMd(m[2])}</h${n}>`); i++; continue; }
    if (RE_HR.test(line)) { out.push("<hr>"); i++; continue; }
    if (RE_QUOTE.test(line)) {
      const buf = [];
      while (i < lines.length && RE_QUOTE.test(lines[i])) buf.push(lines[i++].replace(RE_QUOTE, ""));
      out.push(`<blockquote>${renderMarkdown(buf.join("\n"))}</blockquote>`);
      continue;
    }
    if ((m = line.match(RE_LIST))) {
      const tag = /\d/.test(m[1]) ? "ol" : "ul";
      const items = [];
      while (i < lines.length && RE_LIST.test(lines[i])) {
        const t = lines[i++].replace(RE_LIST, "");
        const task = t.match(/^\[([ xX])\]\s+(.*)$/);
        items.push(task
          ? `<li class="task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}> ${inlineMd(task[2])}</li>`
          : `<li>${inlineMd(t)}</li>`);
      }
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }
    if (line.includes("|") && i + 1 < lines.length && RE_TABLE_SEP.test(lines[i + 1])) {
      const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<div class="table-wrap"><table><thead><tr>${head.map(c => `<th>${inlineMd(c)}</th>`).join("")}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inlineMd(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const buf = [];
    while (i < lines.length && lines[i].trim() && !(buf.length && startsBlock(lines[i]))) buf.push(lines[i++]);
    out.push(`<p>${buf.map(inlineMd).join("<br>")}</p>`);
  }
  return out.join("\n");
}
function renderPreview() {
  const text = editor.value;
  $("preview").innerHTML = text.trim()
    ? renderMarkdown(text)
    : `<div class="empty-hint"><div class="big">👁</div>Nothing to preview yet.<br>Write in Edit mode — <code>#</code> headings, <code>**bold**</code>, lists, tables and <code>\`\`\`</code> code blocks are supported.</div>`;
}
async function onCodeCopy(e) {
  const btn = e.target.closest(".code-copy");
  if (!btn) return;
  await copyText(btn.closest(".code-block").querySelector("code").textContent);
  btn.textContent = "Copied ✓";
  setTimeout(() => (btn.textContent = "Copy"), 1500);
}
$("preview").addEventListener("click", onCodeCopy);
$("livePreview").addEventListener("click", onCodeCopy);

/* =========================================================
   IMAGES & FILES
========================================================= */
function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}
/* Images live in "image_<page>" (a JSON list, sealed with the page's lock when protected — same as app.js).
   Other files live in "files_<page>" and are never encrypted, so they're
   not allowed on protected pages. */
const IMG_LOCKED_MSG = "Unlock this page to see or change its images.";
const FILES_PROTECTED_MSG = "Only images can be added to password-protected pages (other files aren't encrypted).";
async function readImages(room) {
  const raw = (await getDoc("image_" + room)).content;
  const plain = chainLocked(room) ? null : await decodeFresh(raw);
  return { raw, list: plain === null ? null : parseArr(plain).filter(x => typeof x === "string") };
}
async function writeImages(room, list) {
  const raw = await encodeContent(recordFor(room), JSON.stringify(list));
  await putDoc("image_" + room, raw, editorName(room));
  return raw;
}
function setFiles(imgRaw, imgList, filRaw) {
  S.imagesRaw = imgRaw; S.filesRaw = filRaw;
  S.imagesLocked = imgList === null;
  S.images = imgList || [];
  S.files = parseArr(filRaw).filter(f => f && typeof f.data === "string");
  S.filesLoaded = true; S.filesError = false;
  const n = S.images.length + S.files.length;
  $("filesCount").textContent = n ? n : "";
}
async function loadFiles(seq = S.seq) {
  const room = S.room;
  S.filesLoading = true; renderFiles();
  try {
    const [img, fil] = await Promise.all([readImages(room), getDoc("files_" + room)]);
    if (seq !== S.seq) return;
    setFiles(img.raw, img.list, fil.content);
  } catch {
    if (seq !== S.seq) return;
    S.filesError = true;
  }
  S.filesLoading = false;
  renderFiles(); updateCounts();
}
async function refreshFiles() {
  if (!S.room || !S.filesLoaded || S.filesLoading) return;
  const room = S.room, seq = S.seq, gen = S.filesGen;
  try {
    const [imgDoc, fil] = await Promise.all([getDoc("image_" + room), getDoc("files_" + room)]);
    if (seq !== S.seq || gen !== S.filesGen) return;
    if (imgDoc.content !== S.imagesRaw || fil.content !== S.filesRaw) {
      const plain = chainLocked(room) ? null : await decodeFresh(imgDoc.content);
      if (seq !== S.seq || gen !== S.filesGen) return;
      setFiles(imgDoc.content, plain === null ? null : parseArr(plain).filter(x => typeof x === "string"), fil.content);
      renderFiles(); updateCounts();
    }
  } catch {}
}

function extFor(mime) {
  const m = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp" };
  return m[mime] || (mime.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "").slice(0, 5);
}
const mimeOf = url => url.slice(5, url.indexOf(";")) || "application/octet-stream";
async function downloadDataUrl(url, name) {
  const blob = await (await fetch(url)).blob();
  const href = URL.createObjectURL(blob);
  const a = h("a", { href, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 4000);
}
async function copyImage(url) {
  try {
    let blob = await (await fetch(url)).blob();
    if (blob.type !== "image/png") {
      const img = new Image(); img.src = url; await img.decode();
      const c = h("canvas", { width: img.naturalWidth, height: img.naturalHeight });
      c.getContext("2d").drawImage(img, 0, 0);
      blob = await new Promise(r => c.toBlob(r, "image/png"));
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    toast("Image copied to clipboard", { type: "success" });
  } catch { toast("Your browser couldn't copy this image. Try Download instead.", { type: "error" }); }
}
const fileIcon = (type, name) => /pdf/.test(type) ? "📕" : /zip|rar|7z|tar|gz/.test(type + name) ? "🗜" : /sheet|excel|csv/.test(type + name) ? "📊"
  : /word|document/.test(type) ? "📝" : /presentation|powerpoint/.test(type) ? "📽" : /audio/.test(type) ? "🎵" : /video/.test(type) ? "🎬" : /text|json|xml/.test(type) ? "📄" : "📦";

function renderFiles() {
  const body = $("filesBody");
  const prot = S.room ? isProtected(S.room) : false;
  const totalImg = S.imagesRaw.length, totalFil = S.filesRaw.length;
  const used = Math.max(totalImg, totalFil);
  $("storageText").textContent = S.filesLoaded && !S.imagesLocked
    ? `${S.images.length} image${S.images.length === 1 ? "" : "s"} · ${S.files.length} file${S.files.length === 1 ? "" : "s"} · ${fmtBytes(totalImg + totalFil)} stored${prot ? " · 🔒 images encrypted" : ""}`
    : "";
  const pct = Math.min(100, used / KEY_LIMIT_BYTES * 100);
  $("meter").classList.toggle("full", pct > 85);
  $("meter").firstElementChild.style.width = `${pct}%`;
  $("meter").title = `${fmtBytes(used)} of about ${fmtBytes(KEY_LIMIT_BYTES)} per page`;
  $("dropzone").classList.toggle("hidden", !!S.imagesLocked);
  $("dropzone").querySelector(".dz-text span").textContent = prot
    ? "Images up to 2 MB each — encrypted with this page's password."
    : "Images and other files, up to 2 MB each. Select several at once.";

  if (S.filesLoading && !S.filesLoaded) { body.replaceChildren(h("div", { class: "empty-hint" }, h("div", { class: "spinner" }), "Loading files…")); return; }
  if (S.filesError) {
    body.replaceChildren(h("div", { class: "empty-hint" }, h("div", { class: "big" }, "⚠️"), "Couldn't load files. ",
      h("button", { class: "btn sm", onclick: () => loadFiles() }, "Try again")));
    return;
  }
  if (S.imagesLocked) {
    body.replaceChildren(h("div", { class: "empty-hint" }, h("div", { class: "big" }, "🔒"), IMG_LOCKED_MSG, h("br"), h("br"),
      h("button", { class: "btn primary sm", onclick: async () => { if (S.room && await openChain(S.room)) afterUnlock(); } }, "Unlock")));
    return;
  }
  if (!S.images.length && !S.files.length) {
    body.replaceChildren(h("div", { class: "empty-hint" }, h("div", { class: "big" }, "🖼"), "No images or files on this page yet."));
    return;
  }
  const parts = [];
  if (S.images.length) {
    parts.push(h("div", { class: "files-section" }, h("h4", {}, `Images · ${S.images.length}`),
      h("div", { class: "gallery" }, S.images.map((src, i) => h("figure", { class: "img-card" },
        h("img", { src, alt: `Image ${i + 1}`, loading: "lazy", onclick: () => openLightbox(i) }),
        h("div", { class: "img-actions" },
          h("button", { title: "View", "aria-label": "View", onclick: () => openLightbox(i) }, "⤢"),
          h("button", { title: "Copy image", "aria-label": "Copy image", onclick: () => copyImage(src) }, "⧉"),
          h("button", { title: "Download", "aria-label": "Download", onclick: () => downloadDataUrl(src, `${pname(S.room)}-image-${i + 1}.${extFor(mimeOf(src))}`) }, "⬇"),
          h("button", { class: "del", title: "Delete", "aria-label": "Delete", onclick: () => removeImage(src) }, "🗑")))))));
  }
  if (S.files.length) {
    parts.push(h("div", { class: "files-section" }, h("h4", {}, `Files · ${S.files.length}`),
      prot ? h("div", { class: "note warn" }, "These files were added before the page was protected and are not encrypted. Download and delete them if they're sensitive.") : null,
      h("div", { class: "file-list" }, S.files.map(f => h("div", { class: "file-row" },
        h("div", { class: "file-ico" }, fileIcon(f.type || "", f.name || "")),
        h("div", { class: "file-info" },
          h("div", { class: "file-name", title: f.name }, f.name),
          h("div", { class: "file-sub" }, `${fmtBytes(f.size || dataUrlBytes(f.data))} · ${f.by || "Unknown"} · ${f.at ? timeAgo(f.at) : ""}`)),
        h("button", { class: "btn sm", onclick: () => downloadDataUrl(f.data, f.name || "file") }, "⬇ Download"),
        h("button", { class: "btn sm ghost", title: "Delete", "aria-label": `Delete ${f.name}`, onclick: () => removeFile(f.id) }, "🗑"))))));
  }
  body.replaceChildren(...parts);
}

let filesChain = Promise.resolve();
const queueFiles = fn => (filesChain = filesChain.then(fn, fn));

function addFiles(list) {
  const picked = [...list];
  if (!picked.length || !S.room) return;
  const room = S.room;
  return queueFiles(async () => {
    if (chainLocked(room)) return toast(IMG_LOCKED_MSG, { type: "warn" });
    if (!canWrite(room)) return toast(READ_ONLY, { type: "warn" });
    const prot = isProtected(room);
    const tooBig = picked.filter(f => f.size > MAX_FILE_BYTES);
    if (tooBig.length) toast(`Skipped (over 2 MB): ${tooBig.map(f => f.name).join(", ")}`, { type: "warn", timeout: 6000 });
    let ok = picked.filter(f => f.size <= MAX_FILE_BYTES);
    if (prot && ok.some(f => !f.type.startsWith("image/"))) {
      toast(FILES_PROTECTED_MSG, { type: "warn", timeout: 6000 });
      ok = ok.filter(f => f.type.startsWith("image/"));
    }
    if (!ok.length) return;
    const imgs = [], others = [];
    for (const f of ok) {
      const data = await readAsDataURL(f);
      if (f.type.startsWith("image/")) imgs.push(data);
      else others.push({ id: uid(), name: f.name || "file", type: f.type || "application/octet-stream", size: f.size, data, by: userName(), at: new Date().toISOString() });
    }
    S.filesGen++;
    try {
      // Re-read the latest lists so uploads by other people are never dropped
      const [img, fil] = await Promise.all([readImages(room), getDoc("files_" + room)]);
      if (img.list === null) throw new UserError(IMG_LOCKED_MSG);
      const nextImgs = [...img.list, ...imgs];
      const nextFiles = [...parseArr(fil.content), ...others];
      if (JSON.stringify(nextImgs).length > KEY_LIMIT_BYTES * 0.74 || JSON.stringify(nextFiles).length > KEY_LIMIT_BYTES) {
        throw new UserError("This page is full (about 24 MB). Remove some items or use another page.");
      }
      const imgRaw = imgs.length ? await writeImages(room, nextImgs) : img.raw;
      const filRaw = others.length ? JSON.stringify(nextFiles) : fil.content;
      if (others.length) await putDoc("files_" + room, filRaw);
      S.filesGen++;
      if (room === S.room) { setFiles(imgRaw, nextImgs, filRaw); renderFiles(); updateCounts(); }
      const n = imgs.length + others.length;
      toast(`Added ${n} item${n > 1 ? "s" : ""} to Files${S.mode !== "files" ? " — open the Files tab to see them" : ""}`, {
        type: "success",
        action: S.mode !== "files" ? { label: "Show", fn: () => setMode("files") } : null
      });
    } catch (ex) { toast(ex instanceof UserError ? ex.message : "Upload failed. Check your connection.", { type: "error" }); }
  });
}

function removeImage(src) {
  if (!canWrite(S.room)) return toast(READ_ONLY, { type: "warn" });
  const room = S.room;
  return queueFiles(async () => {
    S.filesGen++;
    try {
      const img = await readImages(room);
      if (img.list === null) throw new UserError(IMG_LOCKED_MSG);
      const idx = img.list.indexOf(src);
      if (idx < 0) { await loadFiles(); return; }
      img.list.splice(idx, 1);
      const raw = await writeImages(room, img.list);
      S.filesGen++;
      if (room === S.room) { setFiles(raw, img.list, S.filesRaw); renderFiles(); updateCounts(); }
      toast("Image deleted", { action: { label: "Undo", fn: () => restoreImage(room, src, idx) } });
    } catch (ex) { toast(ex instanceof UserError ? ex.message : "Couldn't delete. Check your connection.", { type: "error" }); }
  });
}
function restoreImage(room, src, idx) {
  return queueFiles(async () => {
    S.filesGen++;
    try {
      const img = await readImages(room);
      if (img.list === null) throw new UserError(IMG_LOCKED_MSG);
      img.list.splice(Math.min(idx, img.list.length), 0, src);
      const raw = await writeImages(room, img.list);
      S.filesGen++;
      if (room === S.room) { setFiles(raw, img.list, S.filesRaw); renderFiles(); updateCounts(); }
    } catch (ex) { toast(ex instanceof UserError ? ex.message : "Couldn't undo", { type: "error" }); }
  });
}
function removeFile(id) {
  if (!canWrite(S.room)) return toast(READ_ONLY, { type: "warn" });
  const room = S.room;
  return queueFiles(async () => {
    S.filesGen++;
    try {
      const latest = parseArr((await getDoc("files_" + room)).content);
      const idx = latest.findIndex(f => f.id === id);
      if (idx < 0) { await loadFiles(); return; }
      const [gone] = latest.splice(idx, 1);
      const raw = JSON.stringify(latest);
      await putDoc("files_" + room, raw);
      S.filesGen++;
      if (room === S.room) { setFiles(S.imagesRaw, S.imagesLocked ? null : S.images, raw); renderFiles(); updateCounts(); }
      toast(`Deleted “${gone.name}”`, {
        action: isProtected(room) ? null : { label: "Undo", fn: () => queueFiles(async () => {
          const cur = parseArr((await getDoc("files_" + room)).content);
          cur.splice(Math.min(idx, cur.length), 0, gone);
          const r2 = JSON.stringify(cur);
          await putDoc("files_" + room, r2);
          if (room === S.room) { setFiles(S.imagesRaw, S.imagesLocked ? null : S.images, r2); renderFiles(); updateCounts(); }
        }).catch(() => toast("Couldn't undo", { type: "error" })) }
      });
    } catch { toast("Couldn't delete. Check your connection.", { type: "error" }); }
  });
}
async function clearAllFiles() {
  if (!canWrite(S.room)) return toast(READ_ONLY, { type: "warn" });
  if (S.imagesLocked) return toast(IMG_LOCKED_MSG, { type: "warn" });
  if (!S.images.length && !S.files.length) return toast("There are no images or files to clear");
  const ok = await confirmDialog({ title: "Remove all images and files?", message: `This removes ${S.images.length} image(s) and ${S.files.length} file(s) from “${pname(S.room)}” for everyone.`, okLabel: "Remove all", danger: true });
  if (!ok) return;
  const room = S.room, oldImgs = [...S.images], oldFil = S.filesRaw;
  queueFiles(async () => {
    S.filesGen++;
    try {
      const raw = await writeImages(room, []);
      await putDoc("files_" + room, "[]");
      S.filesGen++;
      if (room === S.room) { setFiles(raw, [], "[]"); renderFiles(); updateCounts(); }
      toast("All images and files removed", {
        action: { label: "Undo", fn: () => queueFiles(async () => {
          const r1 = await writeImages(room, oldImgs);
          await putDoc("files_" + room, oldFil || "[]");
          if (room === S.room) { setFiles(r1, oldImgs, oldFil); renderFiles(); updateCounts(); }
        }).catch(() => toast("Couldn't undo", { type: "error" })) }
      });
    } catch (ex) { toast(ex instanceof UserError ? ex.message : "Couldn't clear. Check your connection.", { type: "error" }); }
  });
}

$("browseBtn").onclick = () => $("fileInput").click();
$("fileInput").onchange = () => { const f = [...$("fileInput").files]; $("fileInput").value = ""; addFiles(f); };

/* Lightbox */
let lb = null;
function openLightbox(i) {
  closeLightbox();
  const img = h("img", { alt: "" });
  const counter = h("span", {});
  const el = h("div", { class: "lightbox", role: "dialog", "aria-label": "Image viewer" },
    h("div", { class: "lb-top" }, counter,
      h("div", { class: "lb-actions" },
        h("button", { title: "Copy image", onclick: () => copyImage(S.images[lb.i]) }, "⧉"),
        h("button", { title: "Download", onclick: () => downloadDataUrl(S.images[lb.i], `${pname(S.room)}-image-${lb.i + 1}.${extFor(mimeOf(S.images[lb.i]))}`) }, "⬇"),
        h("button", { class: "del", title: "Delete", onclick: () => { const s = S.images[lb.i]; closeLightbox(); removeImage(s); } }, "🗑"),
        h("button", { title: "Close (Esc)", onclick: closeLightbox }, "✕"))),
    h("div", { class: "lb-stage" }, img,
      h("button", { class: "lb-nav lb-prev", "aria-label": "Previous", onclick: () => stepLightbox(-1) }, "‹"),
      h("button", { class: "lb-nav lb-next", "aria-label": "Next", onclick: () => stepLightbox(1) }, "›")));
  el.addEventListener("click", e => { if (e.target.classList.contains("lb-stage")) closeLightbox(); });
  document.body.append(el);
  lb = { el, img, counter, i };
  showLightbox();
}
function showLightbox() {
  if (!lb || !S.images.length) return closeLightbox();
  lb.i = (lb.i + S.images.length) % S.images.length;
  lb.img.src = S.images[lb.i];
  lb.counter.textContent = `${lb.i + 1} / ${S.images.length} · ${fmtBytes(dataUrlBytes(S.images[lb.i]))}`;
  lb.el.querySelectorAll(".lb-nav").forEach(b => b.classList.toggle("hidden", S.images.length < 2));
}
function stepLightbox(d) { if (lb) { lb.i += d; showLightbox(); } }
function closeLightbox() { lb?.el.remove(); lb = null; }

/* Paste & drag-drop anywhere */
document.addEventListener("paste", e => {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length || !S.room || modals.length) return;
  const text = e.clipboardData.getData("text/plain");
  if (e.target === editor && text) return;            // normal text paste (Office apps also attach an image)
  if (isTyping(e.target) && e.target !== editor) return;
  e.preventDefault();
  addFiles(files);
});
let dragDepth = 0;
const isFileDrag = e => !S.drag && [...(e.dataTransfer?.types || [])].includes("Files");
const mainEl = document.querySelector(".main");
mainEl.addEventListener("dragenter", e => { if (!isFileDrag(e)) return; e.preventDefault(); dragDepth++; $("dropOverlay").classList.remove("hidden"); $("dropzone").classList.add("drag"); });
mainEl.addEventListener("dragover", e => { if (isFileDrag(e)) e.preventDefault(); });
mainEl.addEventListener("dragleave", e => { if (!isFileDrag(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $("dropOverlay").classList.add("hidden"); $("dropzone").classList.remove("drag"); } });
mainEl.addEventListener("drop", e => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("dropOverlay").classList.add("hidden"); $("dropzone").classList.remove("drag");
  addFiles(e.dataTransfer.files);
});

/* =========================================================
   RENDERING THE PAGE CHROME
========================================================= */
function renderPageHead() {
  const room = S.room;
  $("pageTitle").textContent = room ? pname(room) : "…";
  document.title = room ? `${pname(room)} · Shared Paste` : "Shared Paste 1.0";
  const path = room ? pathOfPage(room) : [];
  $("crumbs").textContent = ["Pages", ...path].join("  ›  ");
  const badges = [];
  if (room && (isProtected(room) || S.encrypted)) {
    const via = chainFor(room).map(e => e.folder ? `folder “${pname(e.name)}”` : "its own password").join(" + ");
    badges.push(h("span", { class: "badge enc", title: via ? `Protected by ${via}` : "Encrypted" }, S.locked ? "🔒 Locked" : "🔓 Protected"));
  }
  const acc = room && !S.locked ? accessFor(room) : "owner";
  if (acc === "read" || acc === "edit") {
    badges.push(h("span", { class: "badge guest", title: "Opened with a guest password" }, acc === "read" ? "👤 Guest · read only" : "👤 Guest · can edit"));
  }
  const exp = room && S.meta[room]?.expiresAt;
  if (exp) badges.push(h("span", { class: "badge exp", title: new Date(exp).toLocaleString() }, `⏳ Clears in ${timeLeft(exp)}`));
  $("badges").replaceChildren(...badges);
}
function updateViews() {
  const m = S.mode;
  document.querySelectorAll(".seg button").forEach(b => b.classList.toggle("active", b.dataset.mode === m));
  document.querySelectorAll(".seg button").forEach(b => b.setAttribute("aria-selected", b.dataset.mode === m));
  $("viewText").classList.toggle("hidden", m !== "text");
  $("viewPreview").classList.toggle("hidden", m !== "preview");
  $("viewFiles").classList.toggle("hidden", m !== "files");
  $("lockScreen").classList.toggle("hidden", !(S.locked && m !== "files"));
  if (S.locked) renderLockScreen();
  if (m === "files" && !S.loading) hideState();
  const textish = m !== "files";
  $("copyBtn").classList.toggle("hidden", !textish);
  $("saveBtn").classList.toggle("hidden", !textish);
  $("copyBtn").disabled = S.locked;
  const readOnly = !!S.room && !S.locked && accessFor(S.room) === "read";
  editor.readOnly = readOnly;
  $("viewFiles").classList.toggle("readonly", readOnly);
  $("saveBtn").disabled = readOnly;
  const prot = !!S.room && isProtected(S.room);
  const lock = $("lockBtn");
  lock.classList.toggle("lock-on", prot);
  lock.querySelector("span").textContent = S.locked ? "Unlock" : prot ? "Protected" : "Lock";
  lock.title = S.locked ? "Enter the password" : "Password settings for this page";
}
function updateCounts() {
  if (S.mode === "files") {
    $("counts").textContent = S.filesLoaded ? `${S.images.length + S.files.length} item(s)` : "";
    return;
  }
  const v = editor.value;
  const words = v.trim() ? v.trim().split(/\s+/).length : 0;
  const lines = v ? v.split("\n").length : 0;
  $("counts").textContent = S.locked ? "" : `${v.length.toLocaleString()} chars · ${words.toLocaleString()} words · ${lines.toLocaleString()} lines`;
}
function setSaveState(s) { S.saveState = s; updateStatus(); showSaveButtonState(s); }
function updateStatus() {
  let s = "saved", label = "Saved";
  if (!S.room || S.loading) { s = "saving"; label = "Loading…"; }
  else if (S.locked) { s = "locked"; label = "Locked"; }
  else if (S.saveState === "saving") { s = "saving"; label = "Saving…"; }
  else if (S.remoteRaw !== null) { s = "conflict"; label = "Edit conflict"; }
  else if (S.saveState === "error" && isDirty()) { s = S.online ? "error" : "offline"; label = S.online ? "Not saved — retrying" : "Offline — kept on this device"; }
  else if (isDirty()) { s = "dirty"; label = "Unsaved changes"; }
  const el = $("saveState");
  el.dataset.s = s;
  el.lastElementChild.textContent = label;
  $("lastEdit").textContent = S.serverAt ? `Last edited by ${S.serverBy || "someone"} · ${timeAgo(S.serverAt)}` : (S.room && !S.loading ? "Not edited yet" : "");
  $("lastEdit").title = S.serverAt ? new Date(S.serverAt).toLocaleString() : "";
}
function setOnline(on) {
  if (S.online === on) return;
  S.online = on;
  $("netPill").classList.toggle("hidden", on);
  if (on && isDirty() && S.remoteRaw === null) save({ silent: true });
  updateStatus();
}
function renderAll() {
  renderPageHead(); updateViews(); updateCounts(); updateStatus();
  updateFmtBar(); updateLivePreview(true);
  if (S.mode === "preview") renderPreview();
  renderTree();
}

async function setMode(m) {
  if (m === S.mode) return;
  S.mode = m;
  lsSet(NS + "mode", m);
  updateViews(); updateCounts();
  if (m === "preview") renderPreview();
  if (m === "files") { if (!S.filesLoaded && !S.filesLoading) await loadFiles(); }
  else {
    if (S.loading) showState("loading", "Loading page…");
    if (m === "text" && !S.locked) editor.focus();
    refreshText();
  }
}

/* =========================================================
   EDITOR EVENTS
========================================================= */
function onEditorInput() {
  if (!canEdit()) return;
  markEditing();
  saveDraft();
  updateStatus(); updateCounts();
  updateLivePreview();
  scheduleSave();
}
editor.addEventListener("input", onEditorInput);
editor.addEventListener("keydown", e => {
  // Tab inserts spaces inside the editor; Esc then Tab moves focus as usual
  if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !editor.dataset.tabout) {
    e.preventDefault();
    document.execCommand("insertText", false, "  ");
  }
  if (e.key === "Escape") { editor.dataset.tabout = "1"; setTimeout(() => delete editor.dataset.tabout, 2000); }
});

/* =========================================================
   FORMATTING TOOLBAR
   Buttons add (or remove) Markdown marks around the selection, so the text stays
   plain and copyable; Preview and the side-by-side live preview show the result.
   Changes go through execCommand("insertText"), so Ctrl+Z / Ctrl+Y keep working.
========================================================= */
const FMT = {
  replace(start, end, text, selStart, selEnd) {
    editor.focus();
    editor.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, text)) {      // fallback for browsers without it
      editor.setRangeText(text, start, end, "end");
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const a = selStart ?? start + text.length;
    editor.setSelectionRange(a, selEnd ?? a);
  },
  /* Bold, italic, strikethrough, inline code: wrap the selection (or the word at the cursor); wrap again to undo */
  wrap(mark, placeholder) {
    if (!canEdit()) return;
    const v = editor.value;
    let s = editor.selectionStart, e = editor.selectionEnd;
    if (s === e) {
      const left = v.slice(0, s).match(/[\p{L}\p{N}_]+$/u)?.[0].length || 0;
      const right = v.slice(e).match(/^[\p{L}\p{N}_]+/u)?.[0].length || 0;
      s -= left; e += right;
    }
    const sel = v.slice(s, e), L = mark.length;
    if (sel && v.slice(s - L, s) === mark && v.slice(e, e + L) === mark && !(mark === "*" && v[s - L - 1] === "*")) {
      return FMT.replace(s - L, e + L, sel, s - L, e - L);
    }
    if (sel.length > 2 * L && sel.startsWith(mark) && sel.endsWith(mark)) {
      const inner = sel.slice(L, -L);
      return FMT.replace(s, e, inner, s, s + inner.length);
    }
    const text = sel || placeholder;
    FMT.replace(s, e, mark + text + mark, s + L, s + L + text.length);
  },
  /* The whole lines the selection touches */
  lines() {
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd;
    const start = v.lastIndexOf("\n", s - 1) + 1;
    let end = v.indexOf("\n", e > s && v[e - 1] === "\n" ? e - 1 : e);
    if (end < 0) end = v.length;
    return { start, end, lines: v.slice(start, end).split("\n") };
  },
  /* Headings, lists, checklist, quote: add the prefix to each selected line, or take it off if all have it */
  prefix(kind, level = 1) {
    if (!canEdit()) return;
    const { start, end, lines } = FMT.lines();
    const strip = l => l.replace(/^(\s*)(#{1,6}\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/, "$1");
    const has = {
      h: l => new RegExp(`^#{${level}}\\s`).test(l),
      ul: l => /^\s*[-*+]\s+(?!\[[ xX]\])/.test(l),
      ol: l => /^\s*\d+[.)]\s+/.test(l),
      task: l => /^\s*[-*+]\s+\[[ xX]\]\s+/.test(l),
      quote: l => /^\s*>/.test(l),
      normal: () => false
    }[kind];
    const content = lines.filter(l => l.trim());
    const allHave = content.length > 0 && content.every(has);
    let n = 0;
    const out = lines.map(l => {
      if (!l.trim() && lines.length > 1) return l;
      const base = strip(l);
      if (allHave || kind === "normal") return base;
      const indent = base.match(/^\s*/)[0];
      n++;
      const p = kind === "h" ? "#".repeat(level) + " " : kind === "ul" ? "- " : kind === "ol" ? `${n}. ` : kind === "task" ? "- [ ] " : "> ";
      return indent + p + base.slice(indent.length);
    }).join("\n");
    if (lines.length === 1) FMT.replace(start, end, out);                        // cursor at the end of the line
    else FMT.replace(start, end, out, start, start + out.length);              // keep the block selected
  },
  /* Insert a block (code, table, divider) on lines of its own */
  block(text, cursorAt) {
    if (!canEdit()) return;
    const v = editor.value, s = editor.selectionStart, e = editor.selectionEnd;
    const before = s === 0 ? "" : v[s - 1] !== "\n" ? "\n\n" : s > 1 && v[s - 2] !== "\n" ? "\n" : "";
    const after = e >= v.length ? "\n" : v[e] !== "\n" ? "\n\n" : "\n";
    FMT.replace(s, e, before + text + after, s + before.length + (cursorAt ?? text.length));
  },
  codeBlock() {
    const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd);
    FMT.block("```\n" + sel + "\n```", 4 + sel.length);
  },
  async link() {
    if (!canEdit()) return;
    const s = editor.selectionStart, e = editor.selectionEnd, sel = editor.value.slice(s, e);
    const isUrl = /^(https?:\/\/|mailto:)\S+$/i.test(sel);
    const r = await formDialog({
      title: "🔗 Insert link",
      fields: [
        { name: "text", label: "Text to show", value: isUrl ? "" : sel, placeholder: "e.g. Project plan" },
        { name: "url", label: "Web address", value: isUrl ? sel : "https://", placeholder: "https://…", autofocus: !!sel && !isUrl }
      ],
      okLabel: "Insert link",
      onSubmit: v => {
        if (!/^(https?:\/\/|mailto:)\S+$/i.test(v.url) || v.url === "https://") throw new UserError("Enter a web address starting with https://");
      }
    });
    if (!r) return;
    const text = r.text || r.url;
    FMT.replace(s, e, `[${text}](${r.url})`, s + 1, s + 1 + text.length);
  },
  table() { FMT.block("| Column 1 | Column 2 | Column 3 |\n|---|---|---|\n|  |  |  |\n|  |  |  |", 2); },
  hr() { FMT.block("---"); }
};

function buildFmtBar() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  // mousedown is cancelled so clicking a button doesn't take the selection away from the editor
  const B = (label, title, fn, cls = "", id = null) => h("button", {
    class: `fmt-btn ${cls}`, type: "button", title, "aria-label": title, id,
    onmousedown: e => e.preventDefault(), onclick: fn
  }, label);
  const sep = () => h("span", { class: "fmt-sep", "aria-hidden": "true" });
  $("fmtBar").replaceChildren(
    B("B", `Bold (${mod}+B)`, () => FMT.wrap("**", "bold text")),
    B("I", `Italic (${mod}+I)`, () => FMT.wrap("*", "italic text"), "i"),
    B("S", "Strikethrough", () => FMT.wrap("~~", "struck text"), "s"),
    B("H ▾", "Heading", e => showMenu(e.currentTarget, [
      { icon: "H1", text: "Big heading", fn: () => FMT.prefix("h", 1) },
      { icon: "H2", text: "Medium heading", fn: () => FMT.prefix("h", 2) },
      { icon: "H3", text: "Small heading", fn: () => FMT.prefix("h", 3) },
      { icon: "¶", text: "Normal text", fn: () => FMT.prefix("normal") }
    ])),
    sep(),
    B("• List", "Bulleted list", () => FMT.prefix("ul")),
    B("1. List", "Numbered list", () => FMT.prefix("ol")),
    B("☑ Task", "Checklist", () => FMT.prefix("task")),
    B("❝", "Quote", () => FMT.prefix("quote")),
    sep(),
    B("</>", "Inline code", () => FMT.wrap("`", "code"), "code"),
    B("{ }", "Code block", () => FMT.codeBlock(), "code"),
    B("🔗", "Link", () => FMT.link()),
    B("▦", "Table", () => FMT.table()),
    B("―", "Divider line", () => FMT.hr()),
    h("span", { class: "fmt-grow" }),
    B("◫ Preview", "Show a live preview next to the editor", () => setSplit(!splitOn()), "", "fmtSplit")
  );
}
/* Formatting buttons are off when the page can't be edited (locked, read-only guest) */
function updateFmtBar() {
  const off = !canEdit();
  $("fmtBar").querySelectorAll(".fmt-btn:not(#fmtSplit)").forEach(b => { b.disabled = off; });
}

/* Side-by-side live preview (remembered on this device; desktop and tablet widths only) */
const splitOn = () => lsGet(NS + "split") === "1";
function applySplit() {
  const on = splitOn();
  $("editSplit").classList.toggle("split", on);
  $("livePreview").classList.toggle("hidden", !on);
  $("fmtSplit").setAttribute("aria-pressed", String(on));
}
function setSplit(on) {
  lsSet(NS + "split", on ? "1" : "0");
  applySplit();
  updateLivePreview(true);
  editor.focus();
}
let liveTimer = null;
function updateLivePreview(now) {
  if (!splitOn()) return;
  clearTimeout(liveTimer);
  const run = () => {
    const t = editor.value;
    $("livePreview").innerHTML = S.locked ? ""
      : t.trim() ? renderMarkdown(t)
      : `<div class="empty-hint">The styled text appears here as you type.</div>`;
  };
  if (now) run(); else liveTimer = setTimeout(run, 120);
}
// keep the live preview roughly at the same place as the editor
editor.addEventListener("scroll", () => {
  if (!splitOn()) return;
  const lp = $("livePreview"), max = editor.scrollHeight - editor.clientHeight;
  lp.scrollTop = max > 0 ? (editor.scrollTop / max) * (lp.scrollHeight - lp.clientHeight) : 0;
});
// Ctrl/⌘+B and Ctrl/⌘+I while typing
editor.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.code === "KeyB") { e.preventDefault(); FMT.wrap("**", "bold text"); }
  else if (e.code === "KeyI") { e.preventDefault(); FMT.wrap("*", "italic text"); }
});
buildFmtBar();
applySplit();

async function copyAll() {
  if (S.locked) return;
  if (!editor.value) return toast("Nothing to copy");
  if (await copyText(editor.value)) {
    toast("Copied to clipboard", { type: "success", timeout: 1800 });
    const span = $("copyBtn").querySelector("span"); span.textContent = "Copied ✓";
    setTimeout(() => (span.textContent = "Copy"), 1500);
  } else toast("Copy failed", { type: "error" });
}
async function clearText() {
  if (!canEdit() || !editor.value) return toast("The page is already empty");
  const ok = await confirmDialog({ title: "Clear this page for everyone?", message: "You can undo right after, or restore the text from History later.", okLabel: "Clear page", danger: true });
  if (!ok) return;
  const before = editor.value;
  editor.value = "";
  onEditorInput();
  if (await save({ force: true, reason: "clear" })) {
    renderAll();
    toast("Page cleared", { action: { label: "Undo", fn: async () => { editor.value = before; await save({ force: true, reason: "restore" }); renderAll(); } } });
  }
}
function downloadTxt() {
  if (S.locked) return;
  const blob = new Blob([editor.value], { type: "text/plain;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const a = h("a", { href, download: `${pname(S.room).replace(/[\\/:*?"<>|]/g, "_")}.txt` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 4000);
}
async function reloadFromServer() {
  if (isDirty() && !(await confirmDialog({ title: "Discard unsaved edits?", message: "Reloading replaces your unsaved edits with the latest saved version.", okLabel: "Discard and reload", danger: true }))) return;
  clearDraft(S.room);
  S.remoteRaw = null; clearBanner("conflict");
  await loadText(S.seq);
  if (S.mode === "files") await loadFiles(S.seq);
  toast("Reloaded", { timeout: 1500 });
}
function moreMenu() {
  const files = S.mode === "files";
  showMenu($("moreBtn"), [
    { icon: "✎", text: "Rename page…", disabled: !canManagePage(S.room), fn: () => renamePage(S.room) },
    { icon: "📁", text: "Move to folder…", disabled: !canManagePage(S.room), fn: () => moveDialog("page", S.room) },
    { icon: "⏳", text: S.meta[S.room]?.expiresAt ? `Auto-clear (in ${timeLeft(S.meta[S.room].expiresAt)})…` : "Auto-clear…", disabled: !canManagePage(S.room), fn: () => expiryDialog(S.room) },
    { sep: true },
    { icon: "⬇", text: "Download as .txt", disabled: S.locked || files, fn: downloadTxt },
    { icon: "⟳", text: "Reload from server", fn: reloadFromServer },
    { sep: true },
    files
      ? { icon: "🧹", text: "Remove all images & files", danger: true, disabled: !canWrite(S.room), fn: clearAllFiles }
      : { icon: "🧹", text: "Clear page text", danger: true, disabled: S.locked || !canWrite(S.room), fn: clearText },
    { icon: "🗑", text: "Delete page", danger: true, disabled: S.rooms.length <= 1 || !canManagePage(S.room), fn: () => deletePage(S.room) }
  ]);
}

/* =========================================================
   SHARE
========================================================= */
function openShare() {
  const url = shareUrl(S.room);
  const input = h("input", { class: "input", value: url, readOnly: true, onfocus: e => e.target.select() });
  const qr = h("div", { class: "qr" }, "Making QR code…");
  const local = location.protocol === "file:";
  openModal({
    title: `Share “${pname(S.room)}”`,
    body: h("div", {},
      local ? h("div", { class: "note warn" }, "This app is opened from a file on this computer, so the link only works here. Host index.html on a website (for example GitHub Pages or Cloudflare Pages) to share links with others.") : null,
      h("div", { class: "share-link" }, input,
        h("button", { class: "btn primary", onclick: async () => { await copyText(url); toast("Link copied", { type: "success" }); } }, "Copy link")),
      qr,
      h("p", { class: "muted-p", style: "text-align:center;margin-top:10px;font-size:12px" }, "Scan with a phone camera to open this page."),
      S.encrypted ? h("div", { class: "note", style: "margin-top:12px" }, "🔒 This page is encrypted — people will also need the password.") : null)
  });
  (async () => {
    try {
      if (!window.qrcode) await loadScript(QR_LIB);
      const q = window.qrcode(0, "M");
      q.addData(url); q.make();
      qr.innerHTML = q.createSvgTag(4, 0);
    } catch { qr.textContent = "The QR code needs an internet connection to load."; }
  })();
}

/* =========================================================
   COMMAND PALETTE  (Ctrl+K)
========================================================= */
async function searchContents(q, onProgress) {
  const now = Date.now();
  const rooms = S.rooms.filter(r => !chainLocked(r));     // locked pages are never searched
  const results = [];
  let done = 0;
  const work = rooms.map(room => async () => {
    let text;
    if (room === S.room && !S.locked) text = editor.value;
    else {
      const c = S.contentCache.get(room);
      if (c && now - c.t < 60000) text = c.v;
      else {
        try { text = await decodeContent((await getDoc(room)).content); S.contentCache.set(room, { v: text, t: Date.now() }); }
        catch { text = ""; }
      }
    }
    done++; onProgress?.(done, rooms.length);
    if (!text) return;
    const idx = text.toLowerCase().indexOf(q);
    if (idx < 0) return;
    const start = Math.max(0, idx - 40);
    const snip = (start ? "…" : "") + text.slice(start, idx) + "\u0001" + text.slice(idx, idx + q.length) + "\u0002" + text.slice(idx + q.length, idx + q.length + 60);
    results.push({ room, snip: snip.replace(/\s+/g, " ") });
  });
  // 4 requests at a time
  const queue = [...work];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await queue.shift()(); }));
  return results.sort((a, b) => rooms.indexOf(a.room) - rooms.indexOf(b.room));
}
function selectInEditor(q) {
  const idx = editor.value.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return;
  editor.focus();
  editor.setSelectionRange(idx, idx + q.length);
  const lineH = parseFloat(getComputedStyle(editor).lineHeight) || 22;
  const line = editor.value.slice(0, idx).split("\n").length - 1;
  editor.scrollTop = Math.max(0, line * lineH - editor.clientHeight / 3);
}
function openPalette() {
  if (modals.length) return;
  const input = h("input", { class: "input palette-input", placeholder: "Search pages, text inside pages, or commands…", autofocus: true, "aria-label": "Search" });
  const deep = h("input", { type: "checkbox", checked: lsGet(NS + "deep-search") !== "0" });
  const list = h("div", { class: "palette-list", role: "listbox" });
  const m = openModal({
    title: "Search", top: true, size: "palette",
    body: h("div", {}, input,
      h("div", { class: "palette-opts" },
        h("label", { class: "check" }, deep, h("span", {}, "Also search text inside pages")),
        h("span", {}, h("kbd", {}, "↑↓"), " move  ", h("kbd", {}, "Enter"), " open"))
      , list)
  });
  const actions = [
    { icon: "＋", label: "New page", run: () => createItem("page") },
    { icon: "📁", label: "New folder", run: () => createItem("folder") },
    { icon: "✏️", label: "Edit mode", run: () => setMode("text") },
    { icon: "👁", label: "Preview mode", run: () => setMode("preview") },
    { icon: "🖼", label: "Images & files", run: () => setMode("files") },
    { icon: "🕘", label: "Version history", run: openHistory },
    { icon: "🔗", label: "Share this page / QR code", run: openShare },
    { icon: "🔒", label: "Lock / encrypt this page", run: openLockDialog },
    { icon: "⏳", label: "Auto-clear this page", run: () => expiryDialog() },
    { icon: "🌓", label: "Switch light / dark theme", run: toggleTheme },
    { icon: "✎", label: "Change display name", run: () => changeName() },
    { icon: "⌨", label: "Keyboard shortcuts", run: openShortcuts }
  ];
  let items = [], active = 0, seq = 0, deepRows = [], deepState = "";
  function render() {
    const q = input.value.trim().toLowerCase();
    const pages = S.rooms.filter(r => !hiddenPage(r) && (!q || pname(r).toLowerCase().includes(q)))
      .slice(0, q ? 20 : 8)
      .map(r => ({ group: q ? "Pages" : "Jump to", icon: r === S.room ? "📍" : "📄", label: pname(r), hint: pathOfPage(r).join(" › "), run: () => openRoom(r) }));
    const acts = actions.filter(a => !q || a.label.toLowerCase().includes(q)).slice(0, q ? 8 : 5).map(a => ({ ...a, group: "Actions" }));
    items = [...pages, ...deepRows, ...acts];
    active = Math.min(active, Math.max(0, items.length - 1));
    list.replaceChildren();
    let lastGroup = null;
    items.forEach((it, i) => {
      if (it.group !== lastGroup) { list.append(h("div", { class: "p-group" }, it.group)); lastGroup = it.group; }
      const row = h("div", { class: `p-item ${i === active ? "active" : ""}`, role: "option", "aria-selected": String(i === active) },
        h("span", { class: "p-ico" }, it.icon),
        h("div", { class: "p-main" }, h("div", { class: "p-label" }, it.label),
          it.snipHtml ? h("div", { class: "p-snip", html: it.snipHtml }) : null),
        it.hint ? h("span", { class: "p-hint" }, it.hint) : null);
      row.addEventListener("mousemove", () => { if (active !== i) { active = i; highlightActive(); } });
      row.addEventListener("click", () => choose(i));
      list.append(row);
    });
    if (deepState) list.append(h("div", { class: "p-empty" }, deepState));
    if (!items.length && !deepState) list.append(h("div", { class: "p-empty" }, "No matches."));
  }
  function highlightActive() {
    list.querySelectorAll(".p-item").forEach((el, i) => {
      el.classList.toggle("active", i === active);
      el.setAttribute("aria-selected", String(i === active));
      if (i === active) el.scrollIntoView({ block: "nearest" });
    });
  }
  function choose(i) {
    const it = items[i];
    if (!it) return;
    m.close();
    closeSidebar();
    it.run();
  }
  let t;
  async function update() {
    const q = input.value.trim().toLowerCase();
    const my = ++seq;
    deepRows = [];
    deepState = "";
    active = 0;
    render();
    if (!deep.checked || q.length < 2) return;
    deepState = "Searching inside pages…";
    render();
    const res = await searchContents(q, (d, n) => { if (my === seq) { deepState = `Searching inside pages… ${d}/${n}`; } });
    if (my !== seq) return;
    deepState = res.length ? "" : "No text matches inside pages.";
    deepRows = res.slice(0, 15).map(r => ({
      group: "Text matches", icon: "🔎", label: pname(r.room),
      snipHtml: escapeHtml(r.snip).replace("\u0001", "<mark>").replace("\u0002", "</mark>"),
      run: async () => { await openRoom(r.room); if (S.mode !== "text") await setMode("text"); selectInEditor(q); }
    }));
    render();
  }
  input.addEventListener("input", () => { clearTimeout(t); t = setTimeout(update, 220); render(); });
  deep.addEventListener("change", () => { lsSet(NS + "deep-search", deep.checked ? "1" : "0"); update(); input.focus(); });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { e.preventDefault(); active = Math.min(items.length - 1, active + 1); highlightActive(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); active = Math.max(0, active - 1); highlightActive(); }
    else if (e.key === "Enter") { e.preventDefault(); choose(active); }
  });
  render();
}

/* =========================================================
   SHORTCUTS
========================================================= */
/* =========================================================
   ABOUT  (name menu → About)
   The version comes from the ?v= on app.js in index.html, so it's always the code
   actually running. "Last published" is the latest change on GitHub, which
   Cloudflare publishes to the live site a minute or two later.
========================================================= */
const APP_NAME = "Shared Paste";
const APP_REPO = "dixitravi/copy";
const APP_VERSION = (() => {
  const s = document.querySelector('script[src*="app.js"]');
  return (s && new URL(s.getAttribute("src"), location.href).searchParams.get("v")) || "dev";
})();
const fmtVersion = v => { const m = /^(\d{4})(\d{2})(\d{2})-(\d+)$/.exec(v); return m ? `${m[1]}.${m[2]}.${m[3]} · build ${m[4]}` : v; };
const browserName = () => {
  const ua = navigator.userAgent;
  const m = ua.match(/Edg\/([\d.]+)/) ? ["Edge", ua.match(/Edg\/([\d.]+)/)[1]]
    : ua.match(/CriOS\/([\d.]+)/) ? ["Chrome", ua.match(/CriOS\/([\d.]+)/)[1]]
    : ua.match(/Chrome\/([\d.]+)/) ? ["Chrome", ua.match(/Chrome\/([\d.]+)/)[1]]
    : ua.match(/Firefox\/([\d.]+)/) ? ["Firefox", ua.match(/Firefox\/([\d.]+)/)[1]]
    : ua.match(/Version\/([\d.]+).*Safari/) ? ["Safari", ua.match(/Version\/([\d.]+)/)[1]] : ["Browser", ""];
  return `${m[0]} ${m[1].split(".")[0]}`.trim();
};
async function openAbout() {
  const row = (k, v) => h("tr", {}, h("th", {}, k), h("td", {}, v));
  const published = h("span", { class: "muted-p" }, "Checking…");
  const update = h("span", { class: "muted-p" }, "Checking…");
  const folders = allFolderNames(S.layout).length;
  const protectedCount = Object.keys(S.locks).length;
  const guests = Object.values(S.locks).reduce((n, r) => n + (r?.guests?.length || 0), 0);
  let master = "Checking…";
  const masterEl = h("span", {}, master);
  const body = h("div", { class: "about" },
    h("div", { class: "about-head" },
      h("span", { class: "logo" }, "⧉"),
      h("div", {}, h("strong", {}, `${APP_NAME} 1.0`), h("span", {}, "Pages, notes and files shared across your devices"))),
    h("table", { class: "about-table" },
      row("Version", h("span", {}, fmtVersion(APP_VERSION), h("code", { class: "about-code" }, `v=${APP_VERSION}`))),
      row("Last published", published),
      row("Updates", update),
      row("Live site", h("a", { href: location.origin + location.pathname, target: "_blank", rel: "noopener" }, location.host + location.pathname)),
      row("Source code", h("a", { href: `https://github.com/${APP_REPO}`, target: "_blank", rel: "noopener" }, `github.com/${APP_REPO}`)),
      row("Data server", `${new URL(API_URL).host} · Cloudflare Workers KV${MOCK ? " · mock data (this browser only)" : ""}`),
      row("Your workspace", `${S.rooms.length} page${S.rooms.length === 1 ? "" : "s"} · ${folders} folder${folders === 1 ? "" : "s"} · ${protectedCount} password-protected · ${guests} guest password${guests === 1 ? "" : "s"}`),
      row("Master recovery", masterEl),
      row("Security", "Text and images of protected pages are encrypted in your browser (AES-GCM 256-bit, keys from PBKDF2). Passwords never leave your device."),
      row("This device", `${userName()} · ${deviceLabel()} · ${browserName()}`),
      row("Saves", S.lastSaveMs ? `Last save took ${(S.lastSaveMs / 1000).toFixed(1)} s · checks for changes every ${POLL_VISIBLE / 1000} s` : `Checks for changes every ${POLL_VISIBLE / 1000} s`)),
    h("p", { class: "about-foot" }, `© ${new Date().getFullYear()} ${APP_NAME}`));
  openModal({
    title: "ℹ About",
    body,
    actions: [
      h("button", { class: "btn ghost", onclick: openShortcuts }, "⌨ Shortcuts"),
      h("button", { class: "btn primary", onclick: () => location.reload() }, "⟳ Reload app")
    ]
  });
  getRecovery().then(r => { masterEl.textContent = r ? `Set up${r.setAt ? ` on ${new Date(r.setAt).toLocaleDateString()}` : ""}` : "Not set up"; })
    .catch(() => { masterEl.textContent = "Couldn't check"; });
  // latest published change on GitHub
  try {
    const res = await fetch(`https://api.github.com/repos/${APP_REPO}/commits/main`, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error();
    const c = await res.json();
    const when = new Date(c.commit.committer?.date || c.commit.author?.date);
    published.textContent = `${when.toLocaleString([], { dateStyle: "medium", timeStyle: "short" })} (${timeAgo(when)}) · ${c.commit.message.split("\n")[0]}`;
  } catch { published.textContent = "Couldn't check (offline or GitHub busy)"; }
  // is this the newest version?
  try {
    const html = await (await fetch(`https://raw.githubusercontent.com/${APP_REPO}/main/index.html`, { cache: "no-store" })).text();
    const latest = html.match(/app\.js\?v=([\w-]+)/)?.[1];
    // versions look like 20261211-4: compare the date, then the build number
    const num = v => { const m = /^(\d{8})-(\d+)$/.exec(v || ""); return m ? Number(m[1]) * 1000 + Number(m[2]) : null; };
    const mine = num(APP_VERSION), pub = num(latest);
    const behind = mine !== null && pub !== null && pub > mine;
    update.textContent = !latest ? "Couldn't check"
      : latest === APP_VERSION ? "✓ You have the latest version"
      : behind ? `A newer version (${fmtVersion(latest)}) is published — press Reload app (it can take a minute or two to reach the live site)`
      : `This copy is newer than the published one (${fmtVersion(latest)}) — not published yet`;
    update.classList.toggle("about-new", behind);
  } catch { update.textContent = "Couldn't check (offline?)"; }
}

function openShortcuts() {
  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const rows = [
    ["Search pages, text & commands", `${mod} K`], ["Save now", `${mod} S`], ["Bold / italic", `${mod} B · ${mod} I`], ["New page", "Alt N"],
    ["Edit / Preview / Files", "Alt 1 · 2 · 3"], ["Insert 2 spaces in the editor", "Tab"],
    ["Leave the editor with the keyboard", "Esc, then Tab"], ["Paste an image into Files", `${mod} V`],
    ["Previous / next image in viewer", "← →"], ["Close dialogs and menus", "Esc"], ["Show this list", "?"]
  ];
  openModal({
    title: "Keyboard shortcuts",
    body: h("table", { class: "keys" }, rows.map(([a, k]) => h("tr", {}, h("td", {}, a), h("td", {}, h("kbd", {}, k)))))
  });
}

/* =========================================================
   GLOBAL KEYS & WIRING
========================================================= */
document.addEventListener("keydown", e => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === "Escape") {
    if (!menuEl.classList.contains("hidden")) { closeMenu(); return; }
    if (lb) { closeLightbox(); return; }
    if (modals.length) { const top = modals[modals.length - 1]; if (top.dismissable) top.close(); return; }
    if (S.selecting) { setSelecting(false); return; }
    closeSidebar();
    return;
  }
  if (mod && e.code === "KeyS") { e.preventDefault(); if (!modals.length) manualSave(); return; }
  if (lb) {
    if (e.key === "ArrowLeft") stepLightbox(-1);
    if (e.key === "ArrowRight") stepLightbox(1);
    return;
  }
  if (modals.length) return;
  if (mod && e.code === "KeyK") { e.preventDefault(); openPalette(); }
  else if (e.altKey && !mod && ["Digit1", "Digit2", "Digit3"].includes(e.code)) { e.preventDefault(); setMode(["text", "preview", "files"][+e.code.slice(-1) - 1]); }
  else if (e.altKey && !mod && e.code === "KeyN") { e.preventDefault(); createItem("page"); }
  else if (e.key === "?" && !isTyping(e.target)) { e.preventDefault(); openShortcuts(); }
});

document.querySelectorAll(".seg button").forEach(b => (b.onclick = () => setMode(b.dataset.mode)));
$("themeBtn").onclick = toggleTheme;
$("userBtn").onclick = userMenu;
$("searchBtn").onclick = openPalette;
$("menuBtn").onclick = () => $("sidebar").classList.contains("open") ? closeSidebar() : openSidebar();
$("backdrop").onclick = closeSidebar;
$("newPageBtn").onclick = () => createItem("page");
$("newFolderBtn").onclick = () => createItem("folder");
$("selectBtn").onclick = () => setSelecting(!S.selecting);
$("bulkDoneBtn").onclick = () => setSelecting(false);
$("bulkAllBtn").onclick = selectAllVisible;
$("bulkMoveBtn").onclick = bulkMove;
$("bulkDeleteBtn").onclick = bulkDelete;
$("shortcutsBtn").onclick = $("helpBtn").onclick = openShortcuts;
$("reloadTreeBtn").onclick = async () => { S.treeSig = ""; await refreshTree(); toast("Page list refreshed", { timeout: 1500 }); };
$("treeFilter").addEventListener("input", renderTree);
$("treeFilter").addEventListener("keydown", e => {
  if (e.key === "Enter") { const first = $("tree").querySelector(".tree-row.page"); first?.click(); }
});
$("copyBtn").onclick = copyAll;
$("saveBtn").onclick = manualSave;
$("shareBtn").onclick = openShare;
$("historyBtn").onclick = openHistory;
$("lockBtn").onclick = openLockDialog;
$("moreBtn").onclick = moreMenu;
$("pageTitle").addEventListener("dblclick", () => S.room && renamePage(S.room));
addDropTarget($("rootDrop"), null);

addEventListener("online", () => { setOnline(true); kick(); });
addEventListener("offline", () => setOnline(false));
addEventListener("beforeunload", e => { if (isDirty()) { saveDraft(); e.preventDefault(); e.returnValue = ""; } });
document.addEventListener("visibilitychange", () => { if (!document.hidden) kick(); });

/* =========================================================
   POLLING  (3 s while visible, 30 s while hidden)
========================================================= */
async function tickOnce() {
  if (S.ticking || !S.room) return;
  S.ticking = true;
  try {
    S.tickN++;
    const hidden = document.hidden;
    if (S.tickN % (hidden ? 4 : 10) === 0) await refreshTree();
    if (S.mode === "files") { if (S.tickN % (hidden ? 1 : 5) === 0) await refreshFiles(); }
    else await refreshText();
    if (!hidden && S.mode !== "files" && S.tickN % 5 === 0) checkPresence();
    if (S.tickN % 10 === 0) { updateStatus(); renderPageHead(); }
  } finally { S.ticking = false; }
}
function schedule(ms) {
  clearTimeout(S.tick);
  S.tick = setTimeout(async () => { await tickOnce(); schedule(document.hidden ? POLL_HIDDEN : POLL_VISIBLE); }, ms);
}
const kick = () => schedule(0);

/* =========================================================
   INIT
========================================================= */
(async function init() {
  renderTheme();
  renderUser();
  if (MOCK) { mockSeed(); $("mockTag").classList.remove("hidden"); }
  const savedMode = lsGet(NS + "mode");
  if (["text", "preview", "files"].includes(savedMode)) S.mode = savedMode;
  updateViews();

  // Everything needed to show the first page is fetched together: one wait instead of four.
  // The page itself is guessed (the link, or the last page used here) and fetched alongside.
  const wanted = PARAMS.get("page") || PARAMS.get("room");
  const guess = wanted || lsGet(NS + "last-room");
  const pagePromise = guess ? getDoc(guess).catch(() => null) : null;
  let rooms, layoutDoc, meta, locks, names;
  try {
    [rooms, layoutDoc, meta, locks, names] = await Promise.all([
      getRooms(), getDoc(LAYOUT_KEY), getJSON(META_KEY, {}).catch(() => ({})), getLocks().catch(() => ({})), getNames().catch(() => ({}))
    ]);
  } catch {
    $("pageTitle").textContent = "Offline";
    setOnline(false);
    showState("error", "Couldn't reach the server. Check your connection.", () => location.reload());
    return;
  }
  S.meta = meta || {};
  S.locks = locks || {};
  S.names = names || {};
  if (typeof S.meta !== "object" || Array.isArray(S.meta)) S.meta = {};
  S.rooms = rooms.length ? rooms : ["default"];
  S.layout = reconcileLayout(parseJSON(layoutDoc.content, []), S.rooms);
  S.treeSig = JSON.stringify([S.rooms, S.layout, S.names]);
  renderTree();

  const last = lsGet(NS + "last-room");
  // a link can name a page by id or by its name
  const wantedId = S.rooms.includes(wanted) ? wanted : (wanted ? S.rooms.find(id => pname(id) === wanted) : null);
  const start = wantedId || (S.rooms.includes(last) ? last : S.rooms[0]);
  if (pagePromise && start === guess) S.prefetch = { room: start, promise: pagePromise };
  if (wanted && !wantedId) toast(`Page “${wanted}” doesn't exist`, { type: "warn" });
  await openRoom(start);
  sweepExpired();
  schedule(POLL_VISIBLE);

  if (!lsGet("username") && !lsGet(NS + "name-asked")) setTimeout(() => changeName(true), 600);
})();
