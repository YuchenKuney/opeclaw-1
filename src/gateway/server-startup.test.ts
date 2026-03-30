import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenClawConfig } from "../config/config.js";

const ensureOpenClawModelsJsonMock = vi.fn<
  (config: unknown, agentDir: unknown) => Promise<{ agentDir: string; wrote: boolean }>
>(async () => ({ agentDir: "/tmp/agent", wrote: false }));
const resolveModelAsyncMock = vi.fn<
  (
    provider: unknown,
    modelId: unknown,
    agentDir: unknown,
    cfg: unknown,
    options?: unknown,
  ) => Promise<{ model: { id: string; provider: string; api: string } }>
>(async () => ({
  model: {
    id: "gpt-5.4",
    provider: "openai-codex",
    api: "openai-codex-responses",
  },
}));
const resolveAgentSessionDirsMock = vi.fn<(stateDir: unknown) => Promise<string[]>>();
const applyConfiguredSessionUsageGuardrailsMock = vi.fn<(cfg: unknown) => void>();

vi.mock("../agents/agent-paths.js", () => ({
  resolveOpenClawAgentDir: () => "/tmp/agent",
}));

vi.mock("../agents/session-dirs.js", () => ({
  resolveAgentSessionDirs: (stateDir: unknown) => resolveAgentSessionDirsMock(stateDir),
  cleanStaleLockFiles: vi.fn(async () => {}),
}));

vi.mock("../agents/models-config.js", () => ({
  ensureOpenClawModelsJson: (config: unknown, agentDir: unknown) =>
    ensureOpenClawModelsJsonMock(config, agentDir),
}));

vi.mock("../agents/pi-embedded-runner/model.js", () => ({
  resolveModelAsync: (
    provider: unknown,
    modelId: unknown,
    agentDir: unknown,
    cfg: unknown,
    options?: unknown,
  ) => resolveModelAsyncMock(provider, modelId, agentDir, cfg, options),
}));

vi.mock("./session-utils.fs.js", async () => {
  const actual =
    await vi.importActual<typeof import("./session-utils.fs.js")>("./session-utils.fs.js");
  return {
    ...actual,
    applyConfiguredSessionUsageGuardrails: (cfg: unknown) =>
      applyConfiguredSessionUsageGuardrailsMock(cfg),
  };
});

describe("gateway startup primary model warmup", () => {
  beforeEach(() => {
    ensureOpenClawModelsJsonMock.mockClear();
    resolveModelAsyncMock.mockClear();
    resolveAgentSessionDirsMock.mockReset();
    resolveAgentSessionDirsMock.mockResolvedValue([]);
    applyConfiguredSessionUsageGuardrailsMock.mockClear();
  });

  it("prewarms an explicit configured primary model", async () => {
    const { __testing } = await import("./server-startup.js");
    const cfg = {
      agents: {
        defaults: {
          model: {
            primary: "openai-codex/gpt-5.4",
          },
        },
      },
    } as OpenClawConfig;

    await __testing.prewarmConfiguredPrimaryModel({
      cfg,
      log: { warn: vi.fn() },
    });

    expect(ensureOpenClawModelsJsonMock).toHaveBeenCalledWith(cfg, "/tmp/agent");
    expect(resolveModelAsyncMock).toHaveBeenCalledWith(
      "openai-codex",
      "gpt-5.4",
      "/tmp/agent",
      cfg,
      {
        retryTransientProviderRuntimeMiss: true,
      },
    );
  });

  it("skips warmup when no explicit primary model is configured", async () => {
    const { __testing } = await import("./server-startup.js");

    await __testing.prewarmConfiguredPrimaryModel({
      cfg: {} as OpenClawConfig,
      log: { warn: vi.fn() },
    });

    expect(ensureOpenClawModelsJsonMock).not.toHaveBeenCalled();
    expect(resolveModelAsyncMock).not.toHaveBeenCalled();
  });

  it("reapplies sessions.list guardrails before the first awaited startup work", async () => {
    let release!: () => void;
    const blocked = new Promise<string[]>((resolve) => {
      release = () => resolve([]);
    });
    resolveAgentSessionDirsMock.mockReturnValueOnce(blocked);

    const { startGatewaySidecars } = await import("./server-startup.js");
    const cfg = {
      gateway: {
        sessionsList: {
          usageCacheMaxEntries: 123,
          transcriptUsageMaxBytes: 456,
          transcriptUsageMaxLineChars: 789,
        },
      },
    } as OpenClawConfig;

    const promise = startGatewaySidecars({
      cfg,
      pluginRegistry: new Map() as never,
      defaultWorkspaceDir: "/tmp/workspace",
      deps: {} as never,
      startChannels: vi.fn(async () => {}),
      log: { info: vi.fn(), warn: vi.fn() },
      logHooks: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      logChannels: { info: vi.fn(), error: vi.fn() },
    });

    expect(applyConfiguredSessionUsageGuardrailsMock).toHaveBeenCalledWith(cfg);

    release();
    await promise;
  });
});
