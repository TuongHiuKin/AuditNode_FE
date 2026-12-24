/**
 * The mocked Playwright project runs a dev server of its own for every task folder, so two
 * card workers never measure each other's working tree and a foreign Vite server on 5173 is
 * never reused: a run in `AuditNode-tasks/AuditNode-041` listens on 5241, and the next folder
 * on the next port. A checkout outside a task folder keeps the shared 5173.
 *
 * The port is a function of the folder number alone, so it is stable between runs of the same
 * folder and different for two folders.
 */
const TASK_FOLDER = /AuditNode-tasks[\\/]AuditNode-(\d+)(?:[\\/]|$)/i;
const DEFAULT_PORT = 5173;
const PORT_BASE = 5200;
const MAX_TASK_FOLDER = 999;

/** The dev server port the mocked project uses for one worktree path. */
export function mockedServerPort(worktreePath: string): number {
  const match = TASK_FOLDER.exec(worktreePath);
  if (!match) return DEFAULT_PORT;

  const folder = Number(match[1]);
  if (!Number.isInteger(folder) || folder < 1 || folder > MAX_TASK_FOLDER) return DEFAULT_PORT;
  return PORT_BASE + folder;
}

export type MockedServerSettings = {
  /** The dev server port this worktree uses. */
  port: number;
  /** The base URL the mocked specs open, after the settings that were already in use. */
  baseURL: string;
  /** Never true for the mocked dev server: an already listening server is not reused. */
  reuseExistingServer: boolean;
  /** The command that starts the dev server on that port, or null when the run points at a stack. */
  webServerCommand: string | null;
};

/**
 * How the mocked project reaches its page. `E2E_FRONTEND_URL`, `E2E_EXTERNAL_STACK` and
 * `E2E_SKIP_WEBSERVER` keep their current meaning and win over the per-folder port; a run that
 * points at a stack starts no dev server of its own.
 */
export function mockedServerSettings(
  worktreePath: string,
  env: Record<string, string | undefined>,
): MockedServerSettings {
  const port = mockedServerPort(worktreePath);
  const externalStack = env.E2E_EXTERNAL_STACK === "1";
  const baseURL = env.E2E_FRONTEND_URL
    ?? (externalStack ? "http://localhost:15173" : `http://localhost:${port}`);
  const remoteTarget = externalStack
    || env.E2E_SKIP_WEBSERVER === "1"
    || !!env.E2E_STAGING_FRONTEND_URL
    || !!env.E2E_PRODUCTION_FRONTEND_URL;

  return {
    port,
    baseURL,
    reuseExistingServer: false,
    webServerCommand: remoteTarget ? null : `npm run dev -- --port ${port} --strictPort`,
  };
}
