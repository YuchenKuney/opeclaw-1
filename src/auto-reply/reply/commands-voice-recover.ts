import { logVerbose } from "../../globals.js";
import { recoverVoiceSidecar, type VoiceSidecarId } from "../../infra/voice-sidecar-control.js";
import type { CommandHandler } from "./commands-types.js";

const RECOVER_COMMANDS: Record<string, VoiceSidecarId> = {
  "/cherry-recover": "cherry",
  "/buddy-recover": "buddy",
};

function findLogLine(lines: string[], needle: string): string | null {
  return lines.find((line) => line.includes(needle)) ?? null;
}

function trimLogPrefix(line: string | null): string {
  if (!line) {
    return "";
  }
  return line.replace(/^\[[^\]]+\]\s*/, "").trim();
}

function formatRecoveryReply(params: {
  result: Awaited<ReturnType<typeof recoverVoiceSidecar>>;
}): string {
  const { result } = params;
  if (result.ok) {
    const started = trimLogPrefix(findLogLine(result.logTail, "Started at:"));
    const login = trimLogPrefix(findLogLine(result.logTail, "Logged in as"));
    const voiceReady = findLogLine(result.logTail, "Voice connection ready");
    const waiting = findLogLine(result.logTail, "Ready! Waiting for voice input...");

    const parts = [`✅ ${result.displayName} voice recovered`];
    if (started) {
      parts.push(`Started: ${started.replace(/^Started at:\s*/, "")}`);
    }
    if (login) {
      parts.push(`Login: ${login}`);
    }
    if (voiceReady) {
      parts.push("Voice: ready");
    }
    if (waiting) {
      parts.push("Status: waiting for input");
    }
    return parts.join("\n");
  }

  const header = `⚠️ ${result.detail}`;
  if (result.logTail.length === 0) {
    return header;
  }
  const tail = result.logTail.slice(-8).join("\n");
  return `${header}\nRecent log:\n\`\`\`text\n${tail}\n\`\`\``;
}

export const handleVoiceRecoverCommand: CommandHandler = async (params, allowTextCommands) => {
  if (!allowTextCommands) {
    return null;
  }

  const sidecar = RECOVER_COMMANDS[params.command.commandBodyNormalized];
  if (!sidecar) {
    return null;
  }

  if (!params.command.isAuthorizedSender) {
    logVerbose(
      `Ignoring ${params.command.commandBodyNormalized} from unauthorized sender: ${params.command.senderId || "<unknown>"}`,
    );
    return { shouldContinue: false };
  }

  if (!params.command.senderIsOwner) {
    logVerbose(
      `Ignoring ${params.command.commandBodyNormalized} from non-owner sender: ${params.command.senderId || "<unknown>"}`,
    );
    return {
      shouldContinue: false,
      reply: { text: `❌ ${params.command.commandBodyNormalized} is owner-only.` },
    };
  }

  const result = await recoverVoiceSidecar(sidecar);
  return {
    shouldContinue: false,
    reply: {
      text: formatRecoveryReply({
        result,
      }),
    },
  };
};
