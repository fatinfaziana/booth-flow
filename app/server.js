// BoothFlow: ticket numbers, entry booking, booth queues and live headcount for a mall event.
// No dependencies. Start with:  node app/server.js      (needs Node 18+)
// Layout (booths, gates, mall plan) comes from app/event.json, written by tools/export-event.js.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");

const ROOT = __dirname, PUB = path.join(ROOT, "public"), DATA = path.join(ROOT, "data"), STATE_FILE = path.join(DATA, "state.json");
const EVENT = JSON.parse(fs.readFileSync(path.join(ROOT, "event.json"), "utf8"));
const SET = EVENT.settings;
const PORT = +(process.env.PORT || SET.port || 8140);
const HOST = process.env.HOST || "0.0.0.0";          // 0.0.0.0 so phones on the same Wi-Fi can reach it
const MIN = 60000;
const BOOTH = Object.fromEntries(EVENT.booths.map(b => [b.id, b]));

/* ---------------- time and entry slots ---------------- */
const pad = (n, w = 4) => String(n).padStart(w, "0");
const hhmm = t => { const d = new Date(t); return pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2); };
const dayKey = () => new Date().toDateString();
function todayAt(s) { const [h, m] = s.split(":").map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); }
function eventHours() {
  const now = Date.now(), step = SET.slotMinutes * MIN;
  let open = todayAt(SET.open), close = todayAt(SET.close), demo = false;
  // outside opening hours: run a 12-hour demo day starting now, so the system can be tried any time
  if (now < open - 60 * MIN || now >= close) { open = Math.floor(now / step) * step; close = open + 12 * 60 * MIN; demo = true; }
  return { open, close, demo };
}
const slotStarts = () => { const out = [], step = SET.slotMinutes * MIN; for (let t = S.hours.open; t < S.hours.close; t += step) out.push(t); return out; };

/* ---------------- state ---------------- */
let S;
function fresh() {
  return { day: dayKey(), hours: eventHours(), seq: { B: 0, W: 0 }, boothSeq: {}, visitors: {}, bookings: {},
    booths: {}, log: [], capacity: SET.floorCapacity, version: 0 };
}
function load() {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { /* first run */ }
  if (!s || s.day !== dayKey()) s = fresh();
  for (const b of EVENT.booths) s.booths[b.id] = s.booths[b.id] || { current: null, served: 0, open: true };
  return s;
}
S = load();
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(S)); fs.renameSync(STATE_FILE + ".tmp", STATE_FILE); }, 250);
}
function log(msg) { S.log.unshift({ t: Date.now(), msg }); if (S.log.length > 100) S.log.length = 100; }
function changed(msg) { if (msg) log(msg); S.version++; save(); broadcast(); }

/* ---------------- headcount rules ---------------- */
const visitors = () => Object.values(S.visitors);
const headcount = () => visitors().filter(v => v.status === "inside").length;
// booked visitors due now or in the next slot who are not in yet: their places are kept free
function reserved() {
  const now = Date.now(), step = SET.slotMinutes * MIN;
  return visitors().filter(v => v.type === "booked" && v.status === "booked" && v.slot <= now + step && v.slot + step + SET.graceMinutes * MIN >= now).length;
}
const calledWalkins = () => visitors().filter(v => v.type === "walkin" && v.status === "called").length;
const room = () => S.capacity - headcount() - reserved() - calledWalkins();
const waitingList = () => visitors().filter(v => v.status === "waiting").sort((a, b) => a.createdAt - b.createdAt);
const bookedIn = slot => visitors().filter(v => v.type === "booked" && v.slot === slot && v.status !== "cancelled").length;

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };

// every few seconds: expire no-shows, then call waiting walk-ins while there is room
function tick() {
  if (S.day !== dayKey()) { S = load(); changed("New day: tickets reset"); return; }
  const now = Date.now(), step = SET.slotMinutes * MIN; let ch = false;
  for (const v of visitors()) {
    if (v.type === "booked" && v.status === "booked" && now > v.slot + step + SET.graceMinutes * MIN) { v.status = "expired"; log(`${v.code} missed their ${hhmm(v.slot)} entry slot`); ch = true; }
    if (v.status === "called" && now > v.calledAt + SET.callWindowMinutes * MIN) { v.status = "expired"; log(`${v.code} did not come to the gate in time`); ch = true; }
  }
  for (const v of waitingList()) { if (room() <= 0) break; v.status = "called"; v.calledAt = now; log(`Walk-in ${v.code} called to the gate`); ch = true; }
  if (ch) changed();
}
setInterval(tick, 5000);

