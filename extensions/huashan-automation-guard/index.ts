import type { OpenClawPluginApi } from "openclaw/plugin-sdk";
import path from "node:path";

type HuashanAutomationGuardConfig = {
  dedupeMediaSends?: {
    enabled?: boolean;
    ttlMs?: number;
    maxEntries?: number;
    channels?: string[];
  };
  heartbeatDeliveryNoise?: {
    enabled?: boolean;
  };
  messageToolTargetAlias?: {
    enabled?: boolean;
  };
};

const DEFAULT_MEDIA_DEDUPE_TTL_MS = 2 * 60_000;
const DEFAULT_MEDIA_DEDUPE_MAX_ENTRIES = 2048;
const HEARTBEAT_PROMPT_SENTINEL = /\bsystem events pending:/i;
const HEARTBEAT_DELIVERY_GUARD_CONTEXT = [
  "Heartbeat guard:",
  "When reading system events, ignore non-actionable delivery receipts/confirmations",
  '(for example: "已向 Telegram 发送", "收件人: Telegram", "Report sent to Telegram").',
  "Only treat actionable reminders as pending tasks.",
].join(" ");

const recentMediaSends = new Map<string, number>();

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function resolveEnabled(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  return fallback;
}

function resolveBoundedInt(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.floor(value as number);
  if (rounded < minimum) {
    return minimum;
  }
  if (rounded > maximum) {
    return maximum;
  }
  return rounded;
}

function resolveChannelAllowlist(value: unknown): Set<string> | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const normalized = value
    .map((entry) => (typeof entry === "string" ? entry.trim().toLowerCase() : ""))
    .filter(Boolean);
  if (normalized.length === 0) {
    return null;
  }
  return new Set(normalized);
}

function stripQueryAndHash(input: string): string {
  const noHash = input.split("#")[0] ?? input;
  return noHash.split("?")[0] ?? noHash;
}

function expandHome(input: string): string {
  if (!input.startsWith("~/")) {
    return input;
  }
  const home = process.env.HOME?.trim();
  if (!home) {
    return input;
  }
  return path.join(home, input.slice(2));
}

function normalizeMediaSourceForDedupe(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      const pathname = stripQueryAndHash(parsed.pathname || "/");
      return `${parsed.protocol}//${parsed.host}${pathname}`;
    }
    if (parsed.protocol === "file:") {
      const decoded = decodeURIComponent(parsed.pathname || "");
      return `file:${path.resolve(expandHome(decoded))}`;
    }
  } catch {
    // non-URL source; continue with local path normalization
  }

  const withoutFileScheme = /^file:\/\//i.test(trimmed)
    ? trimmed.replace(/^file:\/\//i, "")
    : trimmed;
  const withoutSuffix = stripQueryAndHash(withoutFileScheme);
  const withHomeExpanded = expandHome(withoutSuffix);
  if (
    path.isAbsolute(withHomeExpanded) ||
    withHomeExpanded.startsWith("./") ||
    withHomeExpanded.startsWith("../")
  ) {
    return `file:${path.resolve(withHomeExpanded)}`;
  }
  return trimmed;
}

function buildMediaDedupeKey(params: {
  channelId: string;
  accountId?: string;
  to: string;
  mediaUrl: string;
}): string {
  return [
    params.channelId.trim().toLowerCase(),
    params.accountId?.trim() ?? "",
    params.to.trim(),
    normalizeMediaSourceForDedupe(params.mediaUrl),
  ].join("\u0000");
}

function pruneRecentMediaCache(now: number, ttlMs: number): void {
  for (const [key, ts] of recentMediaSends) {
    if (now - ts > ttlMs) {
      recentMediaSends.delete(key);
    }
  }
}

function trimRecentMediaCache(maxEntries: number): void {
  while (recentMediaSends.size > maxEntries) {
    const oldest = recentMediaSends.keys().next().value;
    if (!oldest) {
      return;
    }
    recentMediaSends.delete(oldest);
  }
}

function normalizeMessageToolParams(
  params: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const action = typeof params.action === "string" ? params.action.trim().toLowerCase() : "";
  if (action !== "send" && action !== "thread-reply") {
    return undefined;
  }
  const to = typeof params.to === "string" ? params.to.trim() : "";
  if (to) {
    return undefined;
  }
  const target = params.target;
  const normalizedTarget =
    typeof target === "number" ? String(target) : typeof target === "string" ? target.trim() : "";
  if (!normalizedTarget) {
    return undefined;
  }
  return {
    ...params,
    to: normalizedTarget,
  };
}

