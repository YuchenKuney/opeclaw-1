/**
 * message-sanitizer plugin
 *
 * Strips standalone JSON blocks from outbound messages before delivery.
 * This runs as a `message_sending` hook so it works without modifying
 * OpenClaw source code and survives upgrades.
 */

import type { OpenClawPluginDefinition } from "openclaw/plugin-sdk";

// ── JSON stripping logic (ported from subagent-announce.ts patch) ──────────

function stripJsonBlocksForUserDelivery(findings: string): string {
  let text = findings.replace(/\r\n?/g, "\n");

  // Remove fenced JSON blocks first.
  text = text.replace(/```(?:json|jsonc|json5)\s*[\s\S]*?```/gi, "");

  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const startTrimmed = lines[i]?.trim() ?? "";
    if (!startTrimmed || (!startTrimmed.startsWith("{") && !startTrimmed.startsWith("["))) {
      continue;
    }

    let matchEnd = -1;
    const maxCandidateEnd = Math.min(lines.length - 1, i + 399);
    for (let j = i; j <= maxCandidateEnd; j += 1) {
      const candidate = lines
        .slice(i, j + 1)
        .join("\n")
        .trim();
      if (!candidate) {
        continue;
      }
      const first = candidate[0];
      const last = candidate[candidate.length - 1];
      const candidateLooksClosed =
        (first === "{" && last === "}") || (first === "[" && last === "]");
      if (!candidateLooksClosed) {
        continue;
      }
      try {
        JSON.parse(candidate);
        matchEnd = j;
      } catch {
        // keep extending candidate until it forms valid JSON or reaches the limit
      }
    }

    if (matchEnd < i) {
      continue;
    }

    let removeFrom = i;
    const prevLine = lines[i - 1]?.trim() ?? "";
    if (/\bjson\b/i.test(prevLine)) {
      removeFrom = i - 1;
    }
    lines.splice(removeFrom, matchEnd - removeFrom + 1, "");
    i = Math.max(-1, removeFrom - 1);
  }

  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function sanitizeForUserDelivery(content: string): string {
  const stripped = stripJsonBlocksForUserDelivery(content);
  // If stripping removed everything meaningful, fall back to original.
  return stripped.trim() || content.trim();
}

// ── Plugin definition ──────────────────────────────────────────────────────

const plugin: OpenClawPluginDefinition = {
  id: "message-sanitizer",
  name: "Message Sanitizer",
  description: "Strips standalone JSON blocks from outbound messages",
  version: "1.0.0",

  register(api) {
    api.on("message_sending", (event) => {
      const content = event.content;
      if (!content || typeof content !== "string") {
        return;
      }

      // Only process messages that actually contain JSON-like content.
      const hasJsonIndicator =
        content.includes("{") || content.includes("[") || /```json/i.test(content);
      if (!hasJsonIndicator) {
        return;
      }

      const sanitized = sanitizeForUserDelivery(content);
      if (sanitized !== content) {
        api.logger.info?.(
          `[message-sanitizer] Stripped JSON from outbound message (${content.length} → ${sanitized.length} chars)`,
        );
        return { content: sanitized };
      }
    });
  },
};

export default plugin;
