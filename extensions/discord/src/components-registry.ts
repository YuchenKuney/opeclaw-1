import fs from "node:fs";
import path from "node:path";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";
import type { DiscordComponentEntry, DiscordModalEntry } from "./components.js";

const DEFAULT_COMPONENT_TTL_MS = 24 * 60 * 60 * 1000;
const DISCORD_COMPONENT_REGISTRY_STATE_KEY = "__openclawDiscordComponentRegistryState";

type DiscordComponentRegistryBucket = "entries" | "modals";

type DiscordComponentRegistryState = {
  componentEntries: Map<string, DiscordComponentEntry>;
  modalEntries: Map<string, DiscordModalEntry>;
};

function createDiscordComponentRegistryState(): DiscordComponentRegistryState {
  return {
    componentEntries: new Map<string, DiscordComponentEntry>(),
    modalEntries: new Map<string, DiscordModalEntry>(),
  };
}

function resolveDiscordComponentRegistryState(): DiscordComponentRegistryState {
  const runtimeGlobal = globalThis as typeof globalThis & {
    [DISCORD_COMPONENT_REGISTRY_STATE_KEY]?: DiscordComponentRegistryState;
  };
  if (!runtimeGlobal[DISCORD_COMPONENT_REGISTRY_STATE_KEY]) {
    runtimeGlobal[DISCORD_COMPONENT_REGISTRY_STATE_KEY] = createDiscordComponentRegistryState();
  }
  return runtimeGlobal[DISCORD_COMPONENT_REGISTRY_STATE_KEY];
}

const REGISTRY_STATE = resolveDiscordComponentRegistryState();
const componentEntries = REGISTRY_STATE.componentEntries;
const modalEntries = REGISTRY_STATE.modalEntries;

function isExpired(entry: { expiresAt?: number }, now: number) {
  return typeof entry.expiresAt === "number" && entry.expiresAt <= now;
}

function normalizeEntryTimestamps<T extends { createdAt?: number; expiresAt?: number }>(
  entry: T,
  now: number,
  ttlMs: number,
): T {
  const createdAt = entry.createdAt ?? now;
  const expiresAt = entry.expiresAt ?? createdAt + ttlMs;
  return { ...entry, createdAt, expiresAt };
}

function shouldPersistDiscordComponentEntries(env: NodeJS.ProcessEnv = process.env): boolean {
  const explicitStateDir = env.OPENCLAW_STATE_DIR?.trim() || env.CLAWDBOT_STATE_DIR?.trim();
  if (explicitStateDir) {
    return true;
  }
  return !(env.VITEST || env.NODE_ENV === "test");
}

function resolveDiscordComponentRegistryPath(
  bucket: DiscordComponentRegistryBucket,
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(
    resolveStateDir(env),
    "discord",
    "component-registry",
    bucket,
    `${encodeURIComponent(id)}.json`,
  );
}

function readPersistedRegistryEntry<T extends { id: string }>(
  bucket: DiscordComponentRegistryBucket,
  id: string,
): T | null {
  if (!shouldPersistDiscordComponentEntries()) {
    return null;
  }
  const filePath = resolveDiscordComponentRegistryPath(bucket, id);
  try {
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as T;
    if (!parsed || typeof parsed !== "object" || parsed.id !== id) {
      fs.rmSync(filePath, { force: true });
      return null;
    }
    return parsed;
  } catch {
    try {
      fs.rmSync(filePath, { force: true });
    } catch {
      // best-effort
    }
    return null;
  }
}

function writePersistedRegistryEntry<T extends { id: string }>(
  bucket: DiscordComponentRegistryBucket,
  entry: T,
): void {
  if (!shouldPersistDiscordComponentEntries()) {
    return;
  }
  const filePath = resolveDiscordComponentRegistryPath(bucket, entry.id);
  const dirPath = path.dirname(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  const payload = `${JSON.stringify(entry, null, 2)}\n`;
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }
  try {
    fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(tmpPath, 0o600);
    } catch {
      // best-effort
    }
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // best-effort
    }
  } finally {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // best-effort
    }
  }
}

function deletePersistedRegistryEntry(bucket: DiscordComponentRegistryBucket, id: string): void {
  if (!shouldPersistDiscordComponentEntries()) {
    return;
  }
  try {
    fs.rmSync(resolveDiscordComponentRegistryPath(bucket, id), { force: true });
  } catch {
    // best-effort
  }
}

function resolveRegistryEntry<T extends { id: string; expiresAt?: number }>(params: {
  id: string;
  consume?: boolean;
  bucket: DiscordComponentRegistryBucket;
  entries: Map<string, T>;
}): T | null {
  let entry = params.entries.get(params.id);
  if (!entry) {
    entry = readPersistedRegistryEntry<T>(params.bucket, params.id) ?? undefined;
    if (entry) {
      params.entries.set(params.id, entry);
    }
  }
  if (!entry) {
    return null;
  }
  const now = Date.now();
  if (isExpired(entry, now)) {
    params.entries.delete(params.id);
    deletePersistedRegistryEntry(params.bucket, params.id);
    return null;
  }
  if (params.consume !== false) {
    params.entries.delete(params.id);
    deletePersistedRegistryEntry(params.bucket, params.id);
  }
  return entry;
}

export function registerDiscordComponentEntries(params: {
  entries: DiscordComponentEntry[];
  modals: DiscordModalEntry[];
  ttlMs?: number;
  messageId?: string;
}): void {
  const now = Date.now();
  const ttlMs = params.ttlMs ?? DEFAULT_COMPONENT_TTL_MS;
  for (const entry of params.entries) {
    const normalized = normalizeEntryTimestamps(
      { ...entry, messageId: params.messageId ?? entry.messageId },
      now,
      ttlMs,
    );
    componentEntries.set(entry.id, normalized);
    writePersistedRegistryEntry("entries", normalized);
  }
  for (const modal of params.modals) {
    const normalized = normalizeEntryTimestamps(
      { ...modal, messageId: params.messageId ?? modal.messageId },
      now,
      ttlMs,
    );
    modalEntries.set(modal.id, normalized);
    writePersistedRegistryEntry("modals", normalized);
  }
}

export function resolveDiscordComponentEntry(params: {
  id: string;
  consume?: boolean;
}): DiscordComponentEntry | null {
  return resolveRegistryEntry({
    ...params,
    bucket: "entries",
    entries: componentEntries,
  });
}

export function resolveDiscordModalEntry(params: {
  id: string;
  consume?: boolean;
}): DiscordModalEntry | null {
  return resolveRegistryEntry({
    ...params,
    bucket: "modals",
    entries: modalEntries,
  });
}

export function clearDiscordComponentEntries(): void {
  componentEntries.clear();
  modalEntries.clear();
}
