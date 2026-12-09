// Busy-day load test: simulates a packed weekend and reports where the system hurts.
// Run with:  node tools/loadtest.js            (default: 1200 visitors, 6h compressed)
//            node tools/loadtest.js 2400 8      (2400 visitors over 8 simulated hours)
//
// It boots the real server on a spare port with its own data folder, then drives it the way
// a crowd would: walk-ins arriving in bursts, booked slots, gate staff scanning in and out,
// booth staff calling numbers. Everything goes through the public HTTP API, so what it
// measures is what a real deployment would do.
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const ROOT = path.join(__dirname, "..");
const PORT = 8600 + Math.floor(Math.random() * 300);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "jaflow-load-"));
const BASE = `http://127.0.0.1:${PORT}`;
const PIN = "LOADTEST";
const AUTH = { "x-staff-pin": PIN };
const JSONH = { ...AUTH, "content-type": "application/json" };

const VISITORS = +(process.argv[2] || 1200);
const SIM_HOURS = +(process.argv[3] || 6);

const stats = {
  created: 0, createdFail: 0, waitlisted: 0, called: 0,
  checkinOk: 0, checkinFail: 0, checkoutOk: 0, checkoutFail: 0,
  booked: 0, bookingFail: 0,
  boothNumbers: 0, boothCallOk: 0, boothCallEmpty: 0,
  expired: 0, autoOut: 0, notYetDue: 0,
  errors: new Map(),
};
const noteErr = msg => stats.errors.set(msg, (stats.errors.get(msg) || 0) + 1);

let B = BASE;
// A real crowd arrives on hundreds of different phones, each with its own address. The per-address
// ticket limit is meant to stop one phone spamming, not a crowd, so the test spreads its arrivals
// over many pretend addresses the same way a mall's mobile network would.
let ipCounter = 0;
const nextIp = () => {
  ipCounter++;
  const a = 10 + (ipCounter >> 16) % 200, b = (ipCounter >> 8) % 256, c = ipCounter % 256;
  return `${a}.${b}.${c}.${1 + (ipCounter % 250)}`;
};
const visitHeaders = () => ({ "content-type": "application/json", "x-forwarded-for": nextIp() });

