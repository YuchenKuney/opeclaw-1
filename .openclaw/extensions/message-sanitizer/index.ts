/**
 * message-sanitizer plugin
 *
 * Sanitizes outbound messages before delivery:
 * - strips standalone JSON blocks
 * - strips leaked runtime/tool artifacts (<exec>, <final>, "Actual output parsing", etc.)
 *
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

function stripLeakedRuntimeArtifactsForUserDelivery(content: string): string {
  let text = content.replace(/\r\n?/g, "\n");

  // If the model returned explicit <final>...</final>, prefer the last final block.
  const finalBlocks = Array.from(text.matchAll(/<final>\s*([\s\S]*?)\s*<\/final>/gi))
    .map((match) => (match[1] ?? "").trim())
    .filter(Boolean);
  if (finalBlocks.length > 0) {
    text = finalBlocks[finalBlocks.length - 1] ?? text;
  }

  // Remove leaked pseudo-tool / control-tag blocks.
  text = text.replace(/<exec>\s*[\s\S]*?<\/exec>/gi, "");
  text = text.replace(/<\/?final>/gi, "");
  text = text.replace(/<\/?thinking>/gi, "");

  // Remove common leaked parser meta lines.
  text = text.replace(/\(\s*Assuming output from execution indicates success[\s\S]*?\)\s*/gi, "");

  const lines = text.split("\n");
  const kept: string[] = [];
  let skipQuotedDiagnosticNext = false;
  for (const rawLine of lines) {
    const line = rawLine ?? "";
    const normalized = line.replace(/[*_`]/g, "").trim();

    if (/^actual output parsing\s*:?\s*$/i.test(normalized)) {
      skipQuotedDiagnosticNext = true;
      continue;
    }

    if (skipQuotedDiagnosticNext) {
      const trimmed = normalized.trim();
      if (!trimmed) {
        continue;
      }
      // Drop one likely quoted parser line, then resume normal processing.
      if (
        /^["“'`].{0,500}["”'`]$/.test(trimmed) ||
        /\b(?:sync completed|anki not running|database up to date)\b/i.test(trimmed)
      ) {
        skipQuotedDiagnosticNext = false;
        continue;
      }
      skipQuotedDiagnosticNext = false;
    }

    kept.push(line);
  }

  text = kept.join("\n");

  return text.replace(/\n{3,}/g, "\n\n").trim();
}

function sanitizeForUserDelivery(content: string): string {
  const withoutArtifacts = stripLeakedRuntimeArtifactsForUserDelivery(content);
  const withoutJson = stripJsonBlocksForUserDelivery(withoutArtifacts);
  return withoutJson.trim();
}

// ── Plugin definition ──────────────────────────────────────────────────────

const plugin: OpenClawPluginDefinition = {
  id: "message-sanitizer",
  name: "Message Sanitizer",
  description: "Strips JSON and leaked runtime artifacts from outbound messages",
  version: "1.1.0",

  register(api) {
    api.on("message_sending", (event) => {
      const content = event.content;
      if (!content || typeof content !== "string") {
        return;
      }

      const hasRuntimeArtifactIndicator =
        /<\s*(?:exec|final|thinking)\b/i.test(content) ||
        /\bActual output parsing\b/i.test(content) ||
        /\bAssuming output from execution indicates success\b/i.test(content);

      // Process messages that contain JSON-like content or known leak artifacts.
      const hasJsonIndicator =
        content.includes("{") || content.includes("[") || /```json/i.test(content);
      if (!hasJsonIndicator && !hasRuntimeArtifactIndicator) {
        return;
      }

      const sanitized = sanitizeForUserDelivery(content);
      if (!sanitized) {
        api.logger.warn?.(
          "[message-sanitizer] Removed outbound message entirely after sanitization (empty result)",
        );
        return { cancel: true };
      }
      if (sanitized !== content.trim()) {
        api.logger.info?.(
          `[message-sanitizer] Sanitized outbound message (${content.length} → ${sanitized.length} chars)`,
        );
        return { content: sanitized };
      }
    });
  },
};

export default plugin;
