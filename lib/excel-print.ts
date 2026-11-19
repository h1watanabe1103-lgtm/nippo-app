import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { calculateSummary, timeToMinutes } from "@/lib/report-calculations";
import { countPlanMinutes, minutesToLabel } from "@/lib/business-plan";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput } from "@/types/business-plan";

const TEMPLATE_PATH = path.join(process.cwd(), "public", "templates", "print-template.xlsx");
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

type CellValue = string | number;

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function findEocd(zip: Buffer): number {
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 65557); offset -= 1) {
    if (zip.readUInt32LE(offset) === EOCD) return offset;
  }
  throw new Error("ExcelテンプレートのZIP終端情報を読み取れません。");
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function patchCell(xml: string, address: string, value: CellValue): string {
  const escapedAddress = address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const expression = new RegExp(`<c\\b(?=[^>]*\\br="${escapedAddress}"(?:\\s|\\/?>))[^>]*?(?:\\/>|>[\\s\\S]*?<\\/c>)`);
  const found = xml.match(expression);
  if (!found) throw new Error(`テンプレートにセル ${address} がありません。`);

  const opening = found[0].match(/^<c([^>]*)/);
  if (!opening) throw new Error(`セル ${address} のXMLを読み取れません。`);
  const attributes = opening[1].replace(/\s+t="[^"]*"/g, "").replace(/\/\s*$/, "");
  const replacement = typeof value === "number"
    ? `<c${attributes}><v>${Number.isFinite(value) ? value : 0}</v></c>`
    : `<c${attributes} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
  return xml.replace(expression, replacement);
}

function patchMerge(xml: string, range: string): string {
  if (xml.includes(`ref="${range}"`)) return xml;
  const match = xml.match(/<mergeCells count="(\d+)">/);
  if (!match) throw new Error("テンプレートのセル結合情報がありません。");
  const count = Number(match[1]) + 1;
  return xml
    .replace(match[0], `<mergeCells count="${count}">`)
    .replace("</mergeCells>", `<mergeCell ref="${range}"/></mergeCells>`);
}

function updateZipEntries(zip: Buffer, updates: Map<string, (xml: string) => string>): Buffer {
  const eocdOffset = findEocd(zip);
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let centralOffset = zip.readUInt32LE(eocdOffset + 16);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let nextLocalOffset = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if (zip.readUInt32LE(centralOffset) !== CENTRAL) {
      throw new Error("ExcelテンプレートのZIP目録が壊れています。");
    }
    const nameLength = zip.readUInt16LE(centralOffset + 28);
    const extraLength = zip.readUInt16LE(centralOffset + 30);
    const commentLength = zip.readUInt16LE(centralOffset + 32);
    const centralLength = 46 + nameLength + extraLength + commentLength;
    const centralEntry = Buffer.from(zip.subarray(centralOffset, centralOffset + centralLength));
    const name = centralEntry.subarray(46, 46 + nameLength).toString("utf8");
    const flags = centralEntry.readUInt16LE(8);
    const method = centralEntry.readUInt16LE(10);
    const compressedSize = centralEntry.readUInt32LE(20);
    const uncompressedSize = centralEntry.readUInt32LE(24);
    const localOffset = centralEntry.readUInt32LE(42);

    if (zip.readUInt32LE(localOffset) !== LOCAL) {
      throw new Error(`ZIP内の ${name} を読み取れません。`);
    }
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const compressedData = zip.subarray(dataOffset, dataOffset + compressedSize);
    const update = updates.get(name);

    let localRecord: Buffer;
    if (update) {
      const raw = method === 8 ? inflateRawSync(compressedData)
        : method === 0 ? Buffer.from(compressedData)
        : (() => { throw new Error(`未対応の圧縮方式です: ${method}`); })();
      const changed = Buffer.from(update(raw.toString("utf8")), "utf8");
      const compressed = deflateRawSync(changed, { level: 9 });
      const checksum = crc32(changed);

      const localHeader = Buffer.from(zip.subarray(localOffset, dataOffset));
      localHeader.writeUInt16LE(flags & ~0x0008, 6);
      localHeader.writeUInt16LE(8, 8);
      localHeader.writeUInt32LE(checksum, 14);
      localHeader.writeUInt32LE(compressed.length, 18);
      localHeader.writeUInt32LE(changed.length, 22);
      localRecord = Buffer.concat([localHeader, compressed]);

      centralEntry.writeUInt16LE(flags & ~0x0008, 8);
      centralEntry.writeUInt16LE(8, 10);
      centralEntry.writeUInt32LE(checksum, 16);
      centralEntry.writeUInt32LE(compressed.length, 20);
      centralEntry.writeUInt32LE(changed.length, 24);
    } else {
      let recordEnd = dataOffset + compressedSize;
      if (flags & 0x0008) {
        recordEnd += zip.readUInt32LE(recordEnd) === 0x08074b50 ? 16 : 12;
      }
      localRecord = Buffer.from(zip.subarray(localOffset, recordEnd));
    }

    centralEntry.writeUInt32LE(nextLocalOffset, 42);
    localParts.push(localRecord);
    centralParts.push(centralEntry);
    nextLocalOffset += localRecord.length;
    centralOffset += centralLength;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.from(zip.subarray(eocdOffset));
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(nextLocalOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}

async function applyTemplate(
  sheetUpdates: Record<string, CellValue>,
  options?: { mergeReflection?: boolean }
): Promise<Buffer> {
  const source = await readFile(TEMPLATE_PATH);
  const updates = new Map<string, (xml: string) => string>();
  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile.endsWith("sheet1.xml") && options?.mergeReflection) {
        result = patchMerge(result, "U9:AB35");
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }
  return updateZipEntries(source, updates);
}

function splitMinutes(value: number): [number, number] {
  return [Math.floor(value / 60), value % 60];
}

function dateParts(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) throw new Error("日付が正しくありません。");
  return { year, month, day };
}

export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    X1: year, Z1: month, AB1: day, X2: userName,
    U9: input.reflection,
  };

  const rows = [...input.items].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const used = new Set<number>();
  for (const item of rows) {
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);
    if (start === null || end === null) continue;
    let row = start < 18 * 60
      ? 9 + Math.floor((start - 8 * 60) / 30)
      : 29 + Math.floor((start - 18 * 60) / 60);
    row = Math.max(9, Math.min(35, row));
    while (used.has(row) && row <= 35) row += 1;
    if (row > 35) row = Array.from({ length: 27 }, (_, i) => i + 9).find((candidate) => !used.has(candidate)) ?? -1;
    if (row < 0) continue;
    used.add(row);
    const [hours, minutes] = splitMinutes(end - start);
    cells[`A${row}`] = `${item.startTime}～${item.endTime}`;
    cells[`C${row}`] = item.category;
    cells[`G${row}`] = item.content;
    cells[`K${row}`] = hours ? `${hours}時間${minutes ? `${minutes}分` : ""}` : `${minutes}分`;
    cells[`N${row}`] = item.deliverable;
    cells[`P${row}`] = item.issueAndAction;
  }

  const summary = calculateSummary(input.items, input.lateEarlyOutMinutes);
  const [workHours, workMinutes] = splitMinutes(summary.workMinutes);
  const [earlyHours, earlyMinutes] = splitMinutes(summary.earlyOvertimeMinutes);
  const [netHours, netMinutes] = splitMinutes(summary.netWorkMinutes);
  Object.assign(cells, {
    D36: workHours, F36: workMinutes,
    J36: earlyHours, L36: earlyMinutes,
    R36: input.lateEarlyOutMinutes,
    V36: netHours, X36: netMinutes,
    AB36: summary.idleMinutes,
  });

  return applyTemplate({ "xl/worksheets/sheet1.xml": cells }, { mergeReflection: true });
}

export async function createBusinessPlanExcel(input: BusinessPlanInput, userName: string): Promise<Buffer> {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    G3: `：　${year}年　${month}月　${day}日`, G4: userName,
    B5: `${month}月  ${day}日に行なう業務です`,
    D28: minutesToLabel(countPlanMinutes(input.slots)),
  };

  const sectionRows: Record<1 | 2 | 3, number> = { 1: 7, 2: 14, 3: 21 };
  for (const bandId of [1, 2, 3] as const) {
    input.slots[bandId].slice(0, 6).forEach((task, index) => {
      const row = sectionRows[bandId] + index;
      cells[`B${row}`] = task.category;
      cells[`C${row}`] = task.taskName;
      cells[`D${row}`] = task.estimatedMinutes === null ? "" : minutesToLabel(task.estimatedMinutes);
      cells[`F${row}`] = task.deadline;
      cells[`G${row}`] = task.remarks;
    });
  }
  return applyTemplate({ "xl/worksheets/sheet2.xml": cells });
}
