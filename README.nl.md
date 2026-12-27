# homebridge-xsense-local

X-Sense-melders lokaal in Apple Woning, via het SBS50-basisstation en zonder X-Sense-cloud.
De plug-in bevat een eigen kleine MQTT-broker. Home Assistant of Mosquitto is niet nodig.

[English](README.md)

**Werkt zonder cloud.** De SBS50 praat rechtstreeks met Homebridge op je eigen netwerk. De plug-in heeft geen X-Sense-account, internetverbinding of servers van X-Sense nodig.
De X-Sense-app gebruik je alleen om nieuwe melders aan het basisstation toe te voegen en de verbinding één keer in te stellen.

Andere Homebridge-plug-ins voor X-Sense, zoals `homebridge-x-sense` en `homebridge-x-sense-v2`, loggen met je account in op de X-Sense-cloud. Kies een daarvan als je wifi-melders zonder SBS50 hebt.

> **Bèta.** Aanmelden en verbinden werkt op een echte SBS50 met 8 melders. Of een echt alarm in HomeKit aankomt,
> is nog niet bevestigd; dat is alleen getest met nagebootste berichten. Vertrouw altijd eerst op de sirenes en de X-Sense-app.

## Nodig

- SBS50 met recente firmware (1.7.1 of nieuwer; voor de thermo-hygrometer 1.8.7 of nieuwer)
- Homebridge 1.8 of 2.x met Node.js 18.20 of nieuwer
- Een vast IP-adres voor het Homebridge-apparaat (instellen in je router)

## Installeren

Zoek `homebridge-xsense-local` op bij **Plug-ins** in Homebridge, of voer dit uit in de opslagmap van Homebridge (meestal `/var/lib/homebridge`, in Docker `/homebridge`):

    npm install homebridge-xsense-local

## Instellen

1. Open de plug-in-instellingen in Homebridge, verzin een wachtwoord en herstart Homebridge.
2. Open in de X-Sense-app de instellingen van het basisstation en kies "Verbinden met Home Assistant".
3. Vul het IP-adres van Homebridge, de poort (1883), gebruikersnaam `xsense` en je wachtwoord in.
4. Tik op "Opslaan". De MQTT-status hoort dan te veranderen in verbonden.
5. De melders verschijnen binnen ongeveer een minuut. Hun nummers staan in het logboek.

<img src="docs/xsense-app-mqtt.png" alt="X-Sense-app, scherm Verbinden met Home Assistant: MQTT aan, IP-adres van Homebridge, poort 1883, account xsense en wachtwoord" width="300">

Het scherm in de X-Sense-app, voor het opslaan. Vul bij "Set-your-own" het IP-adres van je Homebridge-apparaat in.

Voorbeeld voor `config.json`:

    {
      "platform": "XSenseLocal",
      "name": "X-Sense Local",
      "port": 1883,
      "username": "xsense",
      "password": "verzin-zelf-iets",
      "devices": [{ "id": "00000003", "name": "Overloop" }]
    }

## Wat je ziet

- Rook, koolmonoxide (ook ppm), lege batterij, storing en einde levensduur
- Hittemelders als rooksensor, want HomeKit kent geen hittemelder
- Temperatuur en luchtvochtigheid van de thermo-hygrometer
- Optioneel: knoppen voor zelftest en dempen

Is een melder of het station onbereikbaar, dan toont Woning "Geen reactie" en niet "veilig".
Dat gebeurt ook als een melder 35 minuten niets van zich laat horen.

## Beperkingen

- Waterlekmelders worden door het station niet via MQTT doorgegeven.
- De verbinding is onversleuteld. Zet de MQTT-poort nooit open naar internet.
- Een melder verberg je met "Niet in HomeKit tonen". Verwijderde melders worden niet automatisch gewist.
- Dit is een aanvulling, geen vervanging van de melders zelf of de X-Sense-app.

De MQTT-broker en de voorbeeldberichten in de tests komen uit [homey-xsense](https://github.com/mbe81/homey-xsense) van mbe81 (MIT). Bedankt!
Zie LICENSE-THIRD-PARTY.

Onofficieel project, niet verbonden aan X-Sense. Zonder garantie, zie LICENSE.
