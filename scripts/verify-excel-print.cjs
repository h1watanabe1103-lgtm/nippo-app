/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const ExcelJS = require("exceljs");

const root = process.cwd();
const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function resolveAliasedModule(request, parent, isMain, options) {
  const resolvedRequest = request.startsWith("@/")
    ? path.resolve(root, request.slice(2))
    : request;
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

require.extensions[".ts"] = (module, filename) => {
  const input = require("node:fs").readFileSync(filename, "utf8");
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

const { createBusinessPlanExcel, createDailyReportExcel } = require(
  path.join(root, "lib", "excel-print.ts")
);
const { calculateSummary } = require(path.join(root, "lib", "report-calculations.ts"));

const dailyInput = {
  targetDate: "2026-11-27",
  userId: 9001,
  reflection:
    "本日はExcel出力の文字サイズ、配置、折り返し表示を確認しました。作業ごとの区切り線が開始位置と終了位置に正しく表示されることも確認します。長い文章が所感欄で読みやすく折り返されることを検証します。",
  earlyMinutes: 15,
  overtimeMinutes: 45,
  lateEarlyOutMinutes: 0,
  items: [
    {
      id: "visual-task-1",
      startTime: "09:00",
      endTime: "10:00",
      category: "開発",
      content: "Excel出力の文字表示と区切り線を確認",
      deliverable: "日報シートの出力結果",
      isCompleted: true,
      issueAndAction: "長文がセル内で折り返されることを確認し、見切れがあれば表示設定を見直す",
    },
    {
      id: "visual-task-2",
      startTime: "10:15",
      endTime: "11:30",
      category: "テスト",
      content: "複数作業の開始線・終了線を確認",
      deliverable: "区切り線の検証結果",
      isCompleted: false,
      issueAndAction: "所感欄に作業区切り線が伸びていないことを確認する",
    },
  ],
};

const planInput = {
  targetDate: "2026-11-27",
  userId: 9001,
  proposalCount: 1,
  resultCheckCount: 1,
  priorityResponse: "",
  slots: {
    1: [{
      id: "plan-task-1",
      category: "開発",
      taskName: "Excel帳票の文字表示を確認",
      estimatedMinutes: 60,
      deadline: "2026-11-27",
      remarks: "日報と業務計画書の両方を確認",
    }],
    2: [],
    3: [],
  },
};

async function main() {
  const boundaryTasks = [
    { startTime: "08:00", endTime: "09:00" },
    { startTime: "17:30", endTime: "18:00" },
  ];
  const noManualTime = calculateSummary(boundaryTasks, 0, 0, 0);
  assert.equal(noManualTime.earlyMinutes, 0, "8:00〜9:00でも早出を自動集計しない");
  assert.equal(noManualTime.overtimeMinutes, 0, "17:30以降でも残業を自動集計しない");
  const enteredTime = calculateSummary(boundaryTasks, 15, 45, 0);
  assert.equal(enteredTime.earlyMinutes, 15, "入力した早出時間を使用する");
  assert.equal(enteredTime.overtimeMinutes, 45, "入力した残業時間を使用する");
  assert.equal(enteredTime.earlyOvertimeMinutes, 60, "早出・残業の合計");

  const output = await createBusinessPlanExcel(planInput, "検証 太郎", dailyInput, 0);
  const artifactDirectory = path.join(root, "artifacts");
  await fs.mkdir(artifactDirectory, { recursive: true });
  const artifactPath = path.join(artifactDirectory, "20261127日報業務計画書_出力検証.xlsx");
  await fs.writeFile(artifactPath, output);

  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(output);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ["日報", "業務計画書"]);

  const daily = workbook.getWorksheet("日報");
  const plan = workbook.getWorksheet("業務計画書");
  assert.ok(daily, "日報シートがありません");
  assert.ok(plan, "業務計画書シートがありません");

  assert.equal(daily.getCell("I2").font?.size, 20, "日報タイトルは20pt");
  assert.notEqual(daily.getCell("I2").font?.bold, true, "日報タイトルは太字にしない");
  assert.equal(daily.getCell("A8").font?.size, 9, "日報見出しは9pt");
  assert.equal(daily.getCell("E8").font?.size, 9, "日報見出し行は9pt");
  assert.equal(daily.getCell("AC2").font?.size, 11, "氏名は11pt");
  assert.equal(daily.getCell("AD1").value, 2026, "作成年月日の年");
  assert.equal(daily.getCell("AF1").value, 11, "作成年月日の月");
  assert.equal(daily.getCell("AI1").value, 27, "作成年月日の日");
  assert.equal(daily.getCell("M55").value, 1, "手入力した早出・残業の合計時間");
  assert.equal(daily.getCell("O55").value, 0, "手入力した早出・残業の合計分");
  assert.equal(daily.getCell("A11").font?.size, 8, "時間表示は8pt");
  assert.equal(daily.getCell("A11").font?.name, "メイリオ", "時間表示はメイリオ");
  assert.equal(daily.getCell("G11").font?.size, 9, "作業分類は9pt");
  assert.equal(daily.getCell("K11").font?.size, 8, "作業内容は8pt");
  assert.equal(daily.getCell("K11").alignment?.wrapText, true, "作業内容を折り返す");
  assert.equal(daily.getCell("N11").font?.size, 8, "作業時間は8pt");
  assert.equal(daily.getCell("Q11").font?.size, 8, "完了状況は8pt");
  assert.equal(daily.getCell("R11").font?.size, 8, "成果物は8pt");
  assert.equal(daily.getCell("T11").font?.size, 8, "問題点と対策は8pt");
  assert.equal(daily.getCell("T11").alignment?.wrapText, true, "問題点と対策を折り返す");
  assert.equal(daily.getCell("Z9").font?.size, 8, "一日の反省・所感は8pt");
  assert.deepEqual(
    {
      horizontal: daily.getCell("Z9").alignment?.horizontal,
      vertical: daily.getCell("Z9").alignment?.vertical,
      wrapText: daily.getCell("Z9").alignment?.wrapText,
    },
    { horizontal: "left", vertical: "top", wrapText: true },
    "所感欄は左上揃え・折り返し",
  );

  assert.equal(daily.getCell("G11").border.top?.style, "hair", "1件目の開始線");
  assert.equal(daily.getCell("G14").border.bottom?.style, "hair", "1件目の終了線");
  assert.equal(daily.getCell("G16").border.top?.style, "hair", "2件目の開始線");
  assert.equal(daily.getCell("G20").border.bottom?.style, "hair", "2件目の終了線");
  assert.notEqual(daily.getCell("Z9").border.top?.style, "hair", "作業区切り線を所感欄へ伸ばさない");
  assert.equal(daily.getCell("K11").value, "Excel出力の文字表示と区切り線を確認");
  assert.equal(daily.getCell("G11").value, "開発");
  assert.equal(daily.getCell("Q11").value, "完");
  assert.equal(daily.getCell("Q16").value, "未", "未完了は未と表示");
  assert.equal(daily.getCell("Q11").isMerged, true, "完了状況欄を作業範囲で縦結合");
  assert.equal(daily.getCell("Q14").master.address, "Q11", "完了状況欄の結合範囲");
  assert.equal(daily.getCell("Q16").isMerged, true, "未完了状況欄を作業範囲で縦結合");
  assert.equal(daily.getCell("Q20").master.address, "Q16", "未完了状況欄の結合範囲");
  assert.equal(daily.getCell("N11").value, "1:00", "作業時間を時:分で表示");
  assert.equal(daily.getCell("N16").value, "1:15", "分を含む作業時間を時:分で表示");
  assert.equal(daily.getCell("R11").value, "日報シートの出力結果", "成果物欄は入力された成果物だけを表示");
  assert.equal(daily.getCell("R16").value, "区切り線の検証結果", "成果物欄に完了状態や時間を付けない");
  assert.match(String(daily.getCell("T11").value), /長文がセル内で折り返される/);
  assert.match(String(daily.getCell("Z9").value), /長い文章が所感欄で読みやすく折り返される/);
  assert.equal(daily.getCell("J57").value, "Excel出力の文字表示と区切り線を確認");
  assert.equal(daily.getCell("M57").value, 1, "作業詳細の時間");
  assert.equal(daily.getCell("O57").value, 0, "作業詳細の分");
  for (const address of ["J57", "J59", "S57", "S59", "AB57", "AB59"]) {
    assert.notEqual(daily.getCell(address).font?.underline, true, "下部作業詳細に下線を付けない: " + address);
  }

  assert.equal(plan.getCell("C1").font?.size, 20, "計画書タイトルは20pt");
  assert.equal(plan.getCell("B6").font?.size, 12, "計画書見出しは12pt");
  assert.equal(plan.getCell("G4").font?.size, 11, "計画書氏名は11pt");
  assert.equal(plan.getCell("B7").font?.size, 9, "計画書分類は9pt");
  assert.equal(plan.getCell("C7").font?.size, 8, "計画書本文は8pt");
  assert.equal(plan.getCell("C7").alignment?.wrapText, true, "計画書本文を折り返す");
  assert.equal(plan.getCell("C7").value, "Excel帳票の文字表示を確認");

  const template = new ExcelJS.Workbook();
  await template.xlsx.readFile(path.join(root, "public", "templates", "print-template.xlsx"));
  const templateDaily = template.getWorksheet("日報");
  const templatePlan = template.getWorksheet("業務計画書");
  assert.ok(templateDaily && templatePlan, "原紙の2シートを取得できません");
  assert.equal(daily.rowCount, templateDaily.rowCount, "日報の行数を維持");
  assert.equal(daily.columnCount, templateDaily.columnCount, "日報の列数を維持");
  assert.deepEqual(
    daily.columns.map((column) => column.width),
    templateDaily.columns.map((column) => column.width),
    "日報の列幅を維持",
  );
  assert.equal(daily.pageSetup.orientation, templateDaily.pageSetup.orientation, "日報の印刷方向を維持");
  assert.deepEqual(
    Array.from({ length: templateDaily.rowCount }, (_, index) => daily.getRow(index + 1).height),
    Array.from({ length: templateDaily.rowCount }, (_, index) => templateDaily.getRow(index + 1).height),
    "日報の行高を維持",
  );
  assert.deepEqual(daily.getCell("I2").fill, templateDaily.getCell("I2").fill, "日報タイトルの背景色を維持");
  assert.deepEqual(daily.getCell("I2").border, templateDaily.getCell("I2").border, "日報タイトルの基本罫線を維持");
  assert.deepEqual(daily.getCell("Z9").border, templateDaily.getCell("Z9").border, "所感欄の基本罫線を維持");
  assert.equal(plan.rowCount, templatePlan.rowCount, "計画書の行数を維持");
  assert.equal(plan.columnCount, templatePlan.columnCount, "計画書の列数を維持");
  assert.deepEqual(
    Array.from({ length: templatePlan.rowCount }, (_, index) => plan.getRow(index + 1).height),
    Array.from({ length: templatePlan.rowCount }, (_, index) => templatePlan.getRow(index + 1).height),
    "計画書の行高を維持",
  );

  const dailyOnly = await createDailyReportExcel(dailyInput, "検証 太郎");
  const dailyOnlyWorkbook = new ExcelJS.Workbook();
  await dailyOnlyWorkbook.xlsx.load(dailyOnly);
  assert.deepEqual(
    dailyOnlyWorkbook.worksheets.map((sheet) => sheet.name),
    ["日報", "業務計画書"],
    "日報単独出力でも2シートを維持",
  );

  console.log("Excel export verification passed.");
  console.log("Generated workbook: " + artifactPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
