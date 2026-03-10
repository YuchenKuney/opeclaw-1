import { spawnSync } from "node:child_process";
import os from "node:os";

export type VoiceSidecarId = "buddy" | "cherry";

type VoiceSidecarDefinition = {
  id: VoiceSidecarId;
  displayName: string;
  launchAgentLabel: string;
  logPath: string;
};

export type RecoverVoiceSidecarResult = {
  ok: boolean;
  sidecar: VoiceSidecarId;
  displayName: string;
  detail: string;
  logTail: string[];
};

const DEFAULT_TAIL_LINES = 24;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_POLL_INTERVAL_MS = 750;

const VOICE_SIDECARS: Record<VoiceSidecarId, VoiceSidecarDefinition> = {
  cherry: {
    id: "cherry",
    displayName: "Cherry",
    launchAgentLabel: "com.cherry.realtime-voice",
    logPath: "/tmp/cherry_realtime_voice.log",
  },
  buddy: {
    id: "buddy",
    displayName: "Buddy",
    launchAgentLabel: "com.buddy.realtime-voice",
    logPath: "/tmp/buddy_realtime_voice.log",
  },
};

function safeTrim(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function splitTailLines(text: string, maxLines = DEFAULT_TAIL_LINES): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-maxLines);
}

function readLogTail(logPath: string, lines = DEFAULT_TAIL_LINES): string {
  const result = spawnSync("tail", ["-n", String(lines), logPath], {
    encoding: "utf8",
    timeout: 2000,
  });
  const stdout = safeTrim(result.stdout);
  if (stdout) {
    return stdout;
  }
  return safeTrim(result.stderr);
}

function summarizeSpawnFailure(result: ReturnType<typeof spawnSync>): string {
  if (result.error) {
    return result.error.message;
  }
  const stderr = safeTrim(result.stderr);
  if (stderr) {
    return stderr;
  }
  const stdout = safeTrim(result.stdout);
  if (stdout) {
    return stdout;
  }
  return `exit ${result.status ?? "unknown"}`;
}

function isRecoveryReady(beforeTail: string, currentTail: string): boolean {
  if (!currentTail || currentTail === beforeTail) {
    return false;
  }
  return (
    currentTail.includes("Started at:") &&
    currentTail.includes("Logged in as") &&
    currentTail.includes("Voice connection ready") &&
    currentTail.includes("Ready! Waiting for voice input...")
  );
}

function isRecoveryFailure(currentTail: string): boolean {
  if (!currentTail) {
    return false;
  }
  return (
    currentTail.includes("Failed to start:") ||
    currentTail.includes("Voice connect failed after") ||
    currentTail.includes("Voice rebuild failed after") ||
    currentTail.includes("Voice recover failed after") ||
    currentTail.includes("Missing required env var:")
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function recoverVoiceSidecar(
  sidecar: VoiceSidecarId,
  options?: {
    timeoutMs?: number;
    pollIntervalMs?: number;
    tailLines?: number;
  },
): Promise<RecoverVoiceSidecarResult> {
  const definition = VOICE_SIDECARS[sidecar];
  const tailLines = Math.max(8, options?.tailLines ?? DEFAULT_TAIL_LINES);
  if (os.platform() !== "darwin") {
    return {
      ok: false,
      sidecar,
      displayName: definition.displayName,
      detail: "Voice sidecar recovery is only supported on macOS launchd hosts.",
      logTail: [],
    };
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : 0;
  if (!Number.isInteger(uid) || uid < 0) {
    return {
      ok: false,
      sidecar,
      displayName: definition.displayName,
      detail: "Unable to resolve the current launchd user id.",
      logTail: splitTailLines(readLogTail(definition.logPath, tailLines)),
    };
  }

  const timeoutMs = Math.max(1000, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const pollIntervalMs = Math.max(0, options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS);
  const launchAgentTarget = `gui/${uid}/${definition.launchAgentLabel}`;
  const beforeTail = readLogTail(definition.logPath, tailLines);

  const restart = spawnSync("launchctl", ["kickstart", "-k", launchAgentTarget], {
    encoding: "utf8",
    timeout: 5000,
  });
  if (restart.status !== 0 || restart.error) {
    return {
      ok: false,
      sidecar,
      displayName: definition.displayName,
      detail: `launchctl kickstart failed for ${definition.launchAgentLabel}: ${summarizeSpawnFailure(restart)}`,
      logTail: splitTailLines(readLogTail(definition.logPath, tailLines), tailLines),
    };
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt <= timeoutMs) {
    const tail = readLogTail(definition.logPath, tailLines);
    if (isRecoveryReady(beforeTail, tail)) {
      return {
        ok: true,
        sidecar,
        displayName: definition.displayName,
        detail: `${definition.displayName} voice sidecar cold-restarted and is ready.`,
        logTail: splitTailLines(tail, tailLines),
      };
    }
    if (isRecoveryFailure(tail)) {
      return {
        ok: false,
        sidecar,
        displayName: definition.displayName,
        detail: `${definition.displayName} voice sidecar cold-restarted, but startup failed.`,
        logTail: splitTailLines(tail, tailLines),
      };
    }
    await sleep(pollIntervalMs);
  }

  const timeoutTail = readLogTail(definition.logPath, tailLines);
  return {
    ok: false,
    sidecar,
    displayName: definition.displayName,
    detail: `${definition.displayName} voice sidecar cold restart was triggered, but readiness was not confirmed within ${Math.ceil(timeoutMs / 1000)}s.`,
    logTail: splitTailLines(timeoutTail, tailLines),
  };
}
