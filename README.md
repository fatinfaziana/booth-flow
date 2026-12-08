# BoothFlow: hackathon prototype

A 3D simulator of a mall event: **38 vendor booths in 6 categories** in a 52 × 34 m atrium. The front opens onto the main mall corridor, the side corridor has an escalator and lift lobby, and the back leads to the car park lifts and toilets. It runs one day of visitors through two layouts at the same time, with the same hall, booths, visitors, shopping lists and service times:

- **Traditional event:** 4 rows of booths with categories mixed, two-way aisles, one shared door for in and out, physical lines in the aisles, and the whole hall lit and cooled all day.
- **BoothFlow · kaizen cells:** category cells along a one-way serpentine with a shortcut aisle, 3 entries and 3 exits, booked time slots instead of lines, a food court and pop-up stage on the freed side of the hall, and zone lighting per cell.

The info panels sit in side columns (phone and legend on the left, live comparison on the right), and the rules and summary open as side drawers, so the 3D floor stays fully visible.

## Layout (edit the `LAYOUT CONFIG` block at the top of the script)

| Aisle (walking order) | Cells (before / after the shortcut) | Why |
|---|---|---|
| 1 · down the left wall | Drinks 4 / Clothes 6 | Grab-and-go first; fashion straight after |
| 2 · up | Makeup 8 | Longest service time, so the most booths |
| 3 · down | Arts & crafts 4 / Tech 6 | Browsing categories |
| 4 · up | Food 10 | Anchor at the end, beside the food court seating |

- **Entry 1** (main corridor) starts at Drinks. **Entry 2** (escalator) joins at Makeup for people who don't want drinks or clothes. **Entry 3** (food court) is for food-only visitors, so they skip the whole event (no forced walking).
- A **one-way shortcut aisle** runs left to right across the middle, so visitors skip half-aisles they don't need. It continues into the food court.
- **Exit 3** (main corridor, after Makeup), **Exit 2** (back wall, car park lifts and toilets; there is also a back corridor from aisle 1) and **Exit 1** (main corridor, after the food court). Each visitor is routed to the nearest one.
- Routing: the app plans the shortest one-way route over a small walking graph (`NODES`/`EDGES`) and books, for each category, the booth with the best slot given that walk.
- Hall size: `HALL`. Aisle positions: `LX` (shortcut at `ZM`). Booth counts and order: `LEGS` (each aisle has a half before and after the shortcut, up to 6 booths each). Gates: `E3_X`, `X1_X`, `X2_X`, `X3_X`, `SIDE_DOOR_Z`. Food court and stage: `LZ`, `STAGE`. Booth positions, cells, lighting zones and paths are worked out from these.

## Kaizen rules applied

1. **Cell division by category**, sized to demand and placed in shopping order.
2. **One-way serpentine with a shortcut aisle.** 4 aisles, booths back-to-back, no two-way traffic.
3. **Few gates, each where it's needed.** 3 in and 3 out; incoming and outgoing streams never meet.
4. **Shortest one-way route.** No forced walking (motion waste).
5. **Heijunka.** The app books the booth with the earliest free slot in each category on your list.
6. **Pull / just-in-time.** Slots are timed to your arrival. If you're early, you browse instead of queuing.
7. **Remove waiting muda.** At most 1–2 people stand at a booth front.
8. **Use the space.** About 294 m² food court and stage, with 38 booths in the same hall.
9. **Zone energy.** A cell that has been empty for 3 minutes dims to 35%.
10. **Visual management.** Colour-coded cells, floor arrows, an exit corridor, an entry lane and gate signs.

## Typical result (normal day, ~1,000 visitors, headless run)

| | Traditional | BoothFlow |
|---|---|---|
| Standing in lines per visitor | 2.6 min | 1.2 min |
| Cross-traffic conflicts | ~4,400 | ~120 |
| Booths skipped (lost sales) | ~36 | 0 |
| Booth visits | ~2,430 | ~2,470 |
| Walking per visitor | ~108 m | ~104 m (was 137 m before the shortcut aisle and Exit 3) |
| Hall electricity | ~743 kWh | ~724 kWh (about 3% less) |

Visitors split across entries roughly 70% Entry 1, 25% Entry 2, 5% Entry 3. The energy saving is small at a busy event. The big wins are the flow, the lost sales and the space.

