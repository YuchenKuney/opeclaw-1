import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearFastTestEnv,
  loadRunCronIsolatedAgentTurn,
  mockRunCronFallbackPassthrough,
  resetRunCronIsolatedAgentTurnHarness,
  resolveCronDeliveryPlanMock,
  resolveDeliveryTargetMock,
  restoreFastTestEnv,
  runEmbeddedPiAgentMock,
} from "./run.test-harness.js";

const runCronIsolatedAgentTurn = await loadRunCronIsolatedAgentTurn();

function makeParams() {
  return {
    cfg: {},
    deps: {} as never,
    job: {
      id: "message-tool-policy",
      name: "Message Tool Policy",
      schedule: { kind: "every", everyMs: 60_000 },
      sessionTarget: "isolated",
      payload: { kind: "agentTurn", message: "send a message" },
      delivery: { mode: "none" },
    } as never,
    message: "send a message",
    sessionKey: "cron:message-tool-policy",
  };
}

describe("runCronIsolatedAgentTurn message tool policy", () => {
  let previousFastTestEnv: string | undefined;

  async function expectMessageToolPolicyForPlan(params: {
    plan: {
      requested: boolean;
      mode: "none" | "announce";
      channel?: string;
      to?: string;
    };
    deliveryContract?: "cron-owned" | "shared";
    expectedDisableMessageTool: boolean;
    expectedRequireExplicitMessageTarget: boolean;
  }) {
    mockRunCronFallbackPassthrough();
    resolveCronDeliveryPlanMock.mockReturnValue(params.plan);
    await runCronIsolatedAgentTurn({
      ...makeParams(),
      ...(params.deliveryContract ? { deliveryContract: params.deliveryContract } : {}),
    });
    expect(runEmbeddedPiAgentMock).toHaveBeenCalledTimes(1);
    expect(runEmbeddedPiAgentMock.mock.calls[0]?.[0]?.disableMessageTool).toBe(
      params.expectedDisableMessageTool,
    );
    expect(runEmbeddedPiAgentMock.mock.calls[0]?.[0]?.requireExplicitMessageTarget).toBe(
      params.expectedRequireExplicitMessageTarget,
    );
  }

  beforeEach(() => {
    previousFastTestEnv = clearFastTestEnv();
    resetRunCronIsolatedAgentTurnHarness();
    resolveDeliveryTargetMock.mockResolvedValue({
      ok: true,
      channel: "telegram",
      to: "123",
      accountId: undefined,
      error: undefined,
    });
  });

  afterEach(() => {
    restoreFastTestEnv(previousFastTestEnv);
  });

  it('keeps the message tool enabled for cron-owned runs when delivery.mode is "none"', async () => {
    await expectMessageToolPolicyForPlan({
      plan: {
        requested: false,
        mode: "none",
      },
      expectedDisableMessageTool: false,
      expectedRequireExplicitMessageTarget: false,
    });
  });

  it("keeps the message tool enabled and requires an explicit target when cron delivery is active", async () => {
    await expectMessageToolPolicyForPlan({
      plan: {
        requested: true,
        mode: "announce",
        channel: "telegram",
        to: "123",
      },
      expectedDisableMessageTool: false,
      expectedRequireExplicitMessageTarget: true,
    });
  });

  it("keeps the message tool enabled when cron delivery target resolution fails", async () => {
    resolveDeliveryTargetMock.mockResolvedValue({
      ok: false,
      channel: undefined,
      to: undefined,
      accountId: undefined,
      error: new Error("missing target"),
    });
    await expectMessageToolPolicyForPlan({
      plan: {
        requested: true,
        mode: "announce",
        channel: "telegram",
        to: "123",
      },
      expectedDisableMessageTool: false,
      expectedRequireExplicitMessageTarget: false,
    });
  });

  it("keeps the message tool enabled for shared callers when delivery is not requested", async () => {
    await expectMessageToolPolicyForPlan({
      plan: {
        requested: false,
        mode: "none",
      },
      deliveryContract: "shared",
      expectedDisableMessageTool: false,
      expectedRequireExplicitMessageTarget: false,
    });
  });

  it("keeps the previous shared-caller behavior when delivery is active", async () => {
    await expectMessageToolPolicyForPlan({
      plan: {
        requested: true,
        mode: "announce",
        channel: "telegram",
        to: "123",
      },
      deliveryContract: "shared",
      expectedDisableMessageTool: true,
      expectedRequireExplicitMessageTarget: true,
    });
  });
});
