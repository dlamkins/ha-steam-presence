'use strict';

const log = require('./log');
const { config, version } = require('./config');
const { SteamPresence } = require('./steam');
const { HomeAssistantPublisher } = require('./ha');
const { startWebServer } = require('./web');

async function main() {
	log.info(`Steam Friends Presence v${version} starting.`);
	log.debug('Options:', { ...config, mqtt_password: config.mqtt_password ? '***' : null });

	const steam = new SteamPresence();
	const publisher = new HomeAssistantPublisher(steam);
	const web = startWebServer(steam);

	await publisher.start();
	steam.start();

	let stopping = false;
	const shutdown = async (signal) => {
		if (stopping) return;
		stopping = true;
		log.info(`Received ${signal}, shutting down.`);
		steam.stop();
		web.close();
		await publisher.stop().catch(() => {});
		process.exit(0);
	};
	process.on('SIGTERM', () => shutdown('SIGTERM'));
	process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (err) => log.error('Unhandled rejection:', err?.stack || err));

main().catch((err) => {
	log.error('Fatal:', err?.stack || err);
	process.exit(1);
});
