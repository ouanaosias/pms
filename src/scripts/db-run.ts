import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import "dotenv/config";

const mode = process.argv[2];
const dirMap: Record<string, string> = {
  migrate: path.resolve("db/migrations"),
  seed: path.resolve("db/seeds"),
};

if (!mode || !dirMap[mode]) {
  console.error("Uso: tsx src/scripts/db-run.ts <migrate|seed>");
  process.exit(1);
}

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error("DATABASE_URL não definida.");
  process.exit(1);
}

const targetDir = dirMap[mode];
const files = fs
  .readdirSync(targetDir)
  .filter((f) => f.endsWith(".sql"))
  .sort();

const client = new pg.Client({ connectionString: databaseUrl });

try {
  await client.connect();
  for (const file of files) {
    const filePath = path.join(targetDir, file);
    const sql = fs.readFileSync(filePath, "utf8");
    console.log(`[db:${mode}] Aplicando ${file}...`);
    await client.query(sql);
  }
  console.log(`[db:${mode}] Concluído (${files.length} ficheiro(s)).`);
} finally {
  await client.end().catch(() => undefined);
}
