// Shared helpers for the BoothFlow pages.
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
  const tryPin = async () => { try { await api("POST", "/api/staff/login"); return true; } catch { return false; } };
  if ((sessionStorage.getItem("bf_pin") || localStorage.getItem("bf_pin")) && await tryPin()) return start();
  sessionStorage.removeItem("bf_pin"); localStorage.removeItem("bf_pin");
  const box = document.createElement("div");
  box.className = "card login";
  box.innerHTML = `<h2>Staff sign-in</h2><p class="mute">Enter the staff PIN for this event.</p>
    <form id="pinForm" class="grid"><input id="pin" type="password" inputmode="numeric" autocomplete="off" placeholder="PIN" required>
    <label class="mute"><input type="checkbox" id="remember" checked> Remember on this device (gate phones: lets QR scans open straight away)</label>
    <button class="primary">Continue</button></form>`;
  const main = document.querySelector("main"); main.style.display = "none"; document.body.appendChild(box);
  $("pinForm").onsubmit = async e => {
    e.preventDefault(); sessionStorage.setItem("bf_pin", $("pin").value);
    if (await tryPin()) { if ($("remember").checked) localStorage.setItem("bf_pin", $("pin").value); box.remove(); main.style.display = ""; start(); }
    else { sessionStorage.removeItem("bf_pin"); toast("Wrong PIN", true); }
  };
}
