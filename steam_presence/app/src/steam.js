'use strict';

// Headless Steam client: logs in with a saved refresh token (or a QR code the
// user scans with the Steam mobile app) and turns Steam's push-based persona
// updates into simple friend records.

const { EventEmitter } = require('events');
const crypto = require('crypto');
const SteamUser = require('steam-user');
const { LoginSession, EAuthTokenPlatformType } = require('steam-session');
const QRCode = require('qrcode');

const log = require('./log');
const store = require('./store');
const { config } = require('./config');

const { EPersonaState, EFriendRelationship, EResult } = SteamUser;

const STATUS_NAMES = {
	[EPersonaState.Offline]: 'offline',
	[EPersonaState.Online]: 'online',
	[EPersonaState.Busy]: 'busy',
	[EPersonaState.Away]: 'away',
	[EPersonaState.Snooze]: 'snooze',
	[EPersonaState.LookingToTrade]: 'looking_to_trade',
	[EPersonaState.LookingToPlay]: 'looking_to_play',
	[EPersonaState.Invisible]: 'offline', // invisible friends look offline to us anyway
};
const STATUS_OPTIONS = ['offline', 'online', 'busy', 'away', 'snooze', 'looking_to_trade', 'looking_to_play'];

const OWN_PERSONA = {
	invisible: EPersonaState.Invisible,
	online: EPersonaState.Online,
	away: EPersonaState.Away,
	busy: EPersonaState.Busy,
	snooze: EPersonaState.Snooze,
};

// These mean the saved refresh token is no longer usable and the user must sign in again.
const FATAL_TOKEN_RESULTS = new Set([
	EResult.InvalidPassword,
	EResult.AccessDenied,
	EResult.Expired,
	EResult.Revoked,
	EResult.InvalidSignature,
	EResult.AccountLogonDenied,
	EResult.AccountLoginDeniedNeedTwoFactor,
]);

const QR_LIFETIME_MS = 3 * 60 * 1000;

class SteamPresence extends EventEmitter {
	constructor() {
		super();
		this.state = 'starting';
		this.stateDetail = null;
		this.accountName = null;
		this.qr = null; // { url, dataUrl, expiresAt, scanned }
		this.friends = new Map(); // steamid64 -> record
		this.appNames = new Map(Object.entries(store.read('app_names.json', {})));
		this._pendingAppLookups = new Map();
		this._loginSession = null;
		this._retryTimer = null;
		this._retryDelay = 30_000;
		this._filter = config.friends.length ? new Set(config.friends) : null;

		const machine = store.read('machine.json', null) || { logonID: crypto.randomInt(1, 2 ** 31) };
		store.write('machine.json', machine);
		this._logonID = machine.logonID;

		this.client = new SteamUser({
			dataDirectory: null, // we persist what we need ourselves
			autoRelogin: true,
			renewRefreshTokens: true,
			language: 'english',
		});
		this._wireClient();
	}

	start() {
		const saved = store.read('auth.json', null);
		if (saved && saved.refreshToken) {
			this.accountName = saved.accountName || null;
			this._logOn(saved.refreshToken);
		} else {
			this._setState('login_required', 'Open the add-on web UI and scan the QR code with the Steam mobile app.');
			this.startQrLogin().catch((err) => log.error('Could not start QR login:', err.message));
		}
	}

	stop() {
		clearTimeout(this._retryTimer);
		this._cancelQr();
		try {
			this.client.logOff();
		} catch {
			/* not logged on */
		}
	}

	// ---------- QR login ----------

