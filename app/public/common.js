// Shared helpers for the JAFlow pages.
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hhmm = t => { const d = new Date(t); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };

async function api(method, url, body) {
  const headers = { "content-type": "application/json" };
  const pin = sessionStorage.getItem("bf_pin") || localStorage.getItem("bf_pin");
  if (pin) headers["x-staff-pin"] = pin;
  const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || r.statusText); e.status = r.status; throw e; }
  return j;
}

function toast(msg, isErr) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.className = "toast" + (isErr ? " err" : ""); t.style.display = "block";
  clearTimeout(t._h); t._h = setTimeout(() => t.style.display = "none", 3500);
}

// Re-run `fn` whenever the server says something changed (and every 20 s as a fallback).
function live(fn) {
  let busy = false, again = false;
  const run = async () => { if (busy) { again = true; return; } busy = true; try { await fn(); } catch (e) { console.warn(e); } busy = false; if (again) { again = false; run(); } };
  run();
  const es = new EventSource("/api/events"); es.onmessage = run;
  setInterval(run, 20000);
}

// Staff sign-out (forget the PIN on this device)
function signOut() { sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin"); location.reload(); }

// Already signed in on this device?
function staffPin() { return sessionStorage.getItem("bf_pin") || localStorage.getItem("bf_pin"); }

// One link for everyone: the visitor page carries a small "Staff" link that opens this.
// Asks for the PIN, then sends the team to wherever they were headed (dashboard by default).
function staffSignIn(dest) {
  dest = dest || "/dashboard.html";
  // already signed in: check the PIN is still valid, then go straight through
  if (staffPin()) {
    api("POST", "/api/staff/login").then(() => { location.href = dest; })
      .catch(() => { sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin"); staffSignIn(dest); });
    return;
  }
  const back = document.createElement("div");
  back.className = "sheet";
  back.innerHTML = `<div class="card login" role="dialog" aria-modal="true" aria-labelledby="siTitle">
    <div class="row" style="justify-content:space-between"><h2 id="siTitle" style="margin:0">Team sign-in</h2><a href="#" id="siClose" class="mute" aria-label="Close">Close</a></div>
    <p class="mute">Enter the staff PIN. Visitors don't need this — your ticket works without it.</p>
    <form id="siForm" class="grid">
      <div class="pinwrap">
        <input id="siPin" type="password" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Staff PIN" required>
        <button type="button" id="siShow" class="showpin" aria-label="Show PIN">Show</button>
      </div>
      <label class="mute"><input type="checkbox" id="siRemember" checked> Remember on this device</label>
      <button class="primary block">Sign in</button>
    </form>
    <div id="siErr" class="mute" style="color:var(--bad)"></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.onclick = e => { if (e.target === back) close(); };
  $("siClose").onclick = e => { e.preventDefault(); close(); };
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });
  // phones hide what's typed in a password box; let the team check it before signing in
  $("siShow").onclick = () => {
    const f = $("siPin"), show = f.type === "password";
    f.type = show ? "text" : "password"; $("siShow").textContent = show ? "Hide" : "Show";
  };
  $("siPin").focus();
  $("siForm").onsubmit = async e => {
    e.preventDefault();
    const pin = $("siPin").value.trim();
    sessionStorage.setItem("bf_pin", pin);
    try {
      await api("POST", "/api/staff/login");
      if ($("siRemember").checked) localStorage.setItem("bf_pin", pin);
      location.href = dest;
    } catch (err) {
      sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin");
      $("siErr").textContent = err.status === 401 ? "That PIN isn't right. Ask the organiser for the team PIN." : err.message;
      $("siPin").select();
    }
  };
}

// Headcount meter: returns HTML
function meter(st) {
  const pct = Math.min(100, Math.round(st.headcount / st.capacity * 100));
  const cls = pct >= 100 ? "full" : pct >= 80 ? "busy" : "";
  const word = pct >= 100 ? "Full" : pct >= 80 ? "Busy" : pct >= 50 ? "Moderate" : "Quiet";
  return `<div class="row" style="justify-content:space-between"><b>${word}</b><span class="mute">${st.headcount} / ${st.capacity} on the event floor</span></div>
    <div class="meter ${cls}" style="margin-top:6px"><i style="width:${pct}%"></i></div>`;
}

// Staff pages: ask for the PIN once per browser tab, then call start()
async function staffGate(start) {
  let pinErr = "Wrong PIN";
  const tryPin = async () => { try { await api("POST", "/api/staff/login"); return true; } catch (e) { pinErr = e.message || "Wrong PIN"; return false; } };
  if ((sessionStorage.getItem("bf_pin") || localStorage.getItem("bf_pin")) && await tryPin()) return start();
  sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin");
  const box = document.createElement("div");
  box.className = "card login";
  box.innerHTML = `<h2>Staff sign-in</h2><p class="mute">Enter the staff PIN for this event.</p>
    <form id="pinForm" class="grid">
      <div class="pinwrap">
        <input id="pin" type="password" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="PIN" required>
        <button type="button" id="pinShow" class="showpin" aria-label="Show PIN">Show</button>
      </div>
      <label class="mute"><input type="checkbox" id="remember" checked> Remember on this device (gate phones: lets QR scans open straight away)</label>
      <button class="primary">Continue</button></form>`;
  const main = document.querySelector("main"); main.style.display = "none"; document.body.appendChild(box);
  $("pinShow").onclick = () => {
    const f = $("pin"), show = f.type === "password";
    f.type = show ? "text" : "password"; $("pinShow").textContent = show ? "Hide" : "Show";
  };
  $("pinForm").onsubmit = async e => {
    e.preventDefault();
    const pin = $("pin").value.trim();
    sessionStorage.setItem("bf_pin", pin);
    if (await tryPin()) { if ($("remember").checked) localStorage.setItem("bf_pin", pin); box.remove(); main.style.display = ""; start(); }
    else { sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin"); toast(pinErr, true); }
  };
}
