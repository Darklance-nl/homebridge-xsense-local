'use strict';

// Speelt berichten van een basisstation af via echte MQTT en controleert de echte HomeKit-waarden (hap-nodejs).
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const { EventEmitter } = require('node:events');
const mqtt = require('mqtt');
const { parseMessage, buildCommand } = require('../lib/messages');
const { STALE_AFTER_MS } = require('../lib/Detector');
const capture = require('./sbs50-capture.json');

const STATION = 'SBS500A1B2C3D';
const LOGIN = { username: 'xsense', password: 'test-password' };
const topicOf = (nr, key, kind = 'state', type = 'binary_sensor') => `homeassistant/${type}/${STATION}_${nr}/${STATION}_${nr}_${key}/${kind}`;
const status = (value) => JSON.stringify({ status: value });

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function until(check, what) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail(`niet gebeurd binnen 3 s: ${what}`);
}

async function launch(config = {}, cached = []) {
  const hap = await import('@homebridge/hap-nodejs');
  const port = config.port || await freePort();
  const logs = [];
  const log = Object.fromEntries(['info', 'warn', 'error', 'debug'].map((l) => [l, (m) => logs.push(`${l}: ${m}`)]));
  const accessories = new Map();
  const api = new EventEmitter();
  api.hap = hap;
  api.platformAccessory = class extends hap.Accessory { context = {}; };
  api.registerPlatformAccessories = (_p, _n, list) => list.forEach((a) => accessories.set(a.context.number, a));
  api.unregisterPlatformAccessories = (_p, _n, list) => list.forEach((a) => accessories.delete(a.context.number));
  let platform;
  api.registerPlatform = (_p, _n, Platform) => { platform = new Platform(log, { ...LOGIN, port, ...config }, api); };
  require('../index.js')(api);
  cached.forEach((a) => { accessories.set(a.context.number, a); platform.configureAccessory(a); });
  api.emit('didFinishLaunching');
  if (!config.expectNoBroker) await until(() => platform.broker?.listening, 'broker gestart');

  const read = (nr, service, characteristic) => {
    const s = accessories.get(nr).getService(hap.Service[service]);
    return s.getCharacteristic(hap.Characteristic[characteristic]).handleGetRequest();
  };
  return { hap, port, logs, accessories, platform, read, stop: () => api.emit('shutdown') };
}

async function station(port, options = {}) {
  const client = mqtt.connect(`mqtt://127.0.0.1:${port}`, { ...LOGIN, clientId: STATION, reconnectPeriod: 0, ...options });
  await new Promise((resolve, reject) => { client.once('connect', resolve); client.once('error', reject); });
  return client;
}

/** Start de plug-in met een verbonden station dat de opgenomen berichten heeft verstuurd. */
async function scenario(config, run, options) {
  const hb = await launch(config);
  const client = await station(hb.port, options);
  try {
    for (const { topic, payload, retain } of capture) if (payload) await client.publishAsync(topic, payload, { qos: 1, retain });
    await run(hb, client);
  } finally {
    client.end(true);
    hb.stop();
  }
}

const noResponse = (err) => (err.hapStatus ?? err) === -70402;

test('maakt melders aan en toont ze als veilig', () => scenario({ devices: [{ id: '3', name: 'Overloop' }] }, async ({ accessories, read }) => {
  assert.equal(accessories.get('00000003').displayName, 'Overloop');
  assert.equal(accessories.get('00000001').displayName, 'XC01-M 1');
  assert.equal(await read('00000003', 'SmokeSensor', 'SmokeDetected'), 0);
  assert.equal(await read('00000001', 'CarbonMonoxideSensor', 'CarbonMonoxideDetected'), 0);
  assert.equal(await read('00000003', 'Battery', 'StatusLowBattery'), 0);
}));

test('rook-, CO- en hittealarm komen in HomeKit aan en gaan weer weg', () => scenario({}, async ({ hap, accessories, read, logs }, client) => {
  await client.publishAsync(topicOf('00000002', 'heatalarm', 'config'), JSON.stringify({ device: { model: 'XH02-M', sw_version: 'v1.0.0' } }), { qos: 1 });
  await client.publishAsync(topicOf('00000002', 'heatalarm'), status('Cleared'), { qos: 1 });
  await until(() => accessories.has('00000002'), 'hittemelder aangemaakt');
  for (const [nr, key, service, characteristic] of [
    ['00000003', 'smokealarm', 'SmokeSensor', 'SmokeDetected'],
    ['00000001', 'coalarm', 'CarbonMonoxideSensor', 'CarbonMonoxideDetected'],
    ['00000002', 'heatalarm', 'SmokeSensor', 'SmokeDetected'],
  ]) {
    // 'change' is wat HomeKit als melding naar de Woning-app stuurt
    const changes = [];
    accessories.get(nr).getService(hap.Service[service]).getCharacteristic(hap.Characteristic[characteristic]).on('change', (c) => changes.push(c.newValue));
    await client.publishAsync(topicOf(nr, key), status('Detected'), { qos: 1 });
    await until(() => changes.includes(1), `${key} gemeld`);
    assert.equal(await read(nr, service, characteristic), 1);
    await client.publishAsync(topicOf(nr, key), status('Cleared'), { qos: 1 });
    await until(() => changes.at(-1) === 0, `${key} voorbij`);
  }
  assert.equal(logs.filter((l) => l.startsWith('warn: ALARM')).length, 3);
}));

