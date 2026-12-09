// JAFlow: ticket numbers, entry booking, booth queues and live headcount for a mall event.
// No dependencies. Start with:  node app/server.js      (needs Node 18+)
// Layout (booths, gates, mall plan) comes from app/event.json, written by tools/export-event.js.
"use strict";
const http = require("http"), fs = require("fs"), path = require("path"), os = require("os"), crypto = require("crypto");

// DATA_DIR lets a host point the saved state at a persistent disk
const ROOT = __dirname, PUB = path.join(ROOT, "public"), DATA = process.env.DATA_DIR || path.join(ROOT, "data"), STATE_FILE = path.join(DATA, "state.json");
const EVENT = JSON.parse(fs.readFileSync(path.join(ROOT, "event.json"), "utf8"));
const SET = EVENT.settings;
const PORT = +(process.env.PORT || SET.port || 8140);
const HOST = process.env.HOST || "0.0.0.0";          // 0.0.0.0 so phones on the same Wi-Fi can reach it
// The organiser PIN: a STAFF_PIN host setting wins if present; otherwise "staffPin" in app/event.json.
// PINs are compared ignoring case and surrounding spaces. On a public host (Render sets RENDER=true) the
// PIN must come from the environment: the repo copy is never trusted, and the old demo PIN 2468 is never
// accepted, so staff tools stay locked rather than open to everyone who read the code.
const normPin = v => String(v ?? "").trim().toUpperCase();
const HOSTED = !!process.env.RENDER || !!process.env.REQUIRE_STAFF_PIN;
const PIN_FROM_ENV = !!normPin(process.env.STAFF_PIN);
const REPO_PIN = normPin(SET.staffPin);
// Local development only: with no PIN configured at all, use a throwaway so the pages are usable on a laptop.
const LOCAL_DEV_PIN = "2468";
const STAFF_PIN = PIN_FROM_ENV ? normPin(process.env.STAFF_PIN) : HOSTED ? (REPO_PIN && REPO_PIN !== LOCAL_DEV_PIN ? REPO_PIN : null) : REPO_PIN || LOCAL_DEV_PIN;
const MIN = 60000;
const BOOTH = Object.fromEntries(EVENT.booths.map(b => [b.id, b]));
// gates where staff check groups in and out; "office" = organiser correction, "auto" = stay limit reached
const GATE = Object.fromEntries(EVENT.gates.map(g => [g.id, g]));
const GATE_NAME = id => id === "office" ? "organiser office" : id === "auto" ? "automatic check-out" : (GATE[id] ? GATE[id].name : id);
const MAX_GROUP = SET.maxGroupSize || 6, MAX_STAY = SET.maxStayMinutes || 180;   // people per ticket; minutes before automatic check-out

/* ---------------- time and entry slots ---------------- */
const pad = (n, w = 4) => String(n).padStart(w, "0");
const hhmm = t => { const d = new Date(t); return pad(d.getHours(), 2) + ":" + pad(d.getMinutes(), 2); };
const dayKey = () => new Date().toDateString();
function todayAt(s) { const [h, m] = s.split(":").map(Number); const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime(); }
// Outside opening hours the app runs a 12-hour demo day from now, so it can be tried any time.
// This is recomputed rather than frozen at boot: a server started at 08:00 must still switch to the
// real 10:00–22:00 day once 09:00 arrives, and a day rollover must not lock it into demo mode.
function eventHours() {
  const now = Date.now(), step = SET.slotMinutes * MIN;
  let open = todayAt(SET.open), close = todayAt(SET.close), demo = false;
  if (now < open - 60 * MIN || now >= close) { open = Math.floor(now / step) * step; close = open + 12 * 60 * MIN; demo = true; }
  return { open, close, demo };
}
// The opening hours in force right now. S.hours is a snapshot from when the day started; reading it
// directly would leave a server that booted at 08:00 in demo mode all day.
const hoursNow = () => (S.hours = eventHours());
const slotStarts = () => { const out = [], step = SET.slotMinutes * MIN, h = hoursNow(); for (let t = h.open; t < h.close; t += step) out.push(t); return out; };

/* ---------------- state ---------------- */
let S;
function fresh() {
  return { day: dayKey(), hours: eventHours(), seq: { B: 0, W: 0 }, boothSeq: {}, visitors: {}, bookings: {}, flows: [], gateOpen: {}, entryPaused: false,
    booths: {}, log: [], capacity: SET.floorCapacity, version: 0, sampleStock: false };
}
function load() {
  let s = null;
  try { s = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")); } catch { /* first run */ }
  if (!s || s.day !== dayKey()) s = fresh();
  for (const b of EVENT.booths) s.booths[b.id] = s.booths[b.id] || { current: null, served: 0, open: true, stock: null };
  s.flows = s.flows || []; s.gateOpen = s.gateOpen || {};
  return s;
}
S = load();
// written straight away (to a temp file, then renamed) so a crash or power cut never loses a check-in or check-out
function save() {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(STATE_FILE + ".tmp", JSON.stringify(S));
  fs.renameSync(STATE_FILE + ".tmp", STATE_FILE);
}
function log(msg) { S.log.unshift({ t: Date.now(), msg }); if (S.log.length > 100) S.log.length = 100; }
function changed(msg) { if (msg) log(msg); S.version++; save(); broadcast(); }

/* ---------------- headcount rules ---------------- */
const visitors = () => Object.values(S.visitors);
const people = v => v.party || 1;
const sumPeople = list => list.reduce((t, v) => t + people(v), 0);
const headcount = () => sumPeople(visitors().filter(v => v.status === "inside"));
// booked visitors due now or in the next slot who are not in yet: their places are kept free
function reserved() {
  const now = Date.now(), step = SET.slotMinutes * MIN;
  return sumPeople(visitors().filter(v => v.type === "booked" && v.status === "booked" && v.slot <= now + step && v.slot + step + SET.graceMinutes * MIN >= now));
}
const calledWalkins = () => sumPeople(visitors().filter(v => v.type === "walkin" && v.status === "called"));
const room = () => S.capacity - headcount() - reserved() - calledWalkins();
const waitingList = () => visitors().filter(v => v.status === "waiting").sort((a, b) => a.createdAt - b.createdAt);
// How long a waiting group can expect to wait. The floor only frees up when someone checks out, so the
// honest estimate is "people ahead of me, divided by the rate people actually leave". On a full floor that
// rate is capacity / maxStay (300 people per 3 h = 100 an hour). Never promise faster than that.
function waitEstimate(v) {
  const wl = waitingList(), idx = wl.indexOf(v);
  if (idx < 0) return null;
  const ahead = sumPeople(wl.slice(0, idx));
  const outflowPerHour = Math.max(1, S.capacity / (MAX_STAY / 60));
  return Math.max(1, Math.round(ahead / outflowPerHour * 60));
}
const bookedIn = slot => sumPeople(visitors().filter(v => v.type === "booked" && v.slot === slot && v.status !== "cancelled"));

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };

