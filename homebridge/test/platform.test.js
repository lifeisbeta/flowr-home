// Drives the real platform against Homebridge's real API + HAP, with a fake Flowr server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { FlowrPlatform } from '../lib/platform.js';

const require = createRequire(import.meta.url);
const { HomebridgeAPI } = require('homebridge/lib/api.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function diffuser() {
  return {
    id: 2, name: 'Other Room', scent: '', enabled: false, away: false, intensity: 'medium',
    schedule: { enabled: false }, online: true, heating: false, fill: 1,
  };
}

// One "Homebridge process": a fresh API + platform. Pass the accessories a previous process
// saved to simulate a restart (Homebridge hands them back through configureAccessory).
function boot(saved = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowr-'));
  const api = new HomebridgeAPI();
  api.user = { storagePath: () => dir };
  const calls = [];
  const d = diffuser();
  const log = Object.assign(() => {}, { info() {}, warn() {}, error: (m) => calls.push(['error', m]), debug() {} });
  const platform = new FlowrPlatform(log, { bridgeToken: 't', pollSeconds: 600 }, api);
  platform.request = async (p = '', init = {}) => {
    if (!init.method) return { diffusers: [structuredClone(d)] };
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push([init.method, p, body]);
    if (init.method === 'PATCH') {
      if (body.schedule) d.schedule = { ...d.schedule, ...body.schedule };
      Object.assign(d, { ...body, schedule: d.schedule });
    }
    return { diffuser: structuredClone(d) };
  };
  for (const acc of saved) platform.configureAccessory(acc);
  return { api, platform, calls };
}

// What Homebridge writes to its cache and reads back on the next start.
function restart(platform) {
  const { PlatformAccessory } = require('homebridge/lib/platformAccessory.js');
  return [...platform.cached.values()].map((a) => PlatformAccessory.deserialize(PlatformAccessory.serialize(a)));
}

async function homeSets(api, acc, service, characteristic, value, subtype) {
  const { Service, Characteristic } = api.hap;
  const svc = subtype ? acc.getServiceById(Service[service], subtype) : acc.getService(Service[service]);
  await svc.getCharacteristic(Characteristic[characteristic]).handleSetRequest(value);
  await sleep(700); // the platform collects Home's writes for 600 ms before sending one PATCH
}

for (const phase of ['first start', 'after a restart']) {
  test(`every Home control reaches Flowr (${phase})`, async () => {
    let run = boot();
    await run.platform.poll();
    if (phase === 'after a restart') {
      const saved = restart(run.platform);
      assert.equal(saved[0].context.wired, true, 'the saved context really does say wired');
      run = boot(saved);
      await run.platform.poll();
    }
    const { api, platform, calls } = run;
    const acc = [...platform.cached.values()][0];

    await homeSets(api, acc, 'AirPurifier', 'Active', 1);
    await homeSets(api, acc, 'AirPurifier', 'RotationSpeed', 75);
    await homeSets(api, acc, 'AirPurifier', 'TargetAirPurifierState', 1); // AUTO
    await homeSets(api, acc, 'AirPurifier', 'ConfiguredName', 'Teak');
    await homeSets(api, acc, 'Switch', 'On', true, 'away');
    await homeSets(api, acc, 'FilterMaintenance', 'ResetFilterIndication', 1);

    const sent = calls.filter((c) => c[0] !== 'error');
    assert.deepEqual(sent, [
      ['PATCH', '/2', { enabled: true }],
      ['PATCH', '/2', { enabled: true, intensity: 'high' }],
      ['PATCH', '/2', { schedule: { enabled: true } }],
      ['PATCH', '/2', { scent: 'Teak' }],
      ['PATCH', '/2', { away: true }],
      ['POST', '/2/refilled', {}],
    ]);
    assert.deepEqual(calls.filter((c) => c[0] === 'error'), []);
  });
}

test('a restored accessory keeps one Bulb and one Away service', async () => {
  let run = boot();
  await run.platform.poll();
  run = boot(restart(run.platform));
  await run.platform.poll();
  const { Service } = run.api.hap;
  const acc = [...run.platform.cached.values()][0];
  assert.equal(acc.services.filter((s) => s.UUID === Service.FilterMaintenance.UUID).length, 1);
  assert.equal(acc.services.filter((s) => s.UUID === Service.Switch.UUID).length, 1);
  assert.equal(acc.getService(Service.AirPurifier).linkedServices.length, 2);
});

