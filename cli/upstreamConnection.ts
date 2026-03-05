/**
 * Upstream Connection — Client→Server WebSocket
 *
 * Connects to the pixel-agents-server /api endpoint.
 * Sends hello on connect, queues messages while disconnected,
 * auto-reconnects with exponential backoff.
 */

import WebSocket from 'ws';
import type { RelayMessage } from './relayProtocol.js';

const MAX_QUEUE_SIZE = 1000;
const MIN_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 30000;

export interface UpstreamConnectionOptions {
	serverUrl: string;
	userId: string;
	displayName: string;
	token?: string;
	onReconnect?: () => void;
}

export class UpstreamConnection {
	private ws: WebSocket | null = null;
	private queue: string[] = [];
	private reconnectMs = MIN_RECONNECT_MS;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private disposed = false;

	constructor(private readonly opts: UpstreamConnectionOptions) {
		this.connect();
	}

	private connect(): void {
		if (this.disposed) return;

		const url = this.opts.serverUrl.replace(/\/$/, '') + '/api';
		console.log(`[Client] Connecting to ${url}...`);

		const ws = new WebSocket(url);
		this.ws = ws;

		ws.on('open', () => {
			console.log('[Client] Connected to server');
			this.reconnectMs = MIN_RECONNECT_MS;

			// Send hello
			const hello: RelayMessage = {
				type: 'hello',
				userId: this.opts.userId,
				displayName: this.opts.displayName,
				token: this.opts.token,
			};
			ws.send(JSON.stringify(hello));

			// Flush queue
			for (const msg of this.queue) {
				ws.send(msg);
			}
			this.queue = [];

			// Notify for resync
			this.opts.onReconnect?.();
		});

		ws.on('close', () => {
			console.log('[Client] Disconnected from server');
			this.ws = null;
			this.scheduleReconnect();
		});

		ws.on('error', (err) => {
			console.error('[Client] WebSocket error:', err.message);
			// close event will fire after error, triggering reconnect
		});
	}

	private scheduleReconnect(): void {
		if (this.disposed) return;
		if (this.reconnectTimer) return;

		console.log(`[Client] Reconnecting in ${this.reconnectMs}ms...`);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, this.reconnectMs);

		// Exponential backoff
		this.reconnectMs = Math.min(this.reconnectMs * 2, MAX_RECONNECT_MS);
	}

	publish(msg: RelayMessage): void {
		const json = JSON.stringify(msg);

		if (this.ws && this.ws.readyState === WebSocket.OPEN) {
			this.ws.send(json);
		} else {
			// Queue while disconnected (bounded)
			if (this.queue.length < MAX_QUEUE_SIZE) {
				this.queue.push(json);
			}
		}
	}

	dispose(): void {
		this.disposed = true;
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.ws) {
			this.ws.close();
			this.ws = null;
		}
		this.queue = [];
	}
}
