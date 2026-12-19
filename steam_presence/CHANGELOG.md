# Changelog

## 0.1.1

- Fix friends briefly showing offline / not playing after a Steam reconnect (partial updates are no longer treated as offline).
- Keep rich presence when Steam sends a same-game update without it.
- Debug log level now logs the raw persona fields Steam sends; new `sessions` attribute on the status sensor.

## 0.1.0

- Initial release: QR sign-in, per-friend status/game/playing entities via MQTT discovery, ingress web UI.
