import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { CHARACTERS } from "./characters.js";
import { generateBurst, generateReplies, mode } from "./generator.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(here, "data");
const DB_FILE = path.join(DATA_DIR, "chat.json");
const PASSWORD = process.env.BREAKROOM_PASSWORD || ""; // optional basic auth
const BOSS = process.env.BOSS_NAME || "Teelo";
const MIN_GAP = Number(process.env.BURST_MIN_MINUTES || 45) * 60_000;
const MAX_GAP = Number(process.env.BURST_MAX_MINUTES || 180) * 60_000;
const MAX_PER_DAY = Number(process.env.MAX_BURSTS_PER_DAY || 12);
const HISTORY_FOR_CONTEXT = 60;

// ---------------------------------------------------------------- storage
fs.mkdirSync(DATA_DIR, { recursive: true });
let db = { messages: [], nextBurstAt: 0, burstLog: [] };
try {
  db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) };
} catch {}
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  }, 200);
}

const delivered = () => db.messages.filter((m) => m.ts <= Date.now());
const pending = () => db.messages.filter((m) => m.ts > Date.now());

/** Queue generated messages so they "type in" one by one, like a live chat. */
function enqueue(msgs, startDelayMs, { burstId } = {}) {
  let t = Math.max(Date.now(), ...db.messages.map((m) => m.ts)) + startDelayMs;
  for (const m of msgs) {
    db.messages.push({
      id: crypto.randomUUID(),
      author: m.author,
      text: m.text,
      reactions: m.reactions || [],
      ts: t,
      burstId,
    });
    // reading + typing time: longer messages take longer
    t += 2500 + Math.min(m.text.length * 60, 9000) + Math.random() * 4000;
  }
  db.messages = db.messages.slice(-2000);
  save();
}

// ---------------------------------------------------------------- scheduler
let busy = false;
const randomGap = () => MIN_GAP + Math.random() * (MAX_GAP - MIN_GAP);

async function runBurst(opts = {}) {
  if (busy) return false;
  busy = true;
  try {
    const msgs = await generateBurst(delivered().slice(-HISTORY_FOR_CONTEXT), opts);
    enqueue(msgs, 1500, { burstId: crypto.randomUUID() });
    db.burstLog = [...db.burstLog.filter((t) => t > Date.now() - 86_400_000), Date.now()];
    console.log(`[breakroom] new conversation: ${msgs.length} messages`);
    return true;
  } catch (err) {
    console.error("[breakroom] burst failed:", err.message);
    return false;
  } finally {
    db.nextBurstAt = Date.now() + randomGap();
    save();
    busy = false;
  }
}

function tick() {
  const today = db.burstLog.filter((t) => t > Date.now() - 86_400_000).length;
  if (Date.now() >= db.nextBurstAt && today < MAX_PER_DAY && !pending().length) runBurst();
}
setInterval(tick, 30_000);
setTimeout(tick, 4000);
if (!db.messages.length || !db.nextBurstAt) db.nextBurstAt = Date.now() + 3000; // first run

// ---------------------------------------------------------------- http
function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(type === "application/json" ? JSON.stringify(body) : body);
}

function authorized(req) {
  if (!PASSWORD) return true;
  const [scheme, value] = (req.headers.authorization || "").split(" ");
  if (scheme !== "Basic" || !value) return false;
  const pass = Buffer.from(value, "base64").toString().split(":").slice(1).join(":");
  const a = Buffer.from(pass), b = Buffer.from(PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error("too large");
  }
  return JSON.parse(raw || "{}");
}

const server = http.createServer(async (req, res) => {
  if (!authorized(req)) {
    res.writeHead(401, { "www-authenticate": 'Basic realm="breakroom"' });
    return res.end("shh, this is a private channel");
  }
  const url = new URL(req.url, "http://x");

  try {
    if (req.method === "GET" && url.pathname === "/api/state") {
      const since = Number(url.searchParams.get("since") || 0);
      const next = pending()[0];
      return send(res, 200, {
        boss: BOSS,
        mode,
        characters: CHARACTERS.map(({ persona, ...c }) => c),
        messages: delivered().filter((m) => m.ts > since).slice(-300),
        typing: next && next.ts - Date.now() < 9000 ? next.author : busy ? "__someone" : null,
        nextBurstAt: db.nextBurstAt,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/messages") {
      const { text } = await readJson(req);
      const clean = String(text || "").trim().slice(0, 1000);
      if (!clean) return send(res, 400, { error: "empty" });
      // The boss walked in: everyone drops what they were typing.
      db.messages = delivered();
      db.messages.push({ id: crypto.randomUUID(), author: "boss", text: clean, reactions: [], ts: Date.now() });
      save();
      send(res, 200, { ok: true });
      if (!busy) {
        busy = true;
        try {
          const replies = await generateReplies(delivered().slice(-HISTORY_FOR_CONTEXT), clean);
          enqueue(replies, 800);
        } catch (err) {
          console.error("[breakroom] reply failed:", err.message);
          enqueue([{ author: "copilot", text: `sorry @${BOSS.toLowerCase()}, we're having technical difficulties (${err.message}). I've scheduled a sync about it.`, reactions: [] }], 500);
        } finally {
          busy = false;
        }
      }
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/poke") {
      const { legacy } = await readJson(req).catch(() => ({}));
      if (busy || pending().length) return send(res, 409, { error: "they're already talking" });
      send(res, 202, { ok: true });
      return runBurst({ forceLegacy: Boolean(legacy) });
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return send(res, 200, fs.readFileSync(path.join(here, "public", "index.html")), "text/html; charset=utf-8");
    }
    send(res, 404, { error: "not found" });
  } catch (err) {
    if (!res.headersSent) send(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`[breakroom] #breakroom open at http://localhost:${PORT} — mode: ${mode}`);
});
