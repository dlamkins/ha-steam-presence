'use strict';

const { config } = require('./config');

const LEVELS = { debug: 10, info: 20, warning: 30, error: 40 };
const threshold = LEVELS[config.log_level] ?? LEVELS.info;

function write(level, args) {
	if (LEVELS[level] < threshold) return;
	const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
	const fn = level === 'error' ? console.error : level === 'warning' ? console.warn : console.log;
	fn(`[${ts}] ${level.toUpperCase().padEnd(7)}`, ...args);
}

module.exports = {
	debug: (...a) => write('debug', a),
	info: (...a) => write('info', a),
	warn: (...a) => write('warning', a),
	error: (...a) => write('error', a),
};
