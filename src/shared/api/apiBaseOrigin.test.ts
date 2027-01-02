import { afterEach, describe, expect, it, vi } from "vitest";

const hubUrls = vi.hoisted(() => [] as string[]);

vi.mock("@microsoft/signalr", () => {
  class FakeHubConnectionBuilder {
    withUrl(url: string) {
      hubUrls.push(url);
      return this;
    }

    configureLogging() {
      return this;
    }

    build() {
      return {
        on: () => undefined,
        onclose: () => undefined,
        start: async () => undefined,
        stop: async () => undefined,
      };
    }
  }

  return { HubConnectionBuilder: FakeHubConnectionBuilder, LogLevel: { Warning: 3 } };
});

type BuildMode = "production" | "development";

function stubBuildMode(mode: BuildMode) {
  vi.stubEnv("MODE", mode);
  vi.stubEnv("PROD", mode === "production");
}

function stubPageOrigin(origin: string) {
  const url = new URL(origin);
  vi.stubGlobal("location", {
    origin: url.origin,
    href: url.href,
    protocol: url.protocol,
    host: url.host,
    hostname: url.hostname,
    port: url.port,
    pathname: "/",
  });
}

function stubApiBaseUrl(value: string | undefined) {
  vi.stubEnv("VITE_API_BASE_URL", value as unknown as string);
}

async function loadApiBase() {
  vi.resetModules();
  const client = await import("@/shared/api/client");
  return { apiBase: client.API_BASE, axiosBaseUrl: client.default.defaults.baseURL };
}

async function loadHubUrl(): Promise<string> {
  vi.resetModules();
  hubUrls.length = 0;
  const { startProbeStatusHub } = await import("@/services/probeStatusHub");
  const session = await startProbeStatusHub({ loadSnapshot: async () => undefined });
  await session.stop();
  return hubUrls[0];
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("API base address", () => {
  it("uses the page origin in a production build without VITE_API_BASE_URL", async () => {
    stubBuildMode("production");
    stubApiBaseUrl(undefined);
    stubPageOrigin("https://console.auditnode.example");

    const { apiBase, axiosBaseUrl } = await loadApiBase();

    expect(apiBase).toBe("https://console.auditnode.example");
    expect(axiosBaseUrl).toBe("https://console.auditnode.example");
  });

  it("uses the page origin for the live status hub in a production build without VITE_API_BASE_URL", async () => {
    stubBuildMode("production");
    stubApiBaseUrl(undefined);
    stubPageOrigin("https://console.auditnode.example");

    await expect(loadHubUrl()).resolves.toBe(
      "https://console.auditnode.example/api/v1/probe-status/hub",
    );
  });

  it("keeps an explicit VITE_API_BASE_URL in a production build", async () => {
    stubBuildMode("production");
    stubApiBaseUrl("https://api.auditnode.example");
    stubPageOrigin("https://console.auditnode.example");

    const { apiBase, axiosBaseUrl } = await loadApiBase();

    expect(apiBase).toBe("https://api.auditnode.example");
    expect(axiosBaseUrl).toBe("https://api.auditnode.example");
  });

  it("keeps an explicit VITE_API_BASE_URL in development", async () => {
    stubBuildMode("development");
    stubApiBaseUrl("https://api.auditnode.example");
    stubPageOrigin("https://console.auditnode.example");

    const { apiBase } = await loadApiBase();
    const hubUrl = await loadHubUrl();

    expect(apiBase).toBe("https://api.auditnode.example");
    expect(hubUrl).toBe("https://api.auditnode.example/api/v1/probe-status/hub");
  });

  it("keeps the https://localhost:7126 default in development without VITE_API_BASE_URL", async () => {
    stubBuildMode("development");
    stubApiBaseUrl(undefined);
    stubPageOrigin("https://console.auditnode.example");

    const { apiBase, axiosBaseUrl } = await loadApiBase();
    const hubUrl = await loadHubUrl();

    expect(apiBase).toBe("https://localhost:7126");
    expect(axiosBaseUrl).toBe("https://localhost:7126");
    expect(hubUrl).toBe("https://localhost:7126/api/v1/probe-status/hub");
  });
});
