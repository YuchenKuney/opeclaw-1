import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MessageFlags } from "discord-api-types/v10";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

let clearDiscordComponentEntries: typeof import("./components-registry.js").clearDiscordComponentEntries;
let registerDiscordComponentEntries: typeof import("./components-registry.js").registerDiscordComponentEntries;
let resolveDiscordComponentEntry: typeof import("./components-registry.js").resolveDiscordComponentEntry;
let resolveDiscordModalEntry: typeof import("./components-registry.js").resolveDiscordModalEntry;
let buildDiscordComponentMessage: typeof import("./components.js").buildDiscordComponentMessage;
let buildDiscordComponentMessageFlags: typeof import("./components.js").buildDiscordComponentMessageFlags;
let readDiscordComponentSpec: typeof import("./components.js").readDiscordComponentSpec;

beforeAll(async () => {
  ({
    clearDiscordComponentEntries,
    registerDiscordComponentEntries,
    resolveDiscordComponentEntry,
    resolveDiscordModalEntry,
  } = await import("./components-registry.js"));
  ({ buildDiscordComponentMessage, buildDiscordComponentMessageFlags, readDiscordComponentSpec } =
    await import("./components.js"));
});

describe("discord components", () => {
  it("builds v2 containers with modal trigger", () => {
    const spec = readDiscordComponentSpec({
      text: "Choose a path",
      blocks: [
        {
          type: "actions",
          buttons: [{ label: "Approve", style: "success", callbackData: "codex:approve" }],
        },
      ],
      modal: {
        title: "Details",
        callbackData: "codex:modal",
        allowedUsers: ["discord:user-1"],
        fields: [{ type: "text", label: "Requester" }],
      },
    });
    if (!spec) {
      throw new Error("Expected component spec to be parsed");
    }

    const result = buildDiscordComponentMessage({ spec });
    expect(result.components).toHaveLength(1);
    expect(result.components[0]?.isV2).toBe(true);
    expect(buildDiscordComponentMessageFlags(result.components)).toBe(MessageFlags.IsComponentsV2);
    expect(result.modals).toHaveLength(1);

    const trigger = result.entries.find((entry) => entry.kind === "modal-trigger");
    expect(trigger?.modalId).toBe(result.modals[0]?.id);
    expect(result.entries.find((entry) => entry.kind === "button")?.callbackData).toBe(
      "codex:approve",
    );
    expect(result.modals[0]?.callbackData).toBe("codex:modal");
    expect(result.modals[0]?.allowedUsers).toEqual(["discord:user-1"]);
  });

  it("requires options for modal select fields", () => {
    expect(() =>
      readDiscordComponentSpec({
        modal: {
          title: "Details",
          fields: [{ type: "select", label: "Priority" }],
        },
      }),
    ).toThrow("options");
  });

  it("requires attachment references for file blocks", () => {
    expect(() =>
      readDiscordComponentSpec({
        blocks: [{ type: "file", file: "https://example.com/report.pdf" }],
      }),
    ).toThrow("attachment://");
    expect(() =>
      readDiscordComponentSpec({
        blocks: [{ type: "file", file: "attachment://" }],
      }),
    ).toThrow("filename");
  });

  it("can omit session binding for proactive forms", () => {
    const spec = readDiscordComponentSpec({
      bindSession: false,
      modal: {
        title: "Checkin",
        fields: [{ type: "text", label: "How are you?" }],
      },
    });
    if (!spec) {
      throw new Error("Expected component spec to be parsed");
    }

    const result = buildDiscordComponentMessage({
      spec,
      sessionKey: "agent:main:discord:isolated:test",
      agentId: "main",
      accountId: "cherry",
    });

    expect(spec.bindSession).toBe(false);
    expect(result.entries.every((entry) => entry.sessionKey === undefined)).toBe(true);
    expect(result.modals.every((entry) => entry.sessionKey === undefined)).toBe(true);
    expect(result.entries.every((entry) => entry.agentId === "main")).toBe(true);
    expect(result.modals.every((entry) => entry.accountId === "cherry")).toBe(true);
  });

  it("propagates explicit component expiry to entries and modals", () => {
    const spec = readDiscordComponentSpec({
      expiresAtMs: 1_763_616_000_000,
      blocks: [{ type: "actions", buttons: [{ label: "Approve", callbackData: "codex:approve" }] }],
      modal: {
        title: "Checkin",
        fields: [{ type: "text", label: "How are you?" }],
      },
    });
    if (!spec) {
      throw new Error("Expected component spec to be parsed");
    }

    const result = buildDiscordComponentMessage({ spec });

    expect(spec.expiresAtMs).toBe(1_763_616_000_000);
    expect(result.entries.every((entry) => entry.expiresAt === 1_763_616_000_000)).toBe(true);
    expect(result.modals.every((entry) => entry.expiresAt === 1_763_616_000_000)).toBe(true);
  });
});