/* ---------------- visitors ---------------- */
function createVisitor(body) {
  const now = Date.now(), step = SET.slotMinutes * MIN, id = crypto.randomBytes(9).toString("base64url");
  let v;
  if (body.type === "booked") {
    const slot = Number(body.slot);
    if (!slotStarts().includes(slot)) fail(400, "That time slot does not exist.");
    if (slot + step + SET.graceMinutes * MIN < now) fail(400, "That slot has already passed.");
    if (bookedIn(slot) >= SET.slotCapacity) fail(409, "That slot is full. Please pick another time.");
    v = { id, code: "B-" + pad(++S.seq.B), type: "booked", slot, status: "booked", createdAt: now };
    S.visitors[id] = v; changed(`${v.code} booked entry at ${hhmm(slot)}`);
  } else if (body.type === "walkin") {
    const now2 = now, hasRoom = room() > 0 && waitingList().length === 0;
    v = { id, code: "W-" + pad(++S.seq.W), type: "walkin", status: hasRoom ? "called" : "waiting", createdAt: now2 };
    if (hasRoom) v.calledAt = now2;
    S.visitors[id] = v; changed(hasRoom ? `Walk-in ${v.code} can enter now` : `Walk-in ${v.code} joined the waiting list`);
  } else fail(400, "Choose walk-in or a booked slot.");
  return v;
}
const getVisitor = id => S.visitors[id] || fail(404, "Ticket not found. It may be from an earlier day.");
const byCode = code => visitors().find(v => v.code === String(code || "").trim().toUpperCase());
const activeBookings = vid => Object.values(S.bookings).filter(k => k.visitor === vid && ["queued", "called", "serving"].includes(k.status));

function cancelVisitor(id) {
  const v = getVisitor(id);
  if (!["booked", "waiting", "called"].includes(v.status)) fail(409, "This ticket can't be cancelled now.");
  v.status = "cancelled"; changed(`${v.code} cancelled`); tick();
}
function leave(v, how) {
  v.status = "left"; v.leftAt = Date.now();
  for (const k of activeBookings(v.id)) { k.status = "cancelled"; if (S.booths[k.booth].current === k.id) S.booths[k.booth].current = null; }
  changed(`${v.code} left (${how})`); tick();
}

/* ---------------- gates ---------------- */
function checkin(code) {
  const v = byCode(code), now = Date.now();
  if (!v) fail(404, "No ticket with that number today.");
  if (v.status === "inside") fail(409, `${v.code} is already inside.`);
  if (["left", "cancelled", "expired"].includes(v.status)) fail(409, `${v.code} is ${v.status}. They need a new ticket.`);
  if (v.status === "waiting") fail(409, `${v.code} is #${waitingList().indexOf(v) + 1} in the waiting list and has not been called yet.`);
  if (v.type === "booked" && now < v.slot - SET.earlyMinutes * MIN) fail(409, `${v.code} is booked for ${hhmm(v.slot)}. Please come back closer to that time.`);
  if (headcount() >= S.capacity) fail(409, "The floor is full right now. Please wait a moment.");
  v.status = "inside"; v.inAt = now; changed(`${v.code} entered`);
  return { ok: true, code: v.code, message: `${v.code} checked in.` };
}
function checkout(code) {
  const v = byCode(code);
  if (!v) fail(404, "No ticket with that number today.");
  if (v.status !== "inside") fail(409, `${v.code} is not inside (status: ${v.status}).`);
  leave(v, "gate");
  return { ok: true, code: v.code, message: `${v.code} checked out.` };
}

/* ---------------- booth queues ---------------- */
const queue = boothId => Object.values(S.bookings).filter(k => k.booth === boothId && k.status === "queued").sort((a, b) => a.n - b.n);
const svcOf = boothId => EVENT.categories[BOOTH[boothId].category].avgServiceMin;
const boothWait = boothId => (queue(boothId).length + (S.booths[boothId].current ? 1 : 0)) * svcOf(boothId);

