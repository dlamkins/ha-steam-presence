'use strict';

// Tiny JSON-file persistence under the add-on's /data volume.

const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

fs.mkdirSync(DATA_DIR, { recursive: true });

function file(name) {
	return path.join(DATA_DIR, name);
}

function read(name, fallback) {
	try {
		return JSON.parse(fs.readFileSync(file(name), 'utf8'));
	} catch {
		return fallback;
	}
}

function write(name, value) {
	const target = file(name);
	const tmp = `${target}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
	fs.renameSync(tmp, target);
}

function remove(name) {
	try {
		fs.unlinkSync(file(name));
	} catch {
		/* already gone */
	}
}

module.exports = { read, write, remove };
