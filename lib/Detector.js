'use strict';

// The station repeats everything every 15 minutes; after two missed rounds we no longer trust the state.
const STALE_AFTER_MS = 35 * 60 * 1000;

const ALARMS = {
  smokealarm: { service: 'SmokeSensor', characteristic: 'SmokeDetected', label: 'Smoke' },
  heatalarm: { service: 'SmokeSensor', characteristic: 'SmokeDetected', label: 'Heat' },
  coalarm: { service: 'CarbonMonoxideSensor', characteristic: 'CarbonMonoxideDetected', label: 'Carbon Monoxide' },
};
const MEASURES = {
  temperature: { service: 'TemperatureSensor', characteristic: 'CurrentTemperature', label: 'Temperature' },
  humidity: { service: 'HumiditySensor', characteristic: 'CurrentRelativeHumidity', label: 'Humidity' },
};
const SENSORS = { ...ALARMS, ...MEASURES };
const SWITCHES = { self_test: 'Self-Test', mute: 'Mute' };

class Detector {
  constructor(platform, accessory) {
    this.platform = platform;
    this.accessory = accessory;
    this.values = {};
    this.lastSeen = 0;
    this.wasReachable = undefined;
    const keys = accessory.context.keys || [];
    accessory.context.keys = [];
    keys.forEach((key) => this.addKey(key));
    // Remove switches that were turned off in the settings.
    for (const cmd of Object.keys(SWITCHES)) {
      const old = accessory.getServiceById(platform.Service.Switch, cmd);
      if (old && !platform.switches[cmd]) accessory.removeService(old);
    }
  }

  get id() { return this.accessory.context.number; }

  get inAlarm() { return Object.keys(ALARMS).some((k) => this.values[k] === true); }

  get reachable() {
    return this.platform.stations.get(this.accessory.context.station) === true
      && this.values.online !== false
      && Date.now() - this.lastSeen < STALE_AFTER_MS;
  }

  service(type, key, label) {
    const { Service, Characteristic } = this.platform;
    let service = this.accessory.getServiceById(Service[type], key);
    if (!service) {
      const name = `${this.accessory.displayName} ${label}`;
      service = this.accessory.addService(Service[type], name, key);
      if (!service.testCharacteristic(Characteristic.ConfiguredName)) {
        service.addOptionalCharacteristic(Characteristic.ConfiguredName);
      }
      service.setCharacteristic(Characteristic.ConfiguredName, name);
    }
    return service;
  }

  /** Creates the HomeKit services that belong to a part of the alarm. */
  addKey(key) {
    const { keys } = this.accessory.context;
    if (keys.includes(key)) return;
    const { Characteristic } = this.platform;

    if (SENSORS[key]) {
      const s = SENSORS[key];
      this.service(s.service, key, s.label).getCharacteristic(Characteristic[s.characteristic])
        .onGet(() => this.read(key));
    } else if (key === 'battery') {
      this.service('Battery', key, 'Battery').getCharacteristic(Characteristic.StatusLowBattery)
        .onGet(() => this.read(key));
    } else if (SWITCHES[key]) {
      if (!this.platform.switches[key]) return;
      const service = this.service('Switch', key, SWITCHES[key]);
      service.updateCharacteristic(Characteristic.On, false);
      service.getCharacteristic(Characteristic.On)
        .onGet(() => false)
        .onSet((on) => {
          if (!on) return;
          this.platform.sendCommand(this, key);
          setTimeout(() => service.updateCharacteristic(Characteristic.On, false), 1000).unref();
        });
    } else if (key !== 'co_ppm') {
      return;
    }
    keys.push(key);
  }

  noResponse() {
    const { HapStatusError, HAPStatus } = this.platform.api.hap;
    return new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  }

  /** Value for HomeKit. Without reliable data: "No Response" instead of "safe". */
  current(key) {
    const value = this.values[key];
    const alarmActive = key in ALARMS && value === true; // an active alarm stays when the alarm drops off
    if (value === undefined || (!this.reachable && !alarmActive)) return this.noResponse();
    return typeof value === 'boolean' ? Number(value) : value;
  }

  read(key) {
    const value = this.current(key);
    if (value instanceof Error) throw value;
    return value;
  }

  setInfo({ model, firmware }) {
    const { Service, Characteristic } = this.platform;
    const { context } = this.accessory;
    if (model) context.model = model;
    const info = this.accessory.getService(Service.AccessoryInformation)
      .setCharacteristic(Characteristic.Manufacturer, 'X-Sense')
      .setCharacteristic(Characteristic.Model, context.model || 'X-Sense')
      .setCharacteristic(Characteristic.SerialNumber, `${context.station}_${context.number}`);
    const version = /\d+(\.\d+){0,2}/.exec(firmware || '');
    if (version) info.setCharacteristic(Characteristic.FirmwareRevision, version[0]);
  }

  setValue(key, value) {
    const before = this.values[key];
    this.lastSeen = Date.now();
    this.values[key] = value;
    this.addKey(key);
    if (key in ALARMS && before !== value) {
      if (value) this.platform.log.warn(`ALARM: ${ALARMS[key].label} at ${this.accessory.displayName}`);
      else if (before) this.platform.log.info(`Alarm cleared: ${ALARMS[key].label} at ${this.accessory.displayName}`);
    }
    this.refresh();
  }

  refresh() {
    const { Service, Characteristic } = this.platform;
    const { keys } = this.accessory.context;
    const { reachable } = this;
    const fault = Object.entries(this.values).some(([k, v]) => v === true && (k.endsWith('fault') || k === 'lifeend'));

    if (reachable !== this.wasReachable) {
      if (this.wasReachable !== undefined) {
        this.platform.log[reachable ? 'info' : 'warn'](`${this.accessory.displayName} is ${reachable ? 'reachable again' : 'unreachable'}`);
      }
      this.wasReachable = reachable;
    }

    for (const key of keys) {
      if (SENSORS[key]) {
        const s = SENSORS[key];
        this.accessory.getServiceById(Service[s.service], key)
          .updateCharacteristic(Characteristic[s.characteristic], this.current(key))
          .updateCharacteristic(Characteristic.StatusActive, reachable)
          .updateCharacteristic(Characteristic.StatusFault, Number(fault || !reachable))
          .updateCharacteristic(Characteristic.StatusLowBattery, Number(this.values.battery === true));
      } else if (key === 'battery') {
        this.accessory.getServiceById(Service.Battery, key)
          .updateCharacteristic(Characteristic.StatusLowBattery, this.current(key));
      } else if (key === 'co_ppm' && keys.includes('coalarm') && this.values.co_ppm !== undefined) {
        this.accessory.getServiceById(Service.CarbonMonoxideSensor, 'coalarm')
          .updateCharacteristic(Characteristic.CarbonMonoxideLevel, Math.min(100, Math.max(0, this.values.co_ppm)));
      }
    }
  }
}

module.exports = { Detector, STALE_AFTER_MS };