	async startQrLogin() {
		this._cancelQr();
		const session = new LoginSession(EAuthTokenPlatformType.SteamClient);
		session.loginTimeout = QR_LIFETIME_MS;
		this._loginSession = session;

		session.on('remoteInteraction', () => {
			if (this.qr) this.qr.scanned = true;
			log.info('QR code scanned, waiting for approval in the Steam mobile app...');
			this.emit('change');
		});
		session.on('authenticated', () => {
			log.info(`Signed in to Steam as ${session.accountName}.`);
			this.accountName = session.accountName;
			store.write('auth.json', { accountName: session.accountName, refreshToken: session.refreshToken });
			this._loginSession = null;
			this.qr = null;
			this._logOn(session.refreshToken);
		});
		session.on('timeout', () => {
			log.info('QR code expired. Open the web UI to get a new one.');
			this._loginSession = null;
			this.qr = null;
			this.emit('change');
		});
		session.on('error', (err) => {
			log.error('QR login failed:', err.message);
			this._loginSession = null;
			this.qr = null;
			this.stateDetail = `QR login failed: ${err.message}`;
			this.emit('change');
		});

		const { qrChallengeUrl } = await session.startWithQR();
		this.qr = {
			url: qrChallengeUrl,
			dataUrl: await QRCode.toDataURL(qrChallengeUrl, { margin: 1, width: 280 }),
			expiresAt: Date.now() + QR_LIFETIME_MS,
			scanned: false,
		};
		log.info('Sign-in required. Open the add-on web UI (or scan the code below) with the Steam mobile app:');
		log.info('\n' + textQr(qrChallengeUrl));
		this.emit('change');
	}

	_cancelQr() {
		if (this._loginSession) {
			this._loginSession.removeAllListeners();
			this._loginSession.on('error', () => {});
			this._loginSession.cancelLoginAttempt();
			this._loginSession = null;
		}
		this.qr = null;
	}

	async signOut() {
		log.info('Signing out and forgetting the saved Steam token.');
		clearTimeout(this._retryTimer);
		store.remove('auth.json');
		this.accountName = null;
		try {
			this.client.logOff();
		} catch {
			/* ignore */
		}
		this._dropAllFriends();
		this._setState('login_required', 'Signed out. Scan the QR code to sign in again.');
		await this.startQrLogin();
	}

	// ---------- Steam client ----------

	_logOn(refreshToken) {
		clearTimeout(this._retryTimer);
		this._setState('connecting', 'Connecting to Steam...');
		try {
			this.client.logOn({ refreshToken, logonID: this._logonID });
		} catch (err) {
			log.error('Saved Steam token is unusable:', err.message);
			store.remove('auth.json');
			this._setState('login_required', 'Saved sign-in was invalid. Scan the QR code to sign in again.');
			this.startQrLogin().catch((e) => log.error('Could not start QR login:', e.message));
		}
	}

	_wireClient() {
		const c = this.client;

		c.on('loggedOn', () => {
			this._retryDelay = 30_000;
			log.info(`Logged on to Steam (${c.steamID.getSteamID64()}). Setting own status to ${config.persona_state}.`);
			c.setPersona(OWN_PERSONA[config.persona_state] ?? EPersonaState.Invisible);
			this._setState('connecting', 'Logged on, loading friends...');
		});

		c.on('refreshToken', (token) => {
			log.debug('Steam issued a renewed refresh token; saving it.');
			store.write('auth.json', { accountName: this.accountName, refreshToken: token });
		});

		c.on('friendPersonasLoaded', () => {
			const ids = this._friendIds();
			log.info(`Friends list loaded: tracking ${ids.length} friend(s).`);
			// Forget anyone who is no longer a friend (or no longer selected).
			for (const sid of [...this.friends.keys()]) {
				if (!ids.includes(sid)) this._removeFriend(sid);
			}
			for (const sid of ids) {
				if (c.users[sid]) this._updateFriend(sid, c.users[sid]);
			}
			this._setState('connected', null);
		});

		c.on('user', (sid, persona) => {
			const id = sid.getSteamID64();
			if (!this._isTracked(id)) return;
			this._updateFriend(id, persona);
		});

		c.on('nickname', (sid) => {
			const id = sid.getSteamID64();
			if (this._isTracked(id) && c.users[id]) this._updateFriend(id, c.users[id]);
		});

		c.on('friendRelationship', (sid, relationship) => {
			const id = sid.getSteamID64();
			if (relationship === EFriendRelationship.Friend) {
				if (this._isTracked(id)) {
					log.info(`New friend ${id}; requesting their status.`);
					c.getPersonas([id]).catch(() => {});
				}
			} else if (this.friends.has(id)) {
				log.info(`${this.friends.get(id).name} is no longer a friend; removing.`);
				this._removeFriend(id);
			}
		});

		c.on('disconnected', (eresult, msg) => {
			log.warn(`Disconnected from Steam (${msg || eresult}). Reconnecting automatically...`);
			this._setState('reconnecting', `Disconnected: ${msg || eresult}`);
		});

		c.on('error', (err) => {
			const name = EResult[err.eresult] || err.message;
			if (FATAL_TOKEN_RESULTS.has(err.eresult)) {
				log.error(`Steam rejected the saved sign-in (${name}). A new QR sign-in is needed.`);
				store.remove('auth.json');
				this._dropAllFriends();
				this._setState('login_required', `Steam rejected the saved sign-in (${name}). Scan the QR code to sign in again.`);
				this.startQrLogin().catch((e) => log.error('Could not start QR login:', e.message));
				return;
			}

			const delay = this._retryDelay;
			this._retryDelay = Math.min(this._retryDelay * 2, 10 * 60_000);
			log.error(`Steam error: ${name}. Retrying in ${Math.round(delay / 1000)}s.`);
			this._setState('error', `Steam error: ${name}. Retrying in ${Math.round(delay / 1000)}s.`);
			this._retryTimer = setTimeout(() => {
				const saved = store.read('auth.json', null);
				if (saved && saved.refreshToken) this._logOn(saved.refreshToken);
			}, delay);
		});
	}