describe("discord component registry", () => {
  beforeEach(() => {
    clearDiscordComponentEntries();
  });

  it("registers and consumes component entries", () => {
    registerDiscordComponentEntries({
      entries: [{ id: "btn_1", kind: "button", label: "Confirm" }],
      modals: [
        {
          id: "mdl_1",
          title: "Details",
          fields: [{ id: "fld_1", name: "name", label: "Name", type: "text" }],
        },
      ],
      messageId: "msg_1",
      ttlMs: 1000,
    });

    const entry = resolveDiscordComponentEntry({ id: "btn_1", consume: false });
    expect(entry?.messageId).toBe("msg_1");

    const modal = resolveDiscordModalEntry({ id: "mdl_1", consume: false });
    expect(modal?.messageId).toBe("msg_1");

    const consumed = resolveDiscordComponentEntry({ id: "btn_1" });
    expect(consumed?.id).toBe("btn_1");
    expect(resolveDiscordComponentEntry({ id: "btn_1" })).toBeNull();
  });

  it("resolves persisted entries after the in-memory registry is reset", () => {
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    const previousLegacyStateDir = process.env.CLAWDBOT_STATE_DIR;
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-discord-components-"));

    process.env.OPENCLAW_STATE_DIR = stateDir;
    delete process.env.CLAWDBOT_STATE_DIR;

    try {
      clearDiscordComponentEntries();
      registerDiscordComponentEntries({
        entries: [{ id: "btn_2", kind: "button", label: "Confirm" }],
        modals: [
          {
            id: "mdl_2",
            title: "Details",
            fields: [{ id: "fld_2", name: "notes", label: "Notes", type: "text" }],
          },
        ],
        messageId: "msg_2",
        ttlMs: 1000,
      });

      clearDiscordComponentEntries();

      const persistedEntry = resolveDiscordComponentEntry({ id: "btn_2", consume: false });
      expect(persistedEntry?.messageId).toBe("msg_2");

      const persistedModal = resolveDiscordModalEntry({ id: "mdl_2", consume: false });
      expect(persistedModal?.messageId).toBe("msg_2");

      const consumedEntry = resolveDiscordComponentEntry({ id: "btn_2" });
      expect(consumedEntry?.id).toBe("btn_2");

      clearDiscordComponentEntries();
      expect(resolveDiscordComponentEntry({ id: "btn_2" })).toBeNull();
    } finally {
      clearDiscordComponentEntries();
      if (previousStateDir === undefined) {
        delete process.env.OPENCLAW_STATE_DIR;
      } else {
        process.env.OPENCLAW_STATE_DIR = previousStateDir;
      }
      if (previousLegacyStateDir === undefined) {
        delete process.env.CLAWDBOT_STATE_DIR;
      } else {
        process.env.CLAWDBOT_STATE_DIR = previousLegacyStateDir;
      }
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  });
});
