# Steam Presence for Home Assistant

A Home Assistant add-on that signs in to Steam as a headless client and publishes
your friends' online status, current game and rich presence to Home Assistant
over MQTT, in real time, without the rate-limited Steam Web API.

## Install

[![Add repository](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fdlamkins%2Fha-steam-presence)

Or manually: **Settings → Add-ons → Add-on Store → ⋮ → Repositories**, add
`https://github.com/dlamkins/ha-steam-presence`, then install **Steam Friends Presence**.

Requires the Mosquitto broker add-on. See [the add-on docs](steam_presence/DOCS.md).

## Development

```sh
cd steam_presence/app
npm install
STEAM_PRESENCE_DEV=1 DATA_DIR=../../.dev-data MQTT_HOST=localhost npm start
# web UI on http://localhost:8099
```
