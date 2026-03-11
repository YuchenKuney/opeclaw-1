import { DiscordError, RateLimitError, RequestClient, type QueuedRequest } from "@buape/carbon";
import { loadConfig } from "../config/config.js";
import { makeProxyFetch } from "../infra/net/proxy-fetch.js";
import { createDiscordRetryRunner, type RetryRunner } from "../infra/retry-policy.js";
import type { RetryConfig } from "../infra/retry.js";
import { logWarn } from "../logger.js";
import { resolveDiscordAccount } from "./accounts.js";
import { normalizeDiscordToken } from "./token.js";

export type DiscordClientOpts = {
  token?: string;
  accountId?: string;
  rest?: RequestClient;
  retry?: RetryConfig;
  verbose?: boolean;
};

function resolveToken(params: { explicit?: string; accountId: string; fallbackToken?: string }) {
  const explicit = normalizeDiscordToken(params.explicit, "channels.discord.token");
  if (explicit) {
    return explicit;
  }
  const fallback = normalizeDiscordToken(params.fallbackToken, "channels.discord.token");
  if (!fallback) {
    throw new Error(
      `Discord bot token missing for account "${params.accountId}" (set discord.accounts.${params.accountId}.token or DISCORD_BOT_TOKEN for default).`,
    );
  }
  return fallback;
}

type ProxyAwareRequestClient = RequestClient & {
  abortController: AbortController | null;
  executeRequest(request: QueuedRequest): Promise<unknown>;
  scheduleRateLimit(routeKey: string, path: string, error: RateLimitError): void;
  updateBucketFromHeaders(routeKey: string, path: string, response: Response): void;
  waitForBucket(routeKey: string): Promise<void>;
};

function buildDiscordQueryString(query?: QueuedRequest["query"]) {
  if (!query) {
    return "";
  }
  return `?${Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")}`;
}

