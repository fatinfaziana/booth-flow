# JAFlow · team guide (private)

For the team only. The public README shows just the visitor link.

**Team JAFlow:** Jin Chun, Aqil and Fatin. The name is our initials (J, A, F) + flow.

**Team access:** all three of us manage visitor flow and space with the same organiser PIN. The PIN lives **only** in the `STAFF_PIN` environment variable on Render, never in this repo. To change it: Render → the `jaflow-ej2b` service → Environment → edit `STAFF_PIN` → save (it redeploys). Everyone must sign in again with the new PIN. Share it only in our private team chat. PINs are compared ignoring case and surrounding spaces. Organisers sign in at **https://jaflow-ej2b.onrender.com/organiser**, or tap **Staff** / **Event team sign-in** on the visitor page. Eight wrong PINs from one device lock that device out for 15 minutes. To see or change the setup on GitHub or Render, the repo owner invites the others: GitHub repo → Settings → Collaborators, and Render workspace → Settings → Members.


A 3D simulator of a mall event: **40 vendor booths in 8 categories** in a 52 × 34 m atrium. The front opens onto the main mall corridor, the side corridor has an escalator and lift lobby, and the back leads to the car park lifts and toilets. It runs one day of visitors through two layouts at the same time, with the same hall, booths, visitors, shopping lists and service times:

- **Traditional event:** 4 rows of booths with categories mixed, two-way aisles, one shared door for in and out, physical lines in the aisles, and the whole hall lit and cooled all day.
- **JAFlow · kaizen cells:** category cells along a one-way serpentine with a shortcut aisle, 3 entries and 3 exits, booked time slots instead of lines, a food court and pop-up stage on the freed side of the hall, and zone lighting per cell.

The info panels sit in side columns (phone and legend on the left, live comparison on the right), and the rules and summary open as side drawers, so the 3D floor stays fully visible.

## Layout (edit the `LAYOUT CONFIG` block at the top of the script)

| Aisle (walking order) | Cells (before / after the shortcut) | Why |
|---|---|---|
| 1 · down the left wall | Beverages 4 / Fashion & Apparel 6 | Grab-and-go first; fashion is the biggest draw at mall bazaars |
| 2 · up | Beauty & Skincare 6 / Kids & Toys 4 | Beauty beside fashion; families next |
| 3 · down | Handicrafts & Gifts 4, Home & Living 2 / Gadgets & Accessories 6 | Browsing categories |
| 4 · up | Food & Snacks 4 / 4 | Anchor at the end, beside the food court seating |

40 booths in 8 categories typical of Malaysian mall events. Booth codes are two letters plus a number (`FA3` = Fashion & Apparel booth 3).

- **Entry 1** (main corridor) starts at Beverages. **Entry 2** (escalator) joins at Beauty & Skincare for people who don't want beverages or fashion. **Entry 3** (food court) is for food-only visitors, so they skip the whole event (no forced walking).
- A **one-way shortcut aisle** runs left to right across the middle, so visitors skip half-aisles they don't need. It continues into the food court.
- **Exit 3** (main corridor, after Kids & Toys), **Exit 2** (back wall, car park lifts and toilets; there is also a back corridor from aisle 1) and **Exit 1** (main corridor, after the food court). Each visitor is routed to the nearest one.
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
8. **Use the space.** About 294 m² food court and stage, with 40 booths in the same hall.
9. **Zone energy.** A cell that has been empty for 3 minutes dims to 35%.
10. **Visual management.** Colour-coded cells, floor arrows, an exit corridor, an entry lane and gate signs.

## Typical result (normal day, ~1,050 visitors, headless run)

| | Traditional | JAFlow |
|---|---|---|
| Standing in lines per visitor | 3.3 min | 1.4 min |
| Cross-traffic conflicts | ~5,500 | ~180 |
| Booths skipped (lost sales) | ~82 | 0 |
| Booth visits | ~2,720 | ~2,800 |
| Walking per visitor | ~119 m | ~110 m |
| Hall electricity | ~743 kWh | ~726 kWh (about 2% less) |

Visitors split across entries roughly 70% Entry 1, 26% Entry 2, 4% Entry 3. The energy saving is small at a busy event. The big wins are the flow, the lost sales and the space.

## Ticket, booking and headcount app (`app/`)

A working system for the event, with no installs (needs Node 18+). Start it from the project folder:

    node app/server.js

It prints a link for this computer and one for phones on the same Wi-Fi. Turn that one into a QR code for posters at the mall entrances and the event gates. On your own laptop you can set `STAFF_PIN=... node app/server.js`; without it the local fallback PIN in `app/event.json` is used. On a public host it **must** come from the private `STAFF_PIN` setting (see Going live).

