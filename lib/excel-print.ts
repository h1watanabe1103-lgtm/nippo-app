import { readFile } from "node:fs/promises";
import path from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { calculateSummary, timeToMinutes } from "@/lib/report-calculations";
import { countPlanMinutes, minutesToLabel } from "@/lib/business-plan";
import { getNextJapaneseBusinessDay } from "@/lib/japanese-business-day";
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

function updateZipEntries(
  zip: Buffer,
  updates: Map<string, (xml: string) => string>,
  additions: Map<string, string> = new Map()
): Buffer {
  const eocdOffset = findEocd(zip);
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let centralOffset = zip.readUInt32LE(eocdOffset + 16);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  const existingNames = new Set<string>();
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
    existingNames.add(name);
    const flags = centralEntry.readUInt16LE(8);
    const method = centralEntry.readUInt16LE(10);
    const compressedSize = centralEntry.readUInt32LE(20);
    const uncompressedSize = centralEntry.readUInt32LE(24);
    const localOffset = centralEntry.readUInt32LE(42);

    if (zip.readUInt32LE(localOffset) !== LOCAL) {
      throw new Error("ZIP内の " + name + " を読み取れません。");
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
        : (() => { throw new Error("未対応の圧縮方式です: " + method); })();
      if (raw.length !== uncompressedSize) {
        throw new Error("Excelテンプレートの " + name + " の展開サイズが一致しません。");
      }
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

  for (const [name, text] of additions) {
    if (existingNames.has(name)) {
      throw new Error("Excelテンプレートに追加先 " + name + " が既に存在します。");
    }
    const fileName = Buffer.from(name, "utf8");
    const raw = Buffer.from(text, "utf8");
    const checksum = crc32(raw);

    const localHeader = Buffer.alloc(30 + fileName.length);
    localHeader.writeUInt32LE(LOCAL, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(raw.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(fileName.length, 26);
    localHeader.writeUInt16LE(0, 28);
    fileName.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + fileName.length);
    centralHeader.writeUInt32LE(CENTRAL, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(raw.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(fileName.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(nextLocalOffset, 42);
    fileName.copy(centralHeader, 46);

    const localRecord = Buffer.concat([localHeader, raw]);
    localParts.push(localRecord);
    centralParts.push(centralHeader);
    nextLocalOffset += localRecord.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.from(zip.subarray(eocdOffset));
  const updatedEntryCount = totalEntries + additions.size;
  endRecord.writeUInt16LE(updatedEntryCount, 8);
  endRecord.writeUInt16LE(updatedEntryCount, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(nextLocalOffset, 16);
  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}

interface DailyActivityRange {
  startRow: number;
  endRow: number;
}

function rewriteRowXml(
  rowXml: string,
  targetRow: number,
  clearValues: boolean,
  heightDivisor = 1
): string {
  let result = rowXml.replace(/<row\b([^>]*)>/, (_match, attributes: string) => {
    let nextAttributes = attributes.replace(/\br="\d+"/, 'r="' + targetRow + '"');
    const sourceHeight = nextAttributes.match(/\bht="([\d.]+)"/);
    if (sourceHeight && heightDivisor > 1) {
      // 元の行高を指定した分割数で配分し、15分行の高さを調整します。
      const dividedHeight = Number(sourceHeight[1]) / heightDivisor;
      nextAttributes = nextAttributes.replace(/\bht="[^"]*"/, 'ht="' + dividedHeight + '"');
    }
    return "<row" + nextAttributes + ">";
  });
  result = result.replace(/\br="([A-Z]{1,3})(\d+)"/g, (_match, column: string) => {
    return 'r="' + column + targetRow + '"';
  });
  if (clearValues) {
    // 元のセル書式・罫線・配置は残し、値だけ消します。
    result = result.replace(/<c\b([^>]*)>[\s\S]*?<\/c>/g, (_match, attributes: string) => "<c" + attributes + "/>");
  }
  return result;
}

function shiftMergeRows(reference: string, offset: number): string {
  return reference.replace(/([A-Z]{1,3})(\d+)/g, (_match, column: string, rowText: string) => {
    const row = Number(rowText);
    return column + (row >= 36 ? row + offset : row);
  });
}

function expandDailyScheduleRows(xml: string, activityRanges: DailyActivityRange[]): string {
  const sheetData = xml.match(/<sheetData>([\s\S]*?)<\/sheetData>/);
  if (!sheetData) throw new Error("日報テンプレートの行データを読み取れません。");

  const rows = sheetData[1].match(/<row\b[^>]*>(?:[\s\S]*?<\/row>)|<row\b[^>]*\/>/g) ?? [];
  const expandedRows: Array<{ row: number; xml: string }> = [];

  for (const source of rows) {
    const rowMatch = source.match(/\br="(\d+)"/);
    if (!rowMatch) continue;
    const sourceRow = Number(rowMatch[1]);

    if (sourceRow < 9) {
      expandedRows.push({ row: sourceRow, xml: source });
      continue;
    }
    if (sourceRow >= 9 && sourceRow <= 34) {
      const copies = sourceRow <= 28 ? 2 : 4;
      // 原紙の印刷上の高さを変えないよう、元の行の時間幅に合わせて分割します。
      // 08:00～18:00は30分行を2分割、18:00～24:00は1時間行を4分割します。
      const heightDivisor = sourceRow <= 28 ? 2 : 4;
      const firstTarget = sourceRow <= 28
        ? 9 + (sourceRow - 9) * 2
        : 49 + (sourceRow - 29) * 4;
      for (let index = 0; index < copies; index += 1) {
        const targetRow = firstTarget + index;
        expandedRows.push({
          row: targetRow,
          xml: rewriteRowXml(source, targetRow, true, heightDivisor),
        });
      }
      continue;
    }
    if (sourceRow === 35) {
      // 24:00の終端行は分割せず、原紙の行高・書式を維持します。
      expandedRows.push({ row: 73, xml: rewriteRowXml(source, 73, true) });
      continue;
    }
    expandedRows.push({
      row: sourceRow + 38,
      xml: rewriteRowXml(source, sourceRow + 38, false),
    });
  }

  expandedRows.sort((a, b) => a.row - b.row);
  const newSheetData = "<sheetData>" + expandedRows.map((item) => item.xml).join("") + "</sheetData>";
  let result = xml.replace(sheetData[0], newSheetData);
  result = result.replace(/<dimension ref="([^"]+)"/, (_match, reference: string) => {
    return '<dimension ref="' + shiftMergeRows(reference, 38) + '"';
  });

  const mergeBlock = result.match(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/);
  if (!mergeBlock) throw new Error("日報テンプレートのセル結合情報を読み取れません。");

  const existingMerges = Array.from(mergeBlock[0].matchAll(/<mergeCell ref="([^"]+)"\s*\/>/g))
    .map((match) => match[1] as string);
  const merges = existingMerges.flatMap((reference) => {
    const rowNumbers = Array.from(reference.matchAll(/[A-Z]{1,3}(\d+)/g))
      .map((match) => Number(match[1]));
    if (rowNumbers.length === 0) return [];
    const minRow = Math.min(...rowNumbers);
    const maxRow = Math.max(...rowNumbers);
    if (maxRow <= 8) return [reference];
    if (minRow >= 36) return [shiftMergeRows(reference, 38)];
    return [];
  });

  const occupiedRows = new Set<number>();
  for (const activity of activityRanges) {
    const start = Math.max(9, activity.startRow);
    const end = Math.min(72, activity.endRow);
    if (end < start) continue;
    for (let row = start; row <= end; row += 1) occupiedRows.add(row);
    merges.push("C" + start + ":F" + end);
    merges.push("G" + start + ":J" + end);
    merges.push("N" + start + ":O" + end);
    merges.push("P" + start + ":T" + end);
  }

  // 時刻欄は元の行高を保てるよう、分割前の時間幅で縦結合します。
  // 08:00～18:00は元の30分行ごとに2区間、18:00～24:00は元の1時間行ごとに4区間です。
  for (let sourceRow = 9; sourceRow <= 28; sourceRow += 1) {
    const firstRow = 9 + (sourceRow - 9) * 2;
    merges.push("A" + firstRow + ":B" + (firstRow + 1));
  }
  for (let sourceRow = 29; sourceRow <= 34; sourceRow += 1) {
    const firstRow = 49 + (sourceRow - 29) * 4;
    merges.push("A" + firstRow + ":B" + (firstRow + 3));
  }
  merges.push("A73:B73");

  for (let row = 9; row <= 73; row += 1) {
    if (!occupiedRows.has(row)) {
      merges.push("C" + row + ":F" + row);
      merges.push("G" + row + ":J" + row);
      merges.push("N" + row + ":O" + row);
      merges.push("P" + row + ":T" + row);
    }
  }
  merges.push("U9:AB73");

  const newMergeBlock = '<mergeCells count="' + merges.length + '">' +
    merges.map((reference) => '<mergeCell ref="' + reference + '"/>').join("") +
    "</mergeCells>";
  result = result.replace(mergeBlock[0], newMergeBlock);
  return result;
}

function adjustDailySheetLayout(xml: string): string {
  // ブックを開いたときに「1ページ」の透かしが見える改ページプレビューを避けます。
  let result = xml.replace(
    /(<sheetView\b[^>]*\bview=")[^"]*"/,
    (_match, prefix: string) => prefix + 'normal"'
  );
  // 用紙サイズ・向き・余白・印刷倍率は、原紙の設定をそのまま維持します。
  return result;
}

function updateDailyPrintArea(xml: string): string {
  const updated = xml.replace(
    /(<definedName\b[^>]*name="_xlnm\.Print_Area"[^>]*>[^<]*\$AB\$)(\d+)(<\/definedName>)/,
    (_match, prefix: string, rowText: string, suffix: string) =>
      prefix + (Number(rowText) + 38) + suffix
  );
  if (updated === xml) throw new Error("日報の印刷範囲を更新できません。");
  return updated;
}

function adjustBusinessPlanColumnWidths(xml: string): string {
  const colsBlock = xml.match(/<cols>([\s\S]*?)<\/cols>/);
  if (!colsBlock) throw new Error("業務計画書の列幅情報がありません。");

  let cols = colsBlock[1];
  const durationColumn = cols.match(/<col\b(?=[^>]*\bmin="4")(?=[^>]*\bmax="5")[^>]*\/>/);
  const remarksColumn = cols.match(/<col\b(?=[^>]*\bmin="7")(?=[^>]*\bmax="7")[^>]*\/>/);
  if (!durationColumn || !remarksColumn) {
    throw new Error("業務計画書の所要時間・備考列を特定できません。");
  }

  const makeColumn = (source: string, min: number, max: number, width: number) =>
    source
      .replace(/\bmin="[^"]*"/, 'min="' + min + '"')
      .replace(/\bmax="[^"]*"/, 'max="' + max + '"')
      .replace(/\bwidth="[^"]*"/, 'width="' + width + '"');

  // 所要時間(D列)を広げ、予工数(E列)と備考(G列)を少し調整して原紙全体の幅を維持します。
  cols = cols.replace(
    durationColumn[0],
    makeColumn(durationColumn[0], 4, 4, 14.5) +
      makeColumn(durationColumn[0], 5, 5, 5.2)
  );
  cols = cols.replace(
    remarksColumn[0],
    makeColumn(remarksColumn[0], 7, 7, 17.9)
  );

  return xml.replace(colsBlock[0], "<cols>" + cols + "</cols>");
}

async function applyTemplate(
  sheetUpdates: Record<string, Record<string, CellValue>>,
  options?: { dailyActivityRanges?: DailyActivityRange[] }
): Promise<Buffer> {
  const source = await readFile(TEMPLATE_PATH);
  const updates = new Map<string, (xml: string) => string>();
  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile.endsWith("sheet1.xml")) {
        result = expandDailyScheduleRows(result, options?.dailyActivityRanges ?? []);
        result = adjustDailySheetLayout(result);
      }
      if (sheetFile.endsWith("sheet2.xml")) {
        result = adjustBusinessPlanColumnWidths(result);
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }
  if (sheetUpdates["xl/worksheets/sheet1.xml"]) {
    updates.set("xl/workbook.xml", updateDailyPrintArea);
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

function buildDailyReportCells(input: DailyReportInput, userName: string): {
  cells: Record<string, CellValue>;
  activityRanges: DailyActivityRange[];
} {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    X1: year, Z1: month, AB1: day,
    X2: userName,
    U9: input.reflection,
  };

  // 8:00～24:00を15分単位の64区間にし、毎時の先頭行に時刻を表示します。
  for (let index = 0; index < 64; index += 1) {
    const row = 9 + index;
    const minuteOfDay = 8 * 60 + index * 15;
    cells["A" + row] = minuteOfDay % 60 === 0 ? minuteOfDay / 1440 : "";
  }
  // Excelの時刻シリアル値1は表示形式によって0:00に戻るため、24:00は文字列で出力します。
  cells.A73 = "24:00";

  const activityRanges: DailyActivityRange[] = [];
  const rows = [...input.items].sort((a, b) => a.startTime.localeCompare(b.startTime));
  for (const item of rows) {
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);
    if (start === null || end === null) continue;
    const startRow = 9 + Math.floor((start - 8 * 60) / 15);
    const endRow = 9 + Math.ceil((end - 8 * 60) / 15) - 1;
    if (startRow < 9 || endRow > 72 || endRow < startRow) continue;

    activityRanges.push({ startRow, endRow });
    const [hours, minutes] = splitMinutes(end - start);
    cells["C" + startRow] = item.category;
    cells["G" + startRow] = item.content;
    cells["K" + startRow] = hours ? hours + "時間" + (minutes ? minutes + "分" : "") : minutes + "分";
    cells["N" + startRow] = item.deliverable;
    cells["P" + startRow] = item.issueAndAction;
  }

  const summary = calculateSummary(input.items, input.lateEarlyOutMinutes);
  const [workHours, workMinutes] = splitMinutes(summary.workMinutes);
  const [earlyHours, earlyMinutes] = splitMinutes(summary.earlyOvertimeMinutes);
  const [netHours, netMinutes] = splitMinutes(summary.netWorkMinutes);
  Object.assign(cells, {
    D74: workHours, F74: workMinutes,
    J74: earlyHours, L74: earlyMinutes,
    R74: input.lateEarlyOutMinutes,
    V74: netHours, X74: netMinutes,
    AB74: summary.idleMinutes,
  });

  return { cells, activityRanges };
}

export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const daily = buildDailyReportCells(input, userName);
  return applyTemplate(
    { "xl/worksheets/sheet1.xml": daily.cells },
    { dailyActivityRanges: daily.activityRanges }
  );
}

export async function createBusinessPlanExcel(
  input: BusinessPlanInput,
  userName: string,
  dailyReport?: DailyReportInput
): Promise<Buffer> {
  // 提出日は記入日、本文の日付は翌営業日として別々に出力します。
  const { year, month, day } = dateParts(input.targetDate);
  const plannedDate = dateParts(getNextJapaneseBusinessDay(input.targetDate));
  const planCells: Record<string, CellValue> = {
    G3: `：　${year}年　${month}月　${day}日`, G4: userName,
    B5: `${plannedDate.month}月  ${plannedDate.day}日に行なう業務です`,
    D28: minutesToLabel(countPlanMinutes(input.slots)),
  };

  const sectionRows: Record<1 | 2 | 3, number> = { 1: 7, 2: 14, 3: 21 };
  for (const bandId of [1, 2, 3] as const) {
    input.slots[bandId].slice(0, 6).forEach((task, index) => {
      const row = sectionRows[bandId] + index;
      planCells[`B${row}`] = task.category;
      planCells[`C${row}`] = task.taskName;
      planCells[`D${row}`] = task.estimatedMinutes === null ? "" : minutesToLabel(task.estimatedMinutes);
      planCells[`F${row}`] = task.deadline;
      planCells[`G${row}`] = task.remarks;
    });
  }

  const sheetUpdates: Record<string, Record<string, CellValue>> = {
    "xl/worksheets/sheet2.xml": planCells,
  };
  if (dailyReport) {
    // 計画対象日・同じ社員の日報があるときは、同じブックの日報シートにも反映します。
    const daily = buildDailyReportCells(dailyReport, userName);
    sheetUpdates["xl/worksheets/sheet1.xml"] = daily.cells;
    return applyTemplate(sheetUpdates, { dailyActivityRanges: daily.activityRanges });
  }

  // 日報が未登録なら、日報シートには触れず業務計画書だけを出力します。
  return applyTemplate(sheetUpdates);
}
