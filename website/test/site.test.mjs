// Runs the real Worker locally with an empty database and tries to break it: npm test
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import worker from "../src/index.js";
import { cleanTitle } from "../src/title.js";

const PORT = 8798;
const BASE = `http://localhost:${PORT}`;
const PASSWORD = "correct horse battery";
const store = mkdtempSync(join(tmpdir(), "soundboard-"));
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const wrangler = join(import.meta.dirname, "../node_modules/.bin/wrangler");
const cwd = join(import.meta.dirname, "..");
let server;

before(async () => {
  execFileSync(wrangler, ["d1", "migrations", "apply", "DB", "--local", "--persist-to", store], { cwd, env, stdio: "ignore" });
  server = spawn(wrangler, ["dev", "--port", PORT, "--host", `localhost:${PORT}`, "--persist-to", store, "--var", `ADMIN_PASSWORD:${PASSWORD}`], { cwd, env, stdio: "ignore", detached: true });
  for (let i = 0; i < 100; i++) {
    if (await fetch(BASE + "/api/sounds").then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("The local server didn't start");
});

after(() => {
  try { process.kill(-server.pid); } catch {}
  rmSync(store, { recursive: true, force: true });
});

// A valid MP3 made of `frames` 128 kbps frames. A different seed gives a different file.
let seed = 0;
function mp3(frames = 40, fill = ++seed) {
  const data = Buffer.alloc(frames * 417, fill % 250);
  for (let i = 0; i < frames; i++) data.set([0xff, 0xfb, 0x90, 0x00], i * 417);
  data.writeUInt32BE(fill, 100);
  return data;
}

const call = async (method, path, { body, ip = "203.0.113.1", cookie, origin = BASE, headers = {} } = {}) => {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(BASE + path, {
    method,
    body: raw ? body : body && JSON.stringify(body),
    headers: { "cf-connecting-ip": ip, ...(origin && { origin }), ...(cookie && { cookie }), "content-type": raw ? "audio/mpeg" : "application/json", ...headers },
  });
  const bytes = Buffer.from(await res.arrayBuffer());
  let data = null;
  try { data = JSON.parse(bytes); } catch {}
  return { status: res.status, headers: res.headers, bytes, data };
};

const submit = (title, body = mp3(), more = {}, peaks = "") => call("POST", `/api/submit?title=${encodeURIComponent(title)}&peaks=${peaks}`, { body, ip: `198.51.100.${++seed % 250}`, ...more });
async function signIn(ip = "192.0.2.1") {
  const res = await call("POST", "/api/admin/login", { body: { password: PASSWORD }, ip });
  assert.equal(res.status, 200);
  return res.headers.get("set-cookie").split(";")[0];
}
const index = async () => (await call("GET", "/SoundIndex.txt")).bytes.toString();

test("a sound goes from upload to approval to the mod menu index", async () => {
  const file = mp3();
  const sent = await submit("First Upload", file);
  assert.equal(sent.status, 201);
  assert.ok(!(await index()).includes("First Upload"));
  assert.equal((await call("GET", `/sounds/${sent.data.id}.mp3`)).status, 404, "a waiting sound is not public");

  const cookie = await signIn();
  const { data } = await call("GET", "/api/admin/sounds", { cookie });
  const waiting = data.waiting.find((s) => s.id === sent.data.id);
  assert.equal(waiting.title, "First Upload");
  assert.deepEqual((await call("GET", waiting.url, { cookie })).bytes, file, "the admin can listen first");

  const ok = await call("POST", `/api/admin/sounds/${sent.data.id}/approve`, { cookie, body: { title: "Better Title" } });
  assert.deepEqual([ok.status, ok.data.title], [200, "Better Title"]);
  const line = (await index()).split("\n").find((l) => l.startsWith("Better Title;"));
  assert.equal(line, `Better Title;${BASE}/sounds/${sent.data.id}.mp3`);
  const played = await call("GET", `/sounds/${sent.data.id}.mp3`);
  assert.deepEqual([played.status, played.headers.get("content-type")], [200, "audio/mpeg"]);
  assert.deepEqual(played.bytes, file);
  assert.equal((await call("POST", `/api/admin/sounds/${sent.data.id}/approve`, { cookie, body: {} })).status, 404, "can't be approved twice");
});

test("approving without a title keeps the one that was sent", async () => {
  const cookie = await signIn();
  const sent = await submit("Keep This");
  assert.equal((await call("POST", `/api/admin/sounds/${sent.data.id}/approve`, { cookie })).data.title, "Keep This");
});

test("the admin can add, rename and remove without approval", async () => {
  const cookie = await signIn();
  const added = await call("POST", "/api/admin/sounds?title=Mine", { cookie, body: mp3() });
  assert.equal(added.status, 201);
  assert.match(await index(), /^Mine;/m);
  assert.equal((await call("PATCH", `/api/admin/sounds/${added.data.id}`, { cookie, body: { title: "Mine Two" } })).status, 200);
  assert.match(await index(), /^Mine Two;/m);
  assert.equal((await call("DELETE", `/api/admin/sounds/${added.data.id}`, { cookie })).status, 200);
  assert.doesNotMatch(await index(), /^Mine/m);
  assert.equal((await call("GET", `/sounds/${added.data.id}.mp3`)).status, 404);
});

test("every admin action is refused without a valid session", async () => {
  const sent = await submit("Locked");
  const id = sent.data.id;
  const actions = [
    ["GET", "/api/admin/sounds"], ["POST", "/api/admin/sounds?title=Sneaky", { body: mp3() }],
    ["POST", `/api/admin/sounds/${id}/approve`, { body: {} }], ["PATCH", `/api/admin/sounds/${id}`, { body: { title: "x" } }],
    ["DELETE", `/api/admin/sounds/${id}`], ["GET", `/api/admin/sounds/${id}/audio`], ["POST", "/api/admin/logout"],
  ];
  const cookies = [undefined, "__Host-admin=", "__Host-admin=" + "0".repeat(64), "__Host-admin=' OR 1=1 --", "admin=true"];
  for (const cookie of cookies) {
    for (const [method, path, more] of actions) {
      assert.equal((await call(method, path, { ...more, cookie })).status, 401, `${method} ${path} with ${cookie}`);
    }
  }
  for (const path of ["//api/admin/sounds", "/api/admin", "/API/ADMIN/sounds", "/api/admin/../admin/sounds", "/api/%61dmin/sounds"]) {
    assert.ok([401, 404].includes((await call("GET", path)).status), path);
  }
  assert.doesNotMatch(await index(), /Locked|Sneaky/);
});

test("signing out ends the session on the server", async () => {
  const cookie = await signIn();
  assert.equal((await call("GET", "/api/admin/sounds", { cookie })).status, 200);
  await call("POST", "/api/admin/logout", { cookie });
  assert.equal((await call("GET", "/api/admin/sounds", { cookie })).status, 401);
});

test("the session cookie can't be read by scripts or sent by other sites", async () => {
  const res = await call("POST", "/api/admin/login", { body: { password: PASSWORD }, ip: "192.0.2.9" });
  const cookie = res.headers.get("set-cookie");
  for (const part of ["__Host-", "HttpOnly", "Secure", "SameSite=Strict", "Path=/"]) assert.ok(cookie.includes(part), part);
});

test("guessing the password is cut off, even with many guesses at once", async () => {
  const ip = "192.0.2.50";
  const guesses = await Promise.all(Array.from({ length: 30 }, (_, i) => call("POST", "/api/admin/login", { body: { password: "guess" + i }, ip })));
  assert.equal(guesses.filter((r) => r.status === 401).length, 5);
  assert.equal(guesses.filter((r) => r.status === 429).length, 25);
  assert.equal((await call("POST", "/api/admin/login", { body: { password: PASSWORD }, ip })).status, 429, "the right password waits too");
  const v6 = await Promise.all(Array.from({ length: 12 }, (_, i) => call("POST", "/api/admin/login", { body: { password: "x" }, ip: `2001:db8:1:2::${i + 1}` })));
  assert.equal(v6.filter((r) => r.status === 401).length, 5, "IPv6 neighbours count as one visitor");
});

test("odd login bodies are refused", async () => {
  for (const [i, body] of [{}, { password: "" }, { password: null }, { password: [PASSWORD] }, { password: { a: 1 } }, { password: "x".repeat(3000) }, [], "x"].entries()) {
    assert.equal((await call("POST", "/api/admin/login", { body, ip: `192.0.2.${100 + i}` })).status, 401);
  }
});

test("other websites can't make requests for the admin", async () => {
  const cookie = await signIn();
  for (const origin of ["https://evil.example", "null", null]) {
    assert.equal((await call("POST", "/api/admin/sounds?title=Forged", { cookie, origin, body: mp3() })).status, 403);
    assert.equal((await call("POST", "/api/admin/login", { origin, body: { password: PASSWORD } })).status, 403);
  }
});

test("only real MP3s get in", async () => {
  const wav = Buffer.concat([Buffer.from("RIFF....WAVEfmt "), Buffer.alloc(50000, 7)]);
  for (const body of [Buffer.from("<script>alert(1)</script>".repeat(500)), wav, Buffer.from("ID3\x04\0\0\0\0\0\0" + "x".repeat(9000)), Buffer.alloc(9000, 255), Buffer.concat([mp3(4), Buffer.alloc(60000, 1)])]) {
    assert.equal((await submit("Fake", body)).status, 415);
  }
  assert.equal((await submit("Too big", Buffer.alloc(15 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await submit("   ")).status, 400);
});

test("a title can't add lines to the index or point outside a folder", async () => {
  assert.equal(cleanTitle("Song;https://evil.example/x.mp3\nFake;https://evil.example/y.mp3"), "Song,https--evil.example-x.mp3 Fake,https--evil.example-y.mp");
  assert.equal(cleanTitle("..\\..\\Windows"), "-..-Windows");
  assert.equal(cleanTitle("\u202Egnp.3pm\u200B <color=red>"), "gnp.3pm color=red");
  assert.equal(cleanTitle(" \u2028\t. "), "");
  assert.equal([...cleanTitle("😀".repeat(100))].length, 60);

  const cookie = await signIn();
  const before = (await index()).split("\n").length;
  await call("POST", `/api/admin/sounds?title=${encodeURIComponent("A;http://x\r\nB;http://y")}`, { cookie, body: mp3() });
  const lines = (await index()).split("\n");
  assert.equal(lines.length, before + 1);
  for (const line of lines) assert.equal(line.split(";").length, 2, line);
});

test("the first songs keep their titles through the same cleaning", async () => {
  const lines = (await index()).split("\n").filter((l) => l.includes("raw.githubusercontent.com"));
  assert.equal(lines.length, 33);
  for (const line of lines) assert.equal(cleanTitle(line.split(";")[0]), line.split(";")[0]);
});

test("the same title or the same file can't be live twice", async () => {
  const cookie = await signIn();
  const file = mp3();
  assert.equal((await call("POST", "/api/admin/sounds?title=Only%20One", { cookie, body: file })).status, 201);
  assert.equal((await call("POST", "/api/admin/sounds?title=only%20one", { cookie, body: mp3() })).status, 409);
  assert.equal((await submit("Another Name", file)).status, 409);
  const sent = await submit("ONLY ONE");
  assert.equal(sent.status, 201);
  assert.equal((await call("POST", `/api/admin/sounds/${sent.data.id}/approve`, { cookie, body: {} })).status, 409);
  assert.equal((await call("POST", `/api/admin/sounds/${sent.data.id}/approve`, { cookie, body: { title: "Only Two" } })).status, 200);
});

test("a downloaded sound can't be sent in again, even after it's saved in another way", async () => {
  const cookie = await signIn();
  const shape = "0123456789abcdef".repeat(3);
  const louder = "1133456789abcdef".repeat(3);
  const other = "fedcba9876543210".repeat(3);
  const add = await call("POST", `/api/admin/sounds?title=Original&peaks=${shape}`, { cookie, body: mp3(400) });
  assert.equal(add.status, 201);
  const saved = await call("GET", `/download/${add.data.id}`);
  assert.equal(saved.status, 200);
  assert.equal(saved.headers.get("content-disposition"), "attachment; filename*=UTF-8''Original.mp3");

  const again = (body, peaks) => submit("Sneaky", body, {}, peaks);
  const same = await again(saved.bytes, other);
  assert.deepEqual([same.status, same.data.error], [409, 'That sound is already on the board as "Original".'], "the same file");
  const resaved = await again(mp3(404), louder);
  assert.deepEqual([resaved.status, resaved.data.error], [409, 'That sound is already on the board as "Original".'], "saved again");

  const newSong = await again(mp3(400), other);
  assert.equal(newSong.status, 201, "a different song of the same length is fine");
  assert.equal((await again(mp3(600), shape)).status, 201, "so is one with a similar shape and another length");
  const waiting = await again(mp3(402), other);
  assert.deepEqual([waiting.status, waiting.data.error], [409, "That sound is already waiting for approval."]);
  assert.equal((await call("GET", `/download/${newSong.data.id}`)).status, 404, "waiting sounds can't be downloaded");
  assert.equal((await call("POST", `/api/admin/sounds?title=On%20Purpose&peaks=${shape}`, { cookie, body: mp3(400) })).status, 201, "the admin can add a look-alike");
});

test("songs hosted on GitHub download under their own title", async (t) => {
  let asked, answer = () => new Response("song bytes", { headers: { "content-length": "10" } });
  t.mock.method(globalThis, "fetch", async (url) => { asked = url; return answer(); });
  const row = { title: "Tom's (Mix)", url: "https://raw.example/song.mp3" };
  const DB = { prepare: () => ({ bind: () => ({ first: async () => row }) }) };
  const get = () => worker.fetch(new Request("https://sounds.example/download/0123456789abcdef"), { DB }, {});
  const res = await get();
  assert.equal(asked, row.url);
  assert.equal(res.headers.get("content-disposition"), "attachment; filename*=UTF-8''Tom%27s%20%28Mix%29.mp3");
  assert.equal(await res.text(), "song bytes");
  answer = () => new Response("nope", { status: 429 });
  assert.equal((await get()).status, 502);
});

test("one visitor can't flood the approval list", async () => {
  const all = await Promise.all(Array.from({ length: 16 }, (_, i) => submit("Flood " + i, mp3(), { ip: "198.51.100.251" })));
  assert.equal(all.filter((r) => r.status === 201).length, 12);
  assert.equal(all.filter((r) => r.status === 429).length, 4);
});

test("browsers never keep an old copy of the board or the index", async () => {
  for (const path of ["/api/sounds", "/SoundIndex.txt"]) {
    for (let i = 0; i < 3; i++) assert.equal((await call("GET", path)).headers.get("cache-control"), "no-store", path);
  }
});

test("players can seek", async () => {
  const cookie = await signIn();
  const file = mp3(100);
  const { data } = await call("POST", "/api/admin/sounds?title=Seek", { cookie, body: file });
  const path = `/sounds/${data.id}.mp3`;
  for (const [range, from, to] of [["bytes=100-199", 100, 199], ["bytes=41000-", 41000, 41699], ["bytes=-50", 41650, 41699]]) {
    const res = await call("GET", path, { headers: { range } });
    assert.deepEqual([res.status, res.headers.get("content-range")], [206, `bytes ${from}-${to}/41700`]);
    assert.deepEqual(res.bytes, file.subarray(from, to + 1));
  }
  const all = await call("GET", path, { headers: { range: "bytes=0-" } });
  assert.deepEqual(all.bytes, file);
  const head = await fetch(BASE + path, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), "41700");
});

test("pages are locked down with security headers", async () => {
  for (const path of ["/", "/admin"]) {
    const { status, headers } = await call("GET", path);
    assert.equal(status, 200);
    assert.match(headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'none'/);
    assert.doesNotMatch(headers.get("content-security-policy"), /unsafe/);
    assert.equal(headers.get("x-content-type-options"), "nosniff");
  }
});

test("unencrypted requests are sent to https or refused", async () => {
  const visit = await worker.fetch(new Request("http://sounds.example/SoundIndex.txt"), {}, {});
  assert.deepEqual([visit.status, visit.headers.get("location")], [301, "https://sounds.example/SoundIndex.txt"]);
  const login = await worker.fetch(new Request("http://sounds.example/api/admin/login", { method: "POST", body: "{}", headers: { origin: "http://sounds.example" } }), {}, {});
  assert.equal(login.status, 403);
});

test("admin stays off until a long enough password is set", async () => {
  for (const ADMIN_PASSWORD of [undefined, "", "7 chars"]) {
    const req = new Request("https://sounds.example/api/admin/login", { method: "POST", body: JSON.stringify({ password: ADMIN_PASSWORD ?? "" }), headers: { origin: "https://sounds.example" } });
    assert.equal((await worker.fetch(req, { ADMIN_PASSWORD }, {})).status, 503);
  }
});