// Home sends Target = Auto together with Active = 1 when an air purifier is turned on (seen in
// the Homebridge log 2026-12-19). Auto is Flowr's schedule: a turn-on must not switch it on, and
// the write must still be accepted (a refused write makes the tapping device show No Response).
test('turning on from Home (Active + Auto) does not switch the schedule on', async () => {
  const { api, platform, calls } = boot();
  await platform.poll();
  const acc = [...platform.cached.values()][0];
  const { Service, Characteristic } = api.hap;
  const purifier = acc.getService(Service.AirPurifier);

  await Promise.all([
    purifier.getCharacteristic(Characteristic.TargetAirPurifierState).handleSetRequest(1),
    purifier.getCharacteristic(Characteristic.Active).handleSetRequest(1),
  ]);
  await sleep(700);
  assert.deepEqual(calls.filter((c) => c[0] !== 'error'), [['PATCH', '/2', { enabled: true }]]);
  assert.equal(purifier.getCharacteristic(Characteristic.TargetAirPurifierState).value,
    Characteristic.TargetAirPurifierState.MANUAL, 'the tile goes back to Manual');
  assert.equal(purifier.getCharacteristic(Characteristic.Active).value, 1);

  // Once it is on, picking Auto is a real request for the schedule.
  await homeSets(api, acc, 'AirPurifier', 'TargetAirPurifierState', 1);
  assert.deepEqual(calls.at(-1), ['PATCH', '/2', { schedule: { enabled: true } }]);
  assert.equal(purifier.getCharacteristic(Characteristic.TargetAirPurifierState).value,
    Characteristic.TargetAirPurifierState.AUTO);
  assert.deepEqual(calls.filter((c) => c[0] === 'error'), []);
});

// A forgotten Manual turn-on used to wipe the schedule, so the Wallflower ran all night.
test('Manual from Home never turns the schedule off', async () => {
  const { api, platform, calls } = boot();
  platform.request = ((orig) => async (p = '', init = {}) => {
    const r = await orig(p, init);
    if (r.diffusers) r.diffusers.forEach((d) => { d.schedule = { enabled: true }; });
    if (r.diffuser) r.diffuser.schedule = { enabled: true };
    return r;
  })(platform.request);
  await platform.poll();
  const acc = [...platform.cached.values()][0];
  const { Service, Characteristic } = api.hap;
  const purifier = acc.getService(Service.AirPurifier);
  const target = () => purifier.getCharacteristic(Characteristic.TargetAirPurifierState).value;
  assert.equal(target(), Characteristic.TargetAirPurifierState.AUTO);

  // Turned on with Manual (what Mac Home sends): on, schedule untouched, tile back on Auto.
  await Promise.all([
    purifier.getCharacteristic(Characteristic.TargetAirPurifierState).handleSetRequest(0),
    purifier.getCharacteristic(Characteristic.Active).handleSetRequest(1),
  ]);
  await sleep(700);
  assert.deepEqual(calls.filter((c) => c[0] !== 'error'), [['PATCH', '/2', { enabled: true }]]);

  // Manual on its own while it runs: accepted, nothing sent, tile shows Auto again.
  await homeSets(api, acc, 'AirPurifier', 'TargetAirPurifierState', 0);
  assert.equal(calls.filter((c) => c[0] !== 'error').length, 1);
  assert.equal(target(), Characteristic.TargetAirPurifierState.AUTO);
  assert.deepEqual(calls.filter((c) => c[0] === 'error'), []);
});

// The real request(), with a scripted server: each entry is an Error, a status or 'ok'.
function outage(t, script) {
  const { platform } = boot();
  delete platform.request; // back to the real one
  const lines = [];
  for (const level of ['info', 'warn', 'error']) platform.log[level] = (m) => lines.push([level, m]);
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    const step = script[hits++];
    if (step instanceof Error) throw step;
    if (step === 'ok') return Response.json({ diffusers: [diffuser()] });
    return new Response('', { status: step.status, headers: step.headers });
  });
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  return { platform, lines, hits: () => hits };
}
const timeout = () => new Error('The operation was aborted due to timeout');

test('one or two missed checks stay out of the log', async (t) => {
  const { platform, lines } = outage(t, ['ok', timeout(), 'ok', timeout(), timeout(), 'ok']);
  for (let i = 0; i < 6; i++) await platform.poll();
  assert.deepEqual(lines.filter(([, m]) => !m.startsWith('Added')), []);
});

test('a real outage logs one error and one recovery', async (t) => {
  const { platform, lines } = outage(t, ['ok', ...Array.from({ length: 9 }, timeout), 'ok', 'ok']);
  for (let i = 0; i < 12; i++) { await platform.poll(); t.mock.timers.tick(20000); }
  const said = lines.filter(([, m]) => !m.startsWith('Added'));
  assert.deepEqual(said.map(([l]) => l), ['error', 'info']);
  assert.match(said[0][1], /3 times in a row/);
  assert.match(said[1][1], /after about 3 min/);
});

test('a 429 stops the checks for as long as the server asks, and is logged once', async (t) => {
  const limited = { status: 429, headers: { 'retry-after': '300' } };
  const { platform, lines, hits } = outage(t, [limited, limited, 'ok', 'ok']);
  await platform.poll();
  for (let s = 20; s < 300; s += 20) { t.mock.timers.tick(20000); await platform.poll(); }
  assert.equal(hits(), 1, 'nothing is sent during the wait');
  t.mock.timers.tick(20000); await platform.poll();
  assert.equal(hits(), 2);
  t.mock.timers.tick(300000); await platform.poll();
  t.mock.timers.tick(20000); await platform.poll();
  assert.equal(hits(), 4, 'back to normal checks once it clears');
  assert.deepEqual(lines.filter(([, m]) => !m.startsWith('Added')).map(([l]) => l), ['warn', 'info']);
});

test('a 429 without Retry-After waits five minutes', async (t) => {
  const { platform } = outage(t, [{ status: 429 }]);
  await platform.poll();
  assert.equal(platform.holdUntil - Date.now(), 300000);
});
