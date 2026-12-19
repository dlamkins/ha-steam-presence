'use strict';

const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.DATA_DIR || '/data';

const DEFAULTS = {
	persona_state: 'invisible',
	friends: [],
	topic_prefix: 'steam_presence',
	discovery_prefix: 'homeassistant',
	log_level: 'info',
	mqtt_host: null,
	mqtt_port: null,
	mqtt_username: null,
	mqtt_password: null,
};

function loadOptions() {
	let options = {};
	const optionsFile = path.join(DATA_DIR, 'options.json');
	if (fs.existsSync(optionsFile)) {
		options = JSON.parse(fs.readFileSync(optionsFile, 'utf8'));
	}

	// Environment overrides make local development possible without the Supervisor.
	const env = process.env;
	if (env.MQTT_HOST) options.mqtt_host = env.MQTT_HOST;
	if (env.MQTT_PORT) options.mqtt_port = Number(env.MQTT_PORT);
	if (env.MQTT_USERNAME) options.mqtt_username = env.MQTT_USERNAME;
	if (env.MQTT_PASSWORD) options.mqtt_password = env.MQTT_PASSWORD;
	if (env.LOG_LEVEL) options.log_level = env.LOG_LEVEL;

	const merged = { ...DEFAULTS, ...options };
	merged.friends = (merged.friends || []).map((s) => String(s).trim()).filter(Boolean);
	return merged;
}

const config = loadOptions();

module.exports = {
	DATA_DIR,
	config,
	devMode: process.env.STEAM_PRESENCE_DEV === '1',
	webPort: Number(process.env.WEB_PORT || 8099),
	version: require('../package.json').version,
};