test('CO-waarde, lege batterij en storing', () => scenario({}, async ({ read, platform }, client) => {
  await client.publishAsync(topicOf('00000001', 'co_ppm', 'state', 'sensor'), '42', { qos: 1 });
  await client.publishAsync(topicOf('00000003', 'battery'), status('Low'), { qos: 1 });
  await client.publishAsync(topicOf('00000003', 'smokefault'), status('Fault'), { qos: 1 });
  await until(() => platform.detectors.get(`${STATION}_00000003`).values.smokefault === true, 'storing');
  assert.equal(await read('00000001', 'CarbonMonoxideSensor', 'CarbonMonoxideLevel'), 42);
  assert.equal(await read('00000003', 'Battery', 'StatusLowBattery'), 1);
  assert.equal(await read('00000003', 'SmokeSensor', 'StatusFault'), 1);
}));

test('valt het station weg, dan "Geen reactie"; een lopend alarm blijft staan', () => scenario({}, async ({ read, platform }, client) => {
  await client.publishAsync(topicOf('00000001', 'coalarm'), status('Detected'), { qos: 1 });
  client.stream.destroy(); // stroom of wifi weg: de broker verstuurt de last will
  await until(() => platform.stations.get(STATION) === false, 'station offline');
  await assert.rejects(read('00000003', 'SmokeSensor', 'SmokeDetected'), noResponse);
  assert.equal(await read('00000001', 'CarbonMonoxideSensor', 'CarbonMonoxideDetected'), 1);
}, { will: { topic: `xsense/sbs50/${STATION}/availability`, payload: 'offline', qos: 1, retain: true } }));

test('melder offline of 35 minuten stil geeft "Geen reactie"', () => scenario({}, async ({ read, platform }, client) => {
  const smoke = platform.detectors.get(`${STATION}_00000003`);
  smoke.lastSeen = Date.now() - STALE_AFTER_MS - 1;
  await assert.rejects(read('00000003', 'SmokeSensor', 'SmokeDetected'), noResponse);
  await client.publishAsync(topicOf('00000003', 'online'), status('Offline'), { qos: 1 });
  await until(() => smoke.values.online === false, 'melder offline');
  await assert.rejects(read('00000003', 'SmokeSensor', 'SmokeDetected'), noResponse);
}));

test('na een herstart eerst "Geen reactie", niet "veilig"', async () => {
  let cached;
  await scenario({}, async ({ accessories }) => { cached = [...accessories.values()]; });
  const hb = await launch({}, cached);
  try {
    await assert.rejects(hb.read('00000003', 'SmokeSensor', 'SmokeDetected'), noResponse);
  } finally { hb.stop(); }
});

test('onbekende waarde verandert niets en wordt gemeld', () => scenario({}, async ({ read, logs }, client) => {
  await client.publishAsync(topicOf('00000003', 'smokealarm'), status('Raar'), { qos: 1 });
  await until(() => logs.some((l) => l.includes('Onbekende waarde voor smokealarm')), 'waarschuwing');
  assert.equal(await read('00000003', 'SmokeSensor', 'SmokeDetected'), 0);
}));

test('verborgen melder wordt niet aangemaakt', () => scenario({ devices: [{ id: '#3', ignore: true }] }, async ({ accessories }) => {
  assert.ok(accessories.has('00000001'));
  assert.ok(!accessories.has('00000003'));
}));

test('zelftestknop stuurt de opdracht naar het station', () => scenario({ selfTestSwitch: true }, async ({ hap, accessories }, client) => {
  await client.publishAsync(topicOf('00000003', 'self_test', 'config', 'button'), JSON.stringify({ device: { model: 'XS0B-MR' } }), { qos: 1 });
  await until(() => accessories.get('00000003').getService(hap.Service.Switch), 'knop');
  const got = new Promise((resolve) => client.on('message', (topic, payload) => resolve([topic, JSON.parse(payload)])));
  await client.subscribeAsync(`xsense/sbs50/${STATION}/device/00000003/cmd`);
  await accessories.get('00000003').getService(hap.Service.Switch).getCharacteristic(hap.Characteristic.On).handleSetRequest(true);
  const [topic, payload] = await got;
  assert.equal(topic, `xsense/sbs50/${STATION}/device/00000003/cmd`);
  assert.equal(payload.cmd, 'self_test');
}));

test('verkeerd wachtwoord wordt geweigerd, zonder wachtwoord start de broker niet', async () => {
  const hb = await launch();
  try {
    await assert.rejects(station(hb.port, { password: 'fout' }));
    assert.ok(hb.logs.some((l) => l.includes('Verkeerde gebruikersnaam of wachtwoord')));
  } finally { hb.stop(); }
  const none = await launch({ password: '', expectNoBroker: true });
  assert.equal(none.platform.broker, undefined);
  assert.ok(none.logs.some((l) => l.startsWith('error: Stel eerst een wachtwoord in')));
});

test('berichten: thermo-hygrometer, kapotte invoer en opdrachten', () => {
  const events = parseMessage(`xsense/sbs50/${STATION}_00000009/state`, Buffer.from('{"temperature":21.5,"humidity":null,"batteryLow":false,"online":true}'));
  assert.deepEqual(events.map((e) => [e.key, e.value]), [['temperature', 21.5], ['battery', false], ['online', true]]);
  assert.deepEqual(parseMessage(topicOf('00000003', 'smokealarm', 'config'), Buffer.from('{kapot')), []);
  assert.equal(parseMessage(topicOf('00000003', 'smokealarm'), Buffer.from('{kapot'))[0].type, 'unknown');
  assert.notEqual(JSON.parse(buildCommand('mute')).requestId, JSON.parse(buildCommand('mute')).requestId);
});
