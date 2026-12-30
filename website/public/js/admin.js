import { $, analyse, api, clock, dropzone, el, fileProblem, playButton, send, stopPlaying, titleFromFile, waveform } from "./common.js";

const TABS = ["requests", "add", "library"];

// ---------- small helpers ----------

let toastTimer;
function toast(message) {
  $("toast").textContent = message;
  $("toast").classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $("toast").classList.remove("show"), 3500);
}

function ago(seconds) {
  const minutes = Math.floor((Date.now() / 1000 - seconds) / 60);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)} hr ago`;
  const days = Math.floor(minutes / 60 / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

const fileSize = (bytes) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// Asks once more before doing something that can't be undone.
function confirmButton(label, sure, action) {
  const button = el("button", { type: "button", className: "btn btn-quiet" }, label);
  let timer;
  const calm = () => { button.textContent = label; button.classList.remove("sure"); };
  button.addEventListener("click", () => {
    clearTimeout(timer);
    if (button.classList.contains("sure")) { calm(); return action(); }
    button.textContent = sure;
    button.classList.add("sure");
    timer = setTimeout(calm, 4000);
  });
  return button;
}

// One line in any of the three lists: play, title you can edit, waveform, buttons.
function row({ title, url, peaks, meta }) {
  const node = el("form", { className: "row", noValidate: true });
  const input = el("input", { type: "text", value: title, maxLength: 60, autocomplete: "off", spellcheck: false });
  input.setAttribute("aria-label", "Sound title");
  const wave = el("div", { className: "row-wave" }, waveform(peaks));
  const info = el("span", { className: "row-meta" }, meta);
  const error = el("p", { className: "error" });
  error.setAttribute("role", "alert");
  const buttons = el("div", { className: "row-buttons" });
  const setError = (message = "") => { error.textContent = message; };
  const play = playButton(node, () => input.value || "sound", url, () => setError("This sound couldn’t be played."));
  node.append(play, el("div", { className: "row-main" }, input, info), wave, buttons, error);
  const busy = (on) => { for (const control of node.querySelectorAll(".row-buttons button, input")) control.disabled = on; };
  return { node, input, wave, info, buttons, setError, busy };
}

function takeOut(node) {
  if (node.classList.contains("playing")) stopPlaying();
  node.remove();
}

// Runs an admin action for a row and shows what went wrong next to it.
async function run(item, action) {
  item.setError();
  item.busy(true);
  try {
    await action();
  } catch (err) {
    if (err.status === 401) return signedOut();
    if (err.status === 404) { toast(err.message); return refresh(); }
    item.setError(err.message);
  }
  item.busy(false);
}

// ---------- signing in ----------

function signedOut(message = "") {
  stopPlaying();
  $("panel").hidden = $("logout").hidden = true;
  $("login").hidden = false;
  $("login-error").textContent = message;
  for (const list of [requests, library]) { list.clear(); }
  $("request-rows").replaceChildren();
  $("library-rows").replaceChildren();
  $("password").value = "";
  $("password").focus();
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-button").disabled = true;
  $("login-error").textContent = "";
  try {
    await api("/api/admin/login", { method: "POST", body: { password: $("password").value } });
    $("password").value = "";
    await refresh();
  } catch (err) {
    $("login-error").textContent = err.message;
    $("password").select();
  }
  $("login-button").disabled = false;
});

$("logout").addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST" });
  } catch (err) {
    if (err.status !== 401) return toast("You’re still signed in. " + err.message);
  }
  signedOut();
});

// ---------- tabs ----------

function openTab(name) {
  for (const tab of TABS) {
    const open = tab === name;
    $(tab).hidden = !open;
    $("tab-" + tab).setAttribute("aria-selected", String(open));
    $("tab-" + tab).tabIndex = open ? 0 : -1;
  }
}

for (const [i, tab] of TABS.entries()) {
  $("tab-" + tab).addEventListener("click", () => {
    openTab(tab);
    history.replaceState(null, "", "#" + tab);
  });
  $("tab-" + tab).addEventListener("keydown", (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = $("tab-" + TABS[(i + step + TABS.length) % TABS.length]);
    next.focus();
    next.click();
  });
}

// ---------- lists from the server ----------

const requests = new Map();
const library = new Map();

// Adds new rows and drops old ones, and leaves the rest alone so a half-typed title survives.
function sync(shown, sounds, holder, make) {
  const ids = new Set(sounds.map((s) => s.id));
  for (const [id, item] of shown) {
    if (!ids.has(id)) { takeOut(item.node); shown.delete(id); }
  }
  sounds.forEach((sound, i) => {
    if (!shown.has(sound.id)) shown.set(sound.id, make(sound));
    const { node } = shown.get(sound.id);
    if (holder.children[i] !== node) holder.insertBefore(node, holder.children[i] || null);
  });
}

function requestRow(sound) {
  const item = row({ ...sound, meta: `${clock(sound.duration)}, ${fileSize(sound.size)}, sent ${ago(sound.createdAt)}` });
  item.buttons.append(
    confirmButton("Decline", "Delete it?", () => run(item, async () => {
      await api(`/api/admin/sounds/${sound.id}`, { method: "DELETE" });
      toast(`Declined “${sound.title}”`);
      await refresh();
    })),
    el("button", { className: "btn btn-hot" }, "Approve")
  );
  item.node.addEventListener("submit", (e) => {
    e.preventDefault();
    run(item, async () => {
      const saved = await api(`/api/admin/sounds/${sound.id}/approve`, { method: "POST", body: { title: item.input.value } });
      toast(`“${saved.title}” is on the board`);
      await refresh();
    });
  });
  return item;
}

function libraryRow(sound) {
  const item = row({ ...sound, meta: `${clock(sound.duration)}, ${fileSize(sound.size)}` });
  let title = sound.title;
  const save = el("button", { className: "btn", hidden: true }, "Save title");
  item.input.addEventListener("input", () => { save.hidden = item.input.value.trim() === title; item.setError(); });
  item.title = () => title;
  item.buttons.append(save, confirmButton("Remove", "Remove it?", () => run(item, async () => {
    await api(`/api/admin/sounds/${sound.id}`, { method: "DELETE" });
    toast(`Removed “${title}”`);
    await refresh();
  })));
  item.node.addEventListener("submit", (e) => {
    e.preventDefault();
    if (save.hidden) return;
    run(item, async () => {
      const saved = await api(`/api/admin/sounds/${sound.id}`, { method: "PATCH", body: { title: item.input.value } });
      title = item.input.value = saved.title;
      save.hidden = true;
      toast(`Renamed to “${title}”`);
    });
  });
  return item;
}

function searchLibrary() {
  const words = $("library-search").value.toLowerCase().trim();
  let shown = 0;
  for (const item of library.values()) {
    item.node.hidden = !item.title().toLowerCase().includes(words);
    if (!item.node.hidden) shown++;
  }
  $("library-empty").hidden = shown > 0;
  $("library-empty").textContent = library.size ? `No sounds match “${$("library-search").value.trim()}”.` : "The board is empty. Add a sound to get started.";
}

$("library-search").addEventListener("input", searchLibrary);

async function refresh() {
  let data;
  try {
    data = await api("/api/admin/sounds");
  } catch (err) {
    if (err.status === 401) return signedOut();
    if ($("panel").hidden) return signedOut(err.message);
    return toast(err.message);
  }
  sync(requests, data.waiting, $("request-rows"), requestRow);
  sync(library, data.live, $("library-rows"), libraryRow);
  $("requests-empty").hidden = data.waiting.length > 0;
  $("waiting-count").hidden = !data.waiting.length;
  $("waiting-count").textContent = data.waiting.length;
  document.title = `${data.waiting.length ? `(${data.waiting.length}) ` : ""}Admin | Stripes Soundboard`;
  searchLibrary();
  $("login").hidden = true;
  $("panel").hidden = $("logout").hidden = false;
}

// ---------- adding your own ----------

const queue = new Set();
let adding = false;

function updateQueue() {
  $("add-actions").hidden = !queue.size;
  $("add-all").textContent = queue.size === 1 ? "Add to the board" : `Add all ${queue.size} to the board`;
}

function unqueue(item) {
  takeOut(item.node);
  URL.revokeObjectURL(item.url);
  queue.delete(item);
  updateQueue();
}

async function addToQueue(files) {
  openTab("add");
  for (const file of files) {
    const problem = fileProblem(file);
    if (problem) { toast(`${file.name}: ${problem}`); continue; }
    const url = URL.createObjectURL(file);
    const item = Object.assign(row({ title: titleFromFile(file), url, meta: fileSize(file.size) }), { file, url, peaks: "" });
    const drop = el("button", { type: "button", className: "btn btn-quiet" }, "Take off list");
    drop.addEventListener("click", () => unqueue(item));
    item.buttons.append(drop);
    item.node.addEventListener("submit", (e) => { e.preventDefault(); $("add-all").focus(); });
    queue.add(item);
    $("add-rows").append(item.node);
    updateQueue();
    item.ready = analyse(file).then(({ peaks, duration }) => {
      item.peaks = peaks;
      item.wave.replaceChildren(waveform(peaks));
      item.info.textContent = `${clock(duration)}, ${fileSize(file.size)}`;
    }).catch(() => {});
    await item.ready; // one at a time, so a big batch doesn't use up the memory
  }
}

$("add-all").addEventListener("click", async () => {
  if (adding) return;
  adding = true;
  $("add-all").disabled = $("add-clear").disabled = true;
  let added = 0;
  for (const item of [...queue]) {
    if (!queue.has(item)) continue;
    item.setError();
    item.busy(true);
    item.node.classList.add("sending");
    try {
      await item.ready;
      await send("/api/admin/sounds", item.file, { title: item.input.value, peaks: item.peaks }, (part) =>
        item.node.style.setProperty("--done", part)
      );
      unqueue(item);
      added++;
    } catch (err) {
      if (err.status === 401) { signedOut("You were signed out. Sign in to finish adding your sounds."); item.busy(false); break; }
      item.setError(err.message);
    }
    item.busy(false);
    item.node.classList.remove("sending");
  }
  adding = false;
  $("add-all").disabled = $("add-clear").disabled = false;
  if (added) {
    toast(added === 1 ? "1 sound is on the board" : `${added} sounds are on the board`);
    await refresh();
  }
});

$("add-clear").addEventListener("click", () => { for (const item of [...queue]) unqueue(item); });
dropzone($("drop"), $("files"), (files) => { if (!$("panel").hidden) addToQueue(files); });

// ---------- mod menu link ----------

$("index-url").textContent = `${location.origin}/SoundIndex.txt`;
$("copy-index").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText($("index-url").textContent);
    toast("Link copied");
  } catch {
    getSelection().selectAllChildren($("index-url"));
    toast("Press Ctrl+C to copy the link");
  }
});

// ---------- start ----------

openTab(TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : "requests");
await refresh();
const refreshIfOpen = () => { if (!document.hidden && !$("panel").hidden && !adding) refresh(); };
document.addEventListener("visibilitychange", refreshIfOpen);
setInterval(refreshIfOpen, 30000);
