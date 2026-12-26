'use strict';

const os = require('os');
const MqttBroker = require('./lib/MqttBroker');
const { parseMessage, buildCommand } = require('./lib/messages');
const { Detector } = require('./lib/Detector');

const PLUGIN = 'homebridge-xsense-local';
const PLATFORM = 'XSenseLocal';

class XSenseLocalPlatform {
  constructor(log, config, api) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.Service = api.hap.Service;
    this.Characteristic = api.hap.Characteristic;
    this.switches = { self_test: !!this.config.selfTestSwitch, mute: !!this.config.muteSwitch };
    this.stations = new Map(); // serienummer -> online
    this.cached = [];
    this.detectors = new Map(); // station_nummer -> Detector
    this.pending = new Map(); // requestId -> omschrijving
    this.warned = new Set();

    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => this.stop());
  }

  configureAccessory(accessory) { this.cached.push(accessory); }

  settingsFor(number) {
    return (this.config.devices || []).find((d) => d.id && String(d.id).trim().replace(/^#/, '').padStart(8, '0') === number) || {};
  }

  async start() {
    for (const accessory of this.cached) {
      const { station, number } = accessory.context;
      if (this.settingsFor(number).ignore) {
        this.api.unregisterPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
      } else {
        this.detectors.set(`${station}_${number}`, new Detector(this, accessory));
      }
    }

    const { username = 'xsense', password } = this.config;
    const port = Number(this.config.port) || 1883;
    if (!password) {
      this.log.error('Stel eerst een wachtwoord in bij de plug-in-instellingen. De MQTT-broker is niet gestart.');
      return;
    }

    this.broker = new MqttBroker({ port, username, password });
    this.broker.on('message', (topic, payload, { clientId }) => {
      if (clientId === null) return; // eigen opdracht
      try {
        parseMessage(topic, payload).forEach((event) => this.handle(event));
      } catch (err) {
        this.log.error(`Fout bij verwerken van ${topic}: ${err.stack}`);
      }
    });
    this.broker.on('client', (c) => this.log.info(`Verbonden via MQTT: ${c.clientId} (${c.address})`));
    this.broker.on('clientGone', (c) => this.log.warn(`MQTT-verbinding verbroken: ${c.clientId} (${c.reason})`));
    this.broker.on('authFailed', (c) => this.log.warn(`Verkeerde gebruikersnaam of wachtwoord vanaf ${c.address}`));
    this.broker.on('error', (err) => this.log.error(`MQTT-broker: ${err.message}`));

    try {
      await this.broker.start();
    } catch (err) {
      this.log.error(err.code === 'EADDRINUSE'
        ? `Poort ${port} is al in gebruik. Kies een andere poort in de instellingen, bijvoorbeeld 1884.`
        : `MQTT-broker kon niet starten: ${err.message}`);
      return;
    }
    const ips = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
    this.log.info(`Wacht op het basisstation. Vul in de X-Sense-app in: adres ${ips.join(' of ')}, poort ${port}, gebruiker ${username}`);

    this.timer = setInterval(() => this.detectors.forEach((d) => d.refresh()), 60 * 1000);
    this.timer.unref();
    this.detectors.forEach((d) => d.refresh());
  }

  stop() {
    clearInterval(this.timer);
    if (this.broker) this.broker.stop();
  }

  handle(event) {
    if (event.type === 'station') {
      if (this.stations.get(event.station) !== event.online) {
        this.log[event.online ? 'info' : 'warn'](`Basisstation ${event.station} is ${event.online ? 'online' : 'offline'}`);
      }
      this.stations.set(event.station, event.online);
      this.detectors.forEach((d) => { if (d.accessory.context.station === event.station) d.refresh(); });
      return;
    }
    if (event.type === 'result') {
      const { requestId, status, reason } = event.result;
      const what = this.pending.get(requestId);
      if (!what) return;
      this.log.info(`${what}: ${status}${reason && reason !== 'none' ? ` (${reason})` : ''}`);
      if (!['accepted', 'pending', 'running'].includes(status)) this.pending.delete(requestId);
      return;
    }
    if (event.type === 'unknown') {
      const id = `${event.key}:${event.status}`;
      if (!this.warned.has(id)) this.log.warn(`Onbekende waarde voor ${event.key} van melder ${event.number}: ${event.status}`);
      this.warned.add(id);
      return;
    }

    // Een bericht van een melder bewijst dat het station er is, ook als "online" gemist is.
    if (event.type === 'state' && !this.stations.has(event.station)) this.stations.set(event.station, true);

    const detector = this.detectorFor(event);
    if (!detector) return;
    if (event.type === 'config') {
      if (event.model) detector.setInfo(event);
      detector.addKey(event.key);
    } else {
      detector.setValue(event.key, event.value);
    }
  }

  detectorFor({ station, number, model }) {
    const id = `${station}_${number}`;
    if (this.detectors.has(id)) return this.detectors.get(id);
    const settings = this.settingsFor(number);
    if (settings.ignore) return null;

    const name = settings.name || `${model || 'X-Sense'} ${Number(number)}`;
    const accessory = new this.api.platformAccessory(name, this.api.hap.uuid.generate(`${PLUGIN}:${id}`));
    accessory.context = { station, number, model, keys: [] };
    const detector = new Detector(this, accessory);
    detector.setInfo({ model });
    this.detectors.set(id, detector);
    this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [accessory]);
    this.log.info(`Nieuwe melder: ${name} (nummer ${number})`);
    return detector;
  }

  async sendCommand(detector, cmd) {
    const { station, number } = detector.accessory.context;
    const topic = `xsense/sbs50/${station}/device/${number}/cmd`;
    const what = `${cmd === 'mute' ? 'Dempen' : 'Zelftest'} ${detector.accessory.displayName}`;
    // Na (her)verbinden luistert het station pas na ongeveer 40 seconden naar opdrachten.
    if (!this.broker || !await this.broker.waitForSubscriber(topic, 60 * 1000)) {
      this.log.warn(`${what}: niet verstuurd, het basisstation luistert niet`);
      return;
    }
    const payload = buildCommand(cmd);
    const { requestId } = JSON.parse(payload);
    this.pending.set(requestId, what);
    setTimeout(() => this.pending.delete(requestId), 5 * 60 * 1000).unref();
    this.broker.publish(topic, payload);
    this.log.info(`${what}: verstuurd`);
  }
}

module.exports = (api) => api.registerPlatform(PLUGIN, PLATFORM, XSenseLocalPlatform);
