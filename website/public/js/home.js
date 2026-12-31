import { $, analyse, api, clock, dropzone, el, fileProblem, playButton, playIcon, saveIcon, seek, send, stopIcon, stopPlaying, titleFromFile, toggle, toneAt, waveform } from "./common.js";

// ---------- upload ----------

const form = $("upload");
let picked = null;
let sending = false;

function show(step) {
  $("drop").hidden = step !== "drop";
  $("ready").hidden = step !== "ready";
  $("sent").hidden = step !== "sent";
}

function setError(message = "") {
  $("error").textContent = message;
}

function reset() {
  stopPlaying();
  if (picked) URL.revokeObjectURL(picked.url);
  picked = null;
  setError();
  show("drop");
}

async function pick([file]) {
  if (sending) return;
  const problem = fileProblem(file);
  if (problem) return setError(problem);
  reset();
  const mine = (picked = { file, url: URL.createObjectURL(file), peaks: "" });
  const preview = form.querySelector(".preview");
  const button = playButton(preview, () => "your sound", mine.url, () => setError("Your browser can’t play this file. You can still send it."));
  button.id = "preview-play";
  $("preview-play").replaceWith(button);
  $("preview-wave").replaceChildren(waveform());
  $("preview-time").textContent = "";
  $("title").value = titleFromFile(file);
  show("ready");
  $("title").focus();
  $("title").select();
  mine.ready = analyse(file).then(({ peaks, duration }) => {
    mine.peaks = peaks;
    if (picked !== mine) return;
    $("preview-wave").replaceChildren(waveform(peaks));
    $("preview-time").textContent = clock(duration);
  }).catch(() => {}); // Without a waveform the upload still works. The server has the final say on the file.
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (sending || !picked) return;
  const title = $("title").value.trim();
  if (!title) {
    setError("Give the sound a title.");
    return $("title").focus();
  }
  sending = true;
  setError();
  $("send").disabled = $("change").disabled = $("title").disabled = true;
  $("send").textContent = "Sending…";
  $("bar").hidden = false;
  try {
    await picked.ready; // the waveform is how the server spots a sound that's already on the board
    const saved = await send("/api/submit", picked.file, { title, peaks: picked.peaks }, (part) =>
      $("bar").style.setProperty("--done", part)
    );
    reset();
    $("sent-title").textContent = `“${saved.title}” is sent`;
    show("sent");
    $("sent").focus();
  } catch (err) {
    setError(err.message);
  } finally {
    sending = false;
    $("send").disabled = $("change").disabled = $("title").disabled = false;
    $("send").textContent = "Send for approval";
    $("bar").hidden = true;
    $("bar").style.removeProperty("--done");
  }
});

$("change").addEventListener("click", () => $("file").click());
$("again").addEventListener("click", () => { reset(); $("file").focus(); });
dropzone($("drop"), $("file"), pick);

// ---------- now playing ----------

let dockSound = null;
let dragging = false;

function showDock(sound) {
  $("dock").classList.toggle("open", !!sound);
  $("dock").inert = !sound;
  if (!sound) return;
  dockSound = sound;
  $("dock-title").textContent = sound.title;
  $("dock-wave").replaceChildren(waveform(sound.peaks));
  moveDock(0, 0);
}

function moveDock(at, seconds) {
  $("dock").style.setProperty("--at", `${at * 100}%`);
  if (!dragging) $("dock-seek").value = Math.round(at * 1000);
  const time = `${clock(seconds * 1000)} / ${clock(dockSound.duration)}`;
  if ($("dock-time").textContent !== time) {
    $("dock-time").textContent = time;
    $("dock-seek").setAttribute("aria-valuetext", time);
  }
}

$("dock-stop").append(stopIcon());
$("dock-stop").addEventListener("click", stopPlaying);
$("dock-seek").addEventListener("pointerdown", () => { dragging = true; });
$("dock-seek").addEventListener("input", (e) => seek(e.target.value / 1000));
for (const done of ["change", "pointerup", "pointercancel"]) $("dock-seek").addEventListener(done, () => { dragging = false; });
showDock(null);

// ---------- the board ----------

const pads = $("pads");
let sounds = [];

function pad(sound) {
  const icon = el("span", { className: "pad-icon" }, playIcon());
  const time = el("span", {}, clock(sound.duration));
  const play = el("button", { type: "button", className: "pad-play" },
    el("span", { className: "pad-title" }, sound.title),
    el("span", { className: "pad-foot" }, icon, time, waveform(sound.peaks))
  );
  const save = el("a", { className: "pad-save", href: `/download/${sound.id}`, download: `${sound.title}.mp3`, title: "Download" }, saveIcon());
  save.setAttribute("aria-label", `Download ${sound.title}`);
  const node = el("div", { className: "pad" }, play, save);
  play.setAttribute("aria-pressed", "false");
  play.addEventListener("click", () => {
    time.textContent = clock(sound.duration);
    toggle(node, sound.url, (playing) => {
      icon.replaceChildren(playing ? stopIcon() : playIcon());
      play.setAttribute("aria-pressed", String(playing));
      showDock(playing && sound);
    }, () => { time.textContent = "Couldn’t play"; }, moveDock);
  });
  return node;
}

function search() {
  const words = $("search").value.toLowerCase().trim();
  let shown = 0;
  for (const { sound, node } of sounds) {
    node.hidden = !sound.title.toLowerCase().includes(words);
    if (!node.hidden) shown++;
  }
  $("empty").hidden = shown > 0;
  $("empty").textContent = sounds.length ? `No sounds match “${$("search").value.trim()}”.` : "The board is empty. Upload the first sound.";
}

$("search").addEventListener("input", search);

// Adds what's new and takes out what's gone. Pads that stay are left alone, so a sound that is
// playing keeps playing.
async function load() {
  // "no-store" also skips old copies of the list that browsers may have kept.
  const list = await api("/api/sounds", { cache: "no-store" });
  const old = new Map(sounds.map((entry) => [entry.sound.id, entry]));
  sounds = list.map((sound) => {
    const entry = old.get(sound.id);
    old.delete(sound.id);
    return entry && entry.sound.title === sound.title ? entry : { sound, node: pad(sound), replaces: entry };
  });
  for (const { node } of [...old.values(), ...sounds.flatMap((entry) => entry.replaces || [])]) {
    if (node.classList.contains("playing")) stopPlaying();
    node.remove();
  }
  sounds.forEach((entry, i) => {
    delete entry.replaces;
    if (pads.children[i] !== entry.node) pads.insertBefore(entry.node, pads.children[i] || null);
    if (!entry.node.classList.contains("playing")) entry.node.style.setProperty("--tone", toneAt(i));
  });
  $("count").textContent = sounds.length;
  search();
}

try {
  await load();
} catch {
  $("empty").hidden = false;
  $("empty").textContent = "The board didn’t load. Refresh the page to try again.";
}

const reload = () => { if (!document.hidden) load().catch(() => {}); };
document.addEventListener("visibilitychange", reload);
setInterval(reload, 20000);
