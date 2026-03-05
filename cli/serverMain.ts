/**
 * Pixel Agents Server — Multi-user hub for shared pixel art office
 *
 * Serves the webview to browsers, accepts relay connections from
 * pixel-agents-client instances, and broadcasts agent events to all viewers.
 *
 * Usage: pixel-agents-server [--port <number>] [--token <secret>]
 */

import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import { ServerOrchestrator } from './serverOrchestrator.js';
import { AgentRegistry } from './agentRegistry.js';
import { createServer } from './server.js';

const DEFAULT_PORT = 7842;

interface ServerArgs {
	port: number;
	token?: string;
}

function parseArgs(): ServerArgs {
	const args = process.argv.slice(2);
	let port = DEFAULT_PORT;
	let token: string | undefined;

	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--port' && args[i + 1]) {
			port = parseInt(args[i + 1], 10);
			if (isNaN(port) || port < 1 || port > 65535) {
				console.error(`Invalid port: ${args[i + 1]}`);
				process.exit(1);
			}
			i++;
		} else if (args[i] === '--token' && args[i + 1]) {
			token = args[i + 1];
			i++;
		} else if (args[i] === '--help' || args[i] === '-h') {
			printUsage();
			process.exit(0);
		}
	}

	return { port, token };
}

function printUsage(): void {
	console.log(`
Usage: pixel-agents-server [--port <number>] [--token <secret>]

Options:
  --port <number>   Port to listen on (default: 7842)
  --token <secret>  Auth token that clients must provide
  --help, -h        Show this help message
`);
}

function resolveDistDir(): string {
	const distDir = path.dirname(__filename);
	const webviewDir = path.join(distDir, 'webview');
	const assetsDir = path.join(distDir, 'assets');

	if (!fs.existsSync(webviewDir)) {
		console.error(`Webview directory not found: ${webviewDir}`);
		console.error('Run "npm run build:webview" first.');
		process.exit(1);
	}

	if (!fs.existsSync(assetsDir)) {
		console.warn(`Assets directory not found: ${assetsDir}`);
		console.warn('Run "npm run build" to copy assets.');
	}

	return distDir;
}

function openBrowser(url: string): void {
	const platform = process.platform;
	let cmd: string;
	if (platform === 'darwin') {
		cmd = `open "${url}"`;
	} else if (platform === 'win32') {
		cmd = `start "${url}"`;
	} else {
		cmd = `xdg-open "${url}"`;
	}
	exec(cmd, (err) => {
		if (err) {
			console.log(`Open ${url} in your browser`);
		}
	});
}

function main(): void {
	const { port, token } = parseArgs();
	const distDir = resolveDistDir();
	const webviewDir = path.join(distDir, 'webview');

	const registry = new AgentRegistry();
	const orchestrator = new ServerOrchestrator({ distDir, token }, registry);

	const server = createServer(
		webviewDir,
		(ws) => orchestrator.addViewer(ws),
		(ws) => orchestrator.addClient(ws),
	);

	server.listen(port, () => {
		const url = `http://localhost:${port}`;
		console.log(`Pixel Agents Server running at ${url}`);
		if (token) {
			console.log('Auth token required for client connections');
		}
		console.log('Waiting for pixel-agents-client connections...');
		console.log('Press Ctrl+C to stop.\n');
		openBrowser(url);
	});

	// Graceful shutdown
	const shutdown = () => {
		console.log('\nShutting down...');
		orchestrator.dispose();
		server.close(() => {
			process.exit(0);
		});
		setTimeout(() => process.exit(0), 3000);
	};

	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

main();