	_friendIds() {
		const ids = Object.keys(this.client.myFriends || {}).filter(
			(id) => this.client.myFriends[id] === EFriendRelationship.Friend
		);
		return this._filter ? ids.filter((id) => this._filter.has(id)) : ids;
	}

	_isTracked(id) {
		if (this.client.myFriends?.[id] !== EFriendRelationship.Friend) return false;
		return !this._filter || this._filter.has(id);
	}

	_updateFriend(id, p) {
		const prev = this.friends.get(id);
		const nickname = this.client.myNicknames?.[id] || null;
		const personaName = p.player_name || prev?.persona_name || id;

		log.debug(
			`persona ${prev?.name || personaName} (${id}):`,
			JSON.stringify({
				persona_state: p.persona_state,
				game_played_app_id: p.game_played_app_id,
				gameid: p.gameid,
				game_name: p.game_name,
				sessions: p.online_session_instances,
				flags: p.persona_state_flags,
				rich_presence: (p.rich_presence || []).map((kv) => `${kv.key}=${kv.value}`),
			})
		);

		// Steam often sends partial updates; steam-user fills gaps from its cache, but that
		// cache is wiped on every reconnect. A field that is still null means "unknown", so
		// keep what we last knew instead of treating it as offline / not playing.
		const gameKnown = p.game_played_app_id != null || p.gameid != null || p.game_name != null;
		if (prev && !gameKnown) {
			const record = {
				...prev,
				name: nickname || personaName,
				persona_name: personaName,
				nickname,
				status: p.persona_state != null ? STATUS_NAMES[p.persona_state] || 'offline' : prev.status,
				sessions: p.online_session_instances ?? prev.sessions,
				last_online: toIso(p.last_seen_online) || prev.last_online,
			};
			this.friends.set(id, record);
			this.emit('friend', record, prev);
			return;
		}

		const appId = Number(p.game_played_app_id || 0);
		const nonSteamName = p.game_name || null;
		const inGame = appId > 0 || !!nonSteamName || String(p.gameid ?? '0') !== '0';

		const rpKv = {};
		for (const kv of p.rich_presence || []) rpKv[kv.key] = kv.value;

		let avatar = prev?.avatar || null;
		if (p.avatar_hash) {
			let hash = Buffer.from(p.avatar_hash).toString('hex');
			if (/^0+$/.test(hash)) hash = 'fef49e7fa7e1997310d705b2a6158ff8dc1cdfeb';
			avatar = `https://avatars.steamstatic.com/${hash}_full.jpg`;
		}

		const record = {
			steam_id: id,
			name: nickname || personaName,
			persona_name: personaName,
			nickname,
			status: p.persona_state != null ? STATUS_NAMES[p.persona_state] || 'offline' : prev?.status || 'offline',
			sessions: p.online_session_instances ?? prev?.sessions ?? null,
			playing: !!inGame,
			game: null,
			app_id: appId || null,
			rich_presence: inGame ? p.rich_presence_string || rpKv.status || null : null,
			rich_presence_raw: inGame ? rpKv : {},
			game_server: inGame && p.game_server_ip ? `${ipToString(p.game_server_ip)}:${p.game_server_port}` : null,
			game_image: appId ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg` : null,
			avatar,
			profile_url: `https://steamcommunity.com/profiles/${id}`,
			last_online: toIso(p.last_seen_online) || prev?.last_online || null,
		};

		// A same-game update without rich presence keeps the last known rich presence.
		if (inGame && prev?.playing && prev.app_id === record.app_id && !Object.keys(rpKv).length) {
			record.rich_presence = prev.rich_presence;
			record.rich_presence_raw = prev.rich_presence_raw;
		}

		if (inGame) {
			record.game = nonSteamName || (appId ? this.appNames.get(String(appId)) : null) || (appId ? `App ${appId}` : 'Unknown game');
			if (appId && !this.appNames.has(String(appId))) this._lookupAppName(appId, id);
		}

		this.friends.set(id, record);
		this.emit('friend', record, prev);
	}

