import { $, analyse, api, clock, dropzone, el, fileProblem, playButton, playIcon, send, stopIcon, stopPlaying, titleFromFile, toggle, waveform } from "./common.js";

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
  try {
    const { peaks, duration } = await analyse(file);
    if (picked !== mine) return;
    mine.peaks = peaks;
    $("preview-wave").replaceChildren(waveform(peaks));
    $("preview-time").textContent = clock(duration);
  } catch {
    // Without a waveform the upload still works. The server has the final say on the file.
  }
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

// ---------- the board ----------

const pads = $("pads");
let sounds = [];

function pad(sound) {
  const icon = el("span", { className: "pad-icon" }, playIcon());
  const time = el("span", {}, clock(sound.duration));
  const node = el("button", { type: "button", className: "pad" },
    waveform(sound.peaks),
    el("span", { className: "pad-title" }, sound.title),
    el("span", { className: "pad-foot" }, time, icon)
  );
  node.setAttribute("aria-pressed", "false");
  node.addEventListener("click", () => {
    time.textContent = clock(sound.duration);
    toggle(node, sound.url, (playing) => {
      icon.replaceChildren(playing ? stopIcon() : playIcon());
      node.setAttribute("aria-pressed", String(playing));
    }, () => { time.textContent = "Couldn’t play"; });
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

try {
  sounds = (await api("/api/sounds")).map((sound) => ({ sound, node: pad(sound) }));
  pads.append(...sounds.map(({ node }) => node));
  $("count").textContent = sounds.length;
  search();
} catch {
  $("empty").hidden = false;
  $("empty").textContent = "The board didn’t load. Refresh the page to try again.";
}
