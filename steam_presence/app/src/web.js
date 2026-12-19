'use strict';

// Ingress web UI: shows the QR code to sign in, connection state and the live friends list.

const http = require('http');
const log = require('./log');
const { devMode, webPort, version } = require('./config');

// Home Assistant's ingress proxy is the only allowed client.
const INGRESS_IPS = new Set(['172.30.32.2', '::ffff:172.30.32.2']);

function startWebServer(steam) {
	const server = http.createServer(async (req, res) => {
		if (!devMode && !INGRESS_IPS.has(req.socket.remoteAddress)) {
			res.writeHead(403).end('Forbidden');
			return;
		}
		const url = new URL(req.url, 'http://localhost');
		try {
			if (req.method === 'GET' && url.pathname === '/') {
				return send(res, 200, PAGE, 'text/html; charset=utf-8');
			}
			if (req.method === 'GET' && url.pathname === '/api/state') {
				const friends = [...steam.friends.values()].sort(friendOrder);
				return send(res, 200, JSON.stringify({ ...steam.summary(), friends, version }), 'application/json');
			}
			if (req.method === 'POST' && url.pathname === '/api/login/qr') {
				if (steam.state !== 'login_required') return send(res, 409, '{"error":"Already signed in"}', 'application/json');
				await steam.startQrLogin();
				return send(res, 200, '{}', 'application/json');
			}
			if (req.method === 'POST' && url.pathname === '/api/logout') {
				await steam.signOut();
				return send(res, 200, '{}', 'application/json');
			}
			send(res, 404, 'Not found', 'text/plain');
		} catch (err) {
			log.error('Web UI request failed:', err.message);
			send(res, 500, JSON.stringify({ error: err.message }), 'application/json');
		}
	});
	server.listen(webPort, () => log.info(`Web UI listening on port ${webPort}.`));
	return server;
}

const STATUS_RANK = { looking_to_play: 0, online: 1, looking_to_trade: 1, busy: 2, away: 3, snooze: 4, offline: 5 };
function friendOrder(a, b) {
	return (
		Number(b.playing) - Number(a.playing) ||
		(STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) ||
		a.name.localeCompare(b.name)
	);
}

function send(res, code, body, type) {
	res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
	res.end(body);
}

