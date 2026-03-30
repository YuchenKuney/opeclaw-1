import type { OpenClawConfig } from "../config/config.js";
import type { GatewayClient } from "../gateway/client.js";
import { createOperatorApprovalsGatewayClient } from "../gateway/operator-approvals-client.js";
import type { EventFrame } from "../gateway/protocol/index.js";
import { createSubsystemLogger } from "../logging/subsystem.js";
import type { ExecApprovalRequest, ExecApprovalResolved } from "./exec-approvals.js";

type PendingApprovalEntry<TPending> = {
  request: ExecApprovalRequest;
  entries: TPending[];
  timeoutId: NodeJS.Timeout | null;
};

export type ExecApprovalChannelRuntimeAdapter<TPending> = {
  label: string;
  clientDisplayName: string;
  cfg: OpenClawConfig;
  gatewayUrl?: string;
  isConfigured: () => boolean;
  shouldHandle: (request: ExecApprovalRequest) => boolean;
  deliverRequested: (request: ExecApprovalRequest) => Promise<TPending[]>;
  finalizeResolved: (params: {
    request: ExecApprovalRequest;
    resolved: ExecApprovalResolved;
    entries: TPending[];
  }) => Promise<void>;
  finalizeExpired?: (params: {
    request: ExecApprovalRequest;
    entries: TPending[];
  }) => Promise<void>;
  nowMs?: () => number;
};

export type ExecApprovalChannelRuntime = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  handleRequested: (request: ExecApprovalRequest) => Promise<void>;
  handleResolved: (resolved: ExecApprovalResolved) => Promise<void>;
  handleExpired: (approvalId: string) => Promise<void>;
  request: <T = unknown>(method: string, params: Record<string, unknown>) => Promise<T>;
};

export function createExecApprovalChannelRuntime<TPending>(
  adapter: ExecApprovalChannelRuntimeAdapter<TPending>,
): ExecApprovalChannelRuntime {
  const log = createSubsystemLogger(adapter.label);
  const nowMs = adapter.nowMs ?? Date.now;
  const pending = new Map<string, PendingApprovalEntry<TPending>>();
  let gatewayClient: GatewayClient | null = null;
  let started = false;

  const clearPendingEntry = (approvalId: string): PendingApprovalEntry<TPending> | null => {
    const entry = pending.get(approvalId);
    if (!entry) {
      return null;
    }
    pending.delete(approvalId);
    if (entry.timeoutId) {
      clearTimeout(entry.timeoutId);
    }
    return entry;
  };

  const handleExpired = async (approvalId: string): Promise<void> => {
    const entry = clearPendingEntry(approvalId);
    if (!entry) {
      return;
    }
    log.debug(`expired ${approvalId}`);
    await adapter.finalizeExpired?.({
      request: entry.request,
      entries: entry.entries,
    });
  };

  const handleRequested = async (request: ExecApprovalRequest): Promise<void> => {
    if (!adapter.shouldHandle(request)) {
      return;
    }

    log.debug(`received request ${request.id}`);
    const entries = await adapter.deliverRequested(request);
    if (!entries.length) {
      return;
    }

    const timeoutMs = Math.max(0, request.expiresAtMs - nowMs());
    const timeoutId = setTimeout(() => {
      void handleExpired(request.id);
    }, timeoutMs);
    timeoutId.unref?.();

    const existing = pending.get(request.id);
    if (existing?.timeoutId) {
      clearTimeout(existing.timeoutId);
    }
    pending.set(request.id, {
      request,
      entries,
      timeoutId,
    });
  };

  const handleResolved = async (resolved: ExecApprovalResolved): Promise<void> => {
    const entry = clearPendingEntry(resolved.id);
    if (!entry) {
      return;
    }
    log.debug(`resolved ${resolved.id} with ${resolved.decision}`);
    await adapter.finalizeResolved({
      request: entry.request,
      resolved,
      entries: entry.entries,
    });
  };

  const handleGatewayEvent = (evt: EventFrame): void => {
    if (evt.event === "exec.approval.requested") {
      void handleRequested(evt.payload as ExecApprovalRequest);
      return;
    }
    if (evt.event === "exec.approval.resolved") {
      void handleResolved(evt.payload as ExecApprovalResolved);
    }
  };

  return {
    async start(): Promise<void> {
      if (started) {
        return;
      }
      started = true;

      if (!adapter.isConfigured()) {
        log.debug("disabled");
        return;
      }

      gatewayClient = await createOperatorApprovalsGatewayClient({
        config: adapter.cfg,
        gatewayUrl: adapter.gatewayUrl,
        clientDisplayName: adapter.clientDisplayName,
        onEvent: handleGatewayEvent,
        onHelloOk: () => {
          log.debug("connected to gateway");
        },
        onConnectError: (err) => {
          log.error(`connect error: ${err.message}`);
        },
        onClose: (code, reason) => {
          log.debug(`gateway closed: ${code} ${reason}`);
        },
      });

      gatewayClient.start();
    },

    async stop(): Promise<void> {
      if (!started) {
        return;
      }
      started = false;
      for (const entry of pending.values()) {
        if (entry.timeoutId) {
          clearTimeout(entry.timeoutId);
        }
      }
      pending.clear();
      gatewayClient?.stop();
      gatewayClient = null;
      log.debug("stopped");
    },

    handleRequested,
    handleResolved,
    handleExpired,

    async request<T = unknown>(method: string, params: Record<string, unknown>): Promise<T> {
      if (!gatewayClient) {
        throw new Error(`${adapter.label}: gateway client not connected`);
      }
      return (await gatewayClient.request(method, params)) as T;
    },
  };
}
