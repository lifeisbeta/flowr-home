#!/usr/bin/env node
// Runs the REAL plug script (plug/flowr-plug.js) in Node against a simulated Shelly Plug US Gen4,
// so the server, app and Homebridge plugin can be tested before the hardware arrives.
//
//   node tools/mock-plug.mjs <plug-url> [--speed 60] [--control 8092] [--no-bulb]
//
//   --speed     how many simulated seconds pass per real second (default 60)
//   --control   port for a tiny control API that stands in for Apple Home / the plug button:
//               curl localhost:8092/home/off   curl localhost:8092/home/on   curl localhost:8092/state
//   --no-bulb   simulate a plug with nothing plugged in (draws 0 W)
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const plugUrl = args.find((a) => a.startsWith('http'));
if (!plugUrl) { console.error('usage: node tools/mock-plug.mjs <plug-url> [--speed 60] [--control 8092] [--no-bulb]'); process.exit(1); }
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const speed = Number(opt('--speed', '60'));
const controlPort = Number(opt('--control', '8092'));
const bulb = !args.includes('--no-bulb');

// ---- virtual clock: everything the script sees runs `speed` times faster ----
const realStart = Date.now();
const unixStart = Math.floor(Date.now() / 1000);
const virtMs = () => (Date.now() - realStart) * speed;
const virtUnix = () => unixStart + Math.floor(virtMs() / 1000);

// ---- simulated hardware ----
const sw = { output: false, energyWh: 0, lastEnergyAt: virtMs() };
const watts = () => (sw.output && bulb ? 3.4 : 0);
function accrueEnergy() {
  const now = virtMs();
  sw.energyWh += watts() * ((now - sw.lastEnergyAt) / 3600000);
  sw.lastEnergyAt = now;
}
function setOutput(on, source) {
  accrueEnergy();
  if (sw.output !== on) log(`outlet ${on ? 'ON ' : 'OFF'} (${source})`);
  sw.output = on;
}

const storage = new Map();
const log = (m) => console.log(`[${new Date(virtUnix() * 1000).toISOString().slice(11, 19)} sim] ${m}`);

const Shelly = {
  getUptimeMs: () => virtMs(),
  getComponentStatus(type, id) {
    if (type === 'switch' || type === 'switch:0') {
      accrueEnergy();
      return { id: 0, output: sw.output, apower: watts(), aenergy: { total: Math.round(sw.energyWh * 1000) / 1000 } };
    }
    if (type === 'sys') return { unixtime: virtUnix(), uptime: Math.floor(virtMs() / 1000) };
    return null;
  },
  call(method, params, cb) {
    const done = (res, err = 0, msg = '') => setTimeout(() => cb && cb(res, err, msg), 5);
    if (method === 'Switch.Set') {
      const was = sw.output;
      setOutput(!!params.on, 'script');
      return done({ was_on: was });
    }
    if (method === 'HTTP.GET' || method === 'HTTP.POST') {
      const init = method === 'HTTP.POST' ? { method: 'POST', body: params.body, headers: { 'Content-Type': params.content_type || 'application/json' } } : {};
      fetch(params.url, init)
        .then(async (r) => done({ code: r.status, body: await r.text() }))
        .catch((e) => done(null, -114, String(e)));
      return;
    }
    done(null, -103, 'unsupported in mock: ' + method);
  },
};

const Timer = {
  set(periodMs, repeat, fn) {
    const realMs = Math.max(20, periodMs / speed);
    return repeat ? setInterval(fn, realMs) : setTimeout(fn, realMs);
  },
  clear(h) { clearInterval(h); },
};

const Script = { storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) } };

// ---- load the real script with the URL filled in, exactly as install-plug.sh does ----
const here = path.dirname(fileURLToPath(import.meta.url));
const code = fs.readFileSync(path.join(here, '..', 'plug', 'flowr-plug.js'), 'utf8').replace('__FLOWR_URL__', plugUrl);
const sandbox = { Shelly, Timer, Script, JSON, Math, print: console.log, console };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'flowr-plug.js' });
log(`running plug script against ${plugUrl} at ${speed}x, bulb ${bulb ? 'plugged in' : 'missing'}`);

// ---- control API: stands in for Apple Home / Siri / the plug's button ----
// Minimal Shelly RPC so tools/install-plug.sh can be tested: it uploads code into `uploaded`.
const scripts = [];
function rpc(m, p) {
  switch (m) {
    case 'Shelly.GetDeviceInfo': return { model: 'S4PL-00116US (mock)', app: 'PlugUSG4', ver: '1.6.0-mock' };
    case 'Script.List': return { scripts: scripts.map((s) => ({ id: s.id, name: s.name, enable: s.enable, running: s.running })) };
    case 'Script.Create': { const s = { id: scripts.length + 1, name: p.name, code: '', enable: false, running: false }; scripts.push(s); return { id: s.id }; }
    case 'Script.Stop': scripts[p.id - 1].running = false; return { was_running: true };
    case 'Script.PutCode': { const s = scripts[p.id - 1]; s.code = p.append ? s.code + p.code : p.code; return { len: s.code.length }; }
    case 'Script.SetConfig': scripts[p.id - 1].enable = p.config.enable; return { restart_required: false };
    case 'Script.Start': scripts[p.id - 1].running = true; return { was_running: false };
    case 'Script.GetStatus': return { id: p.id, running: scripts[p.id - 1].running, mem_used: 9000, errors: [] };
  }
  return null;
}

http.createServer((req, res) => {
  if (req.url === '/rpc' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      const { id, method, params } = JSON.parse(body);
      const result = rpc(method, params || {});
      if (method === 'Script.PutCode') log(`RPC ${method} (${(params.code || '').length} bytes, append=${!!params.append})`); else log(`RPC ${method}`);
      if (method === 'Script.Start') {
        const s = scripts[params.id - 1];
        const m = s.code.match(/var FLOWR_URL = "([^"]+)"/);
        log(`installed script has FLOWR_URL=${m ? m[1] : '(missing)'}, ${s.code.length} bytes, matches repo file: ${s.code.replace(m[1], '__FLOWR_URL__').trim() === code.replace(plugUrl, '__FLOWR_URL__').trim()}`);
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(result ? { id, result } : { id, error: { code: -114, message: 'unsupported in mock' } }));
    });
    return;
  }
  if (req.url === '/home/on') setOutput(true, 'Apple Home');
  else if (req.url === '/home/off') setOutput(false, 'Apple Home');
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ output: sw.output, apower: watts(), energy_wh: sw.energyWh, sim_time: new Date(virtUnix() * 1000).toISOString(), storage: Object.fromEntries(storage) }));
}).listen(controlPort, () => log(`control API on http://localhost:${controlPort} (/home/on, /home/off, /state)`));
