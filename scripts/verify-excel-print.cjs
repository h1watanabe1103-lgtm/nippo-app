/* eslint-disable @typescript-eslint/no-require-imports */
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");
const ExcelJS = require("exceljs");
const zlib = require("node:zlib");

function readZipEntryText(zip, wantedName) {
  const eocdSignature = 0x06054b50;
  const centralSignature = 0x02014b50;
  const localSignature = 0x04034b50;
  let eocdOffset = -1;
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset -= 1) {
    if (zip.readUInt32LE(offset) === eocdSignature) {
      eocdOffset = offset;
      break;
    }
  }
  assert.notEqual(eocdOffset, -1, "Excel ZIP end record must exist");
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let centralOffset = zip.readUInt32LE(eocdOffset + 16);
  for (let index = 0; index < totalEntries; index += 1) {
    assert.equal(zip.readUInt32LE(centralOffset), centralSignature, "Excel ZIP directory is valid");
    const nameLength = zip.readUInt16LE(centralOffset + 28);
    const extraLength = zip.readUInt16LE(centralOffset + 30);
    const commentLength = zip.readUInt16LE(centralOffset + 32);
    const centralLength = 46 + nameLength + extraLength + commentLength;
    const name = zip.subarray(centralOffset + 46, centralOffset + 46 + nameLength).toString("utf8");
    if (name === wantedName) {
      const method = zip.readUInt16LE(centralOffset + 10);
      const compressedSize = zip.readUInt32LE(centralOffset + 20);
      const localOffset = zip.readUInt32LE(centralOffset + 42);
      assert.equal(zip.readUInt32LE(localOffset), localSignature, "Excel ZIP local entry is valid");
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
      if (method === 8) return zlib.inflateRawSync(compressed).toString("utf8");
      if (method === 0) return compressed.toString("utf8");
      throw new Error("Unsupported Excel ZIP compression method: " + method);
    }
    centralOffset += centralLength;
  }
  throw new Error("Excel ZIP entry not found: " + wantedName);
}

function readWorkbookStyleData(zip) {
  const sheetXml = readZipEntryText(zip, "xl/worksheets/sheet1.xml");
  const stylesXml = readZipEntryText(zip, "xl/styles.xml");
  const cellMap = new Map();
  for (const cell of sheetXml.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
    const address = cell.match(/\br="([^"]+)"/)?.[1];
    if (address) cellMap.set(address, Number(cell.match(/\bs="(\d+)"/)?.[1] ?? 0));
  }
  const xfsBlock = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
  const bordersBlock = stylesXml.match(/<borders\b[^>]*>([\s\S]*?)<\/borders>/);
  assert.ok(xfsBlock && bordersBlock, "Excel styles must contain cellXfs and borders");
  const xfs = [...xfsBlock[1].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(match => match[0]);
  const borders = [...bordersBlock[1].matchAll(/<border\b[^>]*(?:\/>|>[\s\S]*?<\/border>)/g)].map(match => match[0]);
  return { cellMap, xfs, borders };
}

function readCellBorderSide(styleData, address, sideName) {
  const styleId = styleData.cellMap.get(address) ?? 0;
  const xf = styleData.xfs[styleId];
  assert.ok(xf, "Excel cell style exists for " + address);
  const borderId = Number(xf.match(/\bborderId="(\d+)"/)?.[1] ?? 0);
  const border = styleData.borders[borderId];
  assert.ok(border, "Excel border exists for " + address);
  const edge = border.match(new RegExp("<" + sideName + "\\b[^>]*(?:\\/>|>[\\s\\S]*?<\\/" + sideName + ">)"));
  return edge?.[0].match(/\bstyle="([^"]+)"/)?.[1] ?? null;
}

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

  assert.equal(daily.getCell("AD1").value, 2026, "作成年月日の年");
  assert.equal(daily.getCell("AF1").value, 11, "作成年月日の月");
  assert.equal(daily.getCell("AI1").value, 27, "作成年月日の日");
  assert.equal(daily.getCell("M55").value, 1, "手入力した早出・残業の合計時間");
  assert.equal(daily.getCell("O55").value, 0, "手入力した早出・残業の合計分");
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

  assert.equal(plan.getCell("C7").value, "Excel帳票の文字表示を確認");

  const template = new ExcelJS.Workbook();
  await template.xlsx.readFile(path.join(root, "public", "templates", "print-template.xlsx"));
  const templateDaily = template.getWorksheet("日報");
  const templatePlan = template.getWorksheet("業務計画書");
  assert.ok(templateDaily && templatePlan, "原紙の2シートを取得できません");
  const separatorStartRows = new Set([11, 16]);
  const separatorEndRows = new Set([14, 20]);
  const assertTemplateFormatting = (outputSheet, templateSheet, sheetLabel) => {
    for (let row = 1; row <= templateSheet.rowCount; row += 1) {
      for (let column = 1; column <= templateSheet.columnCount; column += 1) {
        const actual = outputSheet.getCell(row, column);
        const original = templateSheet.getCell(row, column);
        // Merged child cells inherit the master formatting in ExcelJS; compare the master only.
        if (actual.isMerged && actual.master.address !== actual.address) continue;
        const address = actual.address;
        assert.deepEqual(actual.font, original.font, sheetLabel + " " + address + " font must match template");
        assert.deepEqual(actual.alignment, original.alignment, sheetLabel + " " + address + " alignment must match template");
        const isTaskBoundaryCell = sheetLabel === "日報" && column >= 7 && column <= 25 &&
          (separatorStartRows.has(row) || separatorEndRows.has(row));
        if (!isTaskBoundaryCell) {
          assert.deepEqual(actual.border, original.border, sheetLabel + " " + address + " border must match template");
        }
        assert.deepEqual(actual.fill, original.fill, sheetLabel + " " + address + " fill must match template");
        assert.equal(actual.numFmt, original.numFmt, sheetLabel + " " + address + " number format must match template");
      }
    }
  };
  assertTemplateFormatting(daily, templateDaily, "日報");
  assertTemplateFormatting(plan, templatePlan, "業務計画書");

  // The task separators are an intentional border-only exception at actual task start/end rows.
  const generatedStyleData = readWorkbookStyleData(output);
  const templateZip = await fs.readFile(path.join(root, "public", "templates", "print-template.xlsx"));
  const templateStyleData = readWorkbookStyleData(templateZip);
  const expectedProtectedStyles = new Set([
    "medium", "thick", "double", "mediumDashed", "mediumDashDot",
    "mediumDashDotDot", "slantDashDot",
  ]);
  const boundaryChecks = [
    ...[...separatorStartRows].map(row => ({ row, side: "top" })),
    ...[...separatorEndRows].map(row => ({ row, side: "bottom" })),
  ];
  for (const { row, side } of boundaryChecks) {
    for (let column = 7; column <= 25; column += 1) {
      let number = column;
      let letters = "";
      while (number > 0) {
        const remainder = (number - 1) % 26;
        letters = String.fromCharCode(65 + remainder) + letters;
        number = Math.floor((number - 1) / 26);
      }
      const address = letters + row;
      const originalStyle = readCellBorderSide(templateStyleData, address, side);
      const expectedStyle = originalStyle && expectedProtectedStyles.has(originalStyle)
        ? originalStyle
        : "hair";
      const actualStyle = readCellBorderSide(generatedStyleData, address, side);
      assert.equal(
        actualStyle,
        expectedStyle,
        "Task separator " + side + " border at " + address + " must be present without changing protected template lines"
      );
    }
  }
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
