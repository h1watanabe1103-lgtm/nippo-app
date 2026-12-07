/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ts = require("typescript");

const projectRoot = process.cwd();
const databaseModulePath = path.join(projectRoot, "lib", "db.ts");
const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nippo-db-refresh-"));

require.extensions[".ts"] = (module, filename) => {
  const input = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(input, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  module._compile(output, filename);
};

function loadIndependentDatabaseModule() {
  const resolved = require.resolve(databaseModulePath);
  delete require.cache[resolved];
  return require(databaseModulePath);
}

async function main() {
  let firstModule;
  let secondModule;
  try {
    // db.ts resolves sql.js's WASM file relative to process.cwd().
    fs.symlinkSync(path.join(projectRoot, "node_modules"), path.join(temporaryRoot, "node_modules"), "junction");
    process.chdir(temporaryRoot);

    // Simulate two separately bundled Next.js server modules, each with its own
    // in-memory sql.js connection to the same nippo.db file.
    firstModule = loadIndependentDatabaseModule();
    const firstConnection = await firstModule.getDb();

    secondModule = loadIndependentDatabaseModule();
    const secondConnection = await secondModule.getDb();

    // The application no longer inserts fixed demo names. Create a test user
    // explicitly so this check only verifies persistence across module instances.
    secondConnection.run("INSERT INTO users (name) VALUES (?)", ["DB更新テスト利用者"]);
    const userId = Number(
      secondConnection.exec("SELECT last_insert_rowid() AS id")[0]?.values[0]?.[0]
    );
    assert.ok(Number.isInteger(userId) && userId > 0, "test employee should be created");

    secondConnection.run(
      "INSERT INTO user_work_categories (user_id, name) VALUES (?, ?)",
      [userId, "DB更新テスト分類"]
    );

    secondConnection.run(
      "INSERT INTO daily_reports (user_id, target_date, reflection, report_status) VALUES (?, ?, ?, 'saved')",
      [userId, "2099-01-02", "cross-module DB refresh test"]
    );
    secondModule.saveDb(secondConnection);

    // The first module already had a cached connection. getDb must detect the
    // file update made by the second module and reload it before returning.
    const refreshedConnection = await firstModule.getDb();
    const savedRows = refreshedConnection.exec(
      "SELECT target_date, reflection FROM daily_reports WHERE user_id = ? AND target_date = ?",
      [userId, "2099-01-02"]
    );
    assert.equal(savedRows[0]?.values[0]?.[0], "2099-01-02");
    assert.equal(savedRows[0]?.values[0]?.[1], "cross-module DB refresh test");

    const savedCategories = refreshedConnection.exec(
      "SELECT name FROM user_work_categories WHERE user_id = ?",
      [userId]
    );
    assert.equal(savedCategories[0]?.values[0]?.[0], "DB更新テスト分類");

    // Verify the same usage count used by the work-category management screen.
    const reportId = Number(
      refreshedConnection.exec(
        "SELECT id FROM daily_reports WHERE user_id = ? AND target_date = ?",
        [userId, "2099-01-02"]
      )[0]?.values[0]?.[0]
    );
    assert.ok(Number.isInteger(reportId) && reportId > 0, "saved report should be available");

    refreshedConnection.run(
      "INSERT INTO user_work_categories (user_id, name) VALUES (?, ?)",
      [userId, "DB更新テスト使用中分類"]
    );
    refreshedConnection.run(
      `INSERT INTO report_items
        (daily_report_id, start_time, end_time, category, content)
       VALUES (?, ?, ?, ?, ?)`,
      [reportId, "09:00", "09:30", "DB更新テスト使用中分類", "category deletion guard test"]
    );

    const categoryUsages = refreshedConnection.exec(
      `SELECT
         uwc.name,
         (
           SELECT COUNT(*)
           FROM report_items ri
           INNER JOIN daily_reports dr ON dr.id = ri.daily_report_id
           WHERE dr.user_id = uwc.user_id AND ri.category = uwc.name
         ) AS usage_count
       FROM user_work_categories uwc
       WHERE uwc.user_id = ?
       ORDER BY uwc.name`,
      [userId]
    );
    const usageByName = new Map(
      (categoryUsages[0]?.values ?? []).map((row) => [String(row[0]), Number(row[1])])
    );
    assert.equal(usageByName.get("DB更新テスト分類"), 0, "unused category should be deletable");
    assert.equal(usageByName.get("DB更新テスト使用中分類"), 1, "used category should be protected");

    // An unused personal category can be deleted without touching report data.
    refreshedConnection.run(
      "DELETE FROM user_work_categories WHERE user_id = ? AND name = ?",
      [userId, "DB更新テスト分類"]
    );
    const remainingUnusedCategory = refreshedConnection.exec(
      "SELECT COUNT(*) FROM user_work_categories WHERE user_id = ? AND name = ?",
      [userId, "DB更新テスト分類"]
    );
    assert.equal(remainingUnusedCategory[0]?.values[0]?.[0], 0);

    // A category referenced by an existing report must remain registered.
    const protectedCategoryCount = refreshedConnection.exec(
      "SELECT COUNT(*) FROM user_work_categories WHERE user_id = ? AND name = ?",
      [userId, "DB更新テスト使用中分類"]
    );
    assert.equal(protectedCategoryCount[0]?.values[0]?.[0], 1);

    console.log("Database refresh and work-category deletion verification passed.");
  } finally {
    process.chdir(projectRoot);
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
