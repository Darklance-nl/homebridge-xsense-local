'use strict';

// Translates MQTT messages of the SBS50 into simple events.

const BINARY = {
  online: ['Online', 'Offline'],
  battery: ['Low', 'Normal'],
  lifeend: ['EOL', 'Normal'],
  smokealarm: ['Detected', 'Cleared'],
  coalarm: ['Detected', 'Cleared'],
  heatalarm: ['Detected', 'Cleared'],
  smokefault: ['Fault', 'Normal'],
  cofault: ['Fault', 'Normal'],
  heatfault: ['Fault', 'Normal'],
  muted: ['Muted', 'Normal'],
};

function json(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

/** Returns a list of events; empty if the message is not relevant. */
function parseMessage(topic, payload) {
  const text = payload.toString('utf8');
  let m;

  if ((m = /^xsense\/sbs50\/([^/_]+)\/availability$/.exec(topic))) {
    return [{ type: 'station', station: m[1], online: text.trim() === 'online' }];
  }

  if ((m = /^xsense\/sbs50\/([^/_]+)\/(?:station|device\/[^/]+)\/result$/.exec(topic))) {
    const result = json(text);
    return result ? [{ type: 'result', station: m[1], result }] : [];
  }

  // Thermo-hygrometer: all values in one message.
  if ((m = /^xsense\/sbs50\/([^/_]+)_(\d{8})\/state$/.exec(topic))) {
    const j = json(text);
    if (!j) return [];
    const base = { type: 'state', station: m[1], number: m[2] };
    const events = [];
    for (const key of ['temperature', 'humidity']) {
      const ok = j[key] !== null && j[key] !== '' && Number.isFinite(Number(j[key]));
      if (ok) events.push({ ...base, key, value: Number(j[key]) });
    }
    if (typeof j.batteryLow === 'boolean') events.push({ ...base, key: 'battery', value: j.batteryLow });
    if (typeof j.online === 'boolean') events.push({ ...base, key: 'online', value: j.online });
    return events;
  }

  m = /^homeassistant\/([^/]+)\/([^/_]+)_(\d{8})\/\2_\3_([^/]+)\/(config|state)$/.exec(topic);
  if (!m) return [];
  const [, component, station, number, key, kind] = m;
  const base = { station, number, key };

  if (kind === 'config') {
    const cfg = json(text);
    if (!cfg) return []; // empty message = part removed; we never delete an alarm automatically
    const device = cfg.device || {};
    return [{ type: 'config', ...base, component, model: device.model, firmware: device.sw_version }];
  }

  if (component === 'sensor' && key === 'co_ppm') {
    const value = Number(text);
    return text.trim() !== '' && Number.isFinite(value) ? [{ type: 'state', ...base, value }] : [];
  }

  if (component === 'binary_sensor' && BINARY[key]) {
    const status = String(json(text)?.status ?? '');
    const index = BINARY[key].indexOf(status);
    // Never treat an unknown value as "safe"; report it.
    if (index < 0) return [{ type: 'unknown', ...base, status: text.slice(0, 100) }];
    return [{ type: 'state', ...base, value: index === 0 }];
  }
  return [];
}

let counter = 0;
function buildCommand(cmd, now = new Date()) {
  const p = (n, l = 2) => String(n).padStart(l, '0');
  counter = (counter + 1) % 1000;
  const requestId = `ha-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}`
    + `${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}${p(now.getMilliseconds(), 3)}${p(counter, 3)}`;
  return JSON.stringify({ requestId, cmd, params: {} });
}

module.exports = { parseMessage, buildCommand };
