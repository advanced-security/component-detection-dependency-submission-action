import { jest } from "@jest/globals";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const executeScanner = jest.fn();
const submitSnapshot = jest.fn().mockResolvedValue(undefined);
const getRelease = jest.fn().mockRejectedValue(new Error("release unavailable"));
const download: jest.MockedFunction<typeof fetch> = jest.fn();
const warning = jest.fn();
const errorLog = jest.fn();
const setSecret = jest.fn();

jest.unstable_mockModule("@actions/exec", () => ({ exec: executeScanner }));
jest.unstable_mockModule("undici", () => ({
  EnvHttpProxyAgent: class {},
  fetch: download,
}));
const core = await import("@actions/core");
jest.unstable_mockModule("@actions/core", () => ({
  ...core,
  warning,
  error: errorLog,
  setSecret,
}));
jest.unstable_mockModule("octokit", () => ({
  Octokit: class {
    request = getRelease;
  },
}));
jest.unstable_mockModule("@github/dependency-submission-toolkit", () => ({
  PackageCache: class {},
  BuildTarget: class {},
  Package: class {},
  Manifest: class {},
  Snapshot: class {
    addManifest() {}
  },
  submitSnapshot,
}));

const emptyScanResult = JSON.stringify({
  componentsFound: [],
  dependencyGraphs: {},
});

const originalCwd = process.cwd();
const originalExitCode = process.exitCode;
const originalRunnerTemp = process.env.RUNNER_TEMP;
const originalDownloadURL = process.env["INPUT_COMPONENT-DETECTION-URL"];
const originalDownloadHeaders = process.env["INPUT_COMPONENT-DETECTION-HEADERS"];
let scanDirectory: string;
let runnerTempDirectory: string;
let scanResultPath: string;

beforeEach(() => {
  jest.resetModules();
  executeScanner.mockReset();
  submitSnapshot.mockClear();
  getRelease.mockReset().mockRejectedValue(new Error("release unavailable"));
  download.mockReset();
  warning.mockClear();
  errorLog.mockClear();
  setSecret.mockClear();
  scanDirectory = mkdtempSync(join(tmpdir(), "component-detection-test-"));
  runnerTempDirectory = mkdtempSync(join(tmpdir(), "component-detection-temp-"));
  scanResultPath = join(runnerTempDirectory, "component-detection-output.json");
  process.chdir(scanDirectory);
  process.env.RUNNER_TEMP = runnerTempDirectory;
  process.env.GITHUB_RUN_ID = "123";
  process.env.GITHUB_JOB = "dependency-submission";
  process.env["INPUT_FAIL-ON-EMPTY"] = "false";
  delete process.env["INPUT_COMPONENT-DETECTION-URL"];
  delete process.env["INPUT_COMPONENT-DETECTION-HEADERS"];
});

afterEach(() => {
  jest.useRealTimers();
  process.chdir(originalCwd);
  rmSync(scanDirectory, { recursive: true, force: true });
  rmSync(runnerTempDirectory, { recursive: true, force: true });
  process.exitCode = originalExitCode;
  if (originalRunnerTemp === undefined) {
    delete process.env.RUNNER_TEMP;
  } else {
    process.env.RUNNER_TEMP = originalRunnerTemp;
  }
  delete process.env.GITHUB_RUN_ID;
  delete process.env.GITHUB_JOB;
  delete process.env["INPUT_FAIL-ON-EMPTY"];
  if (originalDownloadURL === undefined) {
    delete process.env["INPUT_COMPONENT-DETECTION-URL"];
  } else {
    process.env["INPUT_COMPONENT-DETECTION-URL"] = originalDownloadURL;
  }
  if (originalDownloadHeaders === undefined) {
    delete process.env["INPUT_COMPONENT-DETECTION-HEADERS"];
  } else {
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = originalDownloadHeaders;
  }
});

async function runActionWithOldResult() {
  writeFileSync(scanResultPath, emptyScanResult);
  const { default: detection } = await import("./componentDetection");
  jest.spyOn(detection, "downloadLatestRelease").mockResolvedValue(undefined);

  await import("./index");
  await new Promise((resolve) => setImmediate(resolve));
}

test("does not submit a previous scan's result after the scanner fails", async () => {
  executeScanner.mockRejectedValue(new Error("scanner failed"));

  await runActionWithOldResult();

  expect(process.exitCode).toBe(1);
  expect(submitSnapshot).not.toHaveBeenCalled();
});