function book(vid, body) {
  const v = getVisitor(vid);
  if (v.status !== "inside") fail(409, "Check in at an entry gate first, then you can take booth numbers.");
  const active = activeBookings(vid);
  if (active.length >= SET.maxActiveBookings) fail(409, `You can hold ${SET.maxActiveBookings} booth numbers at a time. Finish or cancel one first.`);
  let boothId = body.booth;
  if (body.category !== undefined) {
    const cat = Number(body.category);
    if (!EVENT.categories[cat]) fail(400, "Unknown category.");
    if (active.some(k => BOOTH[k.booth].category === cat)) fail(409, `You already have a ${EVENT.categories[cat].name} number.`);
    // level the load: the open booth in this category with the shortest wait
    const options = EVENT.booths.filter(b => b.category === cat && S.booths[b.id].open);
    if (!options.length) fail(409, `No ${EVENT.categories[cat].name} booth is open right now.`);
    boothId = options.reduce((best, b) => boothWait(b.id) < boothWait(best.id) ? b : best).id;
  }
  if (!BOOTH[boothId]) fail(400, "Unknown booth.");
  if (!S.booths[boothId].open) fail(409, `Booth ${boothId} is closed.`);
  const n = S.boothSeq[boothId] = (S.boothSeq[boothId] || 0) + 1;
  const k = { id: crypto.randomBytes(6).toString("base64url"), visitor: vid, booth: boothId, n, code: `${boothId}-${pad(n, 3)}`, status: "queued", createdAt: Date.now() };
  S.bookings[k.id] = k; changed(`${v.code} took number ${k.code}`);
  return k;
}
function cancelBooking(vid, kid) {
  const k = S.bookings[kid];
  if (!k || k.visitor !== vid) fail(404, "Booth number not found.");
  if (!["queued", "called"].includes(k.status)) fail(409, "This number can't be cancelled now.");
  if (S.booths[k.booth].current === k.id) S.booths[k.booth].current = null;
  k.status = "cancelled"; changed(`${k.code} cancelled`);
}
function finishCurrent(id, how) {
  const st = S.booths[id], k = st.current && S.bookings[st.current];
  if (!k) return null;
  k.status = how; k.doneAt = Date.now(); st.current = null;
  if (how === "done") st.served++;
  return k;
}
function boothAction(id, action) {
  const st = S.booths[id] || fail(404, "Unknown booth.");
  const cur = st.current && S.bookings[st.current];
  switch (action) {
    case "next": {
      const prev = finishCurrent(id, cur && cur.status === "called" ? "noshow" : "done");
      const k = queue(id)[0];
      if (!k) { changed(prev ? `${prev.code} finished at ${id}` : null); return { message: "Nobody is waiting." }; }
      k.status = "called"; k.calledAt = Date.now(); st.current = k.id; changed(`${k.code} called at booth ${id}`);
      return { message: `Calling ${k.code}` };
    }
    case "serve": if (!cur || cur.status !== "called") fail(409, "Call a number first."); cur.status = "serving"; cur.serveAt = Date.now(); changed(); return { message: `Serving ${cur.code}` };
    case "done": { const k = finishCurrent(id, "done") || fail(409, "Nobody is being served."); changed(`${k.code} finished at ${id}`); return { message: `${k.code} done` }; }
    case "noshow": { const k = finishCurrent(id, "noshow") || fail(409, "No number is called."); changed(`${k.code} did not show at ${id}`); return { message: `${k.code} skipped` }; }
    case "open": st.open = true; changed(`Booth ${id} opened`); return { message: "Booth open" };
    case "close": st.open = false; changed(`Booth ${id} closed`); return { message: "Booth closed. People already waiting keep their numbers." };
    default: fail(400, "Unknown action.");
  }
}

