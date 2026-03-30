---
summary: "Reliable Discord image/video delivery from isolated cron jobs"
read_when:
  - Discord media cron jobs say ok but no file appears
  - You need explicit image/video delivery from an isolated automation run
title: "Discord Media Delivery"
---

# Discord media delivery

Use this pattern when an isolated cron job must send images or videos to Discord itself.

## Recommended pattern

1. Use the message tool with an explicit `channel` and `target`.
2. Send each media file explicitly with `filePath`/`mediaUrl`.
3. Put the user-facing caption in the same send.
4. After every explicit send succeeds, return exactly `NO_REPLY`.

Do not rely on the `MEDIA:` prefix for isolated cron delivery. That prefix only marks generated
files; it does not guarantee that the file was posted to Discord.

## Discord compatibility rule

When a send includes a single file plus text-only components (`components.text` and/or `text`
blocks), OpenClaw automatically falls back to a classic Discord attachment message. This keeps the
upload visible as a normal attachment in Discord clients.

Use full components v2 file layouts only when you actually need richer component UI.

## Cron behavior

- Isolated cron runs may still use the message tool even when `delivery.mode = "announce"`.
- If the isolated run already sent to the same Discord target via the message tool, OpenClaw skips
  the duplicate announce delivery.
- If you explicitly deliver the final media yourself, return `NO_REPLY` so the run does not emit an
  extra plain-text summary.

## Prompt template

```text
Use the message tool to send the image to channel:1478088708250009683 on Discord with accountId
"cherry". Include the caption in the same send. Then send the video the same way. After both sends
succeed, reply with NO_REPLY.
```

## Quick verification

After a run completes, verify both the run and the posted Discord message:

```bash
openclaw cron runs --id <jobId> --limit 5
openclaw logs --follow
```

Look for:

- a successful `message` tool call with the expected Discord target
- a posted Discord message whose `attachments` field is non-empty for classic attachment sends
- no extra fallback announce after the explicit media send

Related:

- [/automation/cron-jobs](/automation/cron-jobs)
- [/channels/discord](/channels/discord)
- [/channels/troubleshooting](/channels/troubleshooting)
