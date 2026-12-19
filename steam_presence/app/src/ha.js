'use strict';

// Publishes friend presence to MQTT using Home Assistant device-based discovery.
// One HA device per friend (Status / Game / Playing entities) plus a bridge device.

const mqtt = require('mqtt');
const log = require('./log');
const store = require('./store');
const { config, version } = require('./config');
const { STATUS_OPTIONS } = require('./steam');

const PREFIX = config.topic_prefix.replace(/\/+$/, '');
const DISCOVERY = config.discovery_prefix.replace(/\/+$/, '');
const BRIDGE_AVAIL = `${PREFIX}/bridge/availability`;
const STEAM_AVAIL = `${PREFIX}/bridge/steam`;
const BRIDGE_STATE = `${PREFIX}/bridge/state`;

const ORIGIN = {
	name: 'Steam Friends Presence',
	sw_version: version,
	support_url: 'https://github.com/dlamkins/ha-steam-presence',
};

const AVAILABILITY = {
	availability: [{ topic: BRIDGE_AVAIL }, { topic: STEAM_AVAIL }],
	availability_mode: 'all',
};

async function resolveBroker() {
	if (config.mqtt_host) {
		return {
			host: config.mqtt_host,
			port: config.mqtt_port || 1883,
			username: config.mqtt_username || undefined,
			password: config.mqtt_password || undefined,
			ssl: false,
		};
	}
	const token = process.env.SUPERVISOR_TOKEN;
	if (!token) throw new Error('No mqtt_host configured and not running under the Supervisor.');
	const res = await fetch('http://supervisor/services/mqtt', { headers: { Authorization: `Bearer ${token}` } });
	if (!res.ok) throw new Error(`Supervisor has no MQTT service (HTTP ${res.status}). Is the Mosquitto add-on installed?`);
	const { data } = await res.json();
	return { host: data.host, port: data.port, username: data.username, password: data.password, ssl: !!data.ssl };
}

class HomeAssistantPublisher {
	constructor(steam) {
		this.steam = steam;
		this.client = null;
		this.lastPayload = new Map(); // topic -> last published payload (dedupe)
		this.discovered = new Map(); // steamid -> discovery signature
		this.known = new Set(store.read('published_friends.json', []));
	}

	async start() {
		const broker = await resolveBroker();
		const url = `${broker.ssl ? 'mqtts' : 'mqtt'}://${broker.host}:${broker.port}`;
		log.info(`Connecting to MQTT broker at ${url}`);

		this.client = mqtt.connect(url, {
			username: broker.username,
			password: broker.password,
			clientId: `steam_presence_${Math.random().toString(16).slice(2, 10)}`,
			will: { topic: BRIDGE_AVAIL, payload: 'offline', retain: true, qos: 1 },
			reconnectPeriod: 5000,
		});

		this.client.on('connect', () => {
			log.info('Connected to MQTT.');
			this.lastPayload.clear();
			this.discovered.clear();
			this.client.subscribe(`${DISCOVERY}/status`);
			this._publishAll();
		});
		this.client.on('message', (topic, payload) => {
			// Home Assistant restarted: re-send discovery so entities come back.
			if (topic === `${DISCOVERY}/status` && payload.toString() === 'online') {
				log.info('Home Assistant came online; re-publishing discovery.');
				this.discovered.clear();
				this.lastPayload.clear();
				this._publishAll();
			}
		});
		this.client.on('error', (err) => log.error('MQTT error:', err.message));
		this.client.on('offline', () => log.warn('MQTT connection lost; retrying...'));

		this.steam.on('change', () => this._publishBridge());
		this.steam.on('friend', (rec) => this._publishFriend(rec));
		this.steam.on('friendRemoved', (id) => this._removeFriend(id));
	}

	async stop() {
		if (!this.client) return;
		this._pub(STEAM_AVAIL, 'offline');
		this._pub(BRIDGE_AVAIL, 'offline');
		await this.client.endAsync();
	}

	_pub(topic, payload, retain = true) {
		if (!this.client || !this.client.connected) return;
		const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
		if (this.lastPayload.get(topic) === body) return;
		this.lastPayload.set(topic, body);
		this.client.publish(topic, body, { retain, qos: 1 });
	}

	_publishAll() {
		this._pub(BRIDGE_AVAIL, 'online');
		this._publishBridgeDiscovery();
		this._publishBridge();
		for (const rec of this.steam.friends.values()) this._publishFriend(rec);
		this._cleanupStale();
	}

	// ---------- bridge device ----------

