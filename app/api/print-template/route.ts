import ExcelJS from "exceljs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { calculateSummary, formatMinutes } from "@/lib/report-calculations";
import type { DailyReportInput } from "@/types/daily-report";
import { PLAN_TIME_BANDS, type BusinessPlanInput, type PlanTimeBandId } from "@/types/business-plan";

export const runtime = "nodejs";

type PrintRequest =
  | { kind: "daily"; payload: DailyReportInput; userName: string }
  | { kind: "plan"; payload: BusinessPlanInput; userName: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function parseRequest(value: unknown): PrintRequest | null {
  if (!isRecord(value) || typeof value.userName !== "string" || !isRecord(value.payload)) return null;
  if (value.kind === "daily") {
    const payload = value.payload;
    if (typeof payload.targetDate !== "string" || !validDate(payload.targetDate) ||
        typeof payload.reflection !== "string" || typeof payload.lateEarlyOutMinutes !== "number" ||
        !Array.isArray(payload.items)) return null;
    const itemsOk = payload.items.every((item) => isRecord(item) &&
      typeof item.startTime === "string" && typeof item.endTime === "string" &&
      typeof item.category === "string" && typeof item.content === "string" &&
      typeof item.deliverable === "string" && typeof item.issueAndAction === "string");
    return itemsOk ? { kind: "daily", payload: payload as unknown as DailyReportInput, userName: value.userName } : null;
  }
  if (value.kind === "plan") {
    const payload = value.payload;
    if (typeof payload.targetDate !== "string" || !validDate(payload.targetDate) ||
        !isRecord(payload.slots)) return null;
    const slotsOk = PLAN_TIME_BANDS.every((band) => {
      const rows = payload.slots[band.id];
      return Array.isArray(rows) && rows.every((row) => isRecord(row) &&
        typeof row.category === "string" && typeof row.taskName === "string" &&
        (row.estimatedMinutes === null || typeof row.estimatedMinutes === "number") &&
        typeof row.deadline === "string" && typeof row.remarks === "string");
    });
    return slotsOk ? { kind: "plan", payload: payload as unknown as BusinessPlanInput, userName: value.userName } : null;
  }
  return null;
}

function writeHoursAndMinutes(sheet: ExcelJS.Worksheet, hoursCell: string, minutesCell: string, total: number) {
  sheet.getCell(hoursCell).value = Math.floor(total / 60);
  sheet.getCell(minutesCell).value = total % 60;
}

function fillDaily(workbook: ExcelJS.Workbook, payload: DailyReportInput, userName: string) {
  const sheet = workbook.getWorksheet("日報");
  if (!sheet) throw new Error("テンプレートに「日報」シートがありません。");

  const [year, month, day] = payload.targetDate.split("-").map(Number);
  sheet.getCell("X2").value = userName;
  sheet.getCell("W4").value = year;
  sheet.getCell("Y4").value = month;
  sheet.getCell("AA4").value = day;

  // 原紙の時間軸（8:00〜24:00）に作業開始時刻を割り当てます。
  const occupied = new Set<number>();
  for (const item of payload.items) {
    const [hour, minute] = item.startTime.split(":").map(Number);
    if (!Number.isFinite(hour) || !Number.isFinite(minute)) continue;
    let row = hour < 18
      ? 9 + (hour - 8) * 2 + (minute >= 30 ? 1 : 0)
      : 29 + (hour - 18);
    row = Math.max(9, Math.min(35, row));
    while (occupied.has(row) && row < 35) row += 1;
    if (occupied.has(row)) continue;
    occupied.add(row);

    const [startHour, startMinute] = item.startTime.split(":");
    const [endHour, endMinute] = item.endTime.split(":");
    sheet.getCell(`C${row}`).value = item.category;
    sheet.getCell(`G${row}`).value = item.content;
    const startTotal = hour * 60 + minute;
    const [endHour, endMinute] = item.endTime.split(":").map(Number);
    sheet.getCell(`K${row}`).value = formatMinutes(endHour * 60 + endMinute - startTotal);
    sheet.getCell(`N${row}`).value = item.deliverable;
    sheet.getCell(`P${row}`).value = item.issueAndAction;
  }

  // 原紙右端の大きな所感欄をそのまま利用します。
  sheet.mergeCells("U9:AB35");
  sheet.getCell("U9").value = payload.reflection;
  sheet.getCell("U9").alignment = { vertical: "top", horizontal: "left", wrapText: true };
  sheet.getCell("U9").border = {
    top: { style: "thin" }, bottom: { style: "thin" },
    left: { style: "thin" }, right: { style: "thin" },
  };

  const summary = calculateSummary(payload.items, payload.lateEarlyOutMinutes);
  writeHoursAndMinutes(sheet, "C36", "E36", summary.workMinutes);
  writeHoursAndMinutes(sheet, "I36", "K36", summary.earlyOvertimeMinutes);
  sheet.getCell("P36").value = payload.lateEarlyOutMinutes;
  writeHoursAndMinutes(sheet, "U36", "W36", summary.netWorkMinutes);
  sheet.getCell("AA36").value = summary.idleMinutes;
  sheet.pageSetup.printArea = "A1:AB41";
  sheet.pageSetup.orientation = "landscape";
  sheet.pageSetup.paperSize = 9;
  sheet.pageSetup.fitToPage = true;
  sheet.pageSetup.fitToWidth = 1;
  sheet.pageSetup.fitToHeight = 1;
}

function fillPlan(workbook: ExcelJS.Workbook, payload: BusinessPlanInput, userName: string) {
  const sheet = workbook.getWorksheet("業務計画書");
  if (!sheet) throw new Error("テンプレートに「業務計画書」シートがありません。");

  const [year, month, day] = payload.targetDate.split("-").map(Number);
  sheet.getCell("G3").value = `：　${year}年　${month}月　${day}日`;
  sheet.getCell("G4").value = userName;
  sheet.getCell("B5").value = `${month}月　${day}日に行なう業務です`;

  const rowsByBand: Record<PlanTimeBandId, number[]> = {
    1: [7, 8, 9, 10, 11, 12],
    2: [14, 15, 16, 17, 18, 19],
    3: [21, 22, 23, 24, 25, 26],
  };
  for (const band of PLAN_TIME_BANDS) {
    payload.slots[band.id].slice(0, 6).forEach((task, index) => {
      const row = rowsByBand[band.id][index];
      sheet.getCell(`B${row}`).value = task.category;
      sheet.getCell(`C${row}`).value = task.taskName;
      sheet.getCell(`D${row}`).value = task.estimatedMinutes;
      sheet.getCell(`F${row}`).value = task.deadline;
      sheet.getCell(`G${row}`).value = task.remarks;
    });
  }
  const totalMinutes = PLAN_TIME_BANDS.reduce((sum, band) =>
    sum + payload.slots[band.id].reduce((part, task) => part + (task.estimatedMinutes ?? 0), 0), 0);
  sheet.getCell("D28").value = totalMinutes;
  sheet.pageSetup.printArea = "A1:H28";
  sheet.pageSetup.orientation = "portrait";
  sheet.pageSetup.paperSize = 9;
  sheet.pageSetup.fitToPage = true;
  sheet.pageSetup.fitToWidth = 1;
  sheet.pageSetup.fitToHeight = 1;
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "出力データを読み取れませんでした。" }, { status: 400 });
  }

  const parsed = parseRequest(body);
  if (!parsed) return Response.json({ error: "出力データの形式が正しくありません。" }, { status: 400 });

  try {
    const templatePath = path.join(process.cwd(), "public", "templates", "print-template.xlsx");
    const template = await readFile(templatePath);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(template);

    if (parsed.kind === "daily") fillDaily(workbook, parsed.payload, parsed.userName);
    else fillPlan(workbook, parsed.payload, parsed.userName);

    const output = await workbook.xlsx.writeBuffer();
    const date = parsed.payload.targetDate;
    const filename = parsed.kind === "daily" ? `日報_${date}.xlsx` : `業務計画書_${date}.xlsx`;
    return new Response(new Uint8Array(output), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("原紙形式のExcel出力に失敗しました:", error);
    return Response.json({ error: "原紙形式のExcelを作成できませんでした。テンプレートファイルの配置を確認してください。" }, { status: 500 });
  }
}
