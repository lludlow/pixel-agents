/**
 * Client Orchestrator — Headless agent scanner that publishes relay events upstream
 *
 * Stripped-down version of CliOrchestrator. Reuses sessionScanner, fileWatcher,
 * transcriptParser unchanged. Instead of broadcasting to browser WebSockets,
 * intercepts postMessage calls and translates them to relay protocol messages
 * sent to the upstream server.
 */

import * as fs from 'fs';
import type { AgentState } from '../src/types.js';
import type { UpstreamConnection } from './upstreamConnection.js';
import { startSessionScanner } from './sessionScanner.js';

const STALENESS_CHECK_INTERVAL_MS = 30000;
const STALENESS_THRESHOLD_MS = 60000;

export class ClientOrchestrator {
	private agents = new Map<number, AgentState>();
	private nextAgentId = { current: 1 };
	private knownJsonlFiles = new Set<string>();

	// Per-agent timers (same shape as CliOrchestrator)
	private fileWatchers = new Map<number, fs.FSWatcher>();
	private pollingTimers = new Map<number, ReturnType<typeof setInterval>>();
	private waitingTimers = new Map<number, ReturnType<typeof setTimeout>>();
	private permissionTimers = new Map<number, ReturnType<typeof setTimeout>>();

	private sessionScannerDispose: (() => void) | null = null;
	private stalenessTimer: ReturnType<typeof setInterval> | null = null;

	/** Webview shim — intercepts messages and publishes relay events */
	readonly webview: { postMessage(msg: unknown): void };

	constructor(private readonly upstream: UpstreamConnection) {
		this.webview = {
			postMessage: (msg: unknown) => {
				this.translateAndPublish(msg as Record<string, unknown>);
			},
		};

		// Set up reconnect handler to resync all active agents
		upstream['opts'].onReconnect = () => this.resyncAllAgents();
	}

	start(): void {
		// Start session scanner
		const scanner = startSessionScanner({
			agents: this.agents,
			nextAgentId: this.nextAgentId,
			knownJsonlFiles: this.knownJsonlFiles,
			fileWatchers: this.fileWatchers,
			pollingTimers: this.pollingTimers,
			waitingTimers: this.waitingTimers,
			permissionTimers: this.permissionTimers,
			webview: this.webview as never,
			onAgentCreated: (agentId, folderName) => {
				this.upstream.publish({
					type: 'relay:agentCreated',
					localId: agentId,
					folderName,
				});
			},
		});
		this.sessionScannerDispose = scanner.dispose;

		// Start staleness checker
		this.stalenessTimer = setInterval(() => this.checkStaleness(), STALENESS_CHECK_INTERVAL_MS);

		console.log('[Client] Watching for Claude Code sessions...');
	}

	private translateAndPublish(msg: Record<string, unknown>): void {
		const localId = msg.id as number;

		switch (msg.type) {
			case 'agentToolStart':
				this.upstream.publish({
					type: 'relay:agentToolStart',
					localId,
					toolId: msg.toolId as string,
					status: msg.status as string,
				});
				break;

			case 'agentToolDone':
				this.upstream.publish({
					type: 'relay:agentToolDone',
					localId,
					toolId: msg.toolId as string,
				});
				break;

			case 'agentToolsClear':
				this.upstream.publish({
					type: 'relay:agentToolClear',
					localId,
				});
				break;

			case 'agentStatus':
				this.upstream.publish({
					type: 'relay:agentStatus',
					localId,
					status: msg.status as 'waiting' | 'active',
				});
				break;

			case 'agentToolPermission':
				this.upstream.publish({
					type: 'relay:agentToolPermission',
					localId,
				});
				break;

			case 'agentToolPermissionClear':
				this.upstream.publish({
					type: 'relay:agentToolPermissionClear',
					localId,
				});
				break;

			case 'subagentToolStart':
				this.upstream.publish({
					type: 'relay:subagentToolStart',
					localId,
					parentToolId: msg.parentToolId as string,
					toolId: msg.toolId as string,
					status: msg.status as string,
				});
				break;

			case 'subagentToolDone':
				this.upstream.publish({
					type: 'relay:subagentToolDone',
					localId,
					parentToolId: msg.parentToolId as string,
					toolId: msg.toolId as string,
				});
				break;

			case 'subagentClear':
				this.upstream.publish({
					type: 'relay:subagentToolClear',
					localId,
					parentToolId: msg.parentToolId as string,
				});
				break;

			case 'subagentToolPermission':
				this.upstream.publish({
					type: 'relay:subagentToolPermission',
					localId,
					parentToolId: msg.parentToolId as string,
				});
				break;

			// No-ops: agentCreated is handled in onAgentCreated callback
			// Asset/layout/settings messages are irrelevant for client
			default:
				break;
		}
	}

