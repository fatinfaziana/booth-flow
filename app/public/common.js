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

// One PIN sheet for the whole app. Two different bugs already had to be fixed twice because
// staffSignIn and staffGate each had their own copy of this markup; they share it now.
function pinSheet({ title, note, rememberLabel, submit, mount }) {
  const host = document.createElement("div");
  host.className = mount === "sheet" ? "sheet" : "card login";
  host.innerHTML = `${mount === "sheet"
    ? `<div class="row" style="justify-content:space-between"><h2 id="pinTitle" style="margin:0">${title}</h2><a href="#" id="pinClose" class="mute" aria-label="Close">Close</a></div>`
    : `<h2 id="pinTitle">${title}</h2>`}
    <p class="mute">${note}</p>
    <form id="pinForm" class="grid">
      <div class="pinwrap">
        <input id="pin" type="password" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Staff PIN" required>
        <button type="button" id="pinShow" class="showpin" aria-label="Show PIN">Show</button>
      </div>
      <label class="mute"><input type="checkbox" id="pinRemember" checked> ${rememberLabel}</label>
      <button class="primary${mount === "sheet" ? " block" : ""}">${submit}</button>
    </form>
    <div id="pinErr" class="mute" style="color:var(--bad)"></div>`;
  if (mount === "sheet") host.setAttribute("role", "dialog"), host.setAttribute("aria-modal", "true"), host.setAttribute("aria-labelledby", "pinTitle");
  document.body.appendChild(host);
  // phones hide what's typed in a password box; let the team check it before signing in
  $("pinShow").onclick = () => {
    const f = $("pin"), show = f.type === "password";
    f.type = show ? "text" : "password"; $("pinShow").textContent = show ? "Hide" : "Show";
  };
  $("pin").focus();
  return host;
}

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
  const back = pinSheet({
    title: "Team sign-in",
    note: "Enter the staff PIN. Visitors don't need this — your ticket works without it.",
    rememberLabel: "Remember on this device",
    submit: "Sign in",
    mount: "sheet",
  });
  const close = () => back.remove();
  back.onclick = e => { if (e.target === back) close(); };
  $("pinClose").onclick = e => { e.preventDefault(); close(); };
  document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { close(); document.removeEventListener("keydown", esc); } });
  $("pinForm").onsubmit = async e => {
    e.preventDefault();
    const pin = $("pin").value.trim();
    sessionStorage.setItem("bf_pin", pin);
    try {
      await api("POST", "/api/staff/login");
      if ($("pinRemember").checked) localStorage.setItem("bf_pin", pin);
      location.href = dest;
    } catch (err) {
      sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin");
      $("pinErr").textContent = err.status === 401 ? "That PIN isn't right. Ask the organiser for the team PIN." : err.message;
      $("pin").select();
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
  if (staffPin() && await tryPin()) return start();
  sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin");
  const box = pinSheet({
    title: "Staff sign-in",
    note: "Enter the staff PIN for this event.",
    rememberLabel: "Remember on this device (gate phones: lets QR scans open straight away)",
    submit: "Continue",
    mount: "card",
  });
  const main = document.querySelector("main"); main.style.display = "none";
  $("pinForm").onsubmit = async e => {
    e.preventDefault();
    const pin = $("pin").value.trim();
    sessionStorage.setItem("bf_pin", pin);
    if (await tryPin()) { if ($("pinRemember").checked) localStorage.setItem("bf_pin", pin); box.remove(); main.style.display = ""; start(); }
    else { sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin"); toast(pinErr, true); }
  };
}
