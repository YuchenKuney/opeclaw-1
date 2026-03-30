import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawnSyncMock = vi.hoisted(() => vi.fn());
const platformMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  spawnSync: (...args: unknown[]) => spawnSyncMock(...args),
}));

vi.mock("node:os", () => ({
  default: {
    platform: () => platformMock(),
  },
}));

import { recoverVoiceSidecar } from "./voice-sidecar-control.js";

beforeEach(() => {
  spawnSyncMock.mockReset();
  platformMock.mockReset();
  platformMock.mockReturnValue("darwin");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("recoverVoiceSidecar", () => {
  it("reports ready once the restarted sidecar rejoins voice", async () => {
    spawnSyncMock
      .mockReturnValueOnce({
        status: 0,
        stdout: "[old] Voice connection ready\n[old] Ready! Waiting for voice input...",
        stderr: "",
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: "",
        stderr: "",
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: "[old] Voice connection ready\n[old] Ready! Waiting for voice input...",
        stderr: "",
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: [
          "Started at: 2026-03-09T04:02:24.126Z",
          "[discord-io] Logged in as Cherry#4991",
          "[discord-io] Voice connection ready",
          "[orchestrator] Ready! Waiting for voice input...",
        ].join("\n"),
        stderr: "",
      });

    const result = await recoverVoiceSidecar("cherry", {
      timeoutMs: 1000,
      pollIntervalMs: 0,
      tailLines: 16,
    });

    expect(result.ok).toBe(true);
    expect(result.detail).toContain("cold-restarted and is ready");
    expect(result.logTail.join("\n")).toContain("Logged in as Cherry#4991");
    expect(spawnSyncMock).toHaveBeenNthCalledWith(
      2,
      "launchctl",
      ["kickstart", "-k", `gui/${process.getuid?.()}/com.cherry.realtime-voice`],
      expect.objectContaining({ encoding: "utf8", timeout: 5000 }),
    );
  });

  it("reports launchctl failures with recent logs", async () => {
    spawnSyncMock
      .mockReturnValueOnce({
        status: 0,
        stdout: "previous log line",
        stderr: "",
      })
      .mockReturnValueOnce({
        status: 1,
        stdout: "",
        stderr: "service not found",
      })
      .mockReturnValueOnce({
        status: 0,
        stdout: "previous log line",
        stderr: "",
      });

    const result = await recoverVoiceSidecar("buddy", {
      timeoutMs: 1000,
      pollIntervalMs: 0,
      tailLines: 8,
    });

    expect(result.ok).toBe(false);
    expect(result.detail).toContain("launchctl kickstart failed");
    expect(result.detail).toContain("service not found");
  });

  it("reports unsupported hosts without invoking launchctl", async () => {
    platformMock.mockReturnValue("linux");

    const result = await recoverVoiceSidecar("buddy");

    expect(result.ok).toBe(false);
    expect(result.detail).toContain("only supported on macOS");
    expect(spawnSyncMock).not.toHaveBeenCalled();
  });
});
