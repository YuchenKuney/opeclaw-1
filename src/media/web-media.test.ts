import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { importFreshModule } from "../../test/helpers/import-fresh.js";
import { resolvePreferredOpenClawTmpDir } from "../infra/tmp-openclaw-dir.js";

let loadWebMedia: typeof import("./web-media.js").loadWebMedia;

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/woAAn8B9FD5fHAAAAAASUVORK5CYII=";

let fixtureRoot = "";
let tinyPngFile = "";
let fakeHeicFile = "";

afterEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  vi.doUnmock("./image-ops.js");
  vi.doUnmock("./mime.js");
  vi.doUnmock("./ffmpeg-exec.js");
});

beforeAll(async () => {
  ({ loadWebMedia } = await import("./web-media.js"));
  fixtureRoot = await fs.mkdtemp(path.join(resolvePreferredOpenClawTmpDir(), "web-media-core-"));
  tinyPngFile = path.join(fixtureRoot, "tiny.png");
  await fs.writeFile(tinyPngFile, Buffer.from(TINY_PNG_BASE64, "base64"));
  fakeHeicFile = path.join(fixtureRoot, "tiny.heic");
  await fs.writeFile(fakeHeicFile, Buffer.from(TINY_PNG_BASE64, "base64"));
});

afterAll(async () => {
  if (fixtureRoot) {
    await fs.rm(fixtureRoot, { recursive: true, force: true });
  }
});

describe("loadWebMedia", () => {
  function createLocalWebMediaOptions() {
    return {
      maxBytes: 1024 * 1024,
      localRoots: [fixtureRoot],
    };
  }

  async function expectRejectedWebMedia(
    url: string,
    expectedError: Record<string, unknown> | RegExp,
    setup?: () => { restore?: () => void; mockRestore?: () => void } | undefined,
  ) {
    const restoreHandle = setup?.();
    try {
      if (expectedError instanceof RegExp) {
        await expect(loadWebMedia(url, createLocalWebMediaOptions())).rejects.toThrow(
          expectedError,
        );
        return;
      }
      await expect(loadWebMedia(url, createLocalWebMediaOptions())).rejects.toMatchObject(
        expectedError,
      );
    } finally {
      restoreHandle?.mockRestore?.();
      restoreHandle?.restore?.();
    }
  }

  async function expectRejectedWebMediaWithoutFilesystemAccess(params: {
    url: string;
    expectedError: Record<string, unknown> | RegExp;
    setup?: () => { restore?: () => void; mockRestore?: () => void } | undefined;
  }) {
    const realpathSpy = vi.spyOn(fs, "realpath");
    try {
      await expectRejectedWebMedia(params.url, params.expectedError, params.setup);
      expect(realpathSpy).not.toHaveBeenCalled();
    } finally {
      realpathSpy.mockRestore();
    }
  }

  async function expectLoadedWebMediaCase(url: string) {
    const result = await loadWebMedia(url, createLocalWebMediaOptions());
    expect(result.kind).toBe("image");
    expect(result.buffer.length).toBeGreaterThan(0);
  }

  it.each([
    {
      name: "allows localhost file URLs for local files",
      createUrl: () => {
        const fileUrl = pathToFileURL(tinyPngFile);
        fileUrl.hostname = "localhost";
        return fileUrl.href;
      },
    },
  ] as const)("$name", async ({ createUrl }) => {
    await expectLoadedWebMediaCase(createUrl());
  });

  it.each([
    {
      name: "rejects remote-host file URLs before filesystem checks",
      url: "file://attacker/share/evil.png",
      expectedError: { code: "invalid-file-url" },
    },
    {
      name: "rejects remote-host file URLs with the explicit error message before filesystem checks",
      url: "file://attacker/share/evil.png",
      expectedError: /remote hosts are not allowed/i,
    },
    {
      name: "rejects Windows network paths before filesystem checks",
      url: "\\\\attacker\\share\\evil.png",
      expectedError: { code: "network-path-not-allowed" },
      setup: () => vi.spyOn(process, "platform", "get").mockReturnValue("win32"),
    },
  ] as const)("$name", async (testCase) => {
    await expectRejectedWebMediaWithoutFilesystemAccess(testCase);
  });

  it("normalizes HEIC local files to JPEG output", async () => {
    const result = await loadWebMedia(fakeHeicFile, createLocalWebMediaOptions());

    expect(result.kind).toBe("image");
    expect(result.contentType).toBe("image/jpeg");
    expect(result.fileName).toBe("tiny.jpg");
    expect(result.buffer[0]).toBe(0xff);
    expect(result.buffer[1]).toBe(0xd8);
  });

  it("converts parameterized HEIC mime types before JPEG optimization", async () => {
    const inputBuffer = Buffer.from("fake-heic");
    const convertedBuffer = Buffer.from("converted-jpeg-source");
    const optimizedBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    const convertHeicToJpegMock = vi.fn().mockResolvedValueOnce(convertedBuffer);
    const resizeToJpegMock = vi.fn().mockResolvedValueOnce(optimizedBuffer);
    vi.doMock("./image-ops.js", async () => {
      const actual = await vi.importActual<typeof import("./image-ops.js")>("./image-ops.js");
      return {
        ...actual,
        convertHeicToJpeg: convertHeicToJpegMock,
        resizeToJpeg: resizeToJpegMock,
      };
    });
    const { optimizeImageToJpeg } = await importFreshModule<typeof import("./web-media.js")>(
      import.meta.url,
      "./web-media.js?scope=heic-mime-params",
    );

    const result = await optimizeImageToJpeg(inputBuffer, 1024, {
      contentType: "image/heic; charset=binary",
      fileName: "tiny.heic",
    });

    expect(convertHeicToJpegMock).toHaveBeenCalledWith(inputBuffer);
    expect(resizeToJpegMock).toHaveBeenCalledWith(
      expect.objectContaining({
        buffer: convertedBuffer,
        maxSide: 2048,
        quality: 80,
      }),
    );
    expect(result.buffer).toBe(optimizedBuffer);
  });

  it("relabels audio-only webm files as audio before delivery", async () => {
    const audioOnlyWebmFile = path.join(fixtureRoot, "voice.webm");
    await fs.writeFile(audioOnlyWebmFile, Buffer.from("fake-webm"));
    const detectMimeMock = vi.fn().mockResolvedValueOnce("video/webm");
    const runFfprobeMock = vi.fn().mockResolvedValueOnce("audio\n");
    vi.doMock("./mime.js", async () => {
      const actual = await vi.importActual<typeof import("./mime.js")>("./mime.js");
      return {
        ...actual,
        detectMime: detectMimeMock,
      };
    });
    vi.doMock("./ffmpeg-exec.js", async () => {
      const actual = await vi.importActual<typeof import("./ffmpeg-exec.js")>("./ffmpeg-exec.js");
      return {
        ...actual,
        runFfprobe: runFfprobeMock,
      };
    });
    const { loadWebMedia: loadFreshWebMedia } = await importFreshModule<
      typeof import("./web-media.js")
    >(import.meta.url, "./web-media.js?scope=audio-only-webm");

    const result = await loadFreshWebMedia(audioOnlyWebmFile, createLocalWebMediaOptions());

    expect(detectMimeMock).toHaveBeenCalledTimes(1);
    expect(runFfprobeMock).toHaveBeenCalledTimes(1);
    expect(result.kind).toBe("audio");
    expect(result.contentType).toBe("audio/webm");
  });
});
