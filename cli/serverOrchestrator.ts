/**
 * Server Orchestrator — Multi-user hub combining browser-facing and client-facing logic
 *
 * Browser-facing: reuses CliOrchestrator's asset loading, layout persistence, settings.
 * Client-facing: validates relay messages, maps localId → globalId, broadcasts to browsers.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { WebSocket } from 'ws';
import {
	loadFurnitureAssets,
	loadFloorTiles,
	loadWallTiles,
	loadCharacterSprites,
	loadDefaultLayout,
} from '../src/assetLoader.js';
import {
	readLayoutFromFile,
	writeLayoutToFile,
	watchLayoutFile,
} from '../src/layoutPersistence.js';
import type { LayoutWatcher } from '../src/layoutPersistence.js';
import { readSeats, writeSeats, readSettings, writeSettings } from './persistence.js';
import { AgentRegistry } from './agentRegistry.js';
import type { RelayMessage } from './relayProtocol.js';

export interface ServerOrchestratorOptions {
	distDir: string;
	token?: string;
}

export class ServerOrchestrator {
	private viewers = new Set<WebSocket>();
	private registry: AgentRegistry;
	private defaultLayout: Record<string, unknown> | null = null;
	private layoutWatcher: LayoutWatcher | null = null;
	private assetsReady = false;

	/** Broadcast to all browser viewers */
	private broadcast(msg: unknown): void {
		const json = JSON.stringify(msg);
		for (const ws of this.viewers) {
			if (ws.readyState === 1 /* OPEN */) {
				ws.send(json);
			}
		}
	}

	constructor(
		private readonly opts: ServerOrchestratorOptions,
		registry?: AgentRegistry,
	) {
		this.registry = registry || new AgentRegistry();
	}

	// ── Browser viewer handling ────────────────────────────────

	addViewer(ws: WebSocket): void {
		this.viewers.add(ws);
		ws.on('close', () => this.viewers.delete(ws));
		ws.on('message', (data) => {
			try {
				const msg = JSON.parse(data.toString());
				this.handleViewerMessage(msg);
			} catch { /* ignore malformed */ }
		});
	}

	private async handleViewerMessage(message: Record<string, unknown>): Promise<void> {
		switch (message.type) {
			case 'webviewReady':
				await this.onWebviewReady();
				break;

			case 'saveLayout':
				this.layoutWatcher?.markOwnWrite();
				writeLayoutToFile(message.layout as Record<string, unknown>);
				break;

			case 'saveAgentSeats':
				writeSeats(message.seats as Record<string, unknown>);
				break;

			case 'setSoundEnabled':
				writeSettings({ soundEnabled: message.enabled as boolean });
				break;

			case 'exportLayout': {
				const layout = readLayoutFromFile();
				if (layout) {
					this.broadcast({
						type: 'exportLayoutData',
						layout: JSON.stringify(layout, null, 2),
					});
				}
				break;
			}

			case 'importLayoutData': {
				const imported = message.layout as Record<string, unknown>;
				if (imported && imported.version === 1 && Array.isArray(imported.tiles)) {
					this.layoutWatcher?.markOwnWrite();
					writeLayoutToFile(imported);
					this.broadcast({ type: 'layoutLoaded', layout: imported });
				}
				break;
			}

			// No-ops for server mode
			case 'openClaude':
			case 'focusAgent':
			case 'closeAgent':
			case 'openSessionsFolder':
			case 'importLayout':
				break;
		}
	}

	private async onWebviewReady(): Promise<void> {
		const assetsRoot = this.opts.distDir;
		const assetsDir = path.join(assetsRoot, 'assets');

		// Load and send assets
		try {
			this.defaultLayout = loadDefaultLayout(assetsRoot);

			if (fs.existsSync(path.join(assetsDir, 'characters'))) {
				const charSprites = await loadCharacterSprites(assetsRoot);
				if (charSprites) {
					this.broadcast({
						type: 'characterSpritesLoaded',
						characters: charSprites.characters,
					});
				}
			}

			if (fs.existsSync(path.join(assetsDir, 'floors.png'))) {
				const floorTiles = await loadFloorTiles(assetsRoot);
				if (floorTiles) {
					this.broadcast({
						type: 'floorTilesLoaded',
						sprites: floorTiles.sprites,
					});
				}
			}

			if (fs.existsSync(path.join(assetsDir, 'walls.png'))) {
				const wallTiles = await loadWallTiles(assetsRoot);
				if (wallTiles) {
					this.broadcast({
						type: 'wallTilesLoaded',
						sprites: wallTiles.sprites,
					});
				}
			}

			const furnitureAssets = await loadFurnitureAssets(assetsRoot);
			if (furnitureAssets) {
				const spritesObj: Record<string, string[][]> = {};
				for (const [id, spriteData] of furnitureAssets.sprites) {
					spritesObj[id] = spriteData;
				}
				this.broadcast({
					type: 'furnitureAssetsLoaded',
					catalog: furnitureAssets.catalog,
					sprites: spritesObj,
				});
			}
		} catch (err) {
			console.error('[Server] Error loading assets:', err);
		}

		// Send settings
		const settings = readSettings();
		this.broadcast({ type: 'settingsLoaded', soundEnabled: settings.soundEnabled });

		// Send layout
		const layout = readLayoutFromFile() || this.defaultLayout;
		if (layout) {
			this.broadcast({ type: 'layoutLoaded', layout });
		}

		// Start layout watcher
		if (!this.layoutWatcher) {
			this.layoutWatcher = watchLayoutFile((updatedLayout) => {
				this.broadcast({ type: 'layoutLoaded', layout: updatedLayout });
			});
		}

		this.assetsReady = true;

		// Send existing agents from registry
		this.sendExistingAgents();
	}

	private sendExistingAgents(): void {
		const snapshot = this.registry.getAllAgentsSnapshot();
		const agentMeta = readSeats();

		this.broadcast({
			type: 'existingAgents',
			agents: snapshot.agents,
			agentMeta,
			folderNames: snapshot.folderNames,
		});

		// Re-send current tool states
		for (const tool of snapshot.activeTools) {
			this.broadcast({
				type: 'agentToolStart',
				id: tool.globalId,
				toolId: tool.toolId,
				status: tool.status,
			});
		}

		// Re-send waiting status
		for (const globalId of snapshot.waitingAgents) {
			this.broadcast({
				type: 'agentStatus',
				id: globalId,
				status: 'waiting',
			});
		}

		// Re-send permission status
		for (const globalId of snapshot.permissionAgents) {
			this.broadcast({
				type: 'agentToolPermission',
				id: globalId,
			});
		}
	}

	// ── Client (machine) handling ──────────────────────────────

	addClient(ws: WebSocket): void {
		let userId: string | null = null;

		ws.on('message', (data) => {
			try {
				const msg = JSON.parse(data.toString()) as RelayMessage;

				if (msg.type === 'hello') {
					// Validate token
					if (this.opts.token && msg.token !== this.opts.token) {
						console.log(`[Server] Client rejected: invalid token from ${msg.userId}`);
						ws.close(4001, 'Invalid token');
						return;
					}
					userId = msg.userId;
					this.registry.registerUser(msg.userId, msg.displayName, ws);
					console.log(`[Server] Client connected: ${msg.displayName} (${msg.userId})`);
					return;
				}

				if (!userId) {
					// Must send hello first
					ws.close(4002, 'Hello required');
					return;
				}

				this.handleRelayMessage(userId, msg);
			} catch { /* ignore malformed */ }
		});

		ws.on('close', () => {
			if (userId) {
				console.log(`[Server] Client disconnected: ${userId}`);
				const removedIds = this.registry.unregisterUser(userId);
				for (const globalId of removedIds) {
					this.broadcast({ type: 'agentClosed', id: globalId });
				}
			}
		});
	}

	private handleRelayMessage(userId: string, msg: RelayMessage): void {
		switch (msg.type) {
			case 'relay:agentCreated': {
				const globalId = this.registry.createAgent(userId, msg.localId, msg.folderName);
				if (globalId === null) return;
				const displayName = this.registry.getUserDisplayName(userId);
				this.broadcast({
					type: 'agentCreated',
					id: globalId,
					folderName: `${displayName} - ${msg.folderName}`,
				});
				break;
			}

			case 'relay:agentClosed': {
				const globalId = this.registry.removeAgent(userId, msg.localId);
				if (globalId === null) return;
				this.broadcast({ type: 'agentClosed', id: globalId });
				break;
			}

			case 'relay:agentToolStart': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateToolStart(globalId, msg.toolId, msg.status);
				this.broadcast({
					type: 'agentToolStart',
					id: globalId,
					toolId: msg.toolId,
					status: msg.status,
				});
				break;
			}

			case 'relay:agentToolDone': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateToolDone(globalId, msg.toolId);
				this.broadcast({
					type: 'agentToolDone',
					id: globalId,
					toolId: msg.toolId,
				});
				break;
			}

			case 'relay:agentToolClear': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateToolClear(globalId);
				this.broadcast({ type: 'agentToolsClear', id: globalId });
				break;
			}

			case 'relay:agentStatus': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateStatus(globalId, msg.status);
				this.broadcast({
					type: 'agentStatus',
					id: globalId,
					status: msg.status,
				});
				break;
			}

			case 'relay:agentToolPermission': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updatePermission(globalId, true);
				this.broadcast({
					type: 'agentToolPermission',
					id: globalId,
				});
				break;
			}

			case 'relay:agentToolPermissionClear': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updatePermission(globalId, false);
				this.broadcast({
					type: 'agentToolPermissionClear',
					id: globalId,
				});
				break;
			}

			case 'relay:subagentToolStart': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateSubagentToolStart(globalId, msg.parentToolId, msg.toolId, msg.status);
				this.broadcast({
					type: 'subagentToolStart',
					id: globalId,
					parentToolId: msg.parentToolId,
					toolId: msg.toolId,
					status: msg.status,
				});
				break;
			}

			case 'relay:subagentToolDone': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateSubagentToolDone(globalId, msg.parentToolId, msg.toolId);
				this.broadcast({
					type: 'subagentToolDone',
					id: globalId,
					parentToolId: msg.parentToolId,
					toolId: msg.toolId,
				});
				break;
			}

			case 'relay:subagentToolClear': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateSubagentToolClear(globalId, msg.parentToolId);
				this.broadcast({
					type: 'subagentClear',
					id: globalId,
					parentToolId: msg.parentToolId,
				});
				break;
			}

			case 'relay:subagentToolPermission': {
				const globalId = this.registry.getGlobalId(userId, msg.localId);
				if (globalId === null) return;
				this.registry.updateSubagentPermission(globalId, msg.parentToolId);
				this.broadcast({
					type: 'subagentToolPermission',
					id: globalId,
					parentToolId: msg.parentToolId,
				});
				break;
			}

			case 'hello':
				// Already handled in addClient
				break;
		}
	}

	dispose(): void {
		this.layoutWatcher?.dispose();
		this.layoutWatcher = null;

		for (const ws of this.viewers) {
			ws.close();
		}
		this.viewers.clear();
	}
}
