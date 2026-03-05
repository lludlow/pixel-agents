/**
 * Pixel Agents Client — Headless agent publisher for multi-user mode
 *
 * Scans for local Claude Code sessions and relays agent events to a
 * pixel-agents-server instance. No browser, no assets, no HTTP server.
 *
 * Usage: pixel-agents-client --server <url> --user <name> [--token <secret>]
 */

import { UpstreamConnection } from './upstreamConnection.js';
import { ClientOrchestrator } from './clientOrchestrator.js';

interface ClientArgs {
	serverUrl: string;
	userName: string;
	token?: string;
}

function parseArgs(): ClientArgs {
	const args = process.argv.slice(2);
	let serverUrl = '';
	let userName = '';
	let token: string | undefined;

	for (let i = 0; i < args.length; i++) {
		if (args[i] === '--server' && args[i + 1]) {
			serverUrl = args[i + 1];
			i++;
		} else if (args[i] === '--user' && args[i + 1]) {
			userName = args[i + 1];
			i++;
		} else if (args[i] === '--token' && args[i + 1]) {
			token = args[i + 1];
			i++;
		} else if (args[i] === '--help' || args[i] === '-h') {
			printUsage();
			process.exit(0);
		}
	}

	if (!serverUrl) {
		console.error('Error: --server <url> is required');
		printUsage();
		process.exit(1);
	}

	if (!userName) {
		console.error('Error: --user <name> is required');
		printUsage();
		process.exit(1);
	}

	return { serverUrl, userName, token };
}

function printUsage(): void {
	console.log(`
Usage: pixel-agents-client --server <url> --user <name> [--token <secret>]

Options:
  --server <url>    WebSocket URL of the pixel-agents-server (e.g., ws://localhost:7842)
  --user <name>     Your display name in the shared office
  --token <secret>  Auth token (must match server's --token)
  --help, -h        Show this help message
`);
}

function main(): void {
	const { serverUrl, userName, token } = parseArgs();

	console.log(`Pixel Agents Client`);
	console.log(`  User: ${userName}`);
	console.log(`  Server: ${serverUrl}`);
	console.log('');

	const upstream = new UpstreamConnection({
		serverUrl,
		userId: userName,
		displayName: userName,
		token,
	});

	const orchestrator = new ClientOrchestrator(upstream);
	orchestrator.start();

	// Graceful shutdown
	const shutdown = () => {
		console.log('\nShutting down...');
		orchestrator.dispose();
		upstream.dispose();
		process.exit(0);
	};

	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

main();