// every few seconds: expire no-shows, then call waiting walk-ins while there is room
function tick() {
  if (S.day !== dayKey()) { S = load(); S.hours = eventHours(); changed("New day: tickets reset"); return; }
  // opening hours can change while the server runs (a demo morning becoming the real event, or the
  // event closing). Recompute so slots and the "demo day" badge always match the clock.
  const h = eventHours();
  if (h.demo !== S.hours.demo || h.open !== S.hours.open) { S.hours = h; changed(); }
  const now = Date.now(), step = SET.slotMinutes * MIN; let ch = false;
  for (const v of visitors()) {
    if (v.type === "booked" && v.status === "booked" && now > v.slot + step + SET.graceMinutes * MIN) { v.status = "expired"; log(`${v.code} missed their ${hhmm(v.slot)} entry slot`); ch = true; }
    if (v.status === "called" && now > v.calledAt + SET.callWindowMinutes * MIN) { v.status = "expired"; log(`${v.code} did not come to the gate in time`); ch = true; }
  }
  for (const v of visitors()) if (v.status === "inside" && now > v.inAt + MAX_STAY * MIN) {
    v.status = "left"; v.leftAt = now; v.leftHow = "auto"; v.outGate = "auto"; v.autoOut = true; cancelNumbers(v); flow("auto", "out", v);
    log(`${v.code} checked out automatically after ${Math.round(MAX_STAY / 60 * 10) / 10} h`); ch = true;
  }
  // first come, first called: stop at the first group that doesn't fit yet
  if (!S.entryPaused) for (const v of waitingList()) { if (room() < people(v)) break; v.status = "called"; v.calledAt = now; log(`Walk-in ${v.code} (${people(v)}) called to the gate`); ch = true; }
  if (ch) changed();
}
setInterval(tick, 5000);

