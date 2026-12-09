// Smoke test: boots the server on a spare port with its own data folder and checks the rules that matter.
// Run with:  node tools/smoke.js        (exits 1 if anything fails)
"use strict";
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const ROOT = path.join(__dirname, "..");
const PORT = 8300 + Math.floor(Math.random() * 400);
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), "jaflow-smoke-"));
const BASE = `http://127.0.0.1:${PORT}`;
const PIN = "SMOKETEST";
const H = { "x-staff-pin": PIN, "content-type": "application/json" };

let pass = 0, fail = 0;
const ok = (name, cond, detail = "") => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? " — " + detail : ""}`); }
};

async function call(method, url, body, headers = H) {
  const r = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, body: j };
}

async function main() {
  const child = spawn(process.execPath, [path.join(ROOT, "app", "server.js")], {
    env: { ...process.env, PORT: String(PORT), STAFF_PIN: PIN, DATA_DIR: DATA, REQUIRE_STAFF_PIN: "1", TZ: "Asia/Kuala_Lumpur", DEMO_STOCK: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", d => (log += d));
  child.stderr.on("data", d => (log += d));

  try {
    // wait for boot
    for (let i = 0; i < 100; i++) {
      try { await fetch(BASE + "/api/status"); break; } catch { await new Promise(r => setTimeout(r, 100)); }
    }

    console.log("\nPIN and access");
    ok("correct PIN signs in", (await call("POST", "/api/staff/login")).status === 200);
    ok("wrong PIN is refused", (await call("POST", "/api/staff/login", null, { "x-staff-pin": "nope" })).status === 401);
    ok("PIN is case-insensitive", (await call("POST", "/api/staff/login", null, { "x-staff-pin": PIN.toLowerCase() })).status === 200);
    ok("admin needs the PIN", (await call("GET", "/api/admin", null, {})).status === 401);
    ok("visitor status is public", (await call("GET", "/api/status", null, {})).status === 200);

    console.log("\nTicket to gate to booth to exit");
    const st0 = (await call("GET", "/api/status", null, {})).body;
    const gate = st0.gates ? null : null; // gates are in /api/config
    const cfg = (await call("GET", "/api/config", null, {})).body;
    const entry = cfg.gates.find(g => g.kind === "entry").id;
    const exit = cfg.gates.find(g => g.kind === "exit").id;

    const t = await call("POST", "/api/visitors", { type: "walkin", party: 3 }, { "content-type": "application/json" });
    ok("a walk-in ticket is created", t.status === 200 && /^W-\d+$/.test(t.body.code || ""), JSON.stringify(t.body));
    const code = t.body.code;

    const inRes = await call("POST", "/api/gate/checkin", { code, gate: entry });
    ok("staff can check the group in", inRes.status === 200, JSON.stringify(inRes.body));

    const again = await call("POST", "/api/gate/checkin", { code, gate: entry });
    ok("the same ticket cannot enter twice", again.status === 409, JSON.stringify(again.body));

    const wrongGate = await call("POST", "/api/gate/checkout", { code, gate: entry });
    ok("check-out at an entry gate is refused", wrongGate.status === 409, JSON.stringify(wrongGate.body));

    const afterIn = (await call("GET", "/api/admin")).body;
    ok("headcount counts the whole group", afterIn.headcount === 3, `headcount=${afterIn.headcount}`);
    ok("in minus out equals on-floor", afterIn.flow.balanced === true, JSON.stringify(afterIn.flow));

    const cat = 0;
    const bk = await call("POST", `/api/visitors/${t.body.id}/bookings`, { category: cat }, { "content-type": "application/json" });
    ok("an inside visitor can take a booth number", bk.status === 200, JSON.stringify(bk.body));
    const boothId = bk.body.bookings[0].booth;
    ok("the number is assigned to an open booth", !!boothId, boothId);

    const served = await call("POST", `/api/booths/${boothId}/next`);
    ok("booth staff can call the number", served.status === 200 && /Calling/.test(served.body.message || ""), JSON.stringify(served.body));

    const outRes = await call("POST", "/api/gate/checkout", { code, gate: exit });
    ok("staff can check the group out", outRes.status === 200, JSON.stringify(outRes.body));

    const afterOut = (await call("GET", "/api/admin")).body;
    ok("headcount returns to zero", afterOut.headcount === 0, `headcount=${afterOut.headcount}`);
    ok("books still balance after exit", afterOut.flow.balanced === true, JSON.stringify(afterOut.flow));
    ok("the booth number is closed with the ticket", (await call("GET", `/api/booths/${boothId}`)).body.booth.nowServing === null);

    console.log("\nCapacity rules");
    const cap = (await call("GET", "/api/status", null, {})).body.capacity;
    const big = await call("POST", "/api/visitors", { type: "walkin", party: 99 }, { "content-type": "application/json" });
    ok("a group bigger than the limit is refused", big.status === 400 || big.status === 409, JSON.stringify(big.body));

    const pause = await call("POST", "/api/admin/entry/pause");
    ok("the organiser can pause entry", pause.status === 200);
    const t2 = await call("POST", "/api/visitors", { type: "walkin", party: 1 }, { "content-type": "application/json" });
    ok("paused entry puts new walk-ins on the waiting list", t2.body.status === "waiting", JSON.stringify(t2.body));
    await call("POST", "/api/admin/entry/resume");

    console.log("\nAbuse limits");
    const ip = { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" };
    let refused = 0;
    for (let i = 0; i < 20; i++) {
      const r = await fetch(BASE + "/api/visitors", { method: "POST", headers: ip, body: JSON.stringify({ type: "walkin", party: 1 }) });
      if (r.status === 429) refused++;
    }
    ok("ticket flooding is rate limited", refused > 0, `${refused} of 20 refused`);

    // The queue-depth number the organiser relies on must count everyone outside the door, not just the
    // formal waiting list. Called-but-not-yet-scanned walk-ins hold places, so ignoring them reported a
    // 180-person queue as "0 minutes to clear" — the exact situation a busy weekend produces.
    console.log("\nQueue depth is honest");
    const st = (await call("GET", "/api/admin")).body;
    ok("queue counts called + waiting people", st.outsidePeople === (st.calledPeople || 0) + (st.waitingPeople || 0),
      `outside ${st.outsidePeople} = called ${st.calledPeople} + waiting ${st.waitingPeople}`);
    ok("clear time derived from people outside", st.clearMinutes >= 0 && (st.outsidePeople === 0) === (st.clearMinutes === 0),
      `clearMinutes ${st.clearMinutes} for ${st.outsidePeople} outside`);
    ok("cannot-clear flag is a boolean", typeof st.queueCannotClear === "boolean", `queueCannotClear ${st.queueCannotClear}`);

    // Inventory: a stall lists every product it sells, and visitors read those counts. The rules that
    // matter are that a missing count never reads as zero, that one sold-out product does not mark the
    // whole stall sold out, and that nobody without the staff PIN can change any of it.
    console.log("\nShelf counts");
    const empty = (await call("GET", "/api/inventory")).body;
    ok("untracked booths are not reported as sold out", empty.tracked === 0 && empty.outCount === 0,
      `${empty.tracked} tracked, ${empty.outCount} out`);
    const nopin = await fetch(BASE + "/api/inventory/BV1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Tea", total: 5 }) });
    ok("only staff can change stock", nopin.status === 401, `HTTP ${nopin.status}`);
    await call("POST", "/api/admin/sample-stock");
    const sample = (await call("GET", "/api/inventory")).body;
    ok("demo stock covers every booth", sample.tracked === sample.totalBooths, `${sample.tracked} of ${sample.totalBooths}`);
    ok("every stall lists more than one product", sample.rows.every(r => r.items.length >= 2),
      `fewest ${Math.min(...sample.rows.map(r => r.items.length))} products at a stall`);

    const bv1 = (await call("GET", "/api/inventory/BV1")).body;
    ok("a stall reports all of its products", bv1.items.length === 3 && bv1.count === 3, `${bv1.count} products`);
    // The demo sheet is drawn per stall, not per category. Seeding by category gave all eight food
    // stalls the same three items, which made the grid look like eight copies of one shop.
    const allNames = sample.rows.flatMap(r => r.items.map(i => i.name));
    ok("no two stalls share the same product list", new Set(sample.rows.map(r => r.items.map(i => i.name).join("|"))).size === sample.rows.length,
      `${new Set(sample.rows.map(r => r.items.map(i => i.name).join("|"))).size} distinct lists of ${sample.rows.length}`);
    ok("every product has its own name across the event", new Set(allNames).size === allNames.length,
      `${new Set(allNames).size} distinct of ${allNames.length}`);
    // The visitor grid draws a picture per product from its name, so a name that no keyword matches
    // would fall back to a generic box and make the grid look broken.
    const { icon } = require(path.join(ROOT, "app", "public", "icons.js"));
    const generic = "M4.5 8h15v11";
    const blank = allNames.filter(n => icon(n).includes(generic));
    ok("no product falls back to a generic picture", blank.length === 0, blank.slice(0, 4).join(", "));
    const first = bv1.items[0];
    const low = (await call("POST", `/api/inventory/BV1/${first.id}`, { left: 1 })).body;
    const lowItem = low.items.find(i => i.id === first.id);
    ok("low stock is flagged per product", lowItem.status === "low", `${lowItem.left}/${lowItem.total} -> ${lowItem.status}`);
    const out = (await call("POST", `/api/inventory/BV1/${first.id}`, { left: 0 })).body;
    ok("one sold-out product does not close the stall", out.status === "partial", `stall ${out.status}, ${out.outCount} out`);
    ok("zero stock reads as sold out", out.items.find(i => i.id === first.id).status === "out", `-> out`);
    const allOut = await Promise.all(out.items.slice(1).map(i => call("POST", `/api/inventory/BV1/${i.id}`, { left: 0 })));
    const gone = (await call("GET", "/api/inventory/BV1")).body;
    ok("stall is sold out only when every product is", gone.status === "out" && allOut.length === 2, `stall ${gone.status}`);

    const added = (await call("POST", "/api/inventory/BV1", { name: "Iced latte", total: 12 })).body;
    ok("a vendor can add a product", added.count === 4 && added.items.some(i => i.name === "Iced latte"), `${added.count} products`);
    const bad = await call("POST", `/api/inventory/BV1/${added.items[0].id}`, { left: -2 });
    ok("negative stock is refused", bad.status === 400, `HTTP ${bad.status}`);
    const over = await call("POST", `/api/inventory/BV1/${added.items[0].id}`, { left: 50, total: 10 });
    ok("stock received cannot be below what is left", over.status === 400, `HTTP ${over.status}`);
    const unknown = await call("POST", "/api/inventory/BV1/nope", { left: 5 });
    ok("unknown product is a 404", unknown.status === 404, `HTTP ${unknown.status}`);

    await call("POST", `/api/inventory/BV1/${first.id}`, { left: 30, total: 40 });
    await call("POST", "/api/admin/sample-stock");
    const kept = (await call("GET", "/api/inventory/BV1")).body;
    ok("demo sheet never overwrites a real count", kept.sample === false && kept.items.some(i => i.name === "Iced latte"),
      `sample ${kept.sample}, ${kept.count} products`);

    const rm = (await call("DELETE", `/api/inventory/BV1/${first.id}`)).body;
    ok("a vendor can remove a product", rm.count === kept.count - 1, `${kept.count} -> ${rm.count}`);

    console.log("\nRestart keeps the day");
    const before = (await call("GET", "/api/admin")).body.totals.tickets;
    child.kill("SIGTERM");
    await new Promise(r => setTimeout(r, 400));
    const child2 = spawn(process.execPath, [path.join(ROOT, "app", "server.js")], {
      env: { ...process.env, PORT: String(PORT), STAFF_PIN: PIN, DATA_DIR: DATA, REQUIRE_STAFF_PIN: "1", TZ: "Asia/Kuala_Lumpur", DEMO_STOCK: "0" },
      stdio: "ignore",
    });
    for (let i = 0; i < 100; i++) {
      try { await fetch(BASE + "/api/status"); break; } catch { await new Promise(r => setTimeout(r, 100)); }
    }
    const after = (await call("GET", "/api/admin")).body.totals.tickets;
    ok("tickets survive a restart", after === before, `${before} before, ${after} after`);
    child2.kill("SIGTERM");
  } catch (e) {
    fail++;
    console.log("  FAIL unexpected error: " + e.message);
  } finally {
    try { child.kill("SIGKILL"); } catch {}
    fs.rmSync(DATA, { recursive: true, force: true });
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) { console.log("\nserver log:\n" + log.slice(-1500)); process.exit(1); }
}

main();
