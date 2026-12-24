// `npm run db:local`: a PostgreSQL on this computer, for when you are not using Neon.
import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startPostgres } from "./postgres";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { url } = await startPostgres({ dir: path.join(root, "prisma", "local-pg"), port: 5433 });
const env = { ...process.env, DATABASE_URL: url };
execSync("npx prisma migrate deploy", { cwd: root, env, stdio: "inherit" });
execSync("npx tsx prisma/seed.ts", { cwd: root, env, stdio: "inherit" });
console.log(`\nLocal database ready. .env needs:\nDATABASE_URL="${url}"\nKeep this running; press Ctrl+C to stop it.`);
setInterval(() => {}, 60_000);