	private checkStaleness(): void {
		const now = Date.now();
		for (const [agentId, agent] of this.agents) {
			try {
				const stat = fs.statSync(agent.jsonlFile);
				if (now - stat.mtimeMs > STALENESS_THRESHOLD_MS) {
					console.log(`[Client] Agent ${agentId} stale, removing`);
					this.removeAgent(agentId);
					this.upstream.publish({
						type: 'relay:agentClosed',
						localId: agentId,
					});
				}
			} catch {
				// File gone — remove agent
				console.log(`[Client] Agent ${agentId} file gone, removing`);
				this.removeAgent(agentId);
				this.upstream.publish({
					type: 'relay:agentClosed',
					localId: agentId,
				});
			}
		}
	}

	private removeAgent(agentId: number): void {
		const agent = this.agents.get(agentId);
		if (!agent) return;

		// Clean up timers
		const watcher = this.fileWatchers.get(agentId);
		if (watcher) { watcher.close(); this.fileWatchers.delete(agentId); }

		const polling = this.pollingTimers.get(agentId);
		if (polling) { clearInterval(polling); this.pollingTimers.delete(agentId); }

		const waiting = this.waitingTimers.get(agentId);
		if (waiting) { clearTimeout(waiting); this.waitingTimers.delete(agentId); }

		const permission = this.permissionTimers.get(agentId);
		if (permission) { clearTimeout(permission); this.permissionTimers.delete(agentId); }

		try { fs.unwatchFile(agent.jsonlFile); } catch { /* ignore */ }
		this.agents.delete(agentId);
	}

	private resyncAllAgents(): void {
		for (const [agentId, agent] of this.agents) {
			this.upstream.publish({
				type: 'relay:agentCreated',
				localId: agentId,
				folderName: agent.folderName || 'unknown',
			});

			// Resend current tool states
			for (const [toolId, status] of agent.activeToolStatuses) {
				this.upstream.publish({
					type: 'relay:agentToolStart',
					localId: agentId,
					toolId,
					status,
				});
			}

			if (agent.isWaiting) {
				this.upstream.publish({
					type: 'relay:agentStatus',
					localId: agentId,
					status: 'waiting',
				});
			}

			if (agent.permissionSent) {
				this.upstream.publish({
					type: 'relay:agentToolPermission',
					localId: agentId,
				});
			}
		}
	}

	dispose(): void {
		// Send agentClosed for all active agents
		for (const agentId of this.agents.keys()) {
			this.upstream.publish({
				type: 'relay:agentClosed',
				localId: agentId,
			});
		}

		this.sessionScannerDispose?.();
		this.sessionScannerDispose = null;

		if (this.stalenessTimer) {
			clearInterval(this.stalenessTimer);
			this.stalenessTimer = null;
		}

		// Clean up all agent timers
		for (const w of this.fileWatchers.values()) w.close();
		this.fileWatchers.clear();
		for (const t of this.pollingTimers.values()) clearInterval(t);
		this.pollingTimers.clear();
		for (const t of this.waitingTimers.values()) clearTimeout(t);
		this.waitingTimers.clear();
		for (const t of this.permissionTimers.values()) clearTimeout(t);
		this.permissionTimers.clear();

		for (const agent of this.agents.values()) {
			try { fs.unwatchFile(agent.jsonlFile); } catch { /* ignore */ }
		}
	}
}
