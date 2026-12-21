import { intensityToSpeed, speedToIntensity, currentState, tileName, fillPercent } from './mapping.js';

export const PLATFORM_NAME = 'Flowr';
export const PLUGIN_NAME = 'homebridge-flowr';

const MISSES_BEFORE_ERROR = 3;            // one slow answer is normal; three in a row is an outage
const RATE_LIMIT_SECONDS = 300;           // wait after a 429 without a usable Retry-After
const RATE_LIMIT_MIN = 60;
const RATE_LIMIT_MAX = 3600;

// One accessory per Flowr diffuser:
//   AirPurifier       Active = power, RotationSpeed = intensity, Target Auto = schedule on (Manual and turn-ons never change it),
//                     Current state = Heating (purifying) / Resting (idle) / Off (inactive)
//   FilterMaintenance filter life = bulb left, change indication = low bulb, reset = new bulb
//   Switch "Away"     pause everything without touching the other settings
// Renaming the purifier tile in the Home app sets the scent.
export class FlowrPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.hap = api.hap;
    this.cached = new Map();
    this.state = new Map();   // id -> latest diffuser from the server
    this.pending = new Map(); // id -> { t, change } debounced writes
    this.misses = 0;          // checks failed in a row
    this.downSince = 0;       // when the first of them failed
    this.reported = '';       // what the log already says about this outage: '', 'down' or 'limited'
    this.holdUntil = 0;       // no checks before this time (rate limited)
    this.pollSeconds = Math.max(10, Number(this.config.pollSeconds) || 20);
    this.base = String(this.config.server || 'https://flowr.kithold.com').replace(/\/+$/, '');

    if (!this.config.bridgeToken) {
      this.log.warn('Add your Flowr bridge token in the Flowr settings to get started.');
      return;
    }
    api.on('didFinishLaunching', () => {
      this.poll();
      this.timer = setInterval(() => this.poll(), this.pollSeconds * 1000);
    });
    api.on('shutdown', () => clearInterval(this.timer));
  }

  // Homebridge saves accessory.context across restarts, so a restored accessory still says
  // wired = true even though none of its handlers exist in this process. Wire it again now,
  // before the bridge publishes it, or every control from Home goes nowhere after a restart.
  configureAccessory(accessory) {
    accessory.context.wired = false;
    if (accessory.context.id) this.wire(accessory);
    this.cached.set(accessory.UUID, accessory);
  }

  url(path = '') {
    return `${this.base}/api/bridge/${this.config.bridgeToken}/diffusers${path}`;
  }

  async request(path, init = {}) {
    const res = await fetch(this.url(path), {
      ...init,
      headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(body.error || `Flowr server said ${res.status}`);
      if (res.status === 429) {
        const asked = Number(res.headers.get('retry-after')) || RATE_LIMIT_SECONDS;
        err.holdSeconds = Math.min(RATE_LIMIT_MAX, Math.max(RATE_LIMIT_MIN, asked));
        this.holdUntil = Date.now() + err.holdSeconds * 1000;
      }
      throw err;
    }
    this.holdUntil = 0;
    return body;
  }

  pollSoon(ms = 1500) {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.poll(), ms);
  }

  async poll() {
    if (this.polling || Date.now() < this.holdUntil) return;
    this.polling = true;
    try {
      const { diffusers } = await this.request();
      this.reachable();
      const seen = new Set();
      for (const d of diffusers) {
        this.state.set(d.id, d);
        seen.add(this.uuid(d.id));
        this.sync(d);
      }
      const gone = [...this.cached.values()].filter((a) => !seen.has(a.UUID));
      if (gone.length) {
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, gone);
        gone.forEach((a) => this.cached.delete(a.UUID));
      }
    } catch (err) {
      this.missed(err);
    } finally {
      this.polling = false;
    }
  }

  // Each outage gets one line when it starts and one when it ends, not one per check.
  missed(err) {
    this.misses += 1;
    if (this.misses === 1) this.downSince = Date.now();
    if (err.holdSeconds) {
      if (this.reported !== 'limited') {
        this.log.warn(`Flowr is rate limiting this connection (429). Checking again every ${Math.ceil(err.holdSeconds / 60)} min until it clears.`);
        this.reported = 'limited';
      }
    } else if (this.misses >= MISSES_BEFORE_ERROR && !this.reported) {
      this.log.error(`Could not reach Flowr ${this.misses} times in a row: ${err.message}. Still trying.`);
      this.reported = 'down';
    } else {
      this.log.debug(`Missed a Flowr check (${this.misses} in a row): ${err.message}`);
    }
  }

  reachable() {
    if (this.reported) {
      const minutes = Math.max(1, Math.round((Date.now() - this.downSince) / 60000));
      this.log.info(`Flowr is reachable again after about ${minutes} min.`);
    }
    this.misses = 0;
    this.reported = '';
  }

  uuid(id) {
    return this.hap.uuid.generate(`flowr-diffuser-${id}`);
  }

  getOrCreate(d) {
    const uuid = this.uuid(d.id);
    let acc = this.cached.get(uuid);
    if (!acc) {
      acc = new this.api.platformAccessory(tileName(d), uuid);
      acc.context.id = d.id;
      this.wire(acc);
      this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [acc]);
      this.cached.set(uuid, acc);
      this.log.info(`Added ${tileName(d)} (${d.name})`);
    } else if (!acc.context.wired) {
      this.wire(acc);
    }
    return acc;
  }

  sync(d) {
    const { Service, Characteristic } = this.hap;
    const acc = this.getOrCreate(d);
    const info = acc.getService(Service.AccessoryInformation);
    info.setCharacteristic(Characteristic.Manufacturer, 'Flowr')
      .setCharacteristic(Characteristic.Model, 'Smart Wallflower')
      .setCharacteristic(Characteristic.SerialNumber, `FLOWR-${d.id}`);

    const purifier = acc.getService(Service.AirPurifier);
    const name = tileName(d);
    if (acc.context.name !== name) {
      purifier.updateCharacteristic(Characteristic.ConfiguredName, name);
      acc.context.name = name;
      this.api.updatePlatformAccessories([acc]);
    }
    if (!this.pending.has(d.id)) {
      purifier.updateCharacteristic(Characteristic.Active, d.enabled ? 1 : 0);
      purifier.updateCharacteristic(Characteristic.RotationSpeed, intensityToSpeed(d.intensity));
      purifier.updateCharacteristic(Characteristic.TargetAirPurifierState,
        d.schedule.enabled ? Characteristic.TargetAirPurifierState.AUTO : Characteristic.TargetAirPurifierState.MANUAL);
    }
    purifier.updateCharacteristic(Characteristic.CurrentAirPurifierState, currentState(d));
    purifier.updateCharacteristic(Characteristic.StatusFault,
      d.online || d.never_seen ? Characteristic.StatusFault.NO_FAULT : Characteristic.StatusFault.GENERAL_FAULT);

    const pct = fillPercent(d);
    const low = pct <= (Number(this.config.lowPercent) || 15);
    const filter = acc.getService(Service.FilterMaintenance);
    filter.updateCharacteristic(Characteristic.FilterLifeLevel, pct);
    filter.updateCharacteristic(Characteristic.FilterChangeIndication,
      low ? Characteristic.FilterChangeIndication.CHANGE_FILTER : Characteristic.FilterChangeIndication.FILTER_OK);

    acc.getServiceById(Service.Switch, 'away').updateCharacteristic(Characteristic.On, d.away);
  }

  wire(acc) {
    const { Service, Characteristic } = this.hap;
    const purifier = acc.getService(Service.AirPurifier) || acc.addService(Service.AirPurifier, acc.displayName);
    if (!purifier.testCharacteristic(Characteristic.ConfiguredName)) purifier.addCharacteristic(Characteristic.ConfiguredName);
    if (!purifier.testCharacteristic(Characteristic.StatusFault)) purifier.addCharacteristic(Characteristic.StatusFault);
    purifier.getCharacteristic(Characteristic.RotationSpeed).setProps({ minValue: 0, maxValue: 100, minStep: 25 });

    purifier.getCharacteristic(Characteristic.Active).onSet((v) => this.queue(acc, { enabled: Boolean(v) }));
    purifier.getCharacteristic(Characteristic.RotationSpeed).onSet((v) =>
      this.queue(acc, Number(v) === 0 ? { enabled: false } : { enabled: true, intensity: speedToIntensity(v) }));
    purifier.getCharacteristic(Characteristic.TargetAirPurifierState).onSet((v) =>
      this.queue(acc, { schedule: { enabled: v === Characteristic.TargetAirPurifierState.AUTO } }));

    // Renaming the tile in Home = naming the scent in the bulb.
    purifier.getCharacteristic(Characteristic.ConfiguredName).onSet((value) => {
      const scent = String(value || '').trim();
      if (!scent || scent === acc.context.name) return;
      acc.context.name = scent;
      this.queue(acc, { scent });
      this.log.info(`Scent is now "${scent}"`);
    });

    const filter = acc.getService(Service.FilterMaintenance) || acc.addService(Service.FilterMaintenance, 'Bulb');
    if (!filter.testCharacteristic(Characteristic.FilterLifeLevel)) filter.addCharacteristic(Characteristic.FilterLifeLevel);
    if (!filter.testCharacteristic(Characteristic.ResetFilterIndication)) filter.addCharacteristic(Characteristic.ResetFilterIndication);
    filter.getCharacteristic(Characteristic.ResetFilterIndication).onSet(async () => {
      try {
        await this.request(`/${acc.context.id}/refilled`, { method: 'POST', body: '{}' });
        this.log.info(`${acc.context.name}: new bulb, reset to 100%`);
        this.pollSoon(200);
      } catch (err) { this.log.error(err.message); }
    });
    purifier.addLinkedService(filter);

    const away = acc.getServiceById(Service.Switch, 'away') || acc.addService(Service.Switch, 'Away', 'away');
    if (!away.testCharacteristic(Characteristic.ConfiguredName)) away.addCharacteristic(Characteristic.ConfiguredName);
    away.updateCharacteristic(Characteristic.ConfiguredName, 'Away');
    away.getCharacteristic(Characteristic.On).onSet((v) => this.queue(acc, { away: Boolean(v) }));
    purifier.addLinkedService(away);

    acc.context.wired = true;
  }

  // Home fires Active and RotationSpeed together and the slider fires many values: collect them
  // for a moment and send one PATCH.
  //
  // Home's Auto / Manual never switches Flowr's schedule OFF, and a turn-on never switches it ON:
  //  - Turning an air purifier on from Home sends Target together with Active = 1 (proven
  //    2026-12-19 from the Homebridge log): Auto with Auto, Manual with Manual. A forgotten
  //    Manual turn-on used to wipe the schedule, so the Wallflower then ran all night.
  //  - So Manual is always dropped, and Auto is dropped when it arrives with a turn-on.
  //    Picking Auto while the diffuser is already on still turns the schedule on.
  // Dropped writes are still ACCEPTED (refusing one makes the tapping device show No Response);
  // the sync afterwards puts the tile back on the real mode. Turn the schedule off in the Flowr app.
  queue(acc, change) {
    const id = acc.context.id;
    this.log.debug(`${acc.context.name}: Home set ${JSON.stringify(change)}`);
    const prev = this.pending.get(id);
    if (prev) clearTimeout(prev.t);
    const merged = { ...(prev?.change || {}), ...change };
    if (change.enabled === false) delete merged.intensity;
    if (merged.schedule?.enabled === false) {
      delete merged.schedule;
      this.log.debug(`${acc.context.name}: Manual from Home ignored (the schedule is changed in the Flowr app)`);
    } else if (merged.enabled === true && merged.schedule?.enabled === true && !this.state.get(id)?.enabled) {
      delete merged.schedule;
      this.log.debug(`${acc.context.name}: turned on from Home, Auto ignored (schedule unchanged)`);
    }
    const t = setTimeout(async () => {
      try {
        if (!Object.keys(merged).length) { // nothing left to send: just show the real state again
          this.pending.delete(id);
          const d = this.state.get(id);
          if (d) this.sync(d);
          return;
        }
        const { diffuser } = await this.request(`/${id}`, { method: 'PATCH', body: JSON.stringify(merged) });
        this.state.set(id, diffuser);
        this.pending.delete(id);
        this.sync(diffuser);
      } catch (err) {
        this.pending.delete(id);
        this.log.error(`${acc.context.name}: ${err.message}`);
        this.pollSoon(300);
      }
    }, 600);
    this.pending.set(id, { t, change: merged });
  }
}