| Page | Who | What it does |
|---|---|---|
| `/` (the public link) | Visitors (phone) | Choose **how many people** (1–6, one ticket per group). **Walk in now**: get `W-0012`. If the floor is full you get a waiting-list position and are called when there's room. **Or book an entry time**: 15-minute slots give `B-0007`. The ticket shows a **QR code** for the gates. Once inside, take booth numbers by category, e.g. `BS3-004`; the system picks the least busy booth. Live "your turn" alerts. |
| `/gate.html` | Gate staff | Set the phone to its exact gate (Entry 1/2/3, Exit 1/2/3). Scan the visitor's QR code with the phone's normal camera app and tap the link: the ticket opens with one button, **Check in · let 3 people through** or **Check out · 3 people leaving**. Typing the number also works. Entry gates can also **issue a ticket on the spot** for visitors without a phone. |
| `/booth.html` | Booth staff | **Call next**, **They're here**, **Done**, **No-show**; open or close the booth. |
| `/dashboard.html` | Organiser | **Control centre.** A live layout map: click any gate to see its in/out counts, open or close it, check tickets in or out or issue one; click any booth to call next, mark served or no-show, or open or close it. **Pause entry** button and floor limit at the top. Tabs for entries & exits (flow by gate and hour, in − out = on-floor check, a searchable register of every ticket's entry and exit gate and time), booths, slots & waiting list, and activity. Signing in here also opens the 3D layout without a second password. |
| `/staff` | Team | Staff hub: the visitor link to share and links to every staff tool. |
| `/simulator` | Team | The 3D simulator. The browser asks for a sign-in: any name, with the staff PIN as the password. |

**How the headcount works: management's responsibility, not the visitor's**
- Only staff at a gate can change the headcount. Visitors have no button that checks them in or out; they only show their QR code.
- Every staff device is set to its exact gate. Each check-in and check-out is recorded with the gate, the time and the number of people, so management can see the flow through every entry and exit.
- Headcount = people on tickets that are checked in. A group ticket for 4 adds 4 at the entry gate and removes 4 at the exit gate.
- **In:** entry staff scan the ticket and tap Check in. It's refused if the ticket is already inside (the gate is told where and when they came in), still waiting, too early for its slot, or would push the floor over capacity. Entry staff can also issue tickets on the spot.
- **Out:** exit staff scan the ticket and tap Check out. A check-in can't be done at an exit gate, and a check-out can't be done at an entry gate.
- **Check:** the dashboard shows people in − people out = people on the floor. If those don't match, something has gone wrong.
- **Safety net:** tickets still inside after 3 hours (`maxStayMinutes`) close automatically. The organiser can also close a group that staff confirm has left without passing an exit. Both are recorded separately from the gates, so they show up in the flow report.
- Every change is saved to disk immediately, so a crash or power cut doesn't lose a check-in or check-out.
- For this to be accurate, **every entry and exit must be staffed** during opening hours.
- Why the QR code holds a link and not a camera scanner in the page: phone browsers only allow camera access over HTTPS. Any phone's camera app can open the link, with no setup.

**Capacity rules**
- Floor capacity defaults to 300 (edit live on the dashboard or in `app/event.json`).
- Booked visitors due in the current or next slot have their places kept free.
- Walk-ins are let in while there's room after those kept places. Otherwise they get a waiting number, and the next one is called automatically when someone checks out.
- A called walk-in has 10 minutes to reach a gate. A booked visitor can enter from 10 minutes before their slot to 15 minutes after it ends. After that the ticket expires and the place goes to the next person.
- Each ticket can hold 2 booth numbers at a time, one per category. Groups of up to 6 per ticket (`maxGroupSize`).

No names or phone numbers are collected; a ticket lives in the visitor's browser. Data is kept in `app/data/state.json` and resets each day. Outside the event's opening hours the server runs a 12-hour demo day from now, so you can try it any time.

This is a hackathon prototype: the PIN is shared, there are no accounts, and it runs on one computer. For a real event, host it properly and give each staff member their own login.

**One layout for both:** booths, categories, gates and the mall plan are defined once, in the simulator's `LAYOUT CONFIG` and `MALL LEVEL` blocks in `index.html`. After changing them, run `node tools/export-event.js` to update `app/event.json` (your settings there are kept).

## Going live (Render)

GitHub stores the code; Render runs the server and gives the public link. The repo includes `render.yaml`, so set-up is a few clicks:

1. Sign in at render.com (or create an account) and connect your GitHub account, allowing access to this private repo.
2. **New + → Blueprint**, choose this repo, and confirm.
3. When Render asks for **STAFF_PIN**, type a new PIN that only the team knows (not `2468`). It's stored privately on Render.
4. When it's live, Render shows the address, `https://jaflow-ej2b.onrender.com`. That address is the **only link you share**: visitors get tickets, the team taps **Staff** to sign in. The staff hub is the same address plus `/staff`.

Things to know:
- Time zone is set to `Asia/Kuala_Lumpur`, so opening hours and slots are in Malaysian time.
- **Free plan:** the server sleeps after about 15 minutes with no visitors (the next visit takes up to a minute to wake it), and tickets and flow records are **lost whenever it restarts or redeploys**. Fine for a hackathon demo; not for a real event.
- **For a real event:** use a paid plan with a persistent disk mounted at, for example, `/var/data`, and add the setting `DATA_DIR=/var/data`.
- Each staff member opens the staff hub once, signs in with the PIN and ticks "Remember on this device".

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
2. Switch to **JAFlow**: arrows, colour-coded cells, the food court and stage, and no lines.
3. On the phone, pick categories, then **Join the event as a visitor** to follow one person's booked route. Switch layouts to compare.
4. Press **Kaizen rules** to explain the design, then use 10× to reach the end-of-day summary.

## Assumptions (in the code: `CATS`, `KWM2`, `DIM`, `TARIFF`, `rate()`)

- Service times (minutes, ±40%): Beverages 1.5, Fashion & Apparel 5, Beauty & Skincare 5, Kids & Toys 3, Handicrafts & Gifts 3, Home & Living 3.5, Gadgets & Accessories 4, Food & Snacks 2.5
- Chance a visitor shops each category: Beverages 50%, Fashion 45%, Beauty 40%, Kids & Toys 20%, Handicrafts 18%, Home & Living 15%, Gadgets 30%, Food & Snacks 60%, with up to 4 categories each
- Visitors skip a booth when the wait looks longer than their patience (6–20 min)
- Hall lighting and cooling 35 W/m², tariff RM 0.45/kWh, vendors' own booth power left out

Replace these with real event data before quoting numbers.
