const V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

function readFrame(b, at) {
  if (b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (b[at + 1] >> 3) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
  const layer = (b[at + 1] >> 1) & 3; // 1 = Layer III
  const bitrate = b[at + 2] >> 4;
  const rate = (b[at + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rate === 3) return null;
  const hz = RATES[version][rate];
  const kbps = (version === 3 ? V1 : V2)[bitrate];
  const length = Math.floor(((version === 3 ? 144 : 72) * kbps * 1000) / hz) + ((b[at + 2] >> 1) & 1);
  return { length, ms: ((version === 3 ? 1152 : 576) / hz) * 1000 };
}

function skipId3(b) {
  let at = 0;
  while (b[at] === 0x49 && b[at + 1] === 0x44 && b[at + 2] === 0x33) {
    const size = (b[at + 6] << 21) | (b[at + 7] << 14) | (b[at + 8] << 7) | b[at + 9];
    if ((b[at + 6] | b[at + 7] | b[at + 8] | b[at + 9]) & 0x80) break;
    at += 10 + size + (b[at + 5] & 0x10 ? 10 : 0);
  }
  return at;
}

// Walks every frame rather than trusting the file name or type. Returns the length in
// milliseconds, or null when the file isn't really an MP3.
export function mp3Duration(b) {
  const start = skipId3(b);
  let at = start, frames = 0, audio = 0, junk = 0, ms = 0;
  while (at + 4 <= b.length) {
    const frame = readFrame(b, at);
    const next = frame && at + frame.length;
    if (frame && (next + 4 > b.length || readFrame(b, next) || frames > 0 && next + 128 >= b.length)) {
      frames++;
      audio += frame.length;
      ms += frame.ms;
      at = next;
    } else {
      at++;
      if (++junk > 262144 && junk > audio) return null;
    }
  }
  return frames >= 4 && audio > junk ? Math.round(ms) : null;
}
