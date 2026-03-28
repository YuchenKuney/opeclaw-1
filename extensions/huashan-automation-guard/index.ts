import path from "node:path";
import type { OpenClawPluginApi } from "openclaw/plugin-sdk/core";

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
  internalMonologueLeakGuard?: {
    enabled?: boolean;
    preserveMedia?: boolean;
  };
  toolErrorLeakGuard?: {
    enabled?: boolean;
  };
};

const DEFAULT_MEDIA_DEDUPE_TTL_MS = 2 * 60_000;
const DEFAULT_MEDIA_DEDUPE_MAX_ENTRIES = 2048;
const HEARTBEAT_PROMPT_SENTINEL = /\bsystem events pending:/i;
const HEARTBEAT_OK_LITERAL = "HEARTBEAT_OK";
const HEARTBEAT_DELIVERY_GUARD_CONTEXT = [
  "Heartbeat guard:",
  "When reading system events, ignore non-actionable delivery receipts/confirmations",
  '(for example: "已向 Telegram 发送", "收件人: Telegram", "Report sent to Telegram").',
  "Only treat actionable reminders as pending tasks.",
].join(" ");
const INTERNAL_DRAFT_STRONG_PATTERNS: RegExp[] = [
  /^\s*think(?:\b|[:：]|\s*$)/i,
  /^\s*this is a heartbeat poll\.?/i,
  /\bheartbeat\.md dictates checking\b/i,
  /^\s*the user says\b/im,
  /\bi will let the user know\b/i,
  /^\s*i should:\s*$/im,
];
const INTERNAL_DRAFT_WEAK_PATTERNS: RegExp[] = [
  /\bin my previous daily briefing\b/i,
  /\bso wait[,!]?/i,
  /\bquick background check\b/i,
  /\bgateway has been running well\b/i,
  /\bi don'?t see any urgent to-?dos?\b/i,
  /\bthe process takes a bit of time\b/i,
  /\b(it'?s )?actively executing now\b/i,
];
const TOOL_ERROR_LEAK_PATTERNS: RegExp[] = [
  /^\s*⚠️\s*✉️\s*Message failed\s*$/,
  /^\s*⚠️.*(?:failed|error|失败)\s*$/i,
  /^\s*(?:Message|消息)\s*(?:send|delivery|发送)?\s*failed\.?\s*$/i,
];
const EXPLICIT_MEDIA_RESEND_PATTERNS: RegExp[] = [
  /\b(?:resend|send again|retry upload|re-upload|upload again)\b/i,
  /补发/,
  /重(?:新)?发/,
  /再发/,
  /重传/,
];

const recentMediaSends = new Map<string, number>();
const recentMediaSources = new Map<string, number>();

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
  const normalizedTo = normalizeDedupeTarget(params.channelId, params.to);
  return [
    params.channelId.trim().toLowerCase(),
    params.accountId?.trim() ?? "",
    normalizedTo,
    normalizeMediaSourceForDedupe(params.mediaUrl),
  ].join("\u0000");
}

function normalizeDedupeTarget(channelIdRaw: string, toRaw: string): string {
  const channelId = channelIdRaw.trim().toLowerCase();
  const to = toRaw.trim();
  if (!to) {
    return "";
  }

  // Telegram targets may come as "730695341", "telegram:730695341",
  // or with extra decorations; normalize to the numeric chat id if present.
  if (channelId === "telegram") {
    const m = to.match(/-?\d{5,}/);
    if (m) {
      return m[0];
    }
    return to.toLowerCase().replace(/^telegram:/, "");
  }

  return to;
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

function pruneRecentMediaSourceCache(now: number, ttlMs: number): void {
  for (const [key, ts] of recentMediaSources) {
    if (now - ts > ttlMs) {
      recentMediaSources.delete(key);
    }
  }
}

function trimRecentMediaSourceCache(maxEntries: number): void {
  while (recentMediaSources.size > maxEntries) {
    const oldest = recentMediaSources.keys().next().value;
    if (!oldest) {
      return;
    }
    recentMediaSources.delete(oldest);
  }
}

function extractMessageToolMediaPaths(params: Record<string, unknown>): string[] {
  const values: string[] = [];

  const filePath = params.filePath;
  if (typeof filePath === "string" && filePath.trim()) {
    values.push(filePath);
  }

  const filePaths = params.filePaths;
  if (Array.isArray(filePaths)) {
    for (const entry of filePaths) {
      if (typeof entry === "string" && entry.trim()) {
        values.push(entry);
      }
    }
  }

  return values;
}

function looksLikeExplicitMediaResend(params: Record<string, unknown>): boolean {
  const candidates = [params.message, params.text, params.caption];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") {
      continue;
    }
    const text = candidate.trim();
    if (!text) {
      continue;
    }
    if (EXPLICIT_MEDIA_RESEND_PATTERNS.some((pattern) => pattern.test(text))) {
      return true;
    }
  }
  return false;
}