async function executeRequestWithFetch(
  client: ProxyAwareRequestClient,
  token: string,
  request: QueuedRequest,
  fetcher: typeof fetch,
): Promise<unknown> {
  const { method, path, data, query, routeKey } = request;
  await client.waitForBucket(routeKey);

  const url = `${client.options.baseUrl}${path}${buildDiscordQueryString(query)}`;
  const headers =
    token === "webhook"
      ? new Headers()
      : new Headers({
          Authorization: `${client.options.tokenHeader} ${token}`,
        });

  if (data?.headers) {
    for (const [key, value] of Object.entries(data.headers)) {
      headers.set(key, value);
    }
  }

  client.abortController = new AbortController();
  const timeoutMs =
    typeof client.options.timeout === "number" && client.options.timeout > 0
      ? client.options.timeout
      : undefined;
  let body: BodyInit | undefined;

  if (
    data?.body &&
    typeof data.body === "object" &&
    ("files" in data.body ||
      ("data" in data.body &&
        data.body.data &&
        typeof data.body.data === "object" &&
        "files" in data.body.data))
  ) {
    const payload = data.body;
    if (typeof payload === "string") {
      data.body = { content: payload, attachments: [] };
    } else {
      data.body = { ...payload, attachments: [] };
    }
    const formData = new FormData();
    const files = (() => {
      if (typeof payload === "object" && payload !== null) {
        if ("files" in payload) {
          return payload.files || [];
        }
        if ("data" in payload && typeof payload.data === "object" && payload.data !== null) {
          return payload.data.files || [];
        }
      }
      return [];
    })();

    for (const [index, file] of files.entries()) {
      let { data: fileData } = file;
      if (!(fileData instanceof Blob)) {
        fileData = new Blob([fileData]);
      }
      formData.append(`files[${index}]`, fileData, file.name);
      data.body.attachments.push({
        id: index,
        filename: file.name,
        description: file.description,
      });
    }

    if (data.body != null) {
      const cleanedBody = {
        ...data.body,
        files: undefined,
      };
      formData.append("payload_json", JSON.stringify(cleanedBody));
    }
    body = formData;
  } else if (data?.body != null) {
    headers.set("Content-Type", "application/json");
    body = data.rawBody ? (data.body as BodyInit) : JSON.stringify(data.body);
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs !== undefined) {
    timeoutId = setTimeout(() => {
      client.abortController?.abort();
    }, timeoutMs);
  }

  let response: Response;
  try {
    response = await fetcher(url, {
      method,
      headers,
      body,
      signal: client.abortController.signal,
    });
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }

  let rawBody = "";
  let parsedBody: unknown;
  try {
    rawBody = await response.text();
  } catch {
    rawBody = "";
  }

  if (rawBody.length > 0) {
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      parsedBody = undefined;
    }
  }

  if (response.status === 429) {
    const rateLimitBody =
      parsedBody &&
      typeof parsedBody === "object" &&
      "retry_after" in parsedBody &&
      "message" in parsedBody
        ? parsedBody
        : {
            message:
              typeof parsedBody === "string"
                ? parsedBody
                : rawBody || "You are being rate limited.",
            retry_after: (() => {
              const retryAfterHeader = response.headers.get("Retry-After");
              if (retryAfterHeader && !Number.isNaN(Number(retryAfterHeader))) {
                return Number(retryAfterHeader);
              }
              return 1;
            })(),
            global: response.headers.get("X-RateLimit-Scope") === "global",
          };
    const rateLimitError = new RateLimitError(
      response,
      rateLimitBody as {
        message: string;
        retry_after: number;
      },
    );
    client.scheduleRateLimit(routeKey, path, rateLimitError);
    throw rateLimitError;
  }

  client.updateBucketFromHeaders(routeKey, path, response);

  if (response.status >= 400 && response.status < 600) {
    const discordErrorBody =
      parsedBody && typeof parsedBody === "object"
        ? parsedBody
        : {
            message: rawBody || "Discord API error",
            code: 0,
          };
    throw new DiscordError(
      response,
      discordErrorBody as {
        message: string;
        code: number;
      },
    );
  }

  if (parsedBody !== undefined) {
    return parsedBody;
  }
  if (rawBody.length > 0) {
    return rawBody;
  }
  return null;
}

function attachDiscordRestFetch(
  client: RequestClient,
  token: string,
  fetcher: typeof fetch,
): RequestClient {
  const proxyAwareClient = client as ProxyAwareRequestClient;
  proxyAwareClient.executeRequest = (request) =>
    executeRequestWithFetch(proxyAwareClient, token, request, fetcher);
  return client;
}

function resolveRest(token: string, proxyUrl: string | undefined, rest?: RequestClient) {
  if (rest) {
    return rest;
  }

  const client = new RequestClient(token);
  const proxy = proxyUrl?.trim();
  if (!proxy) {
    return client;
  }

  try {
    return attachDiscordRestFetch(client, token, makeProxyFetch(proxy));
  } catch (err) {
    logWarn(
      `discord: invalid rest proxy: ${err instanceof Error ? err.message : String(err)}. Falling back to direct REST fetch.`,
    );
    return client;
  }
}

export function createDiscordRestClient(opts: DiscordClientOpts, cfg = loadConfig()) {
  const account = resolveDiscordAccount({ cfg, accountId: opts.accountId });
  const token = resolveToken({
    explicit: opts.token,
    accountId: account.accountId,
    fallbackToken: account.token,
  });
  const rest = resolveRest(token, account.config.proxy, opts.rest);
  return { token, rest, account };
}

export function createDiscordClient(
  opts: DiscordClientOpts,
  cfg = loadConfig(),
): { token: string; rest: RequestClient; request: RetryRunner } {
  const { token, rest, account } = createDiscordRestClient(opts, cfg);
  const request = createDiscordRetryRunner({
    retry: opts.retry,
    configRetry: account.config.retry,
    verbose: opts.verbose,
  });
  return { token, rest, request };
}

export function resolveDiscordRest(opts: DiscordClientOpts) {
  return createDiscordRestClient(opts).rest;
}
