import { allow, fail, forget, hex, hmac, json, now, randomHex, sha256, visitorKey } from "./util.js";

const MIN_PASSWORD = 8;
const SESSION_SECONDS = 24 * 60 * 60;
const COOKIE = "__Host-admin";

const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;

// Admin stays switched off until a long enough password is set.
const isSetUp = (env) => typeof env.ADMIN_PASSWORD === "string" && env.ADMIN_PASSWORD.length >= MIN_PASSWORD;

const passwordTag = async (env) => hex(await hmac(env.ADMIN_PASSWORD, "admin session"));

// Both sides are hashed with a throwaway key first, so the comparison takes the same time
// whatever was typed and gives away neither the password nor its length.
async function passwordMatches(given, env) {
  const key = randomHex(32);
  const [a, b] = await Promise.all([hmac(key, given), hmac(key, env.ADMIN_PASSWORD)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

function readToken(req) {
  for (const part of (req.headers.get("cookie") || "").split(";")) {
    const [name, value] = part.trim().split("=");
    if (name === COOKIE && /^[0-9a-f]{64}$/.test(value || "")) return value;
  }
  return null;
}

export async function isAdmin(req, env) {
  const token = readToken(req);
  if (!token || !isSetUp(env)) return false;
  const row = await env.DB.prepare(
    "SELECT 1 FROM sessions WHERE token_hash = ? AND password_tag = ? AND expires_at > ?"
  ).bind(await sha256(token), await passwordTag(env), now()).first();
  return !!row;
}

export async function login(req, env, body) {
  if (!isSetUp(env)) return fail(503, `Admin isn't set up yet. Set an ADMIN_PASSWORD of ${MIN_PASSWORD} or more characters.`);
  const tries = "login:" + (await visitorKey(req, env));
  // Counted before the password is checked, so a flood of guesses is cut off too.
  if (!(await allow(env, tries, 5, 15 * 60))) return fail(429, "Too many tries. Wait 15 minutes, then try again.");

  const given = body?.password;
  if (typeof given !== "string" || given.length > 200 || !(await passwordMatches(given, env))) {
    return fail(401, "That password isn't right.");
  }

  // The cookie holds a random token. Only its hash is stored, so the database alone can't sign anyone in.
  const token = randomHex(32);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now()),
    env.DB.prepare("DELETE FROM counters WHERE window_start < ?").bind(now() - 2 * 86400),
    env.DB.prepare("INSERT INTO sessions (token_hash, password_tag, expires_at) VALUES (?, ?, ?)")
      .bind(await sha256(token), await passwordTag(env), now() + SESSION_SECONDS),
  ]);
  await forget(env, tries);
  return json({ ok: true }, 200, { "set-cookie": cookie(token, SESSION_SECONDS) });
}

export async function logout(req, env) {
  const token = readToken(req);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": cookie("", 0) });
}
