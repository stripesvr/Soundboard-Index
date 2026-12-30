import { isAdmin, login, logout } from "./auth.js";
import { adminList, audio, publicList, removeSound, setTitle, soundIndex, upload } from "./sounds.js";
import { fail, sameOrigin } from "./util.js";

const LIST = "/api/sounds";
const INDEX = "/SoundIndex.txt";
const CACHE_SECONDS = 60;

// The two public lists are the same for everyone, so they are kept for a minute. A busy mod menu
// then costs one database read a minute instead of one per player.
async function cached(origin, path, ctx, make) {
  const key = origin + path;
  const hit = await caches.default.match(key);
  if (hit) return hit;
  const made = await make();
  const res = new Response(made.body, made);
  res.headers.set("cache-control", `public, max-age=${CACHE_SECONDS}`);
  res.headers.set("access-control-allow-origin", "*");
  res.headers.set("x-content-type-options", "nosniff");
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}

const clearLists = (origin) => Promise.all([LIST, INDEX].map((path) => caches.default.delete(origin + path)));

async function readJson(req) {
  if (Number(req.headers.get("content-length")) > 4096) return null;
  return req.json().catch(() => null);
}

async function admin(req, env, url) {
  const route = `${req.method} ${url.pathname.slice("/api/admin".length)}`;
  if (route === "POST /login") return login(req, env, await readJson(req));

  // Everything below needs a signed-in admin.
  if (!(await isAdmin(req, env))) return fail(401, "Sign in first.");

  if (route === "POST /logout") return logout(req, env);
  if (route === "GET /sounds") return adminList(env);

  let res;
  const [, method, id, action] = /^(\w+) \/sounds\/([0-9a-f]{16})(?:\/(\w+))?$/.exec(route) || [];
  if (route === "POST /sounds") res = await upload(req, env, "approved");
  else if (method === "GET" && action === "audio") return audio(req, env, id, "pending");
  else if (method === "POST" && action === "approve") res = await setTitle(env, id, await readJson(req), true);
  else if (method === "PATCH" && !action) res = await setTitle(env, id, await readJson(req), false);
  else if (method === "DELETE" && !action) res = await removeSound(env, id);
  else return fail(404, "Not found.");

  if (res.ok) await clearLists(url.origin);
  return res;
}

async function handle(req, env, ctx) {
  const url = new URL(req.url);
  const path = url.pathname;
  const reading = req.method === "GET" || req.method === "HEAD";
  if (url.protocol === "http:" && url.hostname !== "localhost") {
    return reading ? Response.redirect(url.href.replace("http:", "https:"), 301) : fail(403, "Use https:// to open this site.");
  }
  if (!reading && !sameOrigin(req)) return fail(403, "That request didn't come from this site.");

  if (path.startsWith("/api/admin/")) return admin(req, env, url);
  if (path === "/api/submit" && req.method === "POST") return upload(req, env, "pending");
  if (!reading) return fail(405, "Not allowed.");

  if (path === LIST) return cached(url.origin, LIST, ctx, () => publicList(env));
  if (path.toLowerCase() === INDEX.toLowerCase()) return cached(url.origin, INDEX, ctx, () => soundIndex(env, url.origin));
  const [, id] = /^\/sounds\/([0-9a-f]{16})\.mp3$/.exec(path) || [];
  if (id) return audio(req, env, id, "approved");
  return fail(404, "Not found.");
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await handle(req, env, ctx);
    } catch (err) {
      console.error(err);
      return fail(500, "Something went wrong. Try again.");
    }
  },
};