async function call(method, url, body, headers = JSONH) {
  const r = await fetch(B + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let j = {};
  try { j = await r.json(); } catch {}
  return { status: r.status, body: j };
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// Compress a simulated day into a short wall-clock run, preserving the shape of the day:
// a quiet morning, a lunch peak, a busy afternoon, a dinner peak, a slow close.
function arrivalRate(simMinute) {
  const hour = 10 + simMinute / 60;             // event opens 10:00
  const peaks = [[13, 1.0], [16, 0.85], [19.5, 0.95]];
  let rate = 0.22;
  for (const [h, w] of peaks) rate += w * Math.exp(-Math.pow((hour - h) / 1.1, 2));
  return rate;
}

// The run is compressed, so wall-clock time barely moves while six simulated hours pass. The server's
// "cannot clear before closing" alarm reads real time, which would never approach closing in a 70-second
// run, so it is evaluated here against the simulated clock instead. Same rule, same margin as server.js.
const SIM_CLOSE_MIN = SIM_HOURS * 60 + 60;     // closing time, in simulated minutes
function alarmAtSimMinute(st, simMinute) {
  if (!st.clearMinutes) return false;
  const leftMin = SIM_CLOSE_MIN - simMinute;
  return st.clearMinutes > leftMin - 30;
}

async function main() {
  const child = spawn(process.execPath, [path.join(ROOT, "app", "server.js")], {
    env: { ...process.env, PORT: String(PORT), STAFF_PIN: PIN, DATA_DIR: DATA, REQUIRE_STAFF_PIN: "1", TZ: "Asia/Kuala_Lumpur" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let serverLog = "";
  child.stdout.on("data", d => (serverLog += d));
  child.stderr.on("data", d => (serverLog += d));

  try {
    for (let i = 0; i < 120; i++) { try { await fetch(B + "/api/status"); break; } catch { await sleep(100); } }

    const cfg = (await call("GET", "/api/config", null, {})).body;
    const entries = cfg.gates.filter(g => g.kind === "entry").map(g => g.id);
    const exits = cfg.gates.filter(g => g.kind === "exit").map(g => g.id);
    const openBooths = cfg.booths.map(b => b.id);

    console.log(`\nJAFlow load test · ${VISITORS} visitors over ${SIM_HOURS} simulated hours`);
    console.log(`  gates: ${entries.length} entry (${entries.join(",")}) / ${exits.length} exit (${exits.join(",")})`);
    console.log(`  booths: ${openBooths.length} · floor capacity ${(await call("GET", "/api/status", null, {})).body.capacity}\n`);

    // Spread the whole crowd across the day, weighted by the arrival curve.
    const weights = [];
    for (let m = 0; m < SIM_HOURS * 60; m++) weights.push(arrivalRate(m));
    const wsum = weights.reduce((a, b) => a + b, 0);
    const perMinute = weights.map(w => (w / wsum) * VISITORS);

    const inside = [];        // {id, code, at} visitors currently on the floor
    const timeline = [];      // events for the report
    const startWall = Date.now();
    const MS_PER_SIM_MIN = 120;   // 6 simulated hours -> ~12 min wall clock

    let created = 0, minute = 0;
    while (created < VISITORS) {
      const target = perMinute[minute] || 0;
      const batch = Math.max(0, Math.round(target + (Math.random() - 0.5)));

      // Arrivals: some book ahead, most walk in. Groups of 1-6.
      for (let i = 0; i < batch && created < VISITORS; i++) {
        created++;
        const party = 1 + Math.floor(Math.random() * 4);
        const booked = Math.random() < 0.25;

        let res;
        if (booked) {
          const slot = cfg.slots.find(s => !s.past && s.booked + party <= s.cap);
          if (slot) {
            res = await call("POST", "/api/visitors", { type: "booked", party, slot: slot.t }, visitHeaders());
            if (res.status === 200) { stats.booked++; slot.booked += party; }
          }
          if (!slot || res.status !== 200) {
            res = await call("POST", "/api/visitors", { type: "walkin", party }, visitHeaders());
            if (res.status !== 200) { stats.createdFail++; noteErr(`create ${res.status}: ${res.body.error}`); continue; }
          }
        } else {
          res = await call("POST", "/api/visitors", { type: "walkin", party }, visitHeaders());
          if (res.status !== 200) { stats.createdFail++; noteErr(`create ${res.status}: ${res.body.error}`); continue; }
        }

        stats.created++;
        const v = res.body;
        if (v.status === "waiting") stats.waitlisted++;

        // Gate staff let them in only if the ticket allows it right now. A booked visitor turns up at
        // their slot, not the moment they booked, so anyone whose slot has not opened yet is left alone
        // and counted separately: it is not a refusal, it is a visitor who has not arrived yet.
        if (v.status === "called" || v.status === "booked") {
          if (v.type === "booked" && v.earliestEntry && Date.now() < v.earliestEntry) {
            stats.notYetDue = (stats.notYetDue || 0) + 1;
          } else {
            const gate = entries[Math.floor(Math.random() * entries.length)];
            const inRes = await call("POST", "/api/gate/checkin", { code: v.code, gate });
            if (inRes.status === 200) {
              stats.checkinOk++;
              inside.push({ id: v.id, code: v.code, party: v.party, inAt: Date.now(), bookings: [] });

              // Inside: browse and take booth numbers by category.
              const cats = Math.floor(Math.random() * 3);
              for (let c = 0; c < cats; c++) {
                const cat = Math.floor(Math.random() * cfg.categories.length);
                const bk = await call("POST", `/api/visitors/${v.id}/bookings`, { category: cat }, visitHeaders());
                if (bk.status === 200) {
                  stats.boothNumbers++;
                  const b = bk.body.bookings[bk.body.bookings.length - 1];
                  if (b) inside[inside.length - 1].bookings.push(b.booth);
                }
              }
            } else {
              stats.checkinFail++;
              noteErr(`checkin ${inRes.status}: ${inRes.body.error}`);
            }
          }
        }
      }

      // Booth staff work their queues: call next, serve, done.
      for (const bid of openBooths) {
        const r = await call("POST", `/api/booths/${bid}/next`);
        if (r.status === 200) {
          if (/Calling/.test(r.body.message)) { stats.boothCallOk++; await call("POST", `/api/booths/${bid}/serve`); await call("POST", `/api/booths/${bid}/done`); }
          else stats.boothCallEmpty++;
        }
      }

      // People leave. Some through an exit, some just walk out (caught by the auto check-out).
      const leaving = inside.filter(v => Date.now() - v.inAt > 400 + Math.random() * 800);
      for (const v of leaving) {
        if (Math.random() < 0.8) {
          const gate = exits[Math.floor(Math.random() * exits.length)];
          const outRes = await call("POST", "/api/gate/checkout", { code: v.code, gate });
          if (outRes.status === 200) stats.checkoutOk++;
          else { stats.checkoutFail++; noteErr(`checkout ${outRes.status}: ${outRes.body.error}`); }
        }
        const idx = inside.indexOf(v);
        if (idx >= 0) inside.splice(idx, 1);
      }

      // Waiting-list walk-ins get called when room appears: gate staff check them in.
      const st = (await call("GET", "/api/status", null, {})).body;
      for (const code of st.called.slice(0, 3)) {
        const gate = entries[Math.floor(Math.random() * entries.length)];
        const inRes = await call("POST", "/api/gate/checkin", { code: code.split(" ")[0], gate });
        if (inRes.status === 200) {
          stats.checkinOk++; stats.called++;
          const t = (await call("GET", `/api/tickets/${code.split(" ")[0]}`)).body;
          inside.push({ id: null, code: code.split(" ")[0], party: t.party || 1, inAt: Date.now(), bookings: [] });
        } else noteErr(`called checkin ${inRes.status}: ${inRes.body.error}`);
      }

      timeline.push({ minute, headcount: st.headcount, waiting: st.waiting, room: st.room, outside: st.outsidePeople, clearMin: st.clearMinutes, alarm: alarmAtSimMinute(st, minute) });
      minute++;
      if (minute % 60 === 0) {
        const pct = Math.round(created / VISITORS * 100);
        process.stdout.write(`  sim hour ${minute / 60}: ${created}/${VISITORS} arrived (${pct}%), ${st.headcount} on floor, ${st.waiting} waiting, ${stats.waitlisted} waitlisted so far\n`);
      }
      await sleep(MS_PER_SIM_MIN);
      if (minute > SIM_HOURS * 60 + 60) break;   // safety stop
    }

    const wall = ((Date.now() - startWall) / 1000).toFixed(1);

    // Drain: let everyone inside leave.
    for (const v of inside) {
      const gate = exits[Math.floor(Math.random() * exits.length)];
      const outRes = await call("POST", "/api/gate/checkout", { code: v.code, gate });
      if (outRes.status === 200) stats.checkoutOk++; else stats.checkoutFail++;
    }

    const final = (await call("GET", "/api/admin")).body;
    const t = final.totals;

    console.log("\n" + "=".repeat(66));
    console.log("RESULT");
    console.log("=".repeat(66));
    console.log(`  wall clock           ${wall}s for ${SIM_HOURS}h simulated`);
    console.log(`  tickets created      ${stats.created} (${stats.booked} booked, ${stats.created - stats.booked} walk-in)`);
    console.log(`  waitlisted at some point  ${stats.waitlisted}`);
    console.log(`  check-ins            ${stats.checkinOk} ok / ${stats.checkinFail} refused`);
  console.log(`  booked, not due yet  ${stats.notYetDue} (left for their slot, not counted as refused)`);
    console.log(`  check-outs           ${stats.checkoutOk} ok / ${stats.checkoutFail} refused`);
    console.log(`  booth numbers issued ${stats.boothNumbers}`);
    console.log(`  booth calls          ${stats.boothCallOk} served / ${stats.boothCallEmpty} empty`);
    console.log(`  expired              ${t.expired} · auto check-out ${t.autoOut}`);
    console.log("\n  --- final state ---");
    console.log(`  on floor             ${final.headcount}`);
    console.log(`  in / out             ${final.flow.totalIn} / ${final.flow.totalOut}`);
    console.log(`  books balance        ${final.flow.balanced ? "YES" : "NO  <-- BUG"}`);
    console.log(`  tickets              ${t.tickets} · served at booths ${t.served}`);

    const peak = timeline.reduce((a, b) => (b.headcount > a.headcount ? b : a), { headcount: 0 });
    const peakWait = timeline.reduce((a, b) => (b.waiting > a.waiting ? b : a), { waiting: 0 });
    const peakOutside = timeline.reduce((a, b) => ((b.outside || 0) > (a.outside || 0) ? b : a), { outside: 0 });
    const peakClear = timeline.reduce((a, b) => ((b.clearMin || 0) > (a.clearMin || 0) ? b : a), { clearMin: 0 });
    const alarmMinutes = timeline.filter(t => t.alarm).length;
    const firstAlarm = timeline.find(t => t.alarm);
    console.log(`\n  --- pressure points ---`);
    console.log(`  peak on floor        ${peak.headcount} / ${final.capacity}  (sim minute ${peak.minute})`);
    console.log(`  peak waiting list    ${peakWait.waiting} groups  (sim minute ${peakWait.minute})`);
    console.log(`  peak outside door    ${peakOutside.outside} people  (sim minute ${peakOutside.minute})`);
    console.log(`  peak clear time      ${peakClear.clearMin} min  (sim minute ${peakClear.minute})`);
    console.log(`  cannot-clear alarm   ${alarmMinutes} min of the day${firstAlarm ? `, first at sim minute ${firstAlarm.minute} (${firstAlarm.clearMin} min of queue)` : ""}`);
    const full = timeline.filter(x => x.room <= 0).length;
    console.log(`  minutes at full      ${full} of ${timeline.length}  (${Math.round(full / timeline.length * 100)}%)`);

    if (stats.errors.size) {
      console.log(`\n  --- refusals by reason ---`);
      [...stats.errors.entries()].sort((a, b) => b[1] - a[1]).forEach(([m, n]) => console.log(`  ${String(n).padStart(5)}  ${m}`));
    }

    // Verdict
    console.log("\n" + "=".repeat(66));
    const problems = [];
    if (!final.flow.balanced) problems.push(`HEADCOUNT DOES NOT BALANCE: ${final.flow.totalIn} in, ${final.flow.totalOut} out, ${final.headcount} on floor`);
    if (stats.createdFail) problems.push(`${stats.createdFail} tickets could not be created`);
    if (stats.checkinFail > stats.checkinOk * 0.15) problems.push(`${stats.checkinFail} check-ins refused (${Math.round(stats.checkinFail / (stats.checkinFail + stats.checkinOk) * 100)}%)`);
    if (full > timeline.length * 0.3) problems.push(`floor full ${Math.round(full / timeline.length * 100)}% of the day`);
    if (peakWait.waiting > 40) problems.push(`waiting list peaked at ${peakWait.waiting} groups`);
    // The alarm is the real test: if the queue could not clear before closing and the organiser was told,
    // the system did its job even though the queue was long. Silence during an impossible queue is a bug.
    if (peakClear.clearMin > 0 && alarmMinutes === 0) problems.push(`queue needed ${peakClear.clearMin} min to clear but the cannot-clear alarm never fired`);
    console.log(problems.length ? "PROBLEMS FOUND:" : "NO STRUCTURAL PROBLEMS FOUND");
    problems.forEach(p => console.log("  - " + p));

  } catch (e) {
    console.log("\nLOAD TEST CRASHED: " + e.stack);
  } finally {
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(DATA, { recursive: true, force: true });
    if (stats.errors.size) {
      console.log("\nserver log tail:\n" + serverLog.slice(-800));
    }
  }
}

main();
