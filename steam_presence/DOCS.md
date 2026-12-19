# Steam Friends Presence

This add-on runs a small, headless Steam client that signs in to your Steam
account and listens for your friends' status the same way the real Steam client
does: Steam pushes every change the moment it happens. Nothing is polled and the
Steam Web API is never used, so there are no rate limits.

Each friend shows up in Home Assistant as a device (through MQTT discovery) with:

| Entity | Example state | Notes |
| --- | --- | --- |
| `sensor.<friend>_status` | `online` | One of `offline`, `online`, `busy`, `away`, `snooze`, `looking_to_trade`, `looking_to_play`. The friend's avatar is the entity picture. |
| `sensor.<friend>_game` | `Counter-Strike 2` | `Not playing` when idle. Attributes: `app_id`, `rich_presence` (e.g. "Competitive - Dust II"), `rich_presence_raw`, `game_server`, `game_image`. |
| `binary_sensor.<friend>_playing` | `on` | Handy for automations. |

A **Steam Presence** bridge device adds *Friends online*, *Friends in game*,
*Steam connected* and *Login state* entities.

## Requirements

- The **Mosquitto broker** add-on and the MQTT integration. The add-on finds the
  broker's credentials on its own.
- The **Steam mobile app** on your phone, for the one-time QR sign-in.

## First start / signing in

1. Start the add-on and click **Open Web UI** (or use **Steam Presence** in the sidebar).
2. In the Steam mobile app, tap the Steam Guard (shield) icon, then **Scan a QR code**,
   and approve the sign-in.
3. Your friends appear within a few seconds, in the web UI and as Home Assistant devices.

Your password is never entered or stored. The add-on keeps only the refresh token
Steam issues for this sign-in (in the add-on's private `/data` folder), and renews
it automatically. To revoke it, click **Sign out** in the web UI, or use
*Steam Guard → Manage authorized devices* on Steam.

The QR code is also printed in the add-on log as a fallback.

## Does this affect my normal Steam client?

No. This is a separate session, like being signed in on a second PC. It does not
launch games, so it never takes over the "playing" slot from your real client.
By default it sets its own status to **invisible**, so your friends keep seeing
whatever your real Steam client shows.

## Options

| Option | Default | Description |
| --- | --- | --- |
| `persona_state` | `invisible` | The status this session shows. Keep `invisible` unless you have a reason not to. |
| `friends` | `[]` | Only track these SteamID64s. Empty means all friends. |
| `topic_prefix` | `steam_presence` | Base MQTT topic for state messages. |
| `discovery_prefix` | `homeassistant` | Must match your MQTT integration's discovery prefix. |
| `log_level` | `info` | `debug` logs every status change. |
| `mqtt_host` / `mqtt_port` / `mqtt_username` / `mqtt_password` | — | Only needed for a broker other than the Mosquitto add-on. |

## Example automation

```yaml
triggers:
  - trigger: state
    entity_id: binary_sensor.gabe_playing
    to: "on"
actions:
  - action: notify.mobile_app_phone
    data:
      message: "Gabe started playing {{ states('sensor.gabe_game') }}"
```

## MQTT topics

- `steam_presence/friend/<steamid64>/state`: retained JSON with everything above.
- `steam_presence/bridge/state`: connection/login state and counts.
- `steam_presence/bridge/availability`, `steam_presence/bridge/steam`: availability.
  Friend entities go *unavailable* when the add-on stops or loses Steam.

## Notes

- You see exactly what your Steam friends list shows you. If a friend hides
  their game activity from friends, the add-on can't see it either.
- This uses an unofficial client library ([node-steam-user](https://github.com/DoctorMcKay/node-steam-user)).
  It only reads presence, and many long-running tools work the same way, but
  it isn't endorsed by Valve.
- Unfriending someone removes their device from Home Assistant automatically.