/* ---------------- views ---------------- */
function boothState(id) {
  const st = S.booths[id], cur = st.current && S.bookings[st.current];
  return { id, category: BOOTH[id].category, open: st.open, nowServing: cur ? cur.code : null, nowStatus: cur ? cur.status : null, queue: queue(id).length, waitMin: Math.round(boothWait(id)), served: st.served };
}
function slotsView() {
  const now = Date.now(), step = SET.slotMinutes * MIN;
  return slotStarts().map(t => {
    const vs = visitors().filter(v => v.type === "booked" && v.slot === t);
    return { t, label: `${hhmm(t)}–${hhmm(t + step)}`, cap: SET.slotCapacity, booked: vs.filter(v => v.status !== "cancelled").length,
      arrived: vs.filter(v => v.inAt).length, past: t + step + SET.graceMinutes * MIN < now };
  });
}
function status() {
  return { name: SET.eventName, now: Date.now(), demo: S.hours.demo, capacity: S.capacity, headcount: headcount(), reserved: reserved(),
    room: Math.max(0, room()), waiting: waitingList().length, called: visitors().filter(v => v.status === "called").map(v => v.code),
    booths: EVENT.booths.map(b => boothState(b.id)), version: S.version };
}
function visitorView(id) {
  const v = getVisitor(id), wl = waitingList(), step = SET.slotMinutes * MIN;
  const bookings = Object.values(S.bookings).filter(k => k.visitor === id && k.status !== "cancelled").sort((a, b) => a.createdAt - b.createdAt).map(k => {
    const ahead = k.status === "queued" ? queue(k.booth).findIndex(x => x.id === k.id) : 0;
    const bs = boothState(k.booth);
    return { id: k.id, code: k.code, booth: k.booth, category: BOOTH[k.booth].category, status: k.status, ahead,
      waitMin: k.status === "queued" ? Math.round((ahead + (bs.nowServing ? 1 : 0)) * svcOf(k.booth)) : 0, nowServing: bs.nowServing };
  });
  return { id: v.id, code: v.code, type: v.type, status: v.status, slot: v.slot, slotLabel: v.slot ? `${hhmm(v.slot)}–${hhmm(v.slot + step)}` : null,
    waitingPos: v.status === "waiting" ? wl.indexOf(v) + 1 : null, callDeadline: v.calledAt ? v.calledAt + SET.callWindowMinutes * MIN : null,
    earliestEntry: v.slot ? v.slot - SET.earlyMinutes * MIN : null, maxActiveBookings: SET.maxActiveBookings, bookings };
}
function lanUrls() {
  const out = [];
  if (HOST !== "0.0.0.0" && HOST !== "::") return out;   // bound to this computer only: phones can't reach it
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(`http://${a.address}:${PORT}`);
  return out;
}
function config() {
  return { name: SET.eventName, slotMinutes: SET.slotMinutes, slotCapacity: SET.slotCapacity, maxActiveBookings: SET.maxActiveBookings,
    categories: EVENT.categories, booths: EVENT.booths, gates: EVENT.gates, hall: EVENT.hall, mall: EVENT.mall,
    foodCourt: EVENT.foodCourt, stage: EVENT.stage, slots: slotsView(), lanUrls: lanUrls(), port: PORT };
}
function admin() {
  const vs = visitors(), count = st => vs.filter(v => v.status === st).length;
  return { ...status(), slots: slotsView(), log: S.log.slice(0, 40),
    totals: { tickets: vs.length, booked: vs.filter(v => v.type === "booked").length, walkins: vs.filter(v => v.type === "walkin").length,
      inside: count("inside"), left: count("left"), waiting: count("waiting"), expired: count("expired"), cancelled: count("cancelled"),
      boothNumbers: Object.keys(S.bookings).length, served: Object.values(S.booths).reduce((t, b) => t + b.served, 0) },
    waitingList: waitingList().map(v => v.code),
    queues: Object.fromEntries(EVENT.booths.map(b => [b.id, queue(b.id).map(k => ({ code: k.code, since: k.createdAt }))])) };
}

/* ---------------- live updates (server-sent events) ---------------- */
const clients = new Set();
function broadcast() { const msg = `data: ${JSON.stringify({ v: S.version })}\n\n`; for (const res of clients) res.write(msg); }
setInterval(() => { for (const res of clients) res.write(": ping\n\n"); }, 25000);

