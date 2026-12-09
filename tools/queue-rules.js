// Unit tests for the organiser's "queue cannot clear" alarm.
// Run with:  node tools/queue-rules.js      (also run by `npm test`)
//
// Why this exists: on a busy weekend the waiting list is the one thing the app cannot fix by itself.
// If the queue needs longer to clear than the event has left, the organiser must stop taking walk-ins
// and tell people to come back, instead of letting them stand in a line that will never move. That
// decision rests on two numbers (people outside, minutes to close), so both are tested here in
// isolation, with an injected clock, rather than through a live server that runs on real time.
"use strict";
const MIN = 60 * 1000;

let pass = 0, fail = 0;
const ok = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok   ${name}${detail ? " · " + detail : ""}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? " · " + detail : ""}`); }
};

// --- the rules, copied verbatim in behaviour from app/server.js -------------------------------
// How long the queue outside the door needs to clear: everyone waiting, plus everyone already
// called but not yet scanned in, divided by how fast the floor frees up (capacity / maxStay).
const clearMinutes = (waitingPeople, calledPeople, capacity, maxStayMinutes) => {
  const ahead = waitingPeople + calledPeople;
  if (!ahead) return 0;
  const outflowPerHour = Math.max(1, capacity / (maxStayMinutes / 60));
  return Math.round(ahead / outflowPerHour * 60);
};
// True when the queue cannot clear before closing, keeping a 30-minute safety margin so the last
// arrivals are not let in with seconds to spare. An empty queue is never a problem.
const cannotClear = (clear, closeAt, now) => {
  if (!clear) return false;
  const leftMin = Math.max(0, (closeAt - now) / MIN);
  return clear > leftMin - 30;
};

console.log("Clear-time maths");
// A 300-person floor with a 3-hour stay frees up 100 people an hour, so 300 people outside is 3 hours.
ok("300 people outside a 300/3h floor = 180 min", clearMinutes(150, 150, 300, 180) === 180, `${clearMinutes(150, 150, 300, 180)} min`);
ok("nobody outside = 0 min", clearMinutes(0, 0, 300, 180) === 0);
// The bug this guards: counting only the formal waiting list reported "0 minutes" while hundreds of
// already-called groups were queued at the gate.
ok("called-but-not-scanned people are counted", clearMinutes(0, 200, 300, 180) === 120, `${clearMinutes(0, 200, 300, 180)} min`);
ok("a bigger floor clears the same queue faster", clearMinutes(300, 0, 600, 180) < clearMinutes(300, 0, 300, 180));
ok("never divides by zero on a tiny floor", Number.isFinite(clearMinutes(10, 0, 0, 180)));

console.log("\nThe alarm fires at the right moment");
const now = Date.now();
const at = m => now + m * MIN;
ok("early afternoon, queue longer than the day", cannotClear(509, at(480), now));
ok("one hour left, 270 min of queue", cannotClear(270, at(60), now));
ok("one hour left, 20 min of queue", !cannotClear(20, at(60), now));
ok("closing in 10 min, empty queue", !cannotClear(0, at(10), now));
ok("already closed, empty queue", !cannotClear(0, at(-5), now));
ok("already closed, queue still outside", cannotClear(100, at(-5), now));
// 30-minute margin: 25 min of queue with 40 min left is inside the margin, so it warns.
ok("inside the 30-minute margin warns", cannotClear(25, at(40), now));
ok("just outside the margin is quiet", !cannotClear(25, at(56), now));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
