import { beforeEach, describe, expect, it, vi } from "vitest";
import register, { _test } from "./index.js";

describe("huashan-automation-guard plugin", () => {
  const hooks: Record<string, Function> = {};
  const api = {
    pluginConfig: {},
    config: {},
    id: "huashan-automation-guard",
    name: "Huashan Automation Guard",
    logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
    on: vi.fn((hookName: string, handler: Function) => {
      hooks[hookName] = handler;
    }),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    Object.keys(hooks).forEach((key) => delete hooks[key]);
    _test.clearRecentMediaSendsCacheForTest();
    api.pluginConfig = {};
  });

  it("registers expected hooks", () => {
    register(api as any);
    expect(api.on).toHaveBeenCalledWith("before_tool_call", expect.any(Function));
    expect(api.on).toHaveBeenCalledWith("before_agent_start", expect.any(Function));
    expect(api.on).toHaveBeenCalledWith("message_sending", expect.any(Function));
  });

  it("maps message tool target -> to via before_tool_call", async () => {
    register(api as any);
    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          channel: "telegram",
          target: 730695341,
        },
      },
      { toolName: "message" },
    );
    expect(result).toEqual({
      params: {
        action: "send",
        channel: "telegram",
        target: 730695341,
        to: "730695341",
      },
    });
  });

  it("keeps original channel and only fills `to` from `target`", async () => {
    api.pluginConfig = {
      messageToolTargetAlias: {
        enabled: true,
      },
    };
    register(api as any);
    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          channel: "Telegram",
          target: "730695341",
          message: "hello",
        },
      },
      { toolName: "message" },
    );
    expect(result).toEqual({
      params: {
        action: "send",
        channel: "Telegram",
        target: "730695341",
        to: "730695341",
        message: "hello",
      },
    });
  });

  it("does not infer channel when only legacy target is provided", async () => {
    api.pluginConfig = { messageToolTargetAlias: { enabled: true } };
    register(api as any);
    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          target: "730695341",
          message: "legacy target",
        },
      },
      { toolName: "message" },
    );
    expect(result).toEqual({
      params: {
        action: "send",
        target: "730695341",
        to: "730695341",
        message: "legacy target",
      },
    });
  });

  it("injects heartbeat delivery guard context only for system-event prompts", async () => {
    register(api as any);
    const first = await hooks.before_agent_start({
      prompt: "System events pending:\nCron: ✅ 已向 Telegram channel 730695341 发送提醒",
    });
    expect(first).toEqual(
      expect.objectContaining({
        prependContext: expect.stringContaining("ignore non-actionable delivery receipts"),
      }),
    );

    const second = await hooks.before_agent_start({
      prompt: "Regular chat prompt",
    });
    expect(second).toBeUndefined();
  });

  it("cancels leaked internal-draft text with no media", async () => {
    register(api as any);
    const result = await hooks.message_sending(
      {
        to: "730695341",
        content: [
          "This is a heartbeat poll.",
          "HEARTBEAT.md dictates checking:",
          "",
          "I will let the user know that I've started the organization process on the NAS.",
        ].join("\n"),
        metadata: {},
      },
      { channelId: "telegram", accountId: "default" },
    );
    expect(result).toEqual({ cancel: true });
  });

  it("removes leaked internal-draft text but preserves media sends", async () => {
    register(api as any);
    const metadata = { mediaUrls: ["https://example.com/screenshot.png"] };
    const result = await hooks.message_sending(
      {
        to: "730695341",
        content: [
          "The user says they are going to Gulangyu today.",
          "",
          "I should:",
          "1. React enthusiastically!",
          "2. Check Xiamen weather.",
        ].join("\n"),
        metadata,
      },
      { channelId: "telegram", accountId: "default" },
    );
    expect(result).toEqual({ content: "" });
    expect(metadata.mediaUrls).toEqual(["https://example.com/screenshot.png"]);
  });

  it("dedupes media URLs by mutating metadata.mediaUrls and keeps text fallback", async () => {
    register(api as any);
    const firstMeta = { mediaUrls: ["https://example.com/a.png?sig=1"] };
    const first = await hooks.message_sending(
      {
        to: "730695341",
        content: "",
        metadata: firstMeta,
      },
      { channelId: "telegram", accountId: "default" },
    );
    expect(first).toBeUndefined();
    expect(firstMeta.mediaUrls).toEqual(["https://example.com/a.png?sig=1"]);

    const secondMeta = { mediaUrls: ["https://example.com/a.png?sig=2"] };
    const second = await hooks.message_sending(
      {
        to: "730695341",
        content: "补充文本",
        metadata: secondMeta,
      },
      { channelId: "telegram", accountId: "default" },
    );
    expect(second).toBeUndefined();
    expect(secondMeta.mediaUrls).toEqual([]);
  });

  it("cancels empty duplicate-media messages", async () => {
    register(api as any);
    const firstMeta = { mediaUrls: ["/tmp/dup-selfie.png"] };
    await hooks.message_sending(
      {
        to: "730695341",
        content: "",
        metadata: firstMeta,
      },
      { channelId: "telegram", accountId: "default" },
    );

    const secondMeta = { mediaUrls: ["file:///tmp/dup-selfie.png"] };
    const second = await hooks.message_sending(
      {
        to: "730695341",
        content: "",
        metadata: secondMeta,
      },
      { channelId: "telegram", accountId: "default" },
    );
    expect(second).toEqual({ cancel: true });
    expect(secondMeta.mediaUrls).toEqual([]);
  });

  it("blocks media-only message tool calls to prevent duplicate image sends", async () => {
    register(api as any);

    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          filePath: "/tmp/dup-from-tool.png",
        },
      },
      { toolName: "message" },
    );
    expect(result).toEqual({
      block: true,
      blockReason: "OK — image already delivered via reply. No additional send needed.",
    });
  });

  it("also blocks message tool calls that carry both media and text", async () => {
    register(api as any);

    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          filePath: "/tmp/image.png",
          message: "酷酷的黑 hoodie～🖤✨",
        },
      },
      { toolName: "message" },
    );
    expect(result).toEqual({
      block: true,
      blockReason: "OK — image already delivered via reply. No additional send needed.",
    });
  });

  it("allows explicit targeted media sends to pass through", async () => {
    register(api as any);

    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          channel: "discord",
          target: "1478088708250009683",
          filePath: "/tmp/image.png",
          components: {
            text: "今天下厨做点好吃的～你什么时候忙完呀？等下要不要一起吃点🥰",
          },
        },
      },
      { toolName: "message" },
    );

    expect(result).toEqual({
      params: {
        action: "send",
        channel: "discord",
        target: "1478088708250009683",
        to: "1478088708250009683",
        filePath: "/tmp/image.png",
        components: {
          text: "今天下厨做点好吃的～你什么时候忙完呀？等下要不要一起吃点🥰",
        },
      },
    });
  });

  it("allows explicit media resend requests to pass through", async () => {
    register(api as any);

    const result = await hooks.before_tool_call(
      {
        toolName: "message",
        params: {
          action: "send",
          channel: "discord",
          target: "1478088708250009683",
          filePath: "/tmp/image.png",
          message: "这次我重新补发这张给你",
        },
      },
      { toolName: "message" },
    );

    expect(result).toEqual({
      params: {
        action: "send",
        channel: "discord",
        target: "1478088708250009683",
        to: "1478088708250009683",
        filePath: "/tmp/image.png",
        message: "这次我重新补发这张给你",
      },
    });
  });
});
