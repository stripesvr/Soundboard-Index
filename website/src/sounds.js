import { mp3Duration } from "./mp3.js";
import { cleanTitle } from "./title.js";
import { allow, fail, json, now, randomHex, visitorKey } from "./util.js";

const MB = 1024 * 1024;
const MAX_FILE = 15 * MB;
const MAX_WAITING = 300;
const MAX_WAITING_BYTES = 1024 * MB;

const NAME_TAKEN = "There's already a sound with that title. Pick a different one.";
const fileKey = (id) => `sounds/${id}.mp3`;
const isNameTaken = (err) => /UNIQUE constraint failed: sounds\.title|sounds_live_title/i.test(String(err));

// One upload = the raw MP3 as the request body, with ?title= and ?peaks= (waveform) in the URL.
export async function upload(req, env, status) {
  const url = new URL(req.url);
  const title = cleanTitle(url.searchParams.get("title"));
  if (!title) return fail(400, "Give the sound a title.");

  const length = Number(req.headers.get("content-length"));
  if (!length) return fail(411, "Choose an MP3 to upload.");
  if (length > MAX_FILE) return fail(413, "That file is over 15 MB. Try a shorter clip or a lower bitrate.");

  if (status === "pending") {
    const who = await visitorKey(req, env);
    if (!(await allow(env, "hour:" + who, 12, 3600)) || !(await allow(env, "day:" + who, 40, 86400))) {
      return fail(429, "That's a lot of uploads. Take a break and try again later.");
    }
    const waiting = await env.DB.prepare(
      "SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM sounds WHERE status = 'pending'"
    ).first();
    if (waiting.n >= MAX_WAITING || waiting.bytes + length > MAX_WAITING_BYTES) {
      return fail(503, "The approval list is full right now. Try again later.");
    }
  }

  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_FILE) return fail(413, "That file is over 15 MB. Try a shorter clip or a lower bitrate.");
  const duration = mp3Duration(bytes);
  if (duration === null) return fail(415, "That isn't an MP3. Convert it to MP3 first, then upload it.");

  const peaks = url.searchParams.get("peaks") || "";
  const id = randomHex(8);
  const { etag } = await env.FILES.put(fileKey(id), bytes, { httpMetadata: { contentType: "audio/mpeg" } });
  try {
    const same = await env.DB.prepare("SELECT title, status FROM sounds WHERE etag = ? ORDER BY status LIMIT 1").bind(etag).first();
    if (same) {
      await env.FILES.delete(fileKey(id));
      if (same.status === "approved") return fail(409, `That sound is already on the board as "${same.title}".`);
      return fail(409, "That sound is already waiting for approval.");
    }
    await env.DB.prepare(
      "INSERT INTO sounds (id, title, status, size, duration, peaks, etag, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    ).bind(id, title, status, bytes.length, duration, /^[0-9a-f]{48}$/.test(peaks) ? peaks : null, etag, now()).run();
  } catch (err) {
    await env.FILES.delete(fileKey(id));
    if (isNameTaken(err)) return fail(409, NAME_TAKEN);
    throw err;
  }
  return json({ id, title }, 201);
}

const live = (env) =>
  env.DB.prepare("SELECT * FROM sounds WHERE status = 'approved' ORDER BY title COLLATE NOCASE").all().then((r) => r.results);

const soundUrl = (sound, origin = "") => sound.url || `${origin}/sounds/${sound.id}.mp3`;

const forPage = (sound) => ({
  id: sound.id,
  title: sound.title,
  url: soundUrl(sound),
  duration: sound.duration,
  peaks: sound.peaks,
});

export async function publicList(env) {
  return Response.json((await live(env)).map(forPage));
}

// The file mod menus read: one "Name;URL" per line, with no empty line at the end.
export async function soundIndex(env, origin) {
  const lines = (await live(env)).map((s) => `${s.title};${soundUrl(s, origin)}`);
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8" } });
}

export async function adminList(env) {
  const { results } = await env.DB.prepare(
    "SELECT * FROM sounds WHERE status = 'pending' ORDER BY created_at, id"
  ).all();
  const extra = (s) => ({ size: s.size, createdAt: s.created_at });
  return json({
    waiting: results.map((s) => ({ ...forPage(s), ...extra(s), url: `/api/admin/sounds/${s.id}/audio` })),
    live: (await live(env)).map((s) => ({ ...forPage(s), ...extra(s) })),
  });
}

// Renames a sound and, for one that is waiting, puts it live at the same time.
export async function setTitle(env, id, body, approve) {
  let title = null;
  if (body?.title !== undefined) {
    title = cleanTitle(body.title);
    if (!title) return fail(400, "Give the sound a title.");
  } else if (!approve) {
    return fail(400, "Give the sound a title.");
  }
  try {
    const row = await env.DB.prepare(
      "UPDATE sounds SET title = COALESCE(?1, title), status = 'approved' WHERE id = ?2 AND status = ?3 RETURNING id, title"
    ).bind(title, id, approve ? "pending" : "approved").first();
    return row ? json(row) : fail(404, "That sound isn't there anymore.");
  } catch (err) {
    if (isNameTaken(err)) return fail(409, NAME_TAKEN);
    throw err;
  }
}

export async function removeSound(env, id) {
  const row = await env.DB.prepare("DELETE FROM sounds WHERE id = ? RETURNING url").bind(id).first();
  if (!row) return fail(404, "That sound isn't there anymore.");
  if (!row.url) await env.FILES.delete(fileKey(id));
  return json({ ok: true });
}

// Streams an MP3 from R2, including the partial requests players make to seek.
export async function audio(req, env, id, status) {
  const row = await env.DB.prepare("SELECT title FROM sounds WHERE id = ? AND status = ? AND url IS NULL").bind(id, status).first();
  if (!row) return fail(404, "Sound not found.");
  let file;
  try {
    file = await env.FILES.get(fileKey(id), { range: req.headers });
  } catch {
    return new Response(null, { status: 416 });
  }
  if (!file) return fail(404, "Sound not found.");
  const headers = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    etag: file.httpEtag,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.title).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16))}.mp3`,
    ...(status === "approved"
      ? { "cache-control": "public, max-age=3600", "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" }
      : { "cache-control": "private, no-store" }),
  };
  let code = 200, length = file.size;
  if (req.headers.has("range") && file.range) {
    const start = file.range.offset ?? file.size - file.range.suffix;
    length = file.range.length ?? file.size - start;
    if (length < file.size) {
      code = 206;
      headers["content-range"] = `bytes ${start}-${start + length - 1}/${file.size}`;
    }
  }
  headers["content-length"] = String(length);
  return new Response(req.method === "HEAD" ? null : file.body, { status: code, headers });
}
