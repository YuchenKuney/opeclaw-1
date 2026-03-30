import type { LocalMediaRoot } from "./local-media-access.js";

export type OutboundMediaLoadParams = {
  maxBytes?: number;
  mediaLocalRoots?: readonly LocalMediaRoot[];
  optimizeImages?: boolean;
};

export type OutboundMediaLoadOptions = {
  maxBytes?: number;
  localRoots?: readonly LocalMediaRoot[];
  optimizeImages?: boolean;
};

export function resolveOutboundMediaLocalRoots(
  mediaLocalRoots?: readonly LocalMediaRoot[],
): readonly LocalMediaRoot[] | undefined {
  // Preserve an explicit empty allowlist as deny-all instead of falling back
  // to default local media roots.
  return mediaLocalRoots === undefined ? undefined : mediaLocalRoots;
}

export function buildOutboundMediaLoadOptions(
  params: OutboundMediaLoadParams = {},
): OutboundMediaLoadOptions {
  const localRoots = resolveOutboundMediaLocalRoots(params.mediaLocalRoots);
  return {
    ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
    ...(localRoots !== undefined ? { localRoots } : {}),
    ...(params.optimizeImages !== undefined ? { optimizeImages: params.optimizeImages } : {}),
  };
}