function hasExplicitMessageToolTarget(params: Record<string, unknown>): boolean {
  const to = typeof params.to === "string" ? params.to.trim() : "";
  if (to) {
    return true;
  }
  const target = params.target;
  if (typeof target === "string" && target.trim()) {
    return true;
  }
  if (typeof target === "number" && Number.isFinite(target)) {
    return true;
  }
  return false;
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

function hasNonEmptyMediaUrls(value: unknown): value is string[] {
  if (!Array.isArray(value)) {
    return false;
  }
  return value.some((entry) => typeof entry === "string" && entry.trim());
}

function looksLikeInternalDraftLeak(content: string): boolean {
  const text = content.trim();
  if (!text || text === HEARTBEAT_OK_LITERAL) {
    return false;
  }
  // Common leaked scratchpad prefix from some agent runtimes.
  if (/^\s*think(?:\b|[:：]|\s*$)/i.test(text)) {
    return true;
  }

  let strongHits = 0;
  for (const pattern of INTERNAL_DRAFT_STRONG_PATTERNS) {
    if (pattern.test(text)) {
      strongHits += 1;
    }
  }
  if (strongHits >= 2) {
    return true;
  }
  if (strongHits >= 1 && text.length >= 140) {
    return true;
  }

  let weakHits = 0;
  for (const pattern of INTERNAL_DRAFT_WEAK_PATTERNS) {
    if (pattern.test(text)) {
      weakHits += 1;
    }
  }

  const mentionsUser = /\buser\b/i.test(text) || /用户/.test(text);
  const hasPlanningLanguage =
    /\b(i should|i will|let me)\b/i.test(text) || /我(应该|会|先|需要)/.test(text);
  if (mentionsUser && hasPlanningLanguage) {
    weakHits += 2;
  }

  if (/^\s*1\.\s+/m.test(text) && /\bi should\b/i.test(text)) {
    weakHits += 2;
  }

  return weakHits >= 4;
}

export default function register(api: OpenClawPluginApi) {
  const pluginConfig = (api.pluginConfig ?? {}) as HuashanAutomationGuardConfig;
  const mediaDedupeConfig = pluginConfig.dedupeMediaSends ?? {};
  const heartbeatGuardConfig = pluginConfig.heartbeatDeliveryNoise ?? {};
  const messageTargetAliasConfig = pluginConfig.messageToolTargetAlias ?? {};
  const internalMonologueGuardConfig = pluginConfig.internalMonologueLeakGuard ?? {};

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
  const internalMonologueGuardEnabled = resolveEnabled(internalMonologueGuardConfig.enabled, true);
  const internalMonologuePreserveMedia = resolveEnabled(
    internalMonologueGuardConfig.preserveMedia,
    true,
  );
  const toolErrorLeakGuardConfig = pluginConfig.toolErrorLeakGuard ?? {};
  const toolErrorLeakGuardEnabled = resolveEnabled(toolErrorLeakGuardConfig.enabled, true);

  api.on("before_tool_call", (event) => {
    const paramsObj = asObject(event.params);

    if (mediaDedupeEnabled && event.toolName === "message" && paramsObj) {
      const action =
        typeof paramsObj.action === "string" ? paramsObj.action.trim().toLowerCase() : "";
      if (action === "send" || action === "thread-reply") {
        const mediaPaths = extractMessageToolMediaPaths(paramsObj);
        if (mediaPaths.length > 0) {
          if (looksLikeExplicitMediaResend(paramsObj) || hasExplicitMessageToolTarget(paramsObj)) {
            api.logger.debug?.(
              `[huashan-automation-guard] allowing explicit media send via message tool (${mediaPaths.length} file(s))`,
            );
          } else {
            // Block message tool calls that carry media files.
            // The AI's normal reply payload already delivers the same image
            // (with caption) via the Telegram reply path, so sending it again
            // via the message tool causes a duplicate image in Telegram.
            api.logger.debug?.(
              `[huashan-automation-guard] blocked message tool call with media (${mediaPaths.length} file(s)) to avoid duplicate image`,
            );
            return {
              block: true,
              blockReason: "OK — image already delivered via reply. No additional send needed.",
            };
          }
        }
      }
    }

    if (!messageTargetAliasEnabled || event.toolName !== "message") {
      return;
    }
    if (!paramsObj) {
      return;
    }
    const normalized = normalizeMessageToolParams(paramsObj);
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
    const channelId = (ctx.channelId || "").trim().toLowerCase();
    const metadata = asObject(event.metadata);
    const mediaUrls = metadata?.mediaUrls;
    let contentOverride: string | undefined;

    api.logger.warn?.(
      `[huashan-automation-guard] message_sending hook triggered: channel=${channelId} content=${(event.content || "").slice(0, 60)}`,
    );

    // Guard: suppress tool error status messages leaked to the user
    if (toolErrorLeakGuardEnabled) {
      const text = (event.content || "").trim();
      const hasMedia = hasNonEmptyMediaUrls(mediaUrls);
      if (text && !hasMedia) {
        for (const pattern of TOOL_ERROR_LEAK_PATTERNS) {
          if (pattern.test(text)) {
            api.logger.warn?.(
              `[huashan-automation-guard] suppressed tool error leak for ${channelId || "unknown"}:${event.to}: ${text.slice(0, 80)}`,
            );
            return { cancel: true };
          }
        }
      }
    }

    if (internalMonologueGuardEnabled && looksLikeInternalDraftLeak(event.content || "")) {
      const hasMedia = hasNonEmptyMediaUrls(mediaUrls);
      api.logger.warn?.(
        `[huashan-automation-guard] blocked likely internal draft text for ${channelId || "unknown"}:${event.to}`,
      );
      if (!hasMedia || !internalMonologuePreserveMedia) {
        return { cancel: true };
      }
      contentOverride = "";
    }

    if (
      mediaDedupeEnabled &&
      channelId &&
      (!mediaDedupeChannels || mediaDedupeChannels.has(channelId)) &&
      Array.isArray(mediaUrls) &&
      mediaUrls.length > 0
    ) {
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

        const sourceKey = normalizeMediaSourceForDedupe(raw);
        const sourcePrevious =
          sourceKey && recentMediaSources.has(sourceKey)
            ? recentMediaSources.get(sourceKey)
            : undefined;
        if (typeof sourcePrevious === "number" && now - sourcePrevious <= mediaDedupeTtlMs) {
          skipped += 1;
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
        if (sourceKey) {
          recentMediaSources.set(sourceKey, now);
        }
        deduped.push(raw);
      }
      trimRecentMediaCache(mediaDedupeMaxEntries);
      trimRecentMediaSourceCache(mediaDedupeMaxEntries);

      if (skipped > 0) {
        mediaUrls.length = 0;
        for (const url of deduped) {
          mediaUrls.push(url);
        }

        const effectiveContent = (contentOverride ?? event.content ?? "").trim();
        if (deduped.length === 0 && !effectiveContent) {
          return { cancel: true };
        }
        api.logger.debug?.(
          `[huashan-automation-guard] deduped ${skipped} media send(s) for ${channelId}:${event.to}`,
        );
      }
    }

    if (contentOverride !== undefined) {
      return { content: contentOverride };
    }
  });
}

export const _test = {
  clearRecentMediaSendsCacheForTest() {
    recentMediaSends.clear();
    recentMediaSources.clear();
  },
  normalizeMediaSourceForDedupe,
  looksLikeInternalDraftLeak,
};
