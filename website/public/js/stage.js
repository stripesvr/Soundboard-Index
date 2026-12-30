// The background: a field of stripes that swells with whatever is playing. Each stripe follows
// one slice of the sound, bass in the middle and treble at the edges, and every kick sends a
// ripple out from the pad that is playing.

const BANDS = 24;
const RIPPLES = 6;
const RED = "#ff4d55";
const root = document.documentElement;

const VERTEX = `#version 300 es
in vec2 at;
void main() { gl_Position = vec4(at, 0.0, 1.0); }`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float ratio, time, pitch, bands[${BANDS}];
uniform vec2 origin, ripples[${RIPPLES}];
uniform vec3 color;
out vec4 paint;

float band(float at) {
  float x = clamp(at, 0.0, 1.0) * float(${BANDS} - 1);
  int i = int(x);
  return mix(bands[i], bands[min(i + 1, ${BANDS} - 1)], smoothstep(0.0, 1.0, x - float(i)));
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y * ratio - gl_FragCoord.y) / ratio;
  float lean = (p.y - size.y * 0.5) * 0.2 + sin(p.y * 0.0042 + time * 0.4) * 16.0;
  float along = (p.x + lean) / pitch;
  float middle = (floor(along) + 0.5) * pitch - lean;
  float side = abs(middle / size.x - 0.5) * 2.0;
  float loud = band(side);

  float line = size.y * (0.52 + 0.09 * sin(time * 0.31 + middle / size.x * 5.0));
  float reach = size.y * (0.1 + 0.34 * loud);
  float body = exp(-pow((p.y - line) / reach, 2.0));

  float ring = 0.0;
  float far = distance(p, origin);
  for (int i = 0; i < ${RIPPLES}; i++) ring += ripples[i].y * exp(-pow((far - ripples[i].x) / 80.0, 2.0));

  float width = min(0.03 + (0.05 + 0.36 * loud) * body + 0.26 * ring, 0.44);
  float edge = 0.75 / (pitch * min(ratio, 1.0));
  float ink = 1.0 - smoothstep(width - edge, width + edge, abs(fract(along) - 0.5));
  float light = min(0.14 + 0.34 * loud * body + 0.24 * ring, 0.5);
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
    let goal = 0.16 + 0.1 * Math.sin(seconds * 0.5 + i * 0.45);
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
    ripples.unshift({ born: seconds, power: Math.min(1, 0.55 + (bass - bassAverage) * 3) });
    ripples.length = Math.min(ripples.length, RIPPLES);
  }
  bassAverage += (bass - bassAverage) * Math.min(1, step * 5);
}

// ---------- drawing ----------

const canvas = document.getElementById("stage");
const meters = [...document.querySelectorAll(".idle-wave")].flatMap((holder) =>
  Array.from({ length: 41 }, (_, i) => {
    const bar = document.createElement("i");
    const height = 14 + 62 * Math.abs(Math.sin(i * 0.55) * Math.cos(i * 0.21 + 0.6)) + 22 * Math.sin((i / 40) * Math.PI);
    bar.style.setProperty("--h", `${Math.round(height)}%`);
    bar.style.setProperty("--i", i);
    holder.append(bar);
    return bar;
  })
);
const ripples = [];
const color = rgb(RED);
const origin = [innerWidth / 2, innerHeight / 2];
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
  const at = Object.fromEntries(["size", "ratio", "time", "pitch", "bands", "origin", "ripples", "color"].map((name) => [name, gl.getUniformLocation(program, name)]));

  return (seconds) => {
    const ratio = Math.min(devicePixelRatio || 1, sharpness);
    const width = Math.round(innerWidth * ratio), height = Math.round(innerHeight * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      gl.viewport(0, 0, width, height);
    }
    gl.uniform2f(at.size, innerWidth, innerHeight);
    gl.uniform1f(at.ratio, ratio);
    gl.uniform1f(at.time, seconds);
    gl.uniform1f(at.pitch, Math.max(15, Math.min(26, innerWidth / 52)));
    gl.uniform1fv(at.bands, bands);
    gl.uniform2fv(at.origin, origin);
    gl.uniform2fv(at.ripples, Array.from({ length: RIPPLES }, (_, i) => {
      const age = ripples[i] ? seconds - ripples[i].born : 9;
      return [age * 780, age < 2 ? ripples[i].power * Math.exp(-age * 1.9) : 0];
    }).flat());
    gl.uniform3fv(at.color, color);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

function follow() {
  if (!source) return;
  const box = source.getBoundingClientRect();
  if (!box.width) return;
  // When the pad is scrolled away the ripples come from the nearest edge instead.
  origin[0] = box.left + box.width / 2;
  origin[1] = Math.max(-40, Math.min(innerHeight + 40, box.top + box.height / 2));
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
  follow();
  for (let i = 0; i < 3; i++) color[i] += (goalColor[i] - color[i]) * Math.min(1, step * 5);
  draw?.(seconds);
  source?.style.setProperty("--kick", kick.toFixed(3));
  if (source) meters.forEach((bar, i) => {
    const slice = Math.abs(i / (meters.length - 1) - 0.5) * 2 * (BANDS - 1);
    bar.style.transform = `scaleY(${(0.25 + bands[Math.round(slice)] * 1.05).toFixed(3)})`;
  });
}

// Called when a sound starts (with the thing that was clicked) and when it stops (with null).
export function perform(node) {
  source?.style.removeProperty("--kick");
  source = node;
  root.classList.toggle("live", !!node);
  const tone = (node && getComputedStyle(node).getPropertyValue("--tone").trim()) || RED;
  root.style.setProperty("--hot", tone);
  goalColor = rgb(tone);
  if (!node) for (const bar of meters) bar.style.removeProperty("transform");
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
  if (!on) { bands.fill(0.16); ripples.length = 0; draw?.(0); }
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
addEventListener("resize", () => { if (!on) draw?.(0); });
setEffects(saved() ? saved() === "on" : !calm.matches);
