/**
 * HTTP + WebSocket Server for Pixel Agents CLI
 *
 * Serves static files from dist/webview/ and handles WebSocket connections.
 * /ws — browser viewers
 * /api — machine clients (optional, for multi-user mode)
 */

import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

const MIME_TYPES: Record<string, string> = {
	'.html': 'text/html',
	'.js': 'application/javascript',
	'.css': 'text/css',
	'.json': 'application/json',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.svg': 'image/svg+xml',
	'.ttf': 'font/ttf',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ico': 'image/x-icon',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
};

export function createServer(
	webviewDir: string,
	onViewerConnect: (ws: WebSocket) => void,
	onClientConnect?: (ws: WebSocket) => void,
): http.Server {
	const server = http.createServer((req, res) => {
		let urlPath = req.url?.split('?')[0] || '/';
		if (urlPath === '/') urlPath = '/index.html';

		const filePath = path.join(webviewDir, urlPath);

		// Prevent directory traversal
		if (!filePath.startsWith(webviewDir)) {
			res.writeHead(403);
			res.end('Forbidden');
			return;
		}

		fs.readFile(filePath, (err, data) => {
			if (err) {
				res.writeHead(404);
				res.end('Not Found');
				return;
			}

			const ext = path.extname(filePath).toLowerCase();
			const contentType = MIME_TYPES[ext] || 'application/octet-stream';
			res.writeHead(200, { 'Content-Type': contentType });
			res.end(data);
		});
	});

	// Use noServer mode for proper path-based routing of multiple WSS
	const viewerWss = new WebSocketServer({ noServer: true });
	viewerWss.on('connection', (ws) => {
		console.log('[Server] Browser viewer connected');
		onViewerConnect(ws);
		ws.on('close', () => {
			console.log('[Server] Browser viewer disconnected');
		});
	});

	let clientWss: WebSocketServer | null = null;
	if (onClientConnect) {
		clientWss = new WebSocketServer({ noServer: true });
		clientWss.on('connection', (ws) => {
			console.log('[Server] Machine client connected');
			onClientConnect(ws);
			ws.on('close', () => {
				console.log('[Server] Machine client disconnected');
			});
		});
	}

	server.on('upgrade', (request, socket, head) => {
		const pathname = request.url?.split('?')[0] || '/';

		if (pathname === '/ws') {
			viewerWss.handleUpgrade(request, socket, head, (ws) => {
				viewerWss.emit('connection', ws, request);
			});
		} else if (pathname === '/api' && clientWss) {
			clientWss.handleUpgrade(request, socket, head, (ws) => {
				clientWss.emit('connection', ws, request);
			});
		} else {
			socket.destroy();
		}
	});

	return server;
}