test("does not submit a previous scan's result when no fresh output is written", async () => {
  executeScanner.mockResolvedValue(0);

  await runActionWithOldResult();

  expect(process.exitCode).toBe(1);
  expect(submitSnapshot).not.toHaveBeenCalled();
});

test("does not submit when the scanner cannot be downloaded", async () => {
  jest.useFakeTimers();
  executeScanner.mockImplementation(async () => {
    writeFileSync(scanResultPath, emptyScanResult);
    return 0;
  });

  await import("./index");
  await jest.runAllTimersAsync();

  expect(process.exitCode).toBe(1);
  expect(submitSnapshot).not.toHaveBeenCalled();
  expect(executeScanner).not.toHaveBeenCalled();
  expect(getRelease).toHaveBeenCalledTimes(3);
});

describe("detector acquisition", () => {
  const assetURL = "https://github.com/microsoft/component-detection/releases/download/test/component-detection";

  beforeEach(() => {
    jest.useFakeTimers();
    getRelease.mockResolvedValue({
      data: {
        assets: [{
          name: process.platform === "win32" ? "component-detection-win-x64.exe" : "component-detection-linux-x64",
          browser_download_url: assetURL,
        }],
      },
    });
  });

  test("retries two HTTP failures and writes only the successful binary", async () => {
    download
      .mockResolvedValueOnce(new Response("<html>error</html>", { status: 503, statusText: "Service Unavailable" }))
      .mockResolvedValueOnce(new Response("rate limited", { status: 429, statusText: "Too Many Requests" }))
      .mockResolvedValueOnce(new Response("detector binary"));
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    await jest.advanceTimersByTimeAsync(0);
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
    await jest.advanceTimersByTimeAsync(1000);
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
    await jest.advanceTimersByTimeAsync(2000);
    await acquisition;

    expect(download).toHaveBeenCalledTimes(3);
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("detector binary");
    expect(warning).toHaveBeenNthCalledWith(1, expect.stringContaining("HTTP 503 Service Unavailable"));
    expect(warning).toHaveBeenNthCalledWith(2, expect.stringContaining("HTTP 429 Too Many Requests"));
    expect(errorLog).not.toHaveBeenCalled();
  });

  test("preserves HTTP details when cancelling an errored response body fails", async () => {
    const failedBodyResponse = new Response(new ReadableStream({
      start(controller) {
        controller.error(new Error("response body failed"));
      },
    }), { status: 503, statusText: "Service Unavailable" });
    download.mockResolvedValue(failedBodyResponse);
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    const rejection = expect(acquisition).rejects.toThrow(
      `HTTP 503 Service Unavailable (${assetURL})`
    );
    await jest.runAllTimersAsync();
    await rejection;

    expect(warning).toHaveBeenCalledWith(expect.stringContaining(`HTTP 503 Service Unavailable (${assetURL})`));
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining(`HTTP 503 Service Unavailable (${assetURL})`));
  });

  test("does not overwrite or execute a previous binary after three HTTP failures", async () => {
    download.mockImplementation(async () =>
      new Response("<html>error</html>", { status: 502, statusText: "Bad Gateway" })
    );
    const { default: detection } = await import("./componentDetection");
    writeFileSync(detection.componentDetectionPath, "previous binary");

    await import("./index");
    await jest.runAllTimersAsync();

    expect(download).toHaveBeenCalledTimes(3);
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("previous binary");
    expect(executeScanner).not.toHaveBeenCalled();
    expect(submitSnapshot).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
    expect(warning).toHaveBeenCalledTimes(2);
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("attempt 3/3"));
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("HTTP 502 Bad Gateway"));
  });

  test.each(["request", "response body"])("retries release lookup and an interrupted %s", async (failure) => {
    getRelease.mockRejectedValueOnce(new Error("release connection reset"));
    if (failure === "request") {
      download.mockRejectedValueOnce(new Error("download interrupted"));
    } else {
      download.mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) {
          controller.error(new Error("download interrupted"));
        },
      })));
    }
    download.mockResolvedValueOnce(new Response("detector binary"));
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    await jest.runAllTimersAsync();
    await acquisition;

    expect(getRelease).toHaveBeenCalledTimes(3);
    expect(download).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenNthCalledWith(1, expect.stringContaining("release connection reset"));
    expect(warning).toHaveBeenNthCalledWith(2, expect.stringContaining("download interrupted"));
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("detector binary");
  });

  test("includes a wrapped network cause in retry warnings and the final error", async () => {
    download.mockRejectedValue(new Error("fetch failed", {
      cause: new Error("socket hang up"),
    }));
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    const rejection = expect(acquisition).rejects.toThrow("fetch failed (caused by: socket hang up)");
    await jest.runAllTimersAsync();
    await rejection;

    expect(warning).toHaveBeenCalledTimes(2);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("fetch failed (caused by: socket hang up)"));
    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining("fetch failed (caused by: socket hang up)"));
  });

  test("succeeds immediately without retrying", async () => {
    download.mockResolvedValue(new Response("detector binary"));
    const { default: detection } = await import("./componentDetection");

    await detection.downloadLatestRelease();

    expect(getRelease).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledTimes(1);
    expect(warning).not.toHaveBeenCalled();
    expect(errorLog).not.toHaveBeenCalled();
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("detector binary");
  });

  test.each([
    "https://mirror.example.com/github/microsoft/component-detection/releases/latest/download/component-detection-linux-x64",
    "https://mirror.example.com/tools/v9.1.1/component-detection-win-x64.exe",
  ])("downloads a configured URL without GitHub API access or authentication: %s", async (url) => {
    process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
    getRelease.mockRejectedValue(new Error("GitHub API is unreachable"));
    download.mockResolvedValue(new Response("mirrored detector binary"));
    const { default: detection } = await import("./componentDetection");

    await detection.downloadLatestRelease();

    expect(getRelease).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith(new URL(url), {
      dispatcher: expect.anything(),
    });
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("mirrored detector binary");
  });

  test("retries a failing mirror without falling back to GitHub or submitting a snapshot", async () => {
    const url = "https://mirror.example.com/component-detection";
    process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
    download.mockImplementation(async () => new Response("unavailable", { status: 503 }));
    const { default: detection } = await import("./componentDetection");

    await import("./index");
    await jest.runAllTimersAsync();

    expect(getRelease).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(3);
    for (const [requestedURL] of download.mock.calls) {
      expect(requestedURL).toEqual(new URL(url));
    }
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
    expect(executeScanner).not.toHaveBeenCalled();
    expect(submitSnapshot).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  test("sends and masks arbitrary custom headers on every download attempt", async () => {
    const url = "https://mirror.example.com/component-detection";
    const headers = { "X-API-Key": "private-key", "X-Tenant": "private-tenant", Authorization: "Custom credential" };
    process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = JSON.stringify(headers);
    download
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }))
      .mockResolvedValueOnce(new Response("detector binary"));
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    await jest.runAllTimersAsync();
    await acquisition;

    expect(getRelease).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(2);
    for (const [requestedURL, options] of download.mock.calls) {
      expect(requestedURL).toEqual(new URL(url));
      expect(options).toEqual({ headers, redirect: "manual", dispatcher: expect.anything() });
    }
    for (const value of Object.values(headers)) {
      expect(setSecret).toHaveBeenCalledWith(value);
    }
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("detector binary");
  });

  test.each([301, 302, 303, 307, 308])("retains custom headers on a relative same-origin HTTP %s redirect", async (status) => {
    const url = "https://mirror.example.com/latest/scanner";
    const headers = { "X-API-Key": "private-key" };
    process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = JSON.stringify(headers);
    download
      .mockResolvedValueOnce(new Response(null, { status, headers: { location: "/releases/scanner" } }))
      .mockResolvedValueOnce(new Response("detector binary"));
    const { default: detection } = await import("./componentDetection");

    await detection.downloadLatestRelease();

    expect(download).toHaveBeenCalledTimes(2);
    expect(download).toHaveBeenNthCalledWith(2, new URL("https://mirror.example.com/releases/scanner"), {
      headers, redirect: "manual", dispatcher: expect.anything(),
    });
    expect(readFileSync(detection.componentDetectionPath, "utf8")).toBe("detector binary");
  });

  test.each([
    "https://other.example.com/scanner",
    "http://mirror.example.com/scanner",
    "https://mirror.example.com:8443/scanner",
    "https://user:password@mirror.example.com/scanner",
  ])("does not forward custom headers to an unsafe redirect: %s", async (location) => {
    const url = "https://mirror.example.com/scanner";
    process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = '{"X-API-Key":"private-key"}';
    download.mockImplementation(async () => new Response(null, { status: 302, headers: { location } }));
    const { default: detection } = await import("./componentDetection");

    const rejection = expect(detection.downloadLatestRelease()).rejects.toThrow("refused a cross-origin or credential-bearing redirect");
    await jest.runAllTimersAsync();
    await rejection;

    expect(download).toHaveBeenCalledTimes(3);
    for (const [requestedURL] of download.mock.calls) {
      expect(requestedURL).toEqual(new URL(url));
    }
    expect(getRelease).not.toHaveBeenCalled();
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
  });

  test("fails a redirect loop without writing a binary", async () => {
    process.env["INPUT_COMPONENT-DETECTION-URL"] = "https://mirror.example.com/scanner";
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = '{"X-API-Key":"private-key"}';
    download.mockImplementation(async () => new Response(null, { status: 307, headers: { location: "/scanner" } }));
    const { default: detection } = await import("./componentDetection");

    const rejection = expect(detection.downloadLatestRelease()).rejects.toThrow("exceeded 20 redirects");
    await jest.runAllTimersAsync();
    await rejection;

    expect(download).toHaveBeenCalledTimes(63);
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
  });

  test.each([
    '{"X-Key":"private-key",',
    "null",
    "[]",
    '"private-key"',
    '{"X-Key":123}',
    '{"X-Key":["private-key"]}',
    '{"Bad Header":"private-key"}',
    '{"X-Key":"private-key\\r\\nInjected: value"}',
  ])("rejects malformed headers before any network request without exposing values: %s", async (input) => {
    process.env["INPUT_COMPONENT-DETECTION-URL"] = "https://mirror.example.com/scanner";
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = input;
    const { default: detection } = await import("./componentDetection");

    const acquisition = detection.downloadLatestRelease();
    await expect(acquisition).rejects.toThrow(/^component-detection-headers (must be|contains)/);
    await expect(acquisition).rejects.not.toThrow("private-key");

    expect(getRelease).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
  });

  test("rejects headers without a custom URL before contacting GitHub", async () => {
    process.env["INPUT_COMPONENT-DETECTION-HEADERS"] = '{"X-Key":"private-key"}';
    const { default: detection } = await import("./componentDetection");

    await expect(detection.downloadLatestRelease()).rejects.toThrow("requires component-detection-url");

    expect(getRelease).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  test.each(["file:///tmp/component-detection", "ftp://mirror.example.com/component-detection", "not a URL"])(
    "rejects an invalid download URL without GitHub fallback: %s", async (url) => {
      process.env["INPUT_COMPONENT-DETECTION-URL"] = url;
      const { default: detection } = await import("./componentDetection");
      const rejection = expect(detection.downloadLatestRelease()).rejects.toThrow();

      await jest.runAllTimersAsync();
      await rejection;

      expect(getRelease).not.toHaveBeenCalled();
      expect(download).not.toHaveBeenCalled();
      expect(existsSync(detection.componentDetectionPath)).toBe(false);
    }
  );

  test("reports a missing platform asset without downloading or writing it", async () => {
    getRelease.mockResolvedValue({ data: { assets: [] } });
    const { default: detection } = await import("./componentDetection");
    const rejection = expect(detection.downloadLatestRelease()).rejects.toThrow("No Component Detection release asset");

    await jest.runAllTimersAsync();
    await rejection;

    expect(download).not.toHaveBeenCalled();
    expect(existsSync(detection.componentDetectionPath)).toBe(false);
  });
});

test("leaves a repository's own output.json untouched", async () => {
  const repositoryFile = join(scanDirectory, "output.json");
  const repositoryContents = JSON.stringify({ keep: "this" });
  writeFileSync(repositoryFile, repositoryContents);
  executeScanner.mockImplementation(async () => {
    writeFileSync(scanResultPath, emptyScanResult);
    return 0;
  });

  const { default: detection } = await import("./componentDetection");
  jest.spyOn(detection, "downloadLatestRelease").mockResolvedValue(undefined);

  await import("./index");
  await new Promise((resolve) => setImmediate(resolve));

  expect(submitSnapshot).toHaveBeenCalledTimes(1);
  expect(readFileSync(repositoryFile, "utf8")).toBe(repositoryContents);
  expect(existsSync(scanResultPath)).toBe(false);
});