/* ---------------- HTTP ---------------- */
function staffOk(req) {
  const given = Buffer.from(String(req.headers["x-staff-pin"] || "")), want = Buffer.from(String(SET.staffPin));
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}
const staff = fn => (req, body, m) => { if (!staffOk(req)) fail(401, "Staff PIN needed."); return fn(req, body, m); };
const ROUTES = [
  ["GET", "/api/config", () => config()],
  ["GET", "/api/status", () => status()],
  ["POST", "/api/visitors", (q, b) => visitorView(createVisitor(b).id)],
  ["GET", /^\/api\/visitors\/([\w-]+)$/, (q, b, m) => visitorView(m[1])],
  ["POST", /^\/api\/visitors\/([\w-]+)\/cancel$/, (q, b, m) => { cancelVisitor(m[1]); return visitorView(m[1]); }],
  ["POST", /^\/api\/visitors\/([\w-]+)\/leave$/, (q, b, m) => { const v = getVisitor(m[1]); if (v.status !== "inside") fail(409, "You're not checked in."); leave(v, "self check-out"); return visitorView(m[1]); }],
  ["POST", /^\/api\/visitors\/([\w-]+)\/bookings$/, (q, b, m) => { book(m[1], b); return visitorView(m[1]); }],
  ["POST", /^\/api\/visitors\/([\w-]+)\/bookings\/([\w-]+)\/cancel$/, (q, b, m) => { cancelBooking(m[1], m[2]); return visitorView(m[1]); }],
  ["POST", "/api/staff/login", staff(() => ({ ok: true }))],
  ["POST", "/api/gate/checkin", staff((q, b) => checkin(b.code))],
  ["POST", "/api/gate/checkout", staff((q, b) => checkout(b.code))],
  ["POST", /^\/api\/booths\/([\w-]+)\/(next|serve|done|noshow|open|close)$/, staff((q, b, m) => ({ ...boothAction(m[1], m[2]), booth: boothState(m[1]), queue: queue(m[1]).map(k => k.code) }))],
  ["GET", /^\/api\/booths\/([\w-]+)$/, staff((q, b, m) => ({ booth: boothState(m[1]), queue: queue(m[1]).map(k => ({ code: k.code, since: k.createdAt })) }))],
  ["GET", "/api/admin", staff(() => admin())],
  ["POST", "/api/admin/capacity", staff((q, b) => { const c = Math.round(Number(b.capacity)); if (!(c >= 1 && c <= 5000)) fail(400, "Capacity must be 1–5000."); S.capacity = c; changed(`Floor capacity set to ${c}`); tick(); return { ok: true }; })],
  ["POST", "/api/admin/reset", staff(() => { const old = S; S = fresh(); for (const b of EVENT.booths) S.booths[b.id] = { current: null, served: 0, open: true }; S.version = old.version + 1; changed("Demo reset: all tickets cleared"); return { ok: true }; })],
];
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", c => { data += c; if (data.length > 10000) { reject(new HttpError(413, "Request too large.")); req.destroy(); } });
    req.on("end", () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new HttpError(400, "Bad JSON.")); } });
  });
}
function send(res, code, obj) { res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname;
  try {
    if (p === "/api/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(`data: ${JSON.stringify({ v: S.version })}\n\n`); clients.add(res); req.on("close", () => clients.delete(res)); return;
    }
    if (p.startsWith("/api/")) {
      for (const [method, pattern, fn] of ROUTES) {
        if (method !== req.method) continue;
        const m = typeof pattern === "string" ? (pattern === p ? [p] : null) : p.match(pattern);
        if (!m) continue;
        const body = req.method === "POST" ? await readBody(req) : {};
        return send(res, 200, fn(req, body, m));
      }
      return send(res, 404, { error: "Not found." });
    }
    // static files from app/public; the 3D simulator is served from the project root at /simulator
    let file = p === "/" ? path.join(PUB, "index.html") : p === "/simulator" ? path.join(ROOT, "..", "index.html") : path.join(PUB, path.normalize(p).replace(/^([/\\])+/, ""));
    if (!file.startsWith(PUB) && file !== path.join(ROOT, "..", "index.html")) return send(res, 403, { error: "Forbidden." });
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
      res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache" }); res.end(buf);
    });
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.code, { error: e.message });
    console.error(e); send(res, 500, { error: "Something went wrong." });
  }
});
server.listen(PORT, HOST, () => {
  console.log(`BoothFlow ticket system for "${SET.eventName}"`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  Phones on the same Wi-Fi:  ${u}`);
  if (S.hours.demo) console.log(`  Outside opening hours (${SET.open}–${SET.close}): running a 12-hour demo day from ${hhmm(S.hours.open)}.`);
  console.log(`  Staff PIN (gate, booth, organiser pages): ${SET.staffPin}  · change it in app/event.json`);
});
