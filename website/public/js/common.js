import { listen, perform } from "./stage.js";

// Never type a password into, or upload from, an unencrypted page.
if (location.protocol === "http:" && location.hostname !== "localhost") location.replace(location.href.replace("http:", "https:"));

export const $ = (id) => document.getElementById(id);
export const MAX_FILE = 15 * 1024 * 1024;
const BARS = 48;

export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function svg(viewBox, path) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  node.setAttribute("viewBox", viewBox);
  node.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  node.append(shape);
  return node;
}

export const playIcon = () => svg("0 0 24 24", "M8 5.5v13l11-6.5z");
export const stopIcon = () => svg("0 0 24 24", "M7 7h10v10H7z");
export const saveIcon = () => svg("0 0 24 24", "M12 4v11M7 10.5l5 5 5-5M5 20h14");

export function clock(ms) {
  const s = ms > 0 && ms < 1000 ? 1 : Math.floor(ms / 1000 + 0.5);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export async function api(path, options = {}) {
  const { body, ...rest } = options;
  let res;
  try {
    res = await fetch(path, {
      ...rest,
      ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
    });
  } catch {
    throw Object.assign(new Error("Can't reach the site. Check your connection and try again."), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong. Try again."), { status: res.status });
  return data;
}

// ---------- waveforms ----------

// Draws the bars twice: once dim, once lit. The lit copy is clipped to --at, the play position.
export function waveform(peaks) {
  const bars = [...(peaks || "3".repeat(BARS))].map((digit, i) => {
    const half = 1 + (parseInt(digit, 16) / 15) * 18;
    return `M${i * 5 + 2} ${20 - half}V${20 + half}`;
  });
  const wave = el("span", { className: "wave" });
  for (const name of ["dim", "lit"]) {
    const copy = svg(`0 0 ${BARS * 5 - 1} 40`, bars.join(""));
    copy.setAttribute("preserveAspectRatio", "none");
    copy.classList.add(name);
    wave.append(copy);
  }
  return wave;
}

// Reads an MP3 in the browser to get its real waveform and length.
export async function analyse(file) {
  const context = new OfflineAudioContext(1, 1, 22050);
  const audio = await context.decodeAudioData(await file.arrayBuffer());
  const samples = audio.getChannelData(0);
  const levels = Array.from({ length: BARS }, (_, bar) => {
    const from = Math.floor((bar * samples.length) / BARS);
    const to = Math.floor(((bar + 1) * samples.length) / BARS);
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i] ** 2;
    return Math.sqrt(sum / Math.max(1, to - from));
  });
  const top = Math.max(...levels) || 1;
  return {
    peaks: levels.map((level) => Math.round((level / top) ** 2 * 15).toString(16)).join(""),
    duration: audio.duration * 1000,
  };
}

// ---------- colors ----------

// Pad colors. The rest of the site takes on a pad's color while it plays. Stepping by three means
// no two pads next to each other match, whatever the number of columns.
const TONES = ["#ff4d55", "#ff8b3d", "#ffd042", "#7be36a", "#45d9e6", "#8f9bff", "#ff74c8"];
export const toneAt = (i) => TONES[(i * 3) % TONES.length];

// ---------- playing ----------

const player = new Audio();
player.crossOrigin = "anonymous"; // lets the background hear the songs that are hosted on GitHub
let current = null;

function stop() {
  if (!current) return;
  player.pause();
  current.node.classList.remove("playing");
  current.node.style.removeProperty("--at");
  current.onChange?.(false);
  current = null;
  perform(null);
}

// Plays one sound at a time. `node` gets the "playing" class and the --at position.
export function toggle(node, url, onChange, onError, onMove) {
  const same = current?.node === node;
  stop();
  if (same) return;
  current = { node, onChange };
  const mine = current;
  player.src = url;
  listen(player);
  node.classList.add("playing");
  perform(node);
  onChange?.(true);
  player.play().catch((err) => {
    if (current !== mine || err.name === "AbortError") return;
    stop();
    onError?.();
  });
  const tick = () => {
    if (current !== mine) return;
    const at = player.currentTime / (player.duration || Infinity);
    node.style.setProperty("--at", `${at * 100}%`);
    onMove?.(at, player.currentTime);
    requestAnimationFrame(tick);
  };
  tick();
}

export const stopPlaying = stop;
export const seek = (part) => { if (player.duration) player.currentTime = part * player.duration; };
player.addEventListener("ended", stop);

export function playButton(node, name, url, onError) {
  const button = el("button", { type: "button", className: "play" });
  const show = (playing) => {
    button.replaceChildren(playing ? stopIcon() : playIcon());
    button.setAttribute("aria-label", `${playing ? "Stop" : "Play"} ${name()}`);
  };
  show(false);
  button.addEventListener("click", () => toggle(node, url, show, onError));
  return button;
}

// ---------- uploading ----------

export function titleFromFile(file) {
  return file.name.replace(/\.mp3$/i, "").replace(/_+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export function fileProblem(file) {
  if (!/\.mp3$/i.test(file.name) && file.type !== "audio/mpeg") return "That isn’t an MP3. Convert it to MP3 first, then upload it.";
  if (file.size > MAX_FILE) return "That file is over 15 MB. Try a shorter clip or a lower bitrate.";
  return "";
}

// XMLHttpRequest because fetch can't report upload progress.
export function send(path, file, { title, peaks }, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${path}?${new URLSearchParams({ title, peaks: peaks || "" })}`);
    xhr.setRequestHeader("content-type", "audio/mpeg");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error("The upload didn’t go through. Check your connection and try again."));
    xhr.onload = () => {
      if (xhr.status === 201) resolve(xhr.response);
      else reject(Object.assign(new Error(xhr.response?.error || "Something went wrong. Try again."), { status: xhr.status }));
    };
    xhr.send(file);
  });
}

export function dropzone(zone, input, onFiles) {
  input.addEventListener("change", () => {
    if (input.files.length) onFiles([...input.files]);
    input.value = "";
  });
  let depth = 0;
  const hasFiles = (e) => e.dataTransfer?.types.includes("Files");
  // The whole window accepts the drop, so a near miss doesn't open the MP3 in the tab.
  addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; zone.classList.add("over"); } });
  addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; zone.classList.remove("over"); } });
  addEventListener("dragover", (e) => hasFiles(e) && e.preventDefault());
  addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove("over");
    if (e.dataTransfer.files.length) onFiles([...e.dataTransfer.files]);
  });
}
