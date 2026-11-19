import "server-only";

import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { calculateSummary, timeToMinutes } from "@/lib/report-calculations";
import { countPlanMinutes, minutesToLabel } from "@/lib/business-plan";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput } from "@/types/business-plan";

const TEMPLATE_PATH = path.join(process.cwd(), "public", "templates", "print-template.xlsx");

async function loadTemplate(): Promise<ExcelJS.Workbook> {
  const bytes = await readFile(TEMPLATE_PATH);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  return workbook;
}

function splitMinutes(value: number): [number, number] {
  return [Math.floor(value / 60), value % 60];
}

function setText(cell: ExcelJS.Cell, value: string) {
  cell.value = value;
  cell.alignment = { ...cell.alignment, wrapText: true, vertical: "middle" };
}

function dateParts(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
}

export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const workbook = await loadTemplate();
  const sheet = workbook.getWorksheet("日報");
  if (!sheet) throw new Error("テンプレートに「日報」シートがありません。");

  const { year, month, day } = dateParts(input.targetDate);
  sheet.getCell("X1").value = year;
  sheet.getCell("Z1").value = month;
  sheet.getCell("AB1").value = day;
  setText(sheet.getCell("X2"), userName);

  // 原紙の時間欄（A9:B35）へ、開始時刻順に最大27件を配置します。
  // 原紙のセル結合・罫線・行高・列幅は変更しません。
  const sorted = [...input.items].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const availableRows = Array.from({ length: 27 }, (_, index) => index + 9);
  const occupied = new Set<number>();
  for (const item of sorted) {
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);
    if (start === null || end === null) continue;
    let row = start < 18 * 60
      ? 9 + Math.floor((start - 8 * 60) / 30)
      : 29 + Math.floor((start - 18 * 60) / 60);
    row = Math.max(9, Math.min(35, row));
    while (occupied.has(row) && row <= 35) row += 1;
    if (row > 35) row = availableRows.find((candidate) => !occupied.has(candidate)) ?? -1;
    if (row < 0) continue;
    occupied.add(row);

    setText(sheet.getCell(`A${row}`), `${item.startTime}～${item.endTime}`);
    setText(sheet.getCell(`C${row}`), item.category);
    setText(sheet.getCell(`G${row}`), item.content);
    const duration = end - start;
    const [hours, minutes] = splitMinutes(duration);
    setText(sheet.getCell(`K${row}`), hours ? `${hours}時間${minutes ? `${minutes}分` : ""}` : `${minutes}分`);
    setText(sheet.getCell(`N${row}`), item.deliverable);
    setText(sheet.getCell(`P${row}`), item.issueAndAction);
  }

  // 所感欄は原紙上で内部の縦罫線がない広い記入領域です。
  // 見た目の外枠を維持したまま一つの入力領域として扱います。
  try {
    sheet.mergeCells("U9:AB35");
  } catch {
    // 既に結合済みのテンプレートでも続行します。
  }
  setText(sheet.getCell("U9"), input.reflection);
  sheet.getCell("U9").alignment = { vertical: "top", wrapText: true, horizontal: "left" };

  const summary = calculateSummary(input.items, input.lateEarlyOutMinutes);
  const writeHoursMinutes = (hoursCell: string, minutesCell: string, value: number) => {
    const [hours, minutes] = splitMinutes(value);
    sheet.getCell(hoursCell).value = hours;
    sheet.getCell(minutesCell).value = minutes;
  };
  writeHoursMinutes("D36", "F36", summary.workMinutes);
  writeHoursMinutes("J36", "L36", summary.earlyOvertimeMinutes);
  sheet.getCell("R36").value = input.lateEarlyOutMinutes;
  writeHoursMinutes("V36", "X36", summary.netWorkMinutes);
  sheet.getCell("AB36").value = summary.idleMinutes;

  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}

export async function createBusinessPlanExcel(input: BusinessPlanInput, userName: string): Promise<Buffer> {
  const workbook = await loadTemplate();
  const sheet = workbook.getWorksheet("業務計画書");
  if (!sheet) throw new Error("テンプレートに「業務計画書」シートがありません。");

  const { year, month, day } = dateParts(input.targetDate);
  sheet.getCell("G3").value = `：　${year}年　${month}月　${day}日`;
  sheet.getCell("G4").value = userName;
  sheet.getCell("B5").value = `${month}月  ${day}日に行なう業務です`;

  const sectionRows: Record<1 | 2 | 3, number> = { 1: 7, 2: 14, 3: 21 };
  for (const bandId of [1, 2, 3] as const) {
    const tasks = input.slots[bandId].slice(0, 6);
    tasks.forEach((task, index) => {
      const row = sectionRows[bandId] + index;
      setText(sheet.getCell(`B${row}`), task.category);
      setText(sheet.getCell(`C${row}`), task.taskName);
      sheet.getCell(`D${row}`).value = task.estimatedMinutes === null
        ? ""
        : minutesToLabel(task.estimatedMinutes);
      setText(sheet.getCell(`F${row}`), task.deadline);
      setText(sheet.getCell(`G${row}`), task.remarks);
      // E列（予工数）とH列（終了印）は原紙どおり空欄にします。
    });
  }
  sheet.getCell("D28").value = minutesToLabel(countPlanMinutes(input.slots));

  const output = await workbook.xlsx.writeBuffer();
  return Buffer.from(output);
}