// All URLs are relative so they work behind the ingress path prefix.
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Steam Presence</title>
<style>
	:root { color-scheme: light dark; --bg:#f5f6f8; --card:#fff; --text:#1b1f24; --muted:#6b7280; --line:#e5e7eb;
		--online:#1f9d55; --game:#4f7cff; --away:#d69e2e; --off:#9ca3af; --err:#dc2626; }
	@media (prefers-color-scheme: dark) { :root { --bg:#111418; --card:#1b2027; --text:#e6e8eb; --muted:#9aa3ae; --line:#2a313a; } }
	* { box-sizing: border-box; }
	body { margin:0; font:15px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background:var(--bg); color:var(--text); }
	main { max-width: 760px; margin: 0 auto; padding: 24px 16px 48px; }
	h1 { font-size: 20px; margin: 0 0 16px; display:flex; align-items:center; gap:10px; }
	.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px 18px; margin-bottom:16px; }
	.row { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
	.pill { font-size:12px; font-weight:600; padding:3px 10px; border-radius:999px; background:var(--line); }
	.pill.connected { background:color-mix(in srgb, var(--online) 18%, transparent); color:var(--online); }
	.pill.login_required, .pill.error { background:color-mix(in srgb, var(--err) 15%, transparent); color:var(--err); }
	.muted { color:var(--muted); font-size:13px; }
	button { font:inherit; font-size:13px; padding:6px 12px; border-radius:8px; border:1px solid var(--line); background:var(--card); color:var(--text); cursor:pointer; }
	button:hover { border-color: var(--muted); }
	.spacer { flex:1; }
	.qr { display:flex; gap:20px; align-items:center; flex-wrap:wrap; }
	.qr img { width:220px; height:220px; border-radius:8px; background:#fff; padding:6px; }
	ol { margin:8px 0 0; padding-left:20px; }
	.stats { display:flex; gap:24px; }
	.stat b { display:block; font-size:22px; }
	.friend { display:flex; align-items:center; gap:12px; padding:10px 0; border-top:1px solid var(--line); }
	.friend:first-child { border-top:0; }
	.friend img { width:40px; height:40px; border-radius:6px; border:2px solid var(--off); object-fit:cover; }
	.friend.online img { border-color:var(--online); } .friend.away img, .friend.snooze img, .friend.busy img { border-color:var(--away); }
	.friend.playing img { border-color:var(--game); }
	.friend .name { font-weight:600; }
	.friend .sub { font-size:13px; color:var(--muted); }
	.friend.playing .sub { color:var(--game); }
	.friend.offline { opacity:.6; }
</style>
</head>
<body>
<main>
	<h1>Steam Presence <span class="muted" id="version"></span></h1>
	<div class="card">
		<div class="row">
			<span class="pill" id="state">…</span>
			<span id="account" class="muted"></span>
			<span class="spacer"></span>
			<button id="logout" hidden>Sign out</button>
		</div>
		<p class="muted" id="detail" hidden></p>
		<div id="login" hidden>
			<div class="qr">
				<img id="qr" alt="Steam sign-in QR code" hidden>
				<div>
					<b>Sign in with the Steam mobile app</b>
					<ol>
						<li>Open the Steam app on your phone.</li>
						<li>Tap the shield (Steam Guard) icon, then <i>Scan a QR code</i>.</li>
						<li>Scan this code and approve the sign-in.</li>
					</ol>
					<p class="muted" id="qrnote"></p>
					<button id="newqr" hidden>Get a new QR code</button>
				</div>
			</div>
		</div>
	</div>
	<div class="card" id="statsCard" hidden>
		<div class="stats">
			<div class="stat"><b id="sOnline">0</b><span class="muted">online</span></div>
			<div class="stat"><b id="sPlaying">0</b><span class="muted">in game</span></div>
			<div class="stat"><b id="sTotal">0</b><span class="muted">friends</span></div>
		</div>
	</div>
	<div class="card" id="friendsCard" hidden><div id="friends"></div></div>
</main>
<script>
const $ = (id) => document.getElementById(id);
const labels = { connected:'Connected', login_required:'Sign-in required', connecting:'Connecting', reconnecting:'Reconnecting', error:'Error', starting:'Starting' };
const statusText = { online:'Online', offline:'Offline', busy:'Busy', away:'Away', snooze:'Snooze', looking_to_trade:'Looking to trade', looking_to_play:'Looking to play' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function post(path) {
	const r = await fetch(path, { method: 'POST' });
	if (!r.ok) alert((await r.json().catch(() => ({}))).error || 'Request failed');
	refresh();
}
$('newqr').onclick = () => post('api/login/qr');
$('logout').onclick = () => confirm('Sign out of Steam and forget the saved sign-in?') && post('api/logout');

async function refresh() {
	let s;
	try { s = await (await fetch('api/state')).json(); } catch { return; }
	$('version').textContent = 'v' + s.version;
	const st = $('state'); st.textContent = labels[s.state] || s.state; st.className = 'pill ' + s.state;
	$('account').textContent = s.account ? 'as ' + s.account : '';
	$('detail').hidden = !s.detail; $('detail').textContent = s.detail || '';
	$('logout').hidden = !s.account;

	const needLogin = s.state === 'login_required';
	$('login').hidden = !needLogin;
	if (needLogin) {
		$('qr').hidden = !s.qr; if (s.qr) $('qr').src = s.qr.dataUrl;
		$('newqr').hidden = !!s.qr;
		$('qrnote').textContent = s.qr
			? (s.qr.scanned ? 'Scanned. Approve the sign-in on your phone…' : 'Code expires in ' + Math.max(0, Math.round((s.qr.expiresAt - Date.now()) / 1000)) + 's.')
			: (s.loginInProgress ? 'Preparing code…' : 'The QR code expired.');
	}

	const showFriends = s.friends.length > 0;
	$('statsCard').hidden = $('friendsCard').hidden = !showFriends;
	$('sOnline').textContent = s.friendsOnline; $('sPlaying').textContent = s.friendsPlaying; $('sTotal').textContent = s.friendsTotal;
	$('friends').innerHTML = s.friends.map((f) => {
		const sub = f.playing ? esc(f.game) + (f.rich_presence ? ' · ' + esc(f.rich_presence) : '') : esc(statusText[f.status] || f.status);
		const cls = ['friend', f.status, f.playing ? 'playing' : ''].join(' ');
		return '<div class="' + cls + '"><img src="' + esc(f.avatar || '') + '" alt="" loading="lazy" referrerpolicy="no-referrer">' +
			'<div><div class="name">' + esc(f.name) + (f.nickname ? ' <span class="muted">(' + esc(f.persona_name) + ')</span>' : '') + '</div>' +
			'<div class="sub">' + sub + '</div></div></div>';
	}).join('');
}
refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>`;

module.exports = { startWebServer };