	_publishBridgeDiscovery() {
		const s = { state_topic: BRIDGE_STATE, availability_topic: BRIDGE_AVAIL };
		this._pub(`${DISCOVERY}/device/steam_presence_bridge/config`, {
			device: {
				identifiers: ['steam_presence_bridge'],
				name: 'Steam Presence',
				manufacturer: 'Steam Friends Presence',
				model: 'Headless Steam client',
				sw_version: version,
			},
			origin: ORIGIN,
			components: {
				steam_presence_connected: {
					platform: 'binary_sensor',
					unique_id: 'steam_presence_connected',
					name: 'Steam connected',
					device_class: 'connectivity',
					entity_category: 'diagnostic',
					value_template: "{{ 'ON' if value_json.state == 'connected' else 'OFF' }}",
					...s,
				},
				steam_presence_login_state: {
					platform: 'sensor',
					unique_id: 'steam_presence_login_state',
					name: 'Login state',
					icon: 'mdi:steam',
					device_class: 'enum',
					options: ['starting', 'login_required', 'connecting', 'connected', 'reconnecting', 'error'],
					entity_category: 'diagnostic',
					value_template: '{{ value_json.state }}',
					json_attributes_topic: BRIDGE_STATE,
					json_attributes_template: '{{ {"detail": value_json.detail, "account": value_json.account} | tojson }}',
					...s,
				},
				steam_presence_friends_online: {
					platform: 'sensor',
					unique_id: 'steam_presence_friends_online',
					name: 'Friends online',
					icon: 'mdi:account-multiple',
					state_class: 'measurement',
					value_template: '{{ value_json.friendsOnline }}',
					...s,
				},
				steam_presence_friends_playing: {
					platform: 'sensor',
					unique_id: 'steam_presence_friends_playing',
					name: 'Friends in game',
					icon: 'mdi:gamepad-variant',
					state_class: 'measurement',
					value_template: '{{ value_json.friendsPlaying }}',
					...s,
				},
			},
		});
	}

	_publishBridge() {
		const s = this.steam.summary();
		this._pub(BRIDGE_STATE, {
			state: s.state,
			detail: s.detail,
			account: s.account,
			friendsTotal: s.friendsTotal,
			friendsOnline: s.friendsOnline,
			friendsPlaying: s.friendsPlaying,
		});
		this._pub(STEAM_AVAIL, s.state === 'connected' ? 'online' : 'offline');
	}

	// ---------- friend devices ----------

	_friendDiscovery(rec) {
		const id = rec.steam_id;
		const stateTopic = `${PREFIX}/friend/${id}/state`;
		return {
			device: {
				identifiers: [`steam_presence_${id}`],
				name: rec.name,
				manufacturer: 'Steam',
				model: 'Steam friend',
				configuration_url: rec.profile_url,
				via_device: 'steam_presence_bridge',
			},
			origin: ORIGIN,
			state_topic: stateTopic,
			...AVAILABILITY,
			components: {
				[`steam_${id}_status`]: {
					platform: 'sensor',
					unique_id: `steam_${id}_status`,
					name: 'Status',
					device_class: 'enum',
					options: STATUS_OPTIONS,
					value_template: '{{ value_json.status }}',
					json_attributes_topic: stateTopic,
					json_attributes_template:
						'{{ {"steam_id": value_json.steam_id, "persona_name": value_json.persona_name, "nickname": value_json.nickname, "avatar": value_json.avatar, "profile_url": value_json.profile_url, "last_online": value_json.last_online, "sessions": value_json.sessions} | tojson }}',
					...(rec.avatar ? { entity_picture: rec.avatar } : { icon: 'mdi:account' }),
				},
				[`steam_${id}_game`]: {
					platform: 'sensor',
					unique_id: `steam_${id}_game`,
					name: 'Game',
					icon: 'mdi:gamepad-variant-outline',
					value_template: "{{ value_json.game if value_json.playing else 'Not playing' }}",
					json_attributes_topic: stateTopic,
					json_attributes_template:
						'{{ {"app_id": value_json.app_id, "rich_presence": value_json.rich_presence, "rich_presence_raw": value_json.rich_presence_raw, "game_server": value_json.game_server, "game_image": value_json.game_image} | tojson }}',
				},
				[`steam_${id}_playing`]: {
					platform: 'binary_sensor',
					unique_id: `steam_${id}_playing`,
					name: 'Playing',
					icon: 'mdi:controller',
					value_template: "{{ 'ON' if value_json.playing else 'OFF' }}",
				},
			},
		};
	}

	_publishFriend(rec) {
		if (!this.client || !this.client.connected) return;
		const id = rec.steam_id;
		const signature = `${rec.name}|${rec.avatar}`;
		if (this.discovered.get(id) !== signature) {
			this._pub(`${DISCOVERY}/device/steam_presence_${id}/config`, this._friendDiscovery(rec));
			this.discovered.set(id, signature);
			if (!this.known.has(id)) {
				this.known.add(id);
				store.write('published_friends.json', [...this.known]);
			}
		}
		this._pub(`${PREFIX}/friend/${id}/state`, rec);
		log.debug(`${rec.name}: ${rec.status}${rec.playing ? `, playing ${rec.game}` : ''}`);
	}

	_removeFriend(id) {
		if (!this.client || !this.client.connected) return;
		// An empty retained payload deletes the device and clears the retained state.
		this._pub(`${DISCOVERY}/device/steam_presence_${id}/config`, '');
		this._pub(`${PREFIX}/friend/${id}/state`, '');
		this.discovered.delete(id);
		this.known.delete(id);
		store.write('published_friends.json', [...this.known]);
	}

	// Remove devices published on a previous run for people who are no longer friends.
	// Only runs once Steam has delivered the full friends list.
	_cleanupStale() {
		if (this._cleanupWaiting) return;
		const run = () => {
			if (this.steam.state !== 'connected') return;
			this.steam.off('change', run);
			this._cleanupWaiting = false;
			for (const id of [...this.known]) {
				if (!this.steam.friends.has(id)) {
					log.info(`Removing stale Home Assistant device for ${id}.`);
					this._removeFriend(id);
				}
			}
		};
		this._cleanupWaiting = true;
		this.steam.on('change', run);
		run();
	}
}

module.exports = { HomeAssistantPublisher };
