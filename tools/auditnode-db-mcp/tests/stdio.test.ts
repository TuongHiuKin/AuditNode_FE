import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const toolDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)));

const dummyEnvironment = {
  POSTGRES_HOST: "127.0.0.1",
  POSTGRES_PORT: "1",
  POSTGRES_DATABASE: "dummy",
  POSTGRES_USER: "dummy",
  POSTGRES_PASSWORD: "dummy-password",
  AUDITNODE_OWNER_ID: "00000000-0000-0000-0000-000000000000",
};

const initializeRequest = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "auditnode-db-mcp-stdio-test", version: "0.1.0" },
  },
};

const initializedNotification = {
  jsonrpc: "2.0",
  method: "notifications/initialized",
};

const toolRequest = {
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: "get_schema_summary", arguments: {} },
};

interface StdioExchange {
  stdout: string;
  stderr: string;
}

function runStdioSession(requests: unknown[]): Promise<StdioExchange> {
  return new Promise((resolveSession, rejectSession) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/server.ts"],
      {
        cwd: toolDirectory,
        env: { ...process.env, ...dummyEnvironment },
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );

    let stdout = "";
    let stderr = "";
    let settled = false;

    const settle = (error?: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      child.kill();
      if (error) {
        rejectSession(error);
      } else {
        resolveSession({ stdout, stderr });
      }
    };

    const timer = setTimeout(
      () =>
        settle(
          new Error(
            `stdio server did not answer both requests within 20s.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        ),
      20_000,
    );

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (stdout.includes('"id":2')) {
        settle();
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => settle(error));
    child.on("close", (code) => {
      if (!stdout.includes('"id":2')) {
        settle(
          new Error(
            `stdio server exited with code ${code} before answering both requests.\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      } else {
        settle();
      }
    });

    for (const request of requests) {
      child.stdin.write(`${JSON.stringify(request)}\n`);
    }
  });
}

describe("AuditNode MCP stdio transport", () => {
  it(
    "prints only JSON-RPC on stdout and no dotenv banner on either stream",
    async () => {
      const exchange = await runStdioSession([
        initializeRequest,
        initializedNotification,
        toolRequest,
      ]);

      const stdoutLines = exchange.stdout
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);

      const messages = stdoutLines.map((line) => {
        expect(line.startsWith("{")).toBe(true);
        return JSON.parse(line) as { jsonrpc?: string; id?: number };
      });

      expect(messages.map((message) => message.id)).toEqual([1, 2]);
      expect(messages.every((message) => message.jsonrpc === "2.0")).toBe(true);
      expect(exchange.stderr).not.toContain("injected env");
    },
    30_000,
  );
});
