import type { OpenClawConfig } from "openclaw/plugin-sdk/config-runtime";

type SearxngPluginConfig = {
  webSearch?: {
    baseUrl?: string;
    categories?: string;
    language?: string;
  };
};

export function resolveSearxngWebSearchConfig(
  config?: OpenClawConfig,
): SearxngPluginConfig["webSearch"] | undefined {
  const pluginConfig = config?.plugins?.entries?.searxng?.config as SearxngPluginConfig | undefined;
  const webSearch = pluginConfig?.webSearch;
  if (webSearch && typeof webSearch === "object" && !Array.isArray(webSearch)) {
    return webSearch;
  }
  return undefined;
}

export function resolveSearxngBaseUrl(
  config?: OpenClawConfig,
  env?: NodeJS.ProcessEnv,
): string | undefined {
  // Plugin config takes precedence over env var.
  const fromConfig = resolveSearxngWebSearchConfig(config)?.baseUrl;
  if (typeof fromConfig === "string" && fromConfig.trim()) {
    return fromConfig.trim().replace(/\/+$/, "");
  }
  const fromEnv = (env ?? process.env).SEARXNG_BASE_URL;
  if (typeof fromEnv === "string" && fromEnv.trim()) {
    return fromEnv.trim().replace(/\/+$/, "");
  }
  return undefined;
}

export function resolveSearxngCategories(config?: OpenClawConfig): string | undefined {
  const categories = resolveSearxngWebSearchConfig(config)?.categories;
  if (typeof categories !== "string") {
    return undefined;
  }
  const trimmed = categories.trim();
  return trimmed || undefined;
}

export function resolveSearxngLanguage(config?: OpenClawConfig): string | undefined {
  const language = resolveSearxngWebSearchConfig(config)?.language;
  if (typeof language !== "string") {
    return undefined;
  }
  const trimmed = language.trim();
  return trimmed || undefined;
}
