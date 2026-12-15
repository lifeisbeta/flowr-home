// Flowr plug script for a Shelly Plug US Gen4 (Shelly mJS / Espruino subset: ES5 only,
// no arrow functions, no template strings, no classes).
//
// What it does, every 10 seconds:
//   - works out whether the Wallflower should be heating right now (on/off, Away, schedule,
//     intensity cycle) and switches the outlet if it is not already in that state;
//   - counts the seconds the heater actually draws power (that is what empties the bulb);
//   - notices when something else flipped the outlet (Apple Home, Siri, the plug's button) and
//     treats Off as "pause Flowr" and On as "resume";
//   - every 30 s reads its settings from the Flowr server, every 60 s reports back.
// Settings are cached in Script.storage so the plug keeps its schedule through a reboot or an
// internet outage.
//
// tools/install-plug.sh replaces the URL below and uploads this file over the local RPC API.

var FLOWR_URL = "__FLOWR_URL__"; // https://flowr.kithold.com/api/plug/<token>

var TICK_MS = 10000;
var HEATING_WATTS = 1.0;
var EXT_GRACE_MS = 6000;          // ignore output changes this soon after our own Switch.Set
var EXT_ON_HOLD_MS = 20 * 60000;  // an On from Apple Home during an "off" phase holds for 20 min

var cfg = null;
var lastSet = null, lastSetAt = 0;
var extOff = false, extOffV = 0, holdOnUntil = 0, holdV = 0;
var pendingExt = null;
var heatAcc = 0;
var lastTick = Shelly.getUptimeMs();
var ticks = 0;
var busyGet = false, busyPost = false, busySet = false;

function loadCachedConfig() {
  var raw = Script.storage.getItem("cfg");
  if (raw) {
    try { cfg = JSON.parse(raw); } catch (e) { cfg = null; }
  }
}

function inSchedule(unix) {
  var s = cfg.sched;
  if (!s || !s[0]) return true;
  if (unix === null || unix === undefined) return false; // no clock yet: stay off rather than guess
  var local = unix + cfg.tz;
  var m = Math.floor((local % 86400) / 60);
  var dow = (Math.floor(local / 86400) + 4) % 7; // 1970-01-01 was a Thursday
  var start = s[1], end = s[2], days = s[3];
  var inWin = false, dayRef = dow;
  if (start === end) { inWin = true; }
  else if (start < end) { inWin = m >= start && m < end; }
  else if (m >= start) { inWin = true; }
  else if (m < end) { inWin = true; dayRef = (dow + 6) % 7; } // overnight window started yesterday
  return inWin && ((days >> dayRef) & 1) === 1;
}

function desiredState(now, unix) {
  if (!cfg) return null; // never heard from the server: leave the outlet alone
  if (extOff) return false;
  if (holdOnUntil > now) return true; // Apple Home said On: honor it before the server catches up
  if (!cfg.on) return false;
  if (!inSchedule(unix)) return false;
  var on = cfg.cyc[0], off = cfg.cyc[1];
  if (off === 0) return true;
  var period = (on + off) * 60;
  var t = (unix === null || unix === undefined) ? Math.floor(now / 1000) : unix;
  return (t % period) < on * 60;
}

function setOutput(on) {
  busySet = true;
  Shelly.call("Switch.Set", { id: 0, on: on }, function (res, err) {
    busySet = false;
    if (err === 0) { lastSet = on; lastSetAt = Shelly.getUptimeMs(); }
  });
}

function onConfig(res, err) {
  busyGet = false;
  if (err !== 0 || !res || res.code !== 200) return;
  var next;
  try { next = JSON.parse(res.body); } catch (e) { return; }
  if (!next || next.v === undefined) return;
  if (!cfg || next.v !== cfg.v) {
    // Any newer change from the app wins over a local pause or hold.
    // (The server bumps v by one when it records our own Apple Home report; that echo does not
    // count as a new change.)
    if (extOff && next.v > extOffV) extOff = false;
    if (holdOnUntil && next.v > holdV) holdOnUntil = 0;
    Script.storage.setItem("cfg", JSON.stringify(next));
  }
  cfg = next;
}

function pollConfig() {
  busyGet = true;
  Shelly.call("HTTP.GET", { url: FLOWR_URL, timeout: 10 }, onConfig);
}

function report(st) {
  busyPost = true;
  var sent = Math.floor(heatAcc);
  var sentExt = pendingExt;
  var body = {
    output: st.output,
    apower: st.apower,
    energy_wh: st.aenergy ? st.aenergy.total : null,
    heat_s: sent,
    ext: sentExt,
    v: cfg ? cfg.v : 0,
    up: Math.floor(Shelly.getUptimeMs() / 1000) // lets the server tell a reboot from a Wi-Fi drop
  };
  Shelly.call("HTTP.POST", { url: FLOWR_URL + "/report", body: JSON.stringify(body), content_type: "application/json", timeout: 10 },
    function (res, err) {
      busyPost = false;
      if (err !== 0 || !res || res.code !== 200) return; // keep counting; the next report carries it
      heatAcc = heatAcc - sent;
      if (pendingExt === sentExt) pendingExt = null;
    });
}

function tick() {
  var now = Shelly.getUptimeMs();
  var dt = (now - lastTick) / 1000;
  lastTick = now;
  ticks++;

  var st = Shelly.getComponentStatus("switch", 0);
  if (!st) return;
  if (st.output && st.apower >= HEATING_WATTS) heatAcc += dt;

  // Someone else flipped the outlet: Apple Home, Siri, or the button on the plug.
  if (lastSet !== null && st.output !== lastSet && !busySet && (now - lastSetAt) > EXT_GRACE_MS) {
    if (st.output) {
      holdV = (cfg ? cfg.v : 0) + ((extOff || (cfg && !cfg.on)) ? 1 : 0);
      extOff = false;
      holdOnUntil = now + EXT_ON_HOLD_MS;
      pendingExt = "on";
    } else {
      extOff = true;
      extOffV = cfg ? cfg.v : 0;
      holdOnUntil = 0;
      pendingExt = "off";
    }
    lastSet = st.output;
  }

  var sys = Shelly.getComponentStatus("sys");
  var want = desiredState(now, sys ? sys.unixtime : null);
  if (want !== null && want !== st.output && !busySet) setOutput(want);
  if (lastSet === null) { lastSet = st.output; lastSetAt = now; }

  if (ticks % 3 === 1 && !busyGet) pollConfig();
  if (ticks % 6 === 2 && !busyPost) report(st);
}

loadCachedConfig();
Timer.set(TICK_MS, true, tick);
tick();
