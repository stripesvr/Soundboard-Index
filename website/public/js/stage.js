// The background: stripes that rise from the bottom of the screen with whatever is playing. Each
// one follows a slice of the sound, bass in the middle and treble at the edges. The rest of the
// page stays plain so the sounds are easy to read.

const BANDS = 24;
const RED = "#ff4d55";
const root = document.documentElement;

const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float ratio, pitch, kick, bands[${BANDS}];
uniform vec3 color;
out vec4 paint;

float band(float at) {
  float x = clamp(at, 0.0, 1.0) * float(${BANDS} - 1);
  int i = int(x);
  return mix(bands[i], bands[min(i + 1, ${BANDS} - 1)], smoothstep(0.0, 1.0, x - float(i)));
}

void main() {
  vec2 p = gl_FragCoord.xy / ratio; // y counts up from the bottom
  float lean = -p.y * 0.2;
  float along = (p.x + lean) / pitch;
  float foot = (floor(along) + 0.5) * pitch;
  float loud = band(abs(foot / size.x - 0.5) * 2.0);

  float height = min(size.y, 900.0) * (0.03 + 0.4 * loud);
  float fade = clamp(1.0 - p.y / height, 0.0, 1.0);
  float edge = 0.75 / (pitch * min(ratio, 1.0));
  float ink = 1.0 - smoothstep(0.17 - edge, 0.17 + edge, abs(fract(along) - 0.5));
  float light = fade * (0.3 + 0.1 * kick);
  paint = vec4(mix(vec3(0.043, 0.043, 0.051), color, ink * light), 1.0);
}`;

function rgb(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

// ---------- listening ----------

let context, analyser, spectrum;

// Runs from the click that starts a sound, because browsers only allow audio after one. If the
// browser has no Web Audio the sound still plays, just without the show.
export function listen(player) {
  try {
    if (!context) {
      if (navigator.audioSession) navigator.audioSession.type = "playback";
      context = new AudioContext();
      analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      spectrum = new Uint8Array(analyser.frequencyBinCount);
      context.createMediaElementSource(player).connect(analyser).connect(context.destination);
    }
    if (context.state !== "running") context.resume();
  } catch {
    analyser = null;
  }
}

const bands = new Float32Array(BANDS).fill(0.15);
const high = new Float32Array(BANDS).fill(0.4);
const low = new Float32Array(BANDS).fill(0.1);
let kick = 0, bassAverage = 0, lastKick = 0;

// Slices from 40 Hz to 11 kHz, evenly spaced the way ears hear them.
function bandLevel(i) {
  const hz = (n) => 40 * (11000 / 40) ** (n / BANDS);
  const bin = context.sampleRate / analyser.fftSize;
  const from = Math.floor(hz(i) / bin);
  const to = Math.max(from + 1, Math.ceil(hz(i + 1) / bin));
  let sum = 0;
  for (let n = from; n < to; n++) sum += spectrum[n];
  return sum / (to - from) / 255;
}

function hear(seconds, step) {
  const playing = source && analyser;
  if (playing) analyser.getByteFrequencyData(spectrum);
  let bass = 0;
  for (let i = 0; i < BANDS; i++) {
    let goal = 0.08 + 0.05 * Math.sin(seconds * 0.5 + i * 0.45);
    if (playing) {
      const level = bandLevel(i);
      if (i < 5) bass += level / 5;
      // Each slice is measured between its own recent quietest and loudest, so a song that is
      // loud all the way through moves as much as a quiet one.
      high[i] = Math.max(level, high[i] - step * 0.06);
      low[i] = Math.min(level, low[i] + step * 0.09, high[i]);
      const span = Math.max(0.16, high[i] - low[i]);
      goal = level < 0.04 ? 0 : 0.1 + 0.9 * Math.max(0, (level - low[i]) / span) ** 1.7;
    }
    const speed = goal > bands[i] ? 26 : playing ? 6 : 2;
    bands[i] += (goal - bands[i]) * Math.min(1, step * speed);
  }
  kick = Math.max(0, kick - step * 3.2);
  if (playing && bass > 0.35 && bass > bassAverage * 1.09 && seconds - lastKick > 0.34) { // under three a second, so it never strobes
    lastKick = seconds;
    kick = 1;
  }
  bassAverage += (bass - bassAverage) * Math.min(1, step * 5);
}

// ---------- drawing ----------

const canvas = document.getElementById("stage");
const color = rgb(RED);
let source = null, goalColor = rgb(RED), draw = null, last = 0, skip = false;
let pace = 1 / 60, sharpness = 1.5;

function setUp() {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.bindAttribLocation(program, 0, "at");
  gl.vertexAttribPointer(gl.getAttribLocation(program, "at"), 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(["size", "ratio", "pitch", "kick", "bands", "color"].map((name) => [name, gl.getUniformLocation(program, name)]));

  return () => {
    const ratio = Math.min(devicePixelRatio || 1, sharpness);
    const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.uniform2f(at.size, innerWidth, innerHeight);
    gl.uniform1f(at.ratio, ratio);
    gl.uniform1f(at.pitch, Math.max(16, Math.min(28, innerWidth / 48)));
    gl.uniform1fv(at.bands, bands);
    gl.uniform1f(at.kick, kick);
    gl.uniform3fv(at.color, color);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

function frame(now) {
  if (!on || document.hidden) { last = 0; return; }
  requestAnimationFrame(frame);
  // Half speed is plenty while nothing is playing, and is easier on the battery.
  skip = !source && !skip;
  if (skip) return;
  const seconds = now / 1000;
  const step = last ? Math.min(0.1, seconds - last) : 0.016;
  last = seconds;
  // Slower devices get a softer picture rather than a choppy one.
  if (source) pace += (step - pace) * 0.03;
  if (pace > 1 / 38 && sharpness > 0.5) { sharpness = sharpness > 1 ? 1 : sharpness * 0.7; pace = 1 / 60; }
  hear(seconds, step);
  for (let i = 0; i < 3; i++) color[i] += (goalColor[i] - color[i]) * Math.min(1, step * 5);
  draw?.();
  source?.style.setProperty("--kick", kick.toFixed(3));
}

// Called when a sound starts (with the thing that was clicked) and when it stops (with null).
export function perform(node) {
  source?.style.removeProperty("--kick");
  source = node;
  const tone = (node && getComputedStyle(node).getPropertyValue("--tone").trim()) || RED;
  root.style.setProperty("--hot", tone);
  goalColor = rgb(tone);
}

// ---------- on and off ----------

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const saved = () => { try { return localStorage.getItem("effects"); } catch { return null; } };
let on = false;

function setEffects(value) {
  const starting = value && !on;
  on = value;
  root.classList.toggle("still", !on);
  if (starting) requestAnimationFrame(frame);
  if (!on) { bands.fill(0.08); draw?.(); }
  const button = document.getElementById("effects");
  button.setAttribute("aria-pressed", String(on));
  button.title = on ? "Turn background effects off" : "Turn background effects on";
}

draw = setUp();
if (!draw) canvas.hidden = true;
document.getElementById("effects").addEventListener("click", () => {
  setEffects(!on);
  try { localStorage.setItem("effects", on ? "on" : "off"); } catch {}
});
document.addEventListener("visibilitychange", () => { if (!document.hidden && on) requestAnimationFrame(frame); });
addEventListener("resize", () => { if (!on) draw?.(); });
setEffects(saved() ? saved() === "on" : !calm.matches);
