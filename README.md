# homebridge-xsense-local

X-Sense smoke, CO and heat alarms in Apple Home, through the SBS50 base station and **without the X-Sense cloud**.
The plugin has its own small MQTT broker, so you do not need Home Assistant or Mosquitto.

[Nederlandse uitleg](README.nl.md)

**Works without the cloud.** The SBS50 talks directly to Homebridge on your own network. The plugin needs no X-Sense account, no internet connection and no X-Sense servers.
You only need the X-Sense app to add new alarms to the base station and to set up the connection once.

Other Homebridge plugins for X-Sense, such as `homebridge-x-sense` and `homebridge-x-sense-v2`, log in to the X-Sense cloud with your account. Choose one of those if you have Wi-Fi alarms without an SBS50.

> **Beta.** This is an addition to your alarms, never a replacement. Always rely on the sirens and the X-Sense app first.
> HomeKit notifications can be late or missing when Homebridge, your network or your home hub is down.

## Status

| | |
|---|---|
| Discovery and connection | works on a real SBS50 with 8 alarms: XS0B-MR, XH02-M, XC01-M and SC07-MR |
| Smoke, CO and heat alarm in HomeKit | covered by automated tests with simulated messages, **not yet confirmed with a real alarm** |
| Thermo-hygrometer, self-test and mute switches | implemented, not yet verified on hardware |

## Requirements

- SBS50 base station with recent firmware (1.7.1 or later, 1.8.7 or later for the thermo-hygrometer)
- Homebridge 1.8 or 2.x with Node.js 18.20 or later
- A fixed IP address for the Homebridge device (set this in your router)

## Install

Search for `homebridge-xsense-local` under **Plugins** in the Homebridge UI, or run this in your Homebridge storage folder (usually `/var/lib/homebridge`, or `/homebridge` in Docker):

```bash
npm install homebridge-xsense-local
```

## Set up

1. Open the plugin settings in Homebridge, make up a password and restart Homebridge. Do not use your X-Sense password.
2. In the X-Sense app, open the base station settings and choose "Connect to Home Assistant".
3. Enter the IP address of Homebridge, the port (1883), user name `xsense` and the password you made up.
4. Tap save ("Opslaan"). The MQTT status should change to connected.
5. The alarms appear within about a minute. Their numbers are shown in the Homebridge log.

<img src="https://raw.githubusercontent.com/Darklance-nl/homebridge-xsense-local/main/docs/xsense-app-mqtt.png" alt="X-Sense app, Connect to Home Assistant screen: MQTT switched on, IP address of Homebridge, port 1883, account xsense and password" width="300">

The screen in the X-Sense app (in Dutch), before saving. At "Set-your-own", enter the IP address of your Homebridge device.

In Docker, the MQTT port must be reachable from your network (host networking, or publish the port).

Example for `config.json`:

```json
{
  "platform": "XSenseLocal",
  "name": "X-Sense Local",
  "port": 1883,
  "username": "xsense",
  "password": "make-up-your-own",
  "devices": [{ "id": "00000003", "name": "Landing" }]
}
```

| Option | Default | Meaning |
|---|---|---|
| `port` | `1883` | MQTT port. Choose another one, such as 1884, if a broker already runs on this device |
| `username` / `password` | `xsense` / none | Login for the base station. The password is required |
| `devices` | none | Per alarm: `id` (number), `name`, and `ignore` to hide it from HomeKit |
| `selfTestSwitch` | `false` | Show a switch that starts a self-test |
| `muteSwitch` | `false` | Show a switch that mutes an alarm |

The settings screen and the log messages are in Dutch for now.

## What you see in HomeKit

- Smoke, carbon monoxide (including ppm), low battery, fault and end of life
- Heat alarms as smoke sensors, because HomeKit has no heat alarm
- Temperature and humidity from the thermo-hygrometer

If an alarm or the base station cannot be reached, Home shows "No Response" instead of "safe". The same happens when an alarm has been silent for 35 minutes.

## Limitations

- The base station does not pass on water leak sensors through MQTT.
- The connection is not encrypted. Never open the MQTT port to the internet.
- Alarms you remove from the base station are not removed from HomeKit automatically.

## Credits

The MQTT broker and the sample messages in the tests come from [homey-xsense](https://github.com/mbe81/homey-xsense) by mbe81 (MIT). Thank you! See [LICENSE-THIRD-PARTY](LICENSE-THIRD-PARTY).

Unofficial project, not affiliated with X-Sense. Provided as is, without warranty of any kind, see [LICENSE](LICENSE).
