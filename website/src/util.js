const enc = new TextEncoder();

export const now = () => Math.floor(Date.now() / 1000);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

export const fail = (status, error) => json({ error }, status);

export function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));

export async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

export async function hmac(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, enc.encode(text));
}

// Browsers always send Origin on these requests, so another website can't make them for you.
export function sameOrigin(req) {
  return req.headers.get("origin") === new URL(req.url).origin;
}

// IPv6 users can switch address freely, so they are grouped by /64 network. The address is
// hashed before it is stored.
export async function visitorKey(req, env) {
  let ip = req.headers.get("cf-connecting-ip") || "unknown";
  if (ip.includes(":")) ip = networkOf(ip);
  return hex(await hmac(env.ADMIN_PASSWORD || "not set up", "visitor:" + ip)).slice(0, 32);
}

function networkOf(ip) {
  const [head, tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const gap = ip.includes("::") ? Array(Math.max(0, 8 - left.length - right.length)).fill("0") : [];
  return [...left, ...gap, ...right].slice(0, 4).map((part) => part.replace(/^0+(?=.)/, "")).join(":");
}

// Counts one hit and says whether it is still within the limit. The count goes up in a single
// statement, so sending many requests at once can't slip past it.
export async function allow(env, key, max, windowSeconds) {
  const start = Math.floor(now() / windowSeconds) * windowSeconds;
  const row = await env.DB.prepare(
    `INSERT INTO counters (key, window_start, count) VALUES (?1, ?2, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN window_start = ?2 THEN count + 1 ELSE 1 END, window_start = ?2
     RETURNING count`
  ).bind(key, start).first();
  return row.count <= max;
}

export const forget = (env, key) => env.DB.prepare("DELETE FROM counters WHERE key = ?").bind(key).run();
