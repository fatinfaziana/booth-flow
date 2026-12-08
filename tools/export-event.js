// Copies the event layout (categories, booths, gates, mall plan) from the simulator into app/event.json,
// so the ticket app and the 3D simulator always describe the same event.
// Run after changing the LAYOUT CONFIG in index.html:   node tools/export-event.js
// Settings already in app/event.json (capacity, slots, opening hours, staff PIN) are kept.
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const sim = html.slice(html.indexOf("/*SIM-START*/"), html.indexOf("/*SIM-END*/"));
const layout = new Function(sim + `
  return {
    hall: HALL,
    categories: CATS.map(c => ({ name: c.n, code: c.ab, color: c.css, avgServiceMin: c.svc })),
    booths: FLOW_B.map(b => ({ id: b.n, category: b.cat, x: +b.x.toFixed(2), z: +b.z.toFixed(2), w: b.sx, d: b.sz })),
    gates: [
      { id: "E1", name: "Entry 1 · main corridor", kind: "entry", x: -21, z: HZ },
      { id: "E2", name: "Entry 2 · escalator side", kind: "entry", x: -HX, z: SIDE_DOOR_Z },
      { id: "E3", name: "Entry 3 · food court", kind: "entry", x: E3_X, z: HZ },
      { id: "X1", name: "Exit 1 · main corridor", kind: "exit", x: X1_X, z: HZ },
      { id: "X2", name: "Exit 2 · car park lifts & toilets", kind: "exit", x: X2_X, z: -HZ },
      { id: "X3", name: "Exit 3 · main corridor", kind: "exit", x: X3_X, z: HZ },
    ],
    foodCourt: LZ, stage: STAGE, mall: MALL,
  };`)();
const out = path.join(root, "app", "event.json");
const old = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
const settings = Object.assign({
  eventName: "Mall Weekend Bazaar",
  open: "10:00", close: "22:00",
  floorCapacity: 300,        // most people allowed on the event floor at once
  slotMinutes: 15,           // length of a bookable entry slot
  slotCapacity: 40,          // booked entries allowed per slot (the rest of the room is for walk-ins)
  graceMinutes: 15,          // a booked visitor can still enter this long after their slot ends
  earlyMinutes: 10,          // ... and this long before it starts
  callWindowMinutes: 10,     // a called walk-in must reach a gate within this time
  maxActiveBookings: 2,      // booth numbers one visitor can hold at once
  maxGroupSize: 6,           // people on one ticket (a family or group enters together)
  maxStayMinutes: 180,       // tickets still inside after this long are checked out automatically
  staffPin: "2468",          // organiser PIN (set your own in app/event.json; 2468 is refused online)
  port: 8140,
}, old.settings || {});
fs.writeFileSync(out, JSON.stringify({ settings, ...layout }, null, 2));
console.log(`Wrote ${out}: ${layout.booths.length} booths, ${layout.categories.length} categories, ${layout.gates.length} gates.`);
