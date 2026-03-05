/**
 * Relay Protocol — Wire types for client↔server communication
 *
 * Defines all messages sent between pixel-agents-client and pixel-agents-server
 * over the /api WebSocket endpoint.
 */

// ── Client → Server messages ────────────────────────────────

/** Sent by client immediately on connect for auth + identification */
export interface HelloMessage {
	type: 'hello';
	userId: string;
	displayName: string;
	token?: string;
}

/** New JSONL session detected on the client machine */
export interface RelayAgentCreated {
	type: 'relay:agentCreated';
	localId: number;
	folderName: string;
}

/** Session went stale or client shutting down */
export interface RelayAgentClosed {
	type: 'relay:agentClosed';
	localId: number;
}

/** Tool started (from transcriptParser) */
export interface RelayAgentToolStart {
	type: 'relay:agentToolStart';
	localId: number;
	toolId: string;
	status: string;
}

/** Tool completed */
export interface RelayAgentToolDone {
	type: 'relay:agentToolDone';
	localId: number;
	toolId: string;
}

/** All tools cleared (turn end) */
export interface RelayAgentToolClear {
	type: 'relay:agentToolClear';
	localId: number;
}

/** Agent waiting/active status */
export interface RelayAgentStatus {
	type: 'relay:agentStatus';
	localId: number;
	status: 'waiting' | 'active';
}

/** Permission bubble triggered */
export interface RelayAgentToolPermission {
	type: 'relay:agentToolPermission';
	localId: number;
}

/** Permission bubble cleared */
export interface RelayAgentToolPermissionClear {
	type: 'relay:agentToolPermissionClear';
	localId: number;
}

/** Sub-agent tool started */
export interface RelaySubagentToolStart {
	type: 'relay:subagentToolStart';
	localId: number;
	parentToolId: string;
	toolId: string;
	status: string;
}

/** Sub-agent tool done */
export interface RelaySubagentToolDone {
	type: 'relay:subagentToolDone';
	localId: number;
	parentToolId: string;
	toolId: string;
}

/** Sub-agent tool clear */
export interface RelaySubagentToolClear {
	type: 'relay:subagentToolClear';
	localId: number;
	parentToolId: string;
}

/** Sub-agent permission */
export interface RelaySubagentToolPermission {
	type: 'relay:subagentToolPermission';
	localId: number;
	parentToolId: string;
}

/** Union of all client → server relay messages */
export type RelayMessage =
	| HelloMessage
	| RelayAgentCreated
	| RelayAgentClosed
	| RelayAgentToolStart
	| RelayAgentToolDone
	| RelayAgentToolClear
	| RelayAgentStatus
	| RelayAgentToolPermission
	| RelayAgentToolPermissionClear
	| RelaySubagentToolStart
	| RelaySubagentToolDone
	| RelaySubagentToolClear
	| RelaySubagentToolPermission;
