const DISCORD_PLUGIN_SDK_MODULE_URL = new URL(
  import.meta.url.includes("/dist/")
    ? "../../../plugin-sdk/discord.js"
    : "../../../dist/plugin-sdk/discord.js",
  import.meta.url,
).href;

type DiscordPluginSdkModule = typeof import("../../../dist/plugin-sdk/discord.js");

let discordPluginSdkModulePromise: Promise<DiscordPluginSdkModule> | undefined;

export async function loadDiscordPluginSdkModule(): Promise<DiscordPluginSdkModule> {
  discordPluginSdkModulePromise ??= import(
    DISCORD_PLUGIN_SDK_MODULE_URL
  ) as Promise<DiscordPluginSdkModule>;
  return await discordPluginSdkModulePromise;
}
