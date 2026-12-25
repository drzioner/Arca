// What the container runs: checks that the data folder can be written to, then becomes the
// server. The image has no shell. The server starts in this same process, so it is PID 1 and
// gets the SIGTERM of `docker stop` itself: Next.js closes and SQLite folds its -wal file in.
import fs from "node:fs";
import path from "node:path";

// Where the SQLite database lives. Defaults to the mounted /data volume so it
// survives container restarts and is never baked into the image.
const dbPath = (process.env.DB_PATH ||= "/data/finance.db");
const dataDir = path.dirname(dbPath);

// The container does not run as root, so a folder or a file that belongs to another user
// (Docker makes a missing bind mount as root; older images wrote as root) stops it here.
function requireWritable(target, check) {
  try {
    check();
  } catch (error) {
    const [user, group] = [process.getuid(), process.getgid()];
    console.error(`Arca cannot write to ${target} (it runs as user ${user}, group ${group}): ${error.code}.`);
    console.error(`Give that user the folder mounted at ${dataDir}. On the host:`);
    console.error(`  sudo chown -R ${user}:${group} <the host folder>`);
    process.exit(1);
  }
}

requireWritable(dataDir, () => {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.accessSync(dataDir, fs.constants.W_OK);
});
for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
  if (fs.existsSync(file)) requireWritable(file, () => fs.accessSync(file, fs.constants.W_OK));
}

console.log(
  fs.existsSync(dbPath)
    ? `Using existing database at ${dbPath}.`
    : `No database at ${dbPath} yet: Arca creates and seeds it on first start.`,
);

// The app itself creates the schema on an empty database, applies new columns and
// tables to an existing one, and makes a backup in /data/backups before the first
// start on a new version (src/instrumentation.ts).
await import("./server.js");