## Ticket, booking and headcount app (`app/`)

A working system for the event, with no installs (needs Node 18+). Start it from the project folder:

    node app/server.js

It prints a link for this computer and one for phones on the same Wi-Fi. Turn that one into a QR code for posters at the mall entrances and the event gates. The staff PIN is in `app/event.json` (demo: `2468`); change it before a real event.

| Page | Who | What it does |
|---|---|---|
| `/visit.html` | Visitors (phone) | **Walk in now**: get `W-0012`. If the floor is full you get a waiting-list position and are called when there's room. **Or book an entry time**: 15-minute slots give `B-0007`. Once inside, take booth numbers by category, e.g. `M3-004`; the system picks the least busy booth. Live "your turn" alerts. |
| `/gate.html` | Gate staff | Type a number and press **Check in** or **Check out**. This is what keeps the headcount right. Shows walk-ins being called. |
| `/booth.html` | Booth staff | **Call next**, **They're here**, **Done**, **No-show**; open or close the booth. |
| `/dashboard.html` | Organiser | Headcount vs floor capacity, room left, waiting list, entry slots, every booth's queue, a live mall map, activity log. Change capacity live; reset for demos. |
| `/simulator` | Pitch | The 3D simulator. |

**Headcount rules**
- Floor capacity defaults to 300 (edit live on the dashboard or in `app/event.json`).
- Booked visitors due in the current or next slot have their places kept free.
- Walk-ins are let in while there's room after those kept places. Otherwise they get a waiting number, and the next one is called automatically when someone checks out.
- A called walk-in has 10 minutes to reach a gate. A booked visitor can enter from 10 minutes before their slot to 15 minutes after it ends. After that the ticket expires and the place goes to the next person.
- Each visitor can hold 2 booth numbers at a time, one per category.

No names or phone numbers are collected; a ticket lives in the visitor's browser. Data is kept in `app/data/state.json` and resets each day. Outside the event's opening hours the server runs a 12-hour demo day from now, so you can try it any time.

This is a hackathon prototype: the PIN is shared, there are no accounts, and it runs on one computer. For a real event, host it properly and give each staff member their own login.

**One layout for both:** booths, categories, gates and the mall plan are defined once, in the simulator's `LAYOUT CONFIG` and `MALL LEVEL` blocks in `index.html`. After changing them, run `node tools/export-event.js` to update `app/event.json` (your settings there are kept).

## Mall setting

The event fills the centre court of a typical Malaysian mall level (not a specific mall):
- a corridor ring round the court, with shop lots
- a department store and a supermarket as anchors at each end
- the main entrance and drop-off to the north
- an escalator and lift lobby on the west side
- toilets, surau and car park lifts behind the court

Visitors arrive from the main entrance (35%), the department store (20%), the supermarket (20%), the car park lifts (15%) and the escalator (10%), and walk the mall to their gate. To match a real mall, edit `MALL` and `SOURCES` in `index.html`.

## Run the simulator only

    python3 -m http.server 8130

Then go to http://127.0.0.1:8130 (or use `/simulator` on the app server). It loads three.js from cdnjs the first time.

## Demo script

1. Show **Traditional event** at 3× around 13:00: lines in two-way aisles, people crossing, categories scattered.
2. Switch to **BoothFlow**: arrows, colour-coded cells, the food court and stage, and no lines.
3. On the phone, pick categories, then **Join the event as a visitor** to follow one person's booked route. Switch layouts to compare.
4. Press **Kaizen rules** to explain the design, then use 10× to reach the end-of-day summary.

## Assumptions (in the code: `CATS`, `KWM2`, `DIM`, `TARIFF`, `rate()`)

- Service times: Drinks 1.5, Clothes 4, Makeup 5, Arts 3, Tech 4.5, Food 2.5 minutes (±40%)
- Chance a visitor shops each category: Drinks 50, Clothes 45, Makeup 35, Arts 28, Tech 35, Food 55%, with up to 4 categories each
- Visitors skip a booth when the wait looks longer than their patience (6–20 min)
- Hall lighting and cooling 35 W/m², tariff RM 0.45/kWh, vendors' own booth power left out

Replace these with real event data before quoting numbers.