/* ---------------- visitors ---------------- */
function createVisitor(body) {
  const now = Date.now(), step = SET.slotMinutes * MIN, id = crypto.randomBytes(9).toString("base64url");
  const party = Number(body.party ?? 1);
  if (!Number.isInteger(party) || party < 1 || party > MAX_GROUP) fail(400, `A ticket is for 1 to ${MAX_GROUP} people.`);
  if (party > S.capacity) fail(409, "That group is bigger than the whole event floor allows.");
  let v;
  if (body.type === "booked") {
    const slot = Number(body.slot);
    if (!slotStarts().includes(slot)) fail(400, "That time slot does not exist.");
    if (slot + step + SET.graceMinutes * MIN < now) fail(400, "That slot has already passed.");
    if (bookedIn(slot) + party > SET.slotCapacity) fail(409, `That slot has ${Math.max(0, SET.slotCapacity - bookedIn(slot))} places left. Please pick another time.`);
    v = { id, code: "B-" + pad(++S.seq.B), type: "booked", party, slot, status: "booked", createdAt: now };
    S.visitors[id] = v; changed(`${v.code} (${party}) booked entry at ${hhmm(slot)}`);
  } else if (body.type === "walkin") {
    const hasRoom = !S.entryPaused && room() >= party && waitingList().length === 0;
    v = { id, code: "W-" + pad(++S.seq.W), type: "walkin", party, status: hasRoom ? "called" : "waiting", createdAt: now };
    if (hasRoom) v.calledAt = now;
    S.visitors[id] = v; changed(hasRoom ? `Walk-in ${v.code} (${party}) can enter now` : `Walk-in ${v.code} (${party}) joined the waiting list`);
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
function cancelNumbers(v) { for (const k of activeBookings(v.id)) { k.status = "cancelled"; if (S.booths[k.booth].current === k.id) S.booths[k.booth].current = null; } }
// every movement through a gate is recorded: this is the management record of visitor flow
function flow(gate, dir, v) { S.flows.push({ t: Date.now(), gate, dir, people: people(v), code: v.code }); }
function needGate(id, kind) {
  if (kind === "exit" && id === "office") return;                       // organiser closing a ticket from the dashboard
  const g = GATE[id];
  if (!g) fail(400, "Choose which gate this device is at.");
  if (g.kind !== kind) fail(409, `${g.name} is an ${g.kind} gate. Use an ${kind} gate for this.`);
  if (S.gateOpen[id] === false) fail(409, `${g.name} is closed by the organiser. Send visitors to another ${kind} gate.`);
}

/* ---------------- gates (staff only: visitors never change the headcount themselves) ---------------- */
function checkin(code, gate) {
  needGate(gate, "entry");
  if (S.entryPaused) fail(409, "Entry is paused by the organiser. Ask visitors to wait a moment.");
  const v = byCode(code), now = Date.now();
  if (!v) fail(404, "No ticket with that number today.");
  if (v.status === "inside") fail(409, `${v.code} is already inside (entered ${hhmm(v.inAt)} at ${GATE_NAME(v.inGate)}).`);
  if (["left", "cancelled", "expired"].includes(v.status)) fail(409, `${v.code} is ${v.status}. They need a new ticket.`);
  if (v.status === "waiting") fail(409, `${v.code} is #${waitingList().indexOf(v) + 1} in the waiting list and has not been called yet.`);
  if (v.type === "booked" && now < v.slot - SET.earlyMinutes * MIN) fail(409, `${v.code} is booked for ${hhmm(v.slot)}. Please come back closer to that time.`);
  if (headcount() + people(v) > S.capacity) fail(409, `The floor is full right now (${headcount()} / ${S.capacity}). Please wait a moment.`);
  v.status = "inside"; v.inAt = now; v.inGate = gate; flow(gate, "in", v);
  changed(`${v.code} entered at ${GATE_NAME(gate)} · ${people(v)} ${people(v) === 1 ? "person" : "people"}`);
  return { ok: true, code: v.code, party: people(v), message: `${v.code} checked in: let ${people(v)} ${people(v) === 1 ? "person" : "people"} through.` };
}
function checkout(code, gate) {
  needGate(gate, "exit");
  const v = byCode(code);
  if (!v) fail(404, "No ticket with that number today.");
  if (v.status !== "inside") fail(409, `${v.code} is not inside (status: ${v.status}).`);
  v.status = "left"; v.leftAt = Date.now(); v.leftHow = gate === "office" ? "organiser" : "exit gate"; v.outGate = gate; cancelNumbers(v); flow(gate, "out", v);
  changed(`${v.code} left at ${GATE_NAME(gate)} · ${people(v)} ${people(v) === 1 ? "person" : "people"}`); tick();
  return { ok: true, code: v.code, party: people(v), message: `${v.code} checked out (${people(v)} ${people(v) === 1 ? "person" : "people"}).` };
}
// entry staff give a ticket on the spot (visitor without a phone or the link) and let them straight in if there's room
function issueAtGate(body) {
  needGate(body.gate, "entry");
  const v = createVisitor({ type: "walkin", party: body.party });
  v.issuedAt = body.gate;
  if (v.status === "called") { checkin(v.code, body.gate); return { ok: true, code: v.code, party: people(v), checkedIn: true, message: `${v.code} issued and checked in: let ${people(v)} ${people(v) === 1 ? "person" : "people"} through.` }; }
  return { ok: true, code: v.code, party: people(v), checkedIn: false, message: `Floor is full. ${v.code} is #${waitingList().indexOf(v) + 1} in the waiting list. Give them the number; they'll be let in when it's called.` };
}
// what the gate sees after scanning a ticket's QR code
function ticketInfo(code) {
  const v = byCode(code) || fail(404, "No ticket with that number today.");
  const step = SET.slotMinutes * MIN;
  return { code: v.code, type: v.type, party: people(v), status: v.status, slotLabel: v.slot ? `${hhmm(v.slot)}–${hhmm(v.slot + step)}` : null,
    inAt: v.inAt || null, inGate: v.inGate ? GATE_NAME(v.inGate) : null, waitingPos: v.status === "waiting" ? waitingList().indexOf(v) + 1 : null, headcount: headcount(), capacity: S.capacity };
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

/* ---------------- inventory ----------------
   Stock is per booth, and each booth holds a list of products (SKUs), because a shopper decides
   "is the large tote at FA1 still there" — not "is there any bag in the building". A stall sells more
   than one thing, so one count per stall hides exactly the sold-out product the shopper came for.
   A product with no count yet reports itself as untracked rather than as sold out: a missing number must
   never read as a zero, the same rule the camera zones follow.
   Nothing here is charged for or reserved. It is a shelf count, updated by the vendor, read by the queue. */
// A demo stock sheet, so the visitor page is not empty on a fresh deploy. It is loaded once on boot and
// only ever fills stalls that have no real count, so a vendor's own numbers are never overwritten by it.
// While a stall still carries the demo sheet it is labelled as a sample on both pages, so nobody mistakes
// a made-up figure for a real shelf.
//
// Each stall gets its OWN products, matched to what that vendor would actually sell. A sheet seeded per
// category put the same three items on all eight food stalls, which made the grid look like eight copies
// of one shop and hid the thing the feature is for: comparing one stall's shelf against another's.
// Product names are also the picture key on the visitor grid, so they stay drawable.
const SAMPLE_STOCK = {
  BV1: [["Iced latte", 40, 26], ["Iced Americano", 30, 18], ["Bottled water", 60, 44]],
  BV2: [["Teh tarik", 45, 31], ["Kopi o", 20, 12], ["Coca-Cola", 24, 19]],
  BV3: [["Orange juice", 36, 22], ["Watermelon juice", 30, 14], ["Avocado smoothie", 25, 9]],
  BV4: [["Cold brew", 34, 16], ["Espresso", 20, 11], ["Cold brew, large", 18, 5]],
  FA1: [["Tote bag, large", 24, 12], ["Tote bag, small", 18, 4], ["Canvas pouch", 30, 21]],
  FA2: [["Linen shirt", 30, 21], ["Linen trousers", 22, 9], ["Linen scarf", 16, 12]],
  FA3: [["Batik blouse", 24, 15], ["Batik sarong", 20, 8], ["Batik tote", 18, 11]],
  FA4: [["Denim jeans", 28, 14], ["Denim jacket", 20, 7], ["Denim skirt", 16, 3]],
  FA5: [["Raya dress", 26, 17], ["Raya blouse", 22, 12], ["Baju kurung, kids", 18, 9]],
  FA6: [["Silk scarf", 14, 6], ["Wool shawl", 16, 8], ["Cotton scarf", 20, 15]],
  BS1: [["Face serum", 20, 11], ["Vitamin C cream", 24, 13], ["Clay mask", 18, 7]],
  BS2: [["Serum, night", 16, 8], ["Serum, day", 18, 10], ["Eye cream", 22, 6]],
  BS3: [["Sheet mask", 48, 6], ["Sheet mask, gold", 12, 2], ["Nose strip", 30, 21]],
  BS4: [["Body scrub", 20, 13], ["Bath bomb", 32, 24], ["Hand cream", 26, 18]],
  BS5: [["Cleanser", 22, 15], ["Toner", 24, 17], ["Sunscreen", 20, 9]],
  BS6: [["Lip balm", 36, 30], ["Tinted balm", 24, 14], ["Lip gloss", 28, 19]],
  KT1: [["Plush bear", 25, 13], ["Plush bunny", 22, 16], ["Plush keychain", 40, 34]],
  KT2: [["Building set", 18, 7], ["Building set, castle", 12, 4], ["Mini bricks", 30, 22]],
  KT3: [["Sticker pack", 60, 41], ["Sticker sheet", 45, 33], ["Washi tape", 24, 18]],
  KT4: [["Plush dinosaur", 20, 8], ["Plush panda", 18, 11], ["Slime kit", 26, 12]],
  HG1: [["Woven basket, small", 16, 9], ["Woven basket, large", 12, 5], ["Woven placemat", 20, 14]],
  HG2: [["Candle, small", 30, 22], ["Candle, large", 18, 8], ["Scented candle", 22, 13]],
  HG3: [["Gift card set", 24, 5], ["Gift wrapping set", 30, 18], ["Card, blank", 40, 27]],
  HG4: [["Clay mug", 16, 7], ["Clay bowl", 14, 5], ["Clay planter", 12, 9]],
  HL1: [["Ceramic mug", 28, 17], ["Ceramic plate", 20, 11], ["Mug, set of 2", 14, 6]],
  HL2: [["Tea towel set", 22, 14], ["Tea towel, floral", 18, 12], ["Table runner", 12, 5]],
  GA1: [["Phone case, clear", 40, 25], ["Phone case, leather", 22, 11], ["Phone pouch", 16, 7]],
  GA2: [["Cable, 2 m", 30, 9], ["Cable, 1 m", 35, 24], ["Cable, 3 m", 18, 6]],
  GA3: [["Power bank, 10k", 14, 3], ["Power bank, 20k", 10, 5], ["Charge cable", 20, 12]],
  GA4: [["Phone holder", 18, 9], ["Car charger", 16, 7], ["Screen cleaner", 24, 19]],
  GA5: [["Earbuds, basic", 16, 6], ["Earbuds, noise cancelling", 12, 3], ["Headphones", 14, 8]],
  GA6: [["Screen protector", 50, 31], ["Screen protector, privacy", 20, 12], ["Lens cloth", 26, 20]],
  FS1: [["Chicken skewer", 80, 52], ["Satay, beef", 40, 24], ["Satay, lamb", 36, 11]],
  FS2: [["Nasi lemak", 60, 18], ["Nasi goreng", 50, 29], ["Nasi, special", 30, 9]],
  FS3: [["Iced tea", 100, 71], ["Iced lemon tea", 60, 40], ["Iced tea, large", 40, 12]],
  FS4: [["Kuih, lotus", 24, 15], ["Kuih, seri muka", 20, 6], ["Kuih, ketayap", 18, 11]],
  FS5: [["Roti canai", 70, 44], ["Roti canai, cheese", 40, 15], ["Roti tissue", 30, 21]],
  FS6: [["Fried chicken", 50, 23], ["Chicken nuggets", 36, 27], ["French fries", 45, 19]],
  FS7: [["Dessert, chocolate", 30, 12], ["Dessert, fruit", 26, 18], ["Dessert, set", 16, 5]],
  FS8: [["Popcorn, salted", 80, 52], ["Popcorn, caramel", 50, 27], ["Popcorn, cheese", 40, 14]],
};
// A demo stock sheet, so the visitor page is not empty on a fresh deploy. It is loaded once on boot and
// only ever fills stalls that have no real count, so a vendor's own numbers are never overwritten by it.
// While a stall still carries the demo sheet it is labelled as a sample on both pages, so nobody mistakes
// a made-up figure for a real shelf.
function sampleStock() {
  let filled = 0;
  for (const b of EVENT.booths) {
    const st = S.booths[b.id];
    if (st.stock && !st.stock.sample) continue;   // a vendor has real counts here: leave them alone
    const list = SAMPLE_STOCK[b.id] || [["Item", 30, 15]];
    const now = Date.now();
    st.stock = { updatedAt: now, sample: true, items: list.map(([name, total, left], i) => ({ id: "p" + (i + 1), name, total, left, unit: "pcs", updatedAt: now })) };
    filled++;
  }
  return filled;
}
const stockItems = st => (st.stock && Array.isArray(st.stock.items) ? st.stock.items : []);
const findItem = (st, pid) => stockItems(st).find(i => i.id === pid) || fail(404, "No such product at this stall.");
const cleanName = (n, fallback) => String(n ?? "").slice(0, 60).trim() || fallback;
function checkCount(left, total) {
  if (!Number.isFinite(left) || left < 0) fail(400, "Stock left must be zero or more.");
  if (left > 99999) fail(400, "That stock count looks wrong (over 99,999).");
  if (!Number.isFinite(total) || total < left) fail(400, "Stock received cannot be less than what is left.");
}
// Add a product to a stall. The id is derived from the name so it stays stable across restarts and is
// readable in a URL, and suffixed if two products at one stall happen to share a name.
function addStockItem(id, body) {
  const st = S.booths[id] || fail(404, "Unknown booth.");
  const name = cleanName(body.name, null) || fail(400, "Give the product a name.");
  const total = Math.round(Number(body.total === undefined ? body.left : body.total));
  const left = Math.round(Number(body.left === undefined ? total : body.left));
  checkCount(left, total);
  if (!st.stock) st.stock = { items: [], updatedAt: Date.now(), sample: false };
  if (!Array.isArray(st.stock.items)) st.stock.items = [];
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "item";
  let pid = slug, n = 2;
  while (st.stock.items.some(i => i.id === pid)) pid = `${slug}-${n++}`;
  st.stock.items.push({ id: pid, name, total, left, unit: cleanName(body.unit, "pcs"), updatedAt: Date.now() });
  st.stock.updatedAt = Date.now();
  st.stock.sample = false;
  changed(`${id}: added ${name} — ${left} of ${total}`);
  return findItem(st, pid);
}
// Update one product. A count with no name or total leaves them as they were, so the vendor's one-tap
// "sell one" never has to resend the whole row.
function setStockItem(id, pid, body) {
  const st = S.booths[id] || fail(404, "Unknown booth.");
  const it = findItem(st, pid);
  const left = body.left === undefined ? it.left : Math.round(Number(body.left));
  const total = body.total === undefined ? Math.max(it.total || 0, left) : Math.round(Number(body.total));
  checkCount(left, total);
  if (body.name !== undefined) it.name = cleanName(body.name, it.name);
  if (body.unit !== undefined) it.unit = cleanName(body.unit, it.unit);
  it.left = left; it.total = total; it.updatedAt = Date.now();
  st.stock.updatedAt = Date.now(); st.stock.sample = false;
  changed(`${id}: ${it.name} — ${left} of ${total} left`);
  return it;
}
function removeStockItem(id, pid) {
  const st = S.booths[id] || fail(404, "Unknown booth.");
  const it = findItem(st, pid);
  st.stock.items = st.stock.items.filter(i => i.id !== pid);
  st.stock.updatedAt = Date.now(); st.stock.sample = false;
  changed(`${id}: removed ${it.name}`);
  return { ok: true };
}
// How many are left, said the way a shopper would say it. "Low" is the only judgement we make, and it is
// a share of what the stall started with, so the warning means something rather than being a colour.
function stockStatus(left, total) {
  if (left <= 0) return "out";
  if (total && left / total <= 0.15) return "low";
  return "ok";
}
function itemView(it) {
  return { id: it.id, name: it.name, total: it.total, left: it.left, unit: it.unit,
    status: stockStatus(it.left, it.total), updatedAt: it.updatedAt };
}
function boothStockView(id) {
  const st = S.booths[id];
  if (!st) fail(404, "Unknown booth.");
  const b = BOOTH[id], cat = EVENT.categories[b.category];
  const items = stockItems(st).map(itemView);
  // The stall's own status is the worst of its products: if the large tote is gone but the shirt is in
  // stock, the stall is not "sold out", so "out" only when every product is gone.
  const status = !items.length ? "untracked"
    : items.every(i => i.status === "out") ? "out"
    : items.some(i => i.status === "out") ? "partial"
    : items.some(i => i.status === "low") ? "low" : "ok";
  return { booth: id, vendor: b.vendor || id, category: b.category, categoryName: cat.name, categoryCode: cat.code, color: cat.color, open: st.open,
    tracked: items.length > 0, items, count: items.length,
    total: items.reduce((t, i) => t + i.total, 0), left: items.reduce((t, i) => t + i.left, 0),
    outCount: items.filter(i => i.status === "out").length, lowCount: items.filter(i => i.status === "low").length,
    status, updatedAt: st.stock ? st.stock.updatedAt : null, sample: st.stock ? !!st.stock.sample : false };
}
// The visitor's shelf: every stall that is tracking stock, with every product it sells.
function inventoryView() {
  const rows = EVENT.booths.map(b => boothStockView(b.id)).filter(r => r.tracked);
  const items = rows.flatMap(r => r.items);
  return { rows, tracked: rows.length, totalBooths: EVENT.booths.length,
    skuCount: items.length, totalLeft: items.reduce((t, i) => t + i.left, 0),
    outCount: items.filter(i => i.status === "out").length, lowCount: items.filter(i => i.status === "low").length,
    outStalls: rows.filter(r => r.status === "out").length, sampleStalls: rows.filter(r => r.sample).length,
    updatedAt: Date.now(), version: S.version };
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
    return { t, label: `${hhmm(t)}–${hhmm(t + step)}`, cap: SET.slotCapacity, booked: sumPeople(vs.filter(v => v.status !== "cancelled")),
      arrived: sumPeople(vs.filter(v => v.inAt)), past: t + step + SET.graceMinutes * MIN < now };
  });
}
function status() {
  const h = hoursNow();
  return { name: SET.eventName, now: Date.now(), demo: h.demo, opensAt: h.open, closesAt: h.close, capacity: S.capacity, headcount: headcount(), reserved: reserved(),
    room: Math.max(0, room()), waiting: waitingList().length, waitingPeople: sumPeople(waitingList()), clearMinutes: queueClearMinutes(),
    outsidePeople: outsidePeople(), calledPeople: calledWalkins(), queueCannotClear: queueCannotClear(),
    called: visitors().filter(v => v.status === "called").map(v => v.code + (people(v) > 1 ? ` (${people(v)})` : "")),
    booths: EVENT.booths.map(b => boothState(b.id)), version: S.version };
}
// How long the whole outside queue needs to clear, in minutes. On a busy weekend this is the number that
// tells the organiser whether the queue is a queue or a broken promise: if it cannot clear before closing,
// the people at the back will never get in and should be told so rather than left waiting.
// It counts everyone still outside the door: those already called (holding a place, about to walk in) plus
// the waiting list behind them. Counting only the waiting list understates the queue badly, because on a
// busy afternoon most of it has already been called and is simply in transit to the gate.
function queueClearMinutes() {
  const ahead = sumPeople(waitingList()) + calledWalkins();
  if (!ahead) return 0;
  const outflowPerHour = Math.max(1, S.capacity / (MAX_STAY / 60));
  return Math.round(ahead / outflowPerHour * 60);
}
// Everyone outside the door, in the order they will be let in: called first (they hold a place), then waiting.
const outsidePeople = () => sumPeople(waitingList()) + calledWalkins();
// True when the queue cannot physically clear before closing time. The organiser needs to hear this early,
// while there is still time to pause walk-ins or tell people to come back tomorrow.
// An empty queue is never a problem, however late it is: without that guard, "0 minutes of queue" late in
// the day compares as greater than a negative margin and raises a false alarm every evening.
function queueCannotClear() {
  const clear = queueClearMinutes();
  if (!clear) return false;
  const h = hoursNow(), leftMin = Math.max(0, (h.close - Date.now()) / MIN);
  return clear > leftMin - 30;
}
function visitorView(id) {
  const v = getVisitor(id), wl = waitingList(), step = SET.slotMinutes * MIN;
  const bookings = Object.values(S.bookings).filter(k => k.visitor === id && k.status !== "cancelled").sort((a, b) => a.createdAt - b.createdAt).map(k => {
    const ahead = k.status === "queued" ? queue(k.booth).findIndex(x => x.id === k.id) : 0;
    const bs = boothState(k.booth);
    return { id: k.id, code: k.code, booth: k.booth, category: BOOTH[k.booth].category, status: k.status, ahead,
      waitMin: k.status === "queued" ? Math.round((ahead + (bs.nowServing ? 1 : 0)) * svcOf(k.booth)) : 0, nowServing: bs.nowServing };
  });
  return { id: v.id, code: v.code, type: v.type, party: people(v), status: v.status, leftHow: v.leftHow || null, inAt: v.inAt || null,
    autoOutAt: v.inAt ? v.inAt + MAX_STAY * MIN : null, maxStayMinutes: MAX_STAY, slot: v.slot, slotLabel: v.slot ? `${hhmm(v.slot)}–${hhmm(v.slot + step)}` : null,
    waitingPos: v.status === "waiting" ? wl.indexOf(v) + 1 : null, waitingAhead: v.status === "waiting" ? sumPeople(wl.slice(0, wl.indexOf(v))) : null,
    waitMin: v.status === "waiting" ? waitEstimate(v) : null, callWindowMinutes: SET.callWindowMinutes, callDeadline: v.calledAt ? v.calledAt + SET.callWindowMinutes * MIN : null,
    earliestEntry: v.slot ? v.slot - SET.earlyMinutes * MIN : null, maxActiveBookings: SET.maxActiveBookings, bookings };
}
function lanUrls() {
  const out = [];
  if (HOST !== "0.0.0.0" && HOST !== "::") return out;   // bound to this computer only: phones can't reach it
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(`http://${a.address}:${PORT}`);
  return out;
}
function config() {
  return { name: SET.eventName, slotMinutes: SET.slotMinutes, slotCapacity: SET.slotCapacity, maxActiveBookings: SET.maxActiveBookings, maxGroupSize: MAX_GROUP, maxStayMinutes: MAX_STAY,
    categories: EVENT.categories, booths: EVENT.booths, gates: EVENT.gates, hall: EVENT.hall, mall: EVENT.mall,
    foodCourt: EVENT.foodCourt, stage: EVENT.stage, slots: slotsView(), lanUrls: lanUrls(), port: PORT };
}
function flowView() {
  const F = S.flows, sum = (list) => list.reduce((t, f) => t + f.people, 0);
  const byGate = [...EVENT.gates, { id: "office", name: "Organiser office (manual)", kind: "exit" }, { id: "auto", name: "Automatic check-out", kind: "exit" }].map(g => ({
    id: g.id, name: g.name, kind: g.kind, in: sum(F.filter(f => f.gate === g.id && f.dir === "in")), out: sum(F.filter(f => f.gate === g.id && f.dir === "out")),
  }));
  const hourStart = t => { const d = new Date(t); d.setMinutes(0, 0, 0); return d.getTime(); };
  const hours = []; for (let h = hourStart(Date.now()) - 7 * 60 * MIN; h <= Date.now(); h += 60 * MIN) hours.push(h);
  const byHour = hours.map(h => ({ hour: hhmm(h), in: sum(F.filter(f => f.dir === "in" && f.t >= h && f.t < h + 60 * MIN)), out: sum(F.filter(f => f.dir === "out" && f.t >= h && f.t < h + 60 * MIN)) }));
  const totalIn = sum(F.filter(f => f.dir === "in")), totalOut = sum(F.filter(f => f.dir === "out"));
  return { byGate, byHour, totalIn, totalOut, balanced: totalIn - totalOut === headcount() };
}
function gatesView() {
  return EVENT.gates.map(g => {
    const F = S.flows.filter(f => f.gate === g.id), last = F[F.length - 1];
    return { ...g, open: S.gateOpen[g.id] !== false, in: F.filter(f => f.dir === "in").reduce((t, f) => t + f.people, 0),
      out: F.filter(f => f.dir === "out").reduce((t, f) => t + f.people, 0), movements: F.length, last: last ? { t: last.t, code: last.code, dir: last.dir, people: last.people } : null };
  });
}
// every ticket today, newest first: the organiser's entry and exit register
function ticketsView() {
  const step = SET.slotMinutes * MIN;
  return visitors().sort((a, b) => b.createdAt - a.createdAt).map(v => ({ code: v.code, type: v.type, party: people(v), status: v.status,
    created: v.createdAt, slot: v.slot ? `${hhmm(v.slot)}–${hhmm(v.slot + step)}` : null, issuedAt: v.issuedAt ? GATE_NAME(v.issuedAt) : null,
    inAt: v.inAt || null, inGate: v.inGate ? GATE_NAME(v.inGate) : null, outAt: v.leftAt || null, outGate: v.outGate ? GATE_NAME(v.outGate) : null,
    numbers: Object.values(S.bookings).filter(k => k.visitor === v.id).length }));
}
function admin() {
  const vs = visitors(), count = st => vs.filter(v => v.status === st).length;
  return { ...status(), slots: slotsView(), log: S.log.slice(0, 40),
    totals: { tickets: vs.length, booked: vs.filter(v => v.type === "booked").length, walkins: vs.filter(v => v.type === "walkin").length,
      inside: count("inside"), insidePeople: headcount(), left: count("left"), autoOut: vs.filter(v => v.autoOut).length, waiting: count("waiting"), expired: count("expired"), cancelled: count("cancelled"),
      boothNumbers: Object.keys(S.bookings).length, served: Object.values(S.booths).reduce((t, b) => t + b.served, 0) },
    waitingList: waitingList().map(v => v.code + (people(v) > 1 ? ` (${people(v)})` : "")),
    flow: flowView(), gates: gatesView(), entryPaused: !!S.entryPaused,
    longestInside: vs.filter(v => v.status === "inside").sort((a, b) => a.inAt - b.inAt).slice(0, 12).map(v => ({ code: v.code, party: people(v), inAt: v.inAt })),
    queues: Object.fromEntries(EVENT.booths.map(b => [b.id, queue(b.id).map(k => ({ code: k.code, since: k.createdAt }))])) };
}

/* ---------------- live updates (server-sent events) ---------------- */
const clients = new Set();
function broadcast() { const msg = `data: ${JSON.stringify({ v: S.version })}\n\n`; for (const res of clients) res.write(msg); }
setInterval(() => { for (const res of clients) res.write(": ping\n\n"); }, 25000);

/* ---------------- HTTP ---------------- */
const sessionToken = () => crypto.createHmac("sha256", STAFF_PIN).update("jaflow-staff-session").digest("hex");
function cookie(req, name) { const m = String(req.headers.cookie || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)")); return m ? m[1] : ""; }
function sessionOk(req) {
  if (!STAFF_PIN) return false;
  const a = Buffer.from(cookie(req, "jf_staff")), b = Buffer.from(sessionToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// slow down guessing: 8 wrong PINs from one address within 15 minutes locks that address out for 15 minutes
const FAILS = new Map(), MAX_FAILS = 8, LOCK_MS = 15 * MIN;
const clientIp = req => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || req.socket.remoteAddress || "?";
function lockedOut(req) { const f = FAILS.get(clientIp(req)); return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / MIN) : 0; }
function noteFail(req) {
  const ip = clientIp(req), now = Date.now(), f = FAILS.get(ip);
  const n = f && now - f.first < LOCK_MS ? f.n + 1 : 1;
  FAILS.set(ip, { n, first: n === 1 ? now : f.first, until: n >= MAX_FAILS ? now + LOCK_MS : 0 });
  if (FAILS.size > 5000) FAILS.clear();
}
function pinMatches(given) {
  if (!STAFF_PIN) return false;                       // hosted without a PIN: locked
  const a = Buffer.from(normPin(given)), b = Buffer.from(STAFF_PIN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function staffOk(req) {
  if (lockedOut(req)) return false;
  if (pinMatches(req.headers["x-staff-pin"])) { FAILS.delete(clientIp(req)); return true; }
  if (req.headers["x-staff-pin"] !== undefined) noteFail(req);
  return false;
}
const tooMany = req => { const m = lockedOut(req); return m ? `Too many wrong PINs from this device. Try again in ${m} min.` : null; };
const staff = fn => (req, body, m) => { if (!staffOk(req)) fail(tooMany(req) ? 429 : 401, tooMany(req) || "Staff PIN needed."); return fn(req, body, m); };

// Visitors may create tickets freely, but not in a loop: a burst of fake tickets would fill the waiting
// list and push real visitors back. Per-address sliding window, generous enough for a family on shared Wi-Fi.
const VISITS = new Map(), VISIT_MAX = 12, VISIT_WINDOW = 10 * MIN;
function noteVisit(req) {
  const ip = clientIp(req), now = Date.now();
  const times = (VISITS.get(ip) || []).filter(t => now - t < VISIT_WINDOW);
  if (times.length >= VISIT_MAX) {
    const waitMin = Math.max(1, Math.ceil((VISIT_WINDOW - (now - times[0])) / MIN));
    fail(429, `Too many tickets from this device. Try again in ${waitMin} min, or ask staff at an entry gate.`);
  }
  times.push(now); VISITS.set(ip, times);
  if (VISITS.size > 5000) VISITS.clear();
}
const ROUTES = [
  ["GET", "/api/config", () => config()],
  ["GET", "/api/status", () => status()],
  ["POST", "/api/visitors", (q, b) => { noteVisit(q); return visitorView(createVisitor(b).id); }],
  ["GET", /^\/api\/visitors\/([\w-]+)$/, (q, b, m) => visitorView(m[1])],
  ["POST", /^\/api\/visitors\/([\w-]+)\/cancel$/, (q, b, m) => { cancelVisitor(m[1]); return visitorView(m[1]); }],
  ["POST", /^\/api\/visitors\/([\w-]+)\/bookings$/, (q, b, m) => { book(m[1], b); return visitorView(m[1]); }],
  ["POST", /^\/api\/visitors\/([\w-]+)\/bookings\/([\w-]+)\/cancel$/, (q, b, m) => { cancelBooking(m[1], m[2]); return visitorView(m[1]); }],
  ["POST", "/api/staff/login", staff(() => ({ ok: true }))],
  ["POST", "/api/gate/checkin", staff((q, b) => checkin(b.code, b.gate))],
  ["POST", "/api/gate/checkout", staff((q, b) => checkout(b.code, b.gate))],
  ["POST", "/api/gate/issue", staff((q, b) => issueAtGate(b))],
  ["GET", /^\/api\/tickets\/([\w-]+)$/, staff((q, b, m) => ticketInfo(m[1]))],
  ["POST", /^\/api\/booths\/([\w-]+)\/(next|serve|done|noshow|open|close)$/, staff((q, b, m) => ({ ...boothAction(m[1], m[2]), booth: boothState(m[1]), queue: queue(m[1]).map(k => k.code) }))],
  ["GET", /^\/api\/booths\/([\w-]+)$/, staff((q, b, m) => ({ booth: boothState(m[1]), queue: queue(m[1]).map(k => ({ code: k.code, since: k.createdAt })) }))],
  ["GET", "/api/admin", staff(() => admin())],
  ["POST", "/api/admin/capacity", staff((q, b) => { const c = Math.round(Number(b.capacity)); if (!(c >= 1 && c <= 5000)) fail(400, "Capacity must be 1–5000."); S.capacity = c; changed(`Floor capacity set to ${c}`); tick(); return { ok: true }; })],
  ["GET", "/api/admin/tickets", staff(() => ({ tickets: ticketsView() }))],
  ["POST", /^\/api\/admin\/gates\/([\w-]+)\/(open|close)$/, staff((q, b, m) => {
    const g = GATE[m[1]] || fail(404, "Unknown gate."); S.gateOpen[g.id] = m[2] === "open";
    changed(`${g.name} ${m[2] === "open" ? "opened" : "closed"} by the organiser`); return { ok: true }; })],
  ["POST", /^\/api\/admin\/entry\/(pause|resume)$/, staff((q, b, m) => {
    S.entryPaused = m[1] === "pause"; changed(S.entryPaused ? "Entry PAUSED by the organiser: no check-ins, nobody called" : "Entry resumed by the organiser"); tick(); return { ok: true }; })],
  ["POST", "/api/admin/reset", staff(() => { const old = S; S = fresh(); for (const b of EVENT.booths) S.booths[b.id] = { current: null, served: 0, open: true, stock: null }; S.version = old.version + 1; changed("Demo reset: all tickets cleared"); return { ok: true }; })],
  // Inventory. Vendors keep it current; visitors read it while they wait. Deliberately public and read-only,
  // because its whole value is that a shopper standing in a queue can see whether the thing they came for
  // is still on the shelf before they commit to the walk.
  ["GET", "/api/inventory", () => inventoryView()],
  ["POST", "/api/admin/sample-stock", staff(() => { sampleStock(); changed("Demo stock sheet loaded for every booth"); return inventoryView(); })],
  ["GET", /^\/api\/inventory\/([\w-]+)$/, (q, b, m) => boothStockView(m[1])],
  ["POST", /^\/api\/inventory\/([\w-]+)$/, staff((q, b, m) => { addStockItem(m[1], b); return boothStockView(m[1]); })],
  ["POST", /^\/api\/inventory\/([\w-]+)\/([\w-]+)$/, staff((q, b, m) => { setStockItem(m[1], m[2], b); return boothStockView(m[1]); })],
  ["DELETE", /^\/api\/inventory\/([\w-]+)\/([\w-]+)$/, staff((q, b, m) => { removeStockItem(m[1], m[2]); return boothStockView(m[1]); })],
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
    // a ticket's QR code holds /t/<code>: scanning it with any phone camera opens the gate page with that ticket
    const scan = p.match(/^\/t\/([A-Za-z]-\d{1,6})$/);
    if (scan) { res.writeHead(302, { location: "/gate.html?t=" + encodeURIComponent(scan[1].toUpperCase()) }); return res.end(); }
    if (p === "/api/staff/login" && req.method === "POST") {
      if (!staffOk(req)) return tooMany(req) ? send(res, 429, { error: tooMany(req) }) : send(res, 401, { error: STAFF_PIN ? "Wrong PIN." : "Staff tools are locked: no organiser PIN is set on this server." });
      const secure = String(req.headers["x-forwarded-proto"] || "").includes("https") ? "; Secure" : "";
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store", "set-cookie": `jf_staff=${sessionToken()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200${secure}` });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p.startsWith("/api/")) {
      for (const [method, pattern, fn] of ROUTES) {
        if (method !== req.method) continue;
        const m = typeof pattern === "string" ? (pattern === p ? [p] : null) : p.match(pattern);
        if (!m) continue;
        const body = (req.method === "POST" || req.method === "DELETE") ? await readBody(req) : {};
        return send(res, 200, fn(req, body, m));
      }
      return send(res, 404, { error: "Not found." });
    }
    // static files from app/public; the 3D simulator is served from the project root at /simulator
    if (p === "/robots.txt") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("User-agent: *\nDisallow: /\n"); }
    // the 3D simulator is for the team only: browser sign-in with any user name and the staff PIN as password
    if (p === "/simulator") {
      const auth = String(req.headers.authorization || ""), pass = auth.startsWith("Basic ") ? Buffer.from(auth.slice(6), "base64").toString().split(":").slice(1).join(":") : "";
      const okPass = !lockedOut(req) && pinMatches(pass);
      if (pass && !okPass && !lockedOut(req)) noteFail(req);
      if (!sessionOk(req) && !okPass) { res.writeHead(401, { "www-authenticate": 'Basic realm="JAFlow team"', "content-type": "text/plain" }); return res.end("Team only."); }
    }
    // the public link opens the visitor page; the staff hub lives at /staff (not linked from any public page)
    const SIM = path.join(ROOT, "..", "index.html");
    let file = p === "/" ? path.join(PUB, "visit.html") : p === "/staff" ? path.join(PUB, "staff.html") : p === "/organiser" || p === "/organizer" ? path.join(PUB, "dashboard.html") : p === "/simulator" ? SIM : path.join(PUB, path.normalize(p).replace(/^([/\\])+/, ""));
    if (!file.startsWith(PUB) && file !== SIM) return send(res, 403, { error: "Forbidden." });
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
  console.log(`JAFlow ticket system for "${SET.eventName}"`);
  console.log(`  This computer:  http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  Phones on the same Wi-Fi:  ${u}`);
  const bh = hoursNow();
  if (bh.demo) console.log(`  Outside opening hours (${SET.open}–${SET.close}): running a 12-hour demo day from ${hhmm(bh.open)}.`);
  console.log(`  Organiser dashboard: /organiser   ·   staff hub: /staff`);
  console.log(!STAFF_PIN ? "  WARNING: no organiser PIN. Staff tools are LOCKED (set a STAFF_PIN setting in the host's environment)."
    : PIN_FROM_ENV ? "  Organiser PIN: from the STAFF_PIN setting." : HOSTED ? `  Organiser PIN: from app/event.json (${STAFF_PIN.length} characters).` : `  Organiser PIN: ${STAFF_PIN} (local development). Set STAFF_PIN to use your own.`);
  console.log(`  build: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : "local"} · booted ${new Date().toISOString()}`);
  // A hosted instance without a persistent disk forgets the whole day on every restart or deploy.
  if (HOSTED && !process.env.DATA_DIR) console.log("  NOTE: no DATA_DIR set. Tickets are saved inside the container and will be LOST on the next restart or deploy. See render.yaml for the disk setup.");
  else console.log(`  Data file: ${STATE_FILE}`);
  // Demo stock, so the visitor shelf is never an empty page. Real vendor counts are never touched: this
  // only fills stalls that have none. Set DEMO_STOCK=0 in the host's environment to turn it off.
  if (process.env.DEMO_STOCK !== "0") {
    const n = sampleStock();
    if (n) { S.version++; save(); console.log(`  Demo stock: filled ${n} stalls with sample products (set DEMO_STOCK=0 to turn this off).`); }
  }
});
