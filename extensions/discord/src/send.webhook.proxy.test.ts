import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const proxyFetchMock = vi.hoisted(() => vi.fn());
const resolveDiscordProxyFetchMock = vi.hoisted(() => vi.fn());

vi.mock("./client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./client.js")>();
  return {
    ...actual,
    resolveDiscordProxyFetch: (...args: Parameters<typeof actual.resolveDiscordProxyFetch>) =>
      resolveDiscordProxyFetchMock(...args),
  };
});

let sendWebhookMessageDiscord: typeof import("./send.js").sendWebhookMessageDiscord;

describe("sendWebhookMessageDiscord proxy support", () => {
  beforeEach(async () => {
    vi.resetModules();
    resolveDiscordProxyFetchMock.mockReset().mockReturnValue(proxyFetchMock as typeof fetch);
    proxyFetchMock.mockReset().mockResolvedValue(
      new Response(JSON.stringify({ id: "msg-1", channel_id: "thread-1" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    ({ sendWebhookMessageDiscord } = await import("./send.js"));
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the configured Discord proxy fetch for webhook sends", async () => {
    const cfg = {
      channels: {
        discord: {
          proxy: "http://proxy.test:8080",
        },
      },
    };

    await sendWebhookMessageDiscord("hello webhook", {
      cfg,
      webhookId: "wh-1",
      webhookToken: "tok-1",
      accountId: "ops",
      threadId: "thread-1",
    });

    expect(resolveDiscordProxyFetchMock).toHaveBeenCalledWith({
      cfg,
      accountId: "ops",
    });
    expect(proxyFetchMock).toHaveBeenCalledWith(
      "https://discord.com/api/v10/webhooks/wh-1/tok-1?wait=true&thread_id=thread-1",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});