	_lookupAppName(appId, friendId) {
		const key = String(appId);
		if (this._pendingAppLookups.has(key)) return;
		const p = this.client
			.getProductInfo([appId], [], false)
			.then(({ apps }) => {
				const name = apps?.[appId]?.appinfo?.common?.name;
				if (!name) return;
				this.appNames.set(key, name);
				store.write('app_names.json', Object.fromEntries(this.appNames));
				// Re-emit any friend currently in this app so the name replaces "App 123".
				for (const [id, rec] of this.friends) {
					if (rec.app_id === appId && this.client.users[id]) this._updateFriend(id, this.client.users[id]);
				}
			})
			.catch((err) => log.debug(`App name lookup for ${appId} failed: ${err.message}`))
			.finally(() => this._pendingAppLookups.delete(key));
		this._pendingAppLookups.set(key, p);
		log.debug(`Looking up name for app ${appId} (played by ${friendId}).`);
	}

	_removeFriend(id) {
		const rec = this.friends.get(id);
		this.friends.delete(id);
		this.emit('friendRemoved', id, rec);
	}

	// Forget friend state without deleting their Home Assistant devices; the
	// entities just go unavailable until we are signed in again.
	_dropAllFriends() {
		this.friends.clear();
	}

	_setState(state, detail) {
		this.state = state;
		this.stateDetail = detail;
		this.emit('change');
	}

	summary() {
		const friends = [...this.friends.values()];
		return {
			state: this.state,
			detail: this.stateDetail,
			account: this.accountName,
			qr: this.qr && { dataUrl: this.qr.dataUrl, expiresAt: this.qr.expiresAt, scanned: this.qr.scanned },
			loginInProgress: !!this._loginSession,
			friendsTotal: friends.length,
			friendsOnline: friends.filter((f) => f.status !== 'offline').length,
			friendsPlaying: friends.filter((f) => f.playing).length,
		};
	}
}

// Plain-character QR (no ANSI colours) so it renders in Home Assistant's log viewer.
// Drawn for a dark background: light modules are blocks, dark modules are spaces.
function textQr(text) {
	const { modules } = QRCode.create(text, { errorCorrectionLevel: 'L' });
	const size = modules.size;
	const quiet = 2;
	const dark = (x, y) => x >= 0 && y >= 0 && x < size && y < size && modules.get(y, x);
	const lines = [];
	for (let y = -quiet; y < size + quiet; y += 2) {
		let line = '';
		for (let x = -quiet; x < size + quiet; x++) {
			const top = !dark(x, y);
			const bottom = !dark(x, y + 1);
			line += top && bottom ? '\u2588' : top ? '\u2580' : bottom ? '\u2584' : ' ';
		}
		lines.push(line);
	}
	return lines.join('\n');
}

function ipToString(n) {
	n = Number(n) >>> 0;
	return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function toIso(d) {
	if (!d) return null;
	const date = d instanceof Date ? d : new Date(d);
	return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date.toISOString();
}

module.exports = { SteamPresence, STATUS_OPTIONS };
