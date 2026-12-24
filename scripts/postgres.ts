// A real PostgreSQL that runs from node_modules: for the tests, and for working without Neon.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/**
 * Starts PostgreSQL. Without `dir` it is a throwaway copy that stop() deletes.
 * Note for callers: the package ends a finished process with exit code 0, so a script
 * that reports failure must call process.exit() itself.
 */
export async function startPostgres({ dir, port }: { dir?: string; port?: number } = {}) {
  const temp = dir ? null : mkdtempSync(path.join(os.tmpdir(), "fixflow-pg-"));
  const databaseDir = dir ?? path.join(temp!, "data");
  const listen = port ?? (await freePort());
  let log = "";
  const server = new EmbeddedPostgres({
    databaseDir,
    port: listen,
    user: "postgres",
    password: "postgres", // only reachable from this computer
    persistent: !!dir,
    initdbFlags: ["--encoding=UTF8", "--no-locale"],
    onLog: (m) => (log = (log + m).slice(-4000)),
    onError: (e) => (log = (log + String(e)).slice(-4000)),
  });
  const fresh = !existsSync(path.join(databaseDir, "PG_VERSION"));
  try {
    if (fresh) await server.initialise();
    await server.start();
    if (fresh) await server.createDatabase("fixflow");
  } catch (e) {
    throw new Error(`PostgreSQL did not start on port ${listen}. ${e ?? ""}\n${log}`);
  }
  return {
    url: `postgresql://postgres:postgres@localhost:${listen}/fixflow`,
    stop: async () => {
      await server.stop();
      if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    },
  };
}
