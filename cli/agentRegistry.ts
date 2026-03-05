/**
 * Agent Registry — Server-side tracking of (userId, localId) → globalId
 *
 * Maintains per-agent state for late-joining browsers to receive
 * accurate existingAgents snapshots.
 */

import type { WebSocket } from 'ws';

export interface RegisteredAgent {
	globalId: number;
	userId: string;
	displayName: string;
	localId: number;
	folderName: string;
	activeTools: Map<string, string>; // toolId → status
	isWaiting: boolean;
	permissionSent: boolean;
	/** parentToolId → Map<toolId, status> */
	subagentTools: Map<string, Map<string, string>>;
	/** parentToolIds with permission sent */
	subagentPermissions: Set<string>;
}

interface RegisteredUser {
	userId: string;
	displayName: string;
	ws: WebSocket;
	/** localId → globalId */
	agents: Map<number, number>;
}

export class AgentRegistry {
	private nextGlobalId = 1;
	private users = new Map<string, RegisteredUser>();
	private agents = new Map<number, RegisteredAgent>();
	/** Reverse lookup: globalId → (userId, localId) */
	private globalIdToKey = new Map<number, { userId: string; localId: number }>();

	registerUser(userId: string, displayName: string, ws: WebSocket): void {
		// If user was already registered (reconnect), remove stale entry
		this.unregisterUser(userId);
		this.users.set(userId, { userId, displayName, ws, agents: new Map() });
	}

	/**
	 * Unregisters a user and returns the globalIds of all their agents
	 * (so the server can broadcast agentClosed for each).
	 */
	unregisterUser(userId: string): number[] {
		const user = this.users.get(userId);
		if (!user) return [];

		const removedGlobalIds: number[] = [];
		for (const globalId of user.agents.values()) {
			this.agents.delete(globalId);
			this.globalIdToKey.delete(globalId);
			removedGlobalIds.push(globalId);
		}
		this.users.delete(userId);
		return removedGlobalIds;
	}

	createAgent(userId: string, localId: number, folderName: string): number | null {
		const user = this.users.get(userId);
		if (!user) return null;

		// If this localId already has a globalId (reconnect resync), reuse it
		const existing = user.agents.get(localId);
		if (existing !== undefined) {
			// Update folder name in case it changed
			const agent = this.agents.get(existing);
			if (agent) agent.folderName = folderName;
			return existing;
		}

		const globalId = this.nextGlobalId++;
		user.agents.set(localId, globalId);
		this.globalIdToKey.set(globalId, { userId, localId });

		this.agents.set(globalId, {
			globalId,
			userId,
			displayName: user.displayName,
			localId,
			folderName,
			activeTools: new Map(),
			isWaiting: false,
			permissionSent: false,
			subagentTools: new Map(),
			subagentPermissions: new Set(),
		});

		return globalId;
	}

	removeAgent(userId: string, localId: number): number | null {
		const user = this.users.get(userId);
		if (!user) return null;

		const globalId = user.agents.get(localId);
		if (globalId === undefined) return null;

		user.agents.delete(localId);
		this.agents.delete(globalId);
		this.globalIdToKey.delete(globalId);
		return globalId;
	}

	getGlobalId(userId: string, localId: number): number | null {
		const user = this.users.get(userId);
		if (!user) return null;
		return user.agents.get(localId) ?? null;
	}

	getAgent(globalId: number): RegisteredAgent | undefined {
		return this.agents.get(globalId);
	}

	getUserDisplayName(userId: string): string {
		return this.users.get(userId)?.displayName || userId;
	}

	/**
	 * Returns snapshot for existingAgents message to new browsers.
	 */
	getAllAgentsSnapshot(): {
		agents: number[];
		folderNames: Record<number, string>;
		activeTools: Array<{ globalId: number; toolId: string; status: string }>;
		waitingAgents: number[];
		permissionAgents: number[];
	} {
		const agentIds: number[] = [];
		const folderNames: Record<number, string> = {};
		const activeTools: Array<{ globalId: number; toolId: string; status: string }> = [];
		const waitingAgents: number[] = [];
		const permissionAgents: number[] = [];

		for (const agent of this.agents.values()) {
			agentIds.push(agent.globalId);
			folderNames[agent.globalId] = `${agent.displayName} - ${agent.folderName}`;

			for (const [toolId, status] of agent.activeTools) {
				activeTools.push({ globalId: agent.globalId, toolId, status });
			}

			if (agent.isWaiting) waitingAgents.push(agent.globalId);
			if (agent.permissionSent) permissionAgents.push(agent.globalId);
		}

		return { agents: agentIds.sort((a, b) => a - b), folderNames, activeTools, waitingAgents, permissionAgents };
	}

	// ── State update methods (maintain snapshot accuracy) ──────

	updateToolStart(globalId: number, toolId: string, status: string): void {
		const agent = this.agents.get(globalId);
		if (agent) {
			agent.activeTools.set(toolId, status);
			agent.isWaiting = false;
		}
	}

	updateToolDone(globalId: number, toolId: string): void {
		const agent = this.agents.get(globalId);
		if (agent) {
			agent.activeTools.delete(toolId);
			// Clean up subagent tools for this parent
			agent.subagentTools.delete(toolId);
			agent.subagentPermissions.delete(toolId);
		}
	}

	updateToolClear(globalId: number): void {
		const agent = this.agents.get(globalId);
		if (agent) {
			agent.activeTools.clear();
			agent.subagentTools.clear();
			agent.subagentPermissions.clear();
		}
	}

	updateStatus(globalId: number, status: 'waiting' | 'active'): void {
		const agent = this.agents.get(globalId);
		if (agent) {
			agent.isWaiting = status === 'waiting';
			if (status === 'active') {
				agent.permissionSent = false;
			}
		}
	}

	updatePermission(globalId: number, sent: boolean): void {
		const agent = this.agents.get(globalId);
		if (agent) agent.permissionSent = sent;
	}

	updateSubagentToolStart(globalId: number, parentToolId: string, toolId: string, status: string): void {
		const agent = this.agents.get(globalId);
		if (!agent) return;
		let subTools = agent.subagentTools.get(parentToolId);
		if (!subTools) {
			subTools = new Map();
			agent.subagentTools.set(parentToolId, subTools);
		}
		subTools.set(toolId, status);
	}

	updateSubagentToolDone(globalId: number, parentToolId: string, toolId: string): void {
		const agent = this.agents.get(globalId);
		if (!agent) return;
		const subTools = agent.subagentTools.get(parentToolId);
		if (subTools) subTools.delete(toolId);
	}

	updateSubagentToolClear(globalId: number, parentToolId: string): void {
		const agent = this.agents.get(globalId);
		if (!agent) return;
		agent.subagentTools.delete(parentToolId);
		agent.subagentPermissions.delete(parentToolId);
	}

	updateSubagentPermission(globalId: number, parentToolId: string): void {
		const agent = this.agents.get(globalId);
		if (agent) agent.subagentPermissions.add(parentToolId);
	}
}
