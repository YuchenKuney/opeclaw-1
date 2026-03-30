import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { describe, expect, it } from "vitest";

describe("discord plugin entry", () => {
  it("loads via jiti without hanging", () => {
    const pluginPath = fileURLToPath(new URL("./index.ts", import.meta.url));
    const jiti = createJiti(import.meta.url, {
      interopDefault: true,
      extensions: [".ts", ".tsx", ".mts", ".cts", ".mtsx", ".ctsx", ".js", ".mjs", ".cjs", ".json"],
    });

    const mod = jiti(pluginPath) as { default?: { id?: string } };

    expect(mod.default?.id).toBe("discord");
  });
});
