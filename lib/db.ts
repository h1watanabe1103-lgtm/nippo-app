import initSqlJs, { type Database } from "sql.js";
import fs from "node:fs";
import path from "node:path";

let database: Database | null = null;
let databaseFileSignature: string | null = null;
const dbPath = path.join(process.cwd(), "nippo.db");

/**
 * Next.js can bundle a route handler and a Server Component separately.
 * In that case each bundle may keep its own sql.js connection in memory.
 * Compare the on-disk DB version before reusing a cached connection so a
 * page request sees writes made by another route bundle.
 */
function getDbFileSignature(): string | null {
  try {
    const stats = fs.statSync(dbPath, { bigint: true });
    return `${stats.mtimeNs}:${stats.size}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function getDb(): Promise<Database> {
  const currentSignature = getDbFileSignature();
  if (database && currentSignature === databaseFileSignature) return database;

  // The DB file was changed by another module instance/process. Discard the
  // stale in-memory copy and load the latest saved database from disk.
  if (database) {
    database.close();
    database = null;
  }
  databaseFileSignature = null;

  const sourceSignature = currentSignature;

  const wasmPath = path.join(process.cwd(), "node_modules/sql.js/dist/sql-wasm.wasm");
  const SQL = await initSqlJs({ locateFile: () => wasmPath });

  database = fs.existsSync(dbPath)
    ? new SQL.Database(fs.readFileSync(dbPath))
    : new SQL.Database();

  database.run("PRAGMA foreign_keys = ON;");
  database.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS daily_reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      target_date TEXT NOT NULL,
      submit_date TEXT,
      reflection TEXT DEFAULT '',
      late_early_out_minutes INTEGER NOT NULL DEFAULT 0,
      early_minutes INTEGER NOT NULL DEFAULT 0,
      overtime_minutes INTEGER NOT NULL DEFAULT 0,
      report_status TEXT NOT NULL DEFAULT 'draft',
      plan_status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      UNIQUE (user_id, target_date)
    );
    CREATE TABLE IF NOT EXISTS report_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      daily_report_id INTEGER NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL,
      is_completed INTEGER NOT NULL DEFAULT 0,
      deliverable TEXT DEFAULT '',
      issue_and_action TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (daily_report_id) REFERENCES daily_reports(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS plan_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      daily_report_id INTEGER NOT NULL,
      time_slot INTEGER NOT NULL,
      category TEXT NOT NULL,
      task_name TEXT NOT NULL,
      estimated_minutes INTEGER NOT NULL DEFAULT 15,
      deadline TEXT DEFAULT '',
      remarks TEXT DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (daily_report_id) REFERENCES daily_reports(id) ON DELETE CASCADE
    );
  `);

  // 既存のDBを消さずに、業務計画書で使用するKPI列を追加します。
  const dailyReportColumns = database.exec("PRAGMA table_info(daily_reports)")[0]?.values ?? [];
  const columnNames = new Set(dailyReportColumns.map((row) => String(row[1])));
  let schemaChanged = false;

  // 社員ごとの作業分類テーブルを追加します。既存の日報・社員データは変更しません。
  const workCategoryTable = database.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user_work_categories'"
  );
  if (workCategoryTable.length === 0) {
    database.run(`
      CREATE TABLE user_work_categories (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id),
        UNIQUE (user_id, name COLLATE NOCASE)
      );
    `);
    schemaChanged = true;
  }

  if (!columnNames.has("early_minutes")) {
    database.run("ALTER TABLE daily_reports ADD COLUMN early_minutes INTEGER NOT NULL DEFAULT 0");
    schemaChanged = true;
  }
  if (!columnNames.has("overtime_minutes")) {
    database.run("ALTER TABLE daily_reports ADD COLUMN overtime_minutes INTEGER NOT NULL DEFAULT 0");
    schemaChanged = true;
  }
  if (!columnNames.has("proposal_count")) {
    database.run("ALTER TABLE daily_reports ADD COLUMN proposal_count INTEGER NOT NULL DEFAULT 0");
    schemaChanged = true;
  }
  if (!columnNames.has("result_check_count")) {
    database.run("ALTER TABLE daily_reports ADD COLUMN result_check_count INTEGER NOT NULL DEFAULT 0");
    schemaChanged = true;
  }
  if (!columnNames.has("priority_response")) {
    database.run("ALTER TABLE daily_reports ADD COLUMN priority_response TEXT NOT NULL DEFAULT ''");
    schemaChanged = true;
  }

  // 社員ごとに繰り返し利用する作業テンプレートを保存します。
  const savedWorkTable = database.exec(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'saved_work_items'"
  );
  if (savedWorkTable.length === 0) {
    database.run(`
      CREATE TABLE saved_work_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        category TEXT NOT NULL,
        content TEXT NOT NULL,
        deliverable TEXT NOT NULL DEFAULT '',
        is_completed INTEGER NOT NULL DEFAULT 0,
        issue_and_action TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        UNIQUE (user_id, name COLLATE NOCASE)
      );
    `);
    schemaChanged = true;
  }

  // 利用者名は /users から登録します。既存の利用者・日報データは変更しません。
  if (schemaChanged) {
    saveDb(database);
  } else {
    databaseFileSignature = sourceSignature;
  }
  return database;
}

export function saveDb(db: Database): void {
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
  databaseFileSignature = getDbFileSignature();
}