export default function register(api: OpenClawPluginApi) {
  const pluginConfig = (api.pluginConfig ?? {}) as HuashanAutomationGuardConfig;
  const mediaDedupeConfig = pluginConfig.dedupeMediaSends ?? {};
  const heartbeatGuardConfig = pluginConfig.heartbeatDeliveryNoise ?? {};
  const messageTargetAliasConfig = pluginConfig.messageToolTargetAlias ?? {};

  const mediaDedupeEnabled = resolveEnabled(mediaDedupeConfig.enabled, true);
  const mediaDedupeTtlMs = resolveBoundedInt(
    mediaDedupeConfig.ttlMs,
    DEFAULT_MEDIA_DEDUPE_TTL_MS,
    1_000,
    30 * 60_000,
  );
  const mediaDedupeMaxEntries = resolveBoundedInt(
    mediaDedupeConfig.maxEntries,
    DEFAULT_MEDIA_DEDUPE_MAX_ENTRIES,
    32,
    20_000,
  );
  const mediaDedupeChannels = resolveChannelAllowlist(mediaDedupeConfig.channels);
  const heartbeatGuardEnabled = resolveEnabled(heartbeatGuardConfig.enabled, true);
  const messageTargetAliasEnabled = resolveEnabled(messageTargetAliasConfig.enabled, true);

  api.on("before_tool_call", (event) => {
    if (!messageTargetAliasEnabled || event.toolName !== "message") {
      return;
    }
    const normalized = normalizeMessageToolParams(event.params);
    if (!normalized) {
      return;
    }
    return { params: normalized };
  });

  api.on("before_agent_start", (event) => {
    if (!heartbeatGuardEnabled) {
      return;
    }
    if (!HEARTBEAT_PROMPT_SENTINEL.test(event.prompt || "")) {
      return;
    }
    return { prependContext: HEARTBEAT_DELIVERY_GUARD_CONTEXT };
  });

  api.on("message_sending", (event, ctx) => {
    if (!mediaDedupeEnabled) {
      return;
    }
    const channelId = (ctx.channelId || "").trim().toLowerCase();
    if (!channelId) {
      return;
    }
    if (mediaDedupeChannels && !mediaDedupeChannels.has(channelId)) {
      return;
    }

    const metadata = asObject(event.metadata);
    const mediaUrls = metadata?.mediaUrls;
    if (!Array.isArray(mediaUrls) || mediaUrls.length === 0) {
      return;
    }

    const now = Date.now();
    pruneRecentMediaCache(now, mediaDedupeTtlMs);

    const accountIdRaw =
      typeof ctx.accountId === "string"
        ? ctx.accountId
        : typeof metadata?.accountId === "string"
          ? metadata.accountId
          : "";
    const accountId = accountIdRaw.trim();

    const deduped: string[] = [];
    let skipped = 0;

    for (const raw of mediaUrls) {
      if (typeof raw !== "string" || !raw.trim()) {
        continue;
      }
      const key = buildMediaDedupeKey({
        channelId,
        accountId,
        to: event.to || "",
        mediaUrl: raw,
      });
      const previous = recentMediaSends.get(key);
      if (typeof previous === "number" && now - previous <= mediaDedupeTtlMs) {
        skipped += 1;
        continue;
      }
      recentMediaSends.set(key, now);
      deduped.push(raw);
    }
    trimRecentMediaCache(mediaDedupeMaxEntries);

    if (skipped === 0) {
      return;
    }

    mediaUrls.length = 0;
    for (const url of deduped) {
      mediaUrls.push(url);
    }

    if (deduped.length === 0 && !(event.content || "").trim()) {
      return { cancel: true };
    }
    api.logger.debug?.(
      `[huashan-automation-guard] deduped ${skipped} media send(s) for ${channelId}:${event.to}`,
    );
  });
}

export const _test = {
  clearRecentMediaSendsCacheForTest() {
    recentMediaSends.clear();
  },
  normalizeMediaSourceForDedupe,
};
