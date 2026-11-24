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
  // テンプレート内のセル要素を列挙し、r属性が完全一致するセルを取得します。
  // 動的なRegExp文字列を組み立てないことで、\s / \S のエスケープ漏れを防ぎます。
  const cells = xml.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? [];
  const found = cells.find((cell) => {
    const reference = cell.match(/\br="([^"]+)"/)?.[1];
    return reference === address;
  });
  if (!found) throw new Error("テンプレートにセル " + address + " がありません。");

  const opening = found.match(/^<c([^>]*)/);
  if (!opening) throw new Error("セル " + address + " のXMLを読み取れません。");
  const attributes = opening[1]
    .replace(/\s+t="[^"]*"/g, "")
    .replace(/\/\s*$/, "");
  const replacement = typeof value === "number"
    ? "<c" + attributes + "><v>" + (Number.isFinite(value) ? value : 0) + "</v></c>"
    : '<c' + attributes + ' t="inlineStr"><is><t xml:space="preserve">' +
      escapeXml(value) + "</t></is></c>";
  return xml.replace(found, replacement);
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

interface DailyDetailItem {
  startTime: string;
  endTime: string;
  category: string;
  content: string;
  deliverable: string;
  issueAndAction: string;
  durationMinutes: number;
}

interface DailyDetailData {
  targetDate: string;
  userName: string;
  reflection: string;
  items: DailyDetailItem[];
}

function templateRowForMinute(minute: number): number | null {
  if (minute < 8 * 60 || minute >= 24 * 60) return null;
  if (minute < 18 * 60) return 9 + Math.floor((minute - 8 * 60) / 30);
  return 29 + Math.floor((minute - 18 * 60) / 60);
}

function updateDailyActivityMerges(xml: string, activityRanges: DailyActivityRange[]): string {
  const mergeBlock = xml.match(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/);
  if (!mergeBlock) throw new Error("日報テンプレートのセル結合情報を読み取れません。");

  const fields = [
    { start: "C", end: "F" },
    { start: "G", end: "J" },
    { start: "N", end: "O" },
    { start: "P", end: "T" },
  ];
  const remove = new Set<string>();
  const add: string[] = [];

  for (const range of activityRanges) {
    if (range.endRow <= range.startRow) continue;
    for (const field of fields) {
      for (let row = range.startRow; row <= range.endRow; row += 1) {
        remove.add(field.start + row + ":" + field.end + row);
      }
      add.push(field.start + range.startRow + ":" + field.end + range.endRow);
    }
  }

  if (add.length === 0) return xml;
  const existing = Array.from(mergeBlock[0].matchAll(/<mergeCell ref="([^"]+)"\s*\/>/g))
    .map((match) => match[1] as string)
    .filter((reference) => !remove.has(reference));
  const merged = [...existing, ...add];
  const replacement = '<mergeCells count="' + merged.length + '">' +
    merged.map((reference) => '<mergeCell ref="' + reference + '"/>').join("") +
    "</mergeCells>";
  return xml.replace(mergeBlock[0], replacement);
}

function makeDetailCell(address: string, value: CellValue, style: number): string {
  const styleAttribute = ' s="' + style + '"';
  if (typeof value === "number") {
    return '<c r="' + address + '"' + styleAttribute + '><v>' +
      (Number.isFinite(value) ? value : 0) + "</v></c>";
  }
  return '<c r="' + address + '"' + styleAttribute +
    ' t="inlineStr"><is><t xml:space="preserve">' + escapeXml(value) +
    "</t></is></c>";
}

function estimateWrappedLines(value: string, width: number): number {
  const lines = value.split(/\r?\n/);
  return lines.reduce((total, line) => total + Math.max(1, Math.ceil(Array.from(line).length / width)), 0);
}

function buildDailyDetailSheetXml(data: DailyDetailData): string {
  const rows: string[] = [];
  const title = "作業内容・時間詳細";
  const metaDate = data.targetDate.replace(/-/g, "/");
  const headers = ["No.", "開始", "終了", "作業分類", "作業内容", "作業時間", "成果物", "問題点と対策"];

  rows.push(
    '<row r="1" ht="28" customHeight="1">' +
      makeDetailCell("A1", title, 118) +
    "</row>"
  );
  rows.push(
    '<row r="2" ht="22" customHeight="1">' +
      makeDetailCell("A2", "対象日", 76) +
      makeDetailCell("B2", metaDate, 76) +
      makeDetailCell("D2", "氏名", 76) +
      makeDetailCell("E2", data.userName, 76) +
    "</row>"
  );
  const reflectionHeight = Math.max(
    54,
    Math.min(240, 8 + estimateWrappedLines(data.reflection || "", 66) * 14)
  );
  rows.push(
    '<row r="3" ht="' + reflectionHeight + '" customHeight="1">' +
      makeDetailCell("A3", "一日の反省及び所感", 76) +
      makeDetailCell("D3", data.reflection || "", 171) +
    "</row>"
  );
  rows.push(
    '<row r="5" ht="24" customHeight="1">' +
      headers.map((header, index) => makeDetailCell(
        String.fromCharCode(65 + index) + "5", header, 172
      )).join("") +
    "</row>"
  );

  const detailItems = [...data.items].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const items = detailItems.length > 0 ? detailItems : [{
    startTime: "",
    endTime: "",
    category: "",
    content: "作業項目はありません。",
    deliverable: "",
    issueAndAction: "",
    durationMinutes: 0,
  }];

  items.forEach((item, index) => {
    const row = index + 6;
    const durationHours = Math.floor(item.durationMinutes / 60);
    const durationRemainder = item.durationMinutes % 60;
    const durationText = durationHours > 0
      ? durationHours + "時間" + (durationRemainder > 0 ? durationRemainder + "分" : "")
      : durationRemainder + "分";
    const estimatedLines = Math.max(
      estimateWrappedLines(item.content, 18),
      estimateWrappedLines(item.deliverable, 12),
      estimateWrappedLines(item.issueAndAction, 18),
    );
    const rowHeight = Math.max(34, Math.min(120, 8 + estimatedLines * 14));
    rows.push(
      '<row r="' + row + '" ht="' + rowHeight + '" customHeight="1">' +
        makeDetailCell("A" + row, index + 1, 7) +
        makeDetailCell("B" + row, item.startTime, 7) +
        makeDetailCell("C" + row, item.endTime, 7) +
        makeDetailCell("D" + row, item.category, 171) +
        makeDetailCell("E" + row, item.content, 171) +
        makeDetailCell("F" + row, durationText, 7) +
        makeDetailCell("G" + row, item.deliverable, 171) +
        makeDetailCell("H" + row, item.issueAndAction, 171) +
      "</row>"
    );
  });

  const lastRow = 5 + items.length;
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      '<dimension ref="A1:H' + lastRow + '"/>' +
      '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="18"/>' +
      '<cols>' +
        '<col min="1" max="1" width="6" customWidth="1"/>' +
        '<col min="2" max="3" width="10" customWidth="1"/>' +
        '<col min="4" max="4" width="17" customWidth="1"/>' +
        '<col min="5" max="5" width="36" customWidth="1"/>' +
        '<col min="6" max="6" width="13" customWidth="1"/>' +
        '<col min="7" max="7" width="24" customWidth="1"/>' +
        '<col min="8" max="8" width="36" customWidth="1"/>' +
      '</cols>' +
      '<sheetData>' + rows.join("") + '</sheetData>' +
      '<mergeCells count="3"><mergeCell ref="A1:H1"/><mergeCell ref="A3:C3"/><mergeCell ref="D3:H3"/></mergeCells>' +
      '<pageMargins left="0.3" right="0.3" top="0.45" bottom="0.45" header="0.15" footer="0.15"/>' +
      '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    "</worksheet>";
}

function addDetailSheetToWorkbook(xml: string, lastRow: number): string {
  if (xml.includes('name="作業明細"')) return xml;
  const sheetTag = '<sheet name="作業明細" sheetId="3" r:id="rId6"/>';
  const withSheet = xml.replace("</sheets>", sheetTag + "</sheets>");
  if (withSheet === xml) throw new Error("Excelブックに作業明細シートを追加できません。");

  const printArea = '<definedName name="_xlnm.Print_Area" localSheetId="2">作業明細!$A$1:$H$' +
    lastRow + "</definedName>";
  const withPrintArea = withSheet.replace("</definedNames>", printArea + "</definedNames>");
  if (withPrintArea === withSheet) throw new Error("作業明細シートの印刷範囲を設定できません。");
  return withPrintArea;
}

function addDetailSheetRelationship(xml: string): string {
  if (xml.includes('Target="worksheets/sheet3.xml"')) return xml;
  const relationship = '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>';
  const updated = xml.replace("</Relationships>", relationship + "</Relationships>");
  if (updated === xml) throw new Error("作業明細シートの参照を追加できません。");
  return updated;
}

function addDetailSheetContentType(xml: string): string {
  if (xml.includes('PartName="/xl/worksheets/sheet3.xml"')) return xml;
  const override = '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
  const updated = xml.replace("</Types>", override + "</Types>");
  if (updated === xml) throw new Error("作業明細シートのファイル形式を登録できません。");
  return updated;
}

function addDetailSheetAppProperties(xml: string): string {
  const headingPairs = xml.match(/<HeadingPairs>([\s\S]*?)<\/HeadingPairs>/);
  const titles = xml.match(/<TitlesOfParts>([\s\S]*?)<\/TitlesOfParts>/);
  if (!headingPairs || !titles) {
    throw new Error("Excelブックのシート名メタデータを読み取れません。");
  }

  const vector = headingPairs[1].match(/<vt:vector size="4" baseType="variant">([\s\S]*?)<\/vt:vector>/);
  if (!vector) throw new Error("Excelブックのシート数メタデータを読み取れません。");
  let pairs = vector[1];
  const firstCount = pairs.indexOf("<vt:i4>2</vt:i4>");
  if (firstCount < 0) throw new Error("Excelブックのシート数が想定と異なります。");
  pairs = pairs.slice(0, firstCount) + "<vt:i4>3</vt:i4>" +
    pairs.slice(firstCount + "<vt:i4>2</vt:i4>".length);
  const secondCount = pairs.indexOf("<vt:i4>1</vt:i4>", firstCount + 1);
  if (secondCount < 0) throw new Error("Excelブックの名前付き一覧数が想定と異なります。");
  pairs = pairs.slice(0, secondCount) + "<vt:i4>2</vt:i4>" +
    pairs.slice(secondCount + "<vt:i4>1</vt:i4>".length);

  const updatedHeadingPairs = "<HeadingPairs><vt:vector size=\"4\" baseType=\"variant\">" +
    pairs + "</vt:vector></HeadingPairs>";
  let updated = xml.replace(headingPairs[0], updatedHeadingPairs);

  const titleVector = titles[1].match(/<vt:vector size="3" baseType="lpstr">([\s\S]*?)<\/vt:vector>/);
  if (!titleVector) throw new Error("Excelブックのシート名一覧が想定と異なります。");
  const titleParts = titleVector[1] +
    "<vt:lpstr>作業明細</vt:lpstr><vt:lpstr>作業明細!Print_Area</vt:lpstr>";
  const updatedTitles = "<TitlesOfParts><vt:vector size=\"5\" baseType=\"lpstr\">" +
    titleParts + "</vt:vector></TitlesOfParts>";
  updated = updated.replace(titles[0], updatedTitles);
  return updated;
}

function addDetailSheetStyles(xml: string): string {
  const cellXfs = xml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
  if (!cellXfs) throw new Error("Excelテンプレートのセル書式を読み取れません。");
  const currentCount = Number(cellXfs[1]);
  if (currentCount !== 171) {
    throw new Error("Excelテンプレートのセル書式数が想定と異なります: " + currentCount);
  }
  const wrappedBody = '<xf numFmtId="0" fontId="3" fillId="0" borderId="3" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1"/></xf>';
  const wrappedHeader = '<xf numFmtId="0" fontId="5" fillId="0" borderId="3" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>';
  const replacement = '<cellXfs count="173">' + cellXfs[2] + wrappedBody + wrappedHeader + "</cellXfs>";
  return xml.replace(cellXfs[0], replacement);
}
function setSheetTabSelected(xml: string, selected: boolean): string {
  const view = xml.match(/<sheetView\b[^>]*>/);
  if (!view) throw new Error("Excelシートの表示設定を読み取れません。");
  let next = view[0]
    .replace(/\s+tabSelected="[^"]*"/, "")
    .replace(/\bview="[^"]*"/, 'view="normal"');
  if (selected) {
    next = next.replace("<sheetView", '<sheetView tabSelected="1"');
  }
  return xml.replace(view[0], next);
}

function setWorkbookActiveTab(xml: string, activeTab: 0 | 1): string {
  const view = xml.match(/<workbookView\b[^>]*>/);
  if (!view) throw new Error("Excelブックの表示設定を読み取れません。");
  const next = view[0].replace(/\bactiveTab="[^"]*"/, 'activeTab="' + activeTab + '"');
  return xml.replace(view[0], next);
}

async function applyTemplate(
  sheetUpdates: Record<string, Record<string, CellValue>>,
  options?: {
    dailyActivityRanges?: DailyActivityRange[];
    dailyDetail?: DailyDetailData;
    activeTab?: 0 | 1;
  }
): Promise<Buffer> {
  const source = await readFile(TEMPLATE_PATH);
  const updates = new Map<string, (xml: string) => string>();
  const additions = new Map<string, string>();

  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile === "xl/worksheets/sheet1.xml") {
        result = updateDailyActivityMerges(result, options?.dailyActivityRanges ?? []);
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }

  if (options?.dailyDetail) {
    const detailRowCount = Math.max(1, options.dailyDetail.items.length);
    const lastRow = 5 + detailRowCount;
    updates.set("xl/workbook.xml", (xml) => addDetailSheetToWorkbook(xml, lastRow));
    updates.set("xl/_rels/workbook.xml.rels", addDetailSheetRelationship);
    updates.set("xl/styles.xml", addDetailSheetStyles);
    updates.set("[Content_Types].xml", addDetailSheetContentType);
    updates.set("docProps/app.xml", addDetailSheetAppProperties);
    additions.set("xl/worksheets/sheet3.xml", buildDailyDetailSheetXml(options.dailyDetail));
  }

  if (options?.activeTab !== undefined) {
    const existingWorkbookUpdate = updates.get("xl/workbook.xml");
    updates.set("xl/workbook.xml", (xml) => setWorkbookActiveTab(
      existingWorkbookUpdate ? existingWorkbookUpdate(xml) : xml,
      options.activeTab!
    ));
    for (const [sheetFile, selected] of [
      ["xl/worksheets/sheet1.xml", options.activeTab === 0],
      ["xl/worksheets/sheet2.xml", options.activeTab === 1],
    ] as const) {
      const existingUpdate = updates.get(sheetFile);
      updates.set(sheetFile, (xml) => setSheetTabSelected(
        existingUpdate ? existingUpdate(xml) : xml,
        selected
      ));
    }
  }

  return updateZipEntries(source, updates, additions);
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
  detail: DailyDetailData;
} {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    X1: year, Z1: month, AB1: day,
    X2: userName,
    A35: "24:00",
  };

  // 原紙の日報欄は08:00～18:00が30分ごと、18:00～24:00が1時間ごとの構成です。
  // この行構成・行高は変更せず、15分単位の全データは「作業明細」シートにも出力します。
  const reflectionCharacters = Array.from(input.reflection || "");
  const reflectionLines: string[] = [];
  for (let index = 0; index < reflectionCharacters.length; index += 30) {
    reflectionLines.push(reflectionCharacters.slice(index, index + 30).join(""));
  }
  reflectionLines.slice(0, 26).forEach((line, index) => {
    if (line) cells["U" + (9 + index)] = line;
  });

  type Placement = {
    item: DailyReportInput["items"][number];
    range: DailyActivityRange;
    durationMinutes: number;
  };
  const placements: Placement[] = [];
  const detailItems: DailyDetailItem[] = [];

  const sortedItems = [...input.items].sort((a, b) => a.startTime.localeCompare(b.startTime));
  for (const item of sortedItems) {
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);
    if (start === null || end === null || end <= start) continue;

    detailItems.push({
      startTime: item.startTime,
      endTime: item.endTime,
      category: item.category,
      content: item.content,
      deliverable: item.deliverable,
      issueAndAction: item.issueAndAction,
      durationMinutes: end - start,
    });

    const startRow = templateRowForMinute(start);
    const endRow = templateRowForMinute(end - 1);
    if (startRow === null || endRow === null || endRow < startRow) continue;
    placements.push({ item, range: { startRow, endRow }, durationMinutes: end - start });
  }

  const rowOccupancy = new Map<number, number[]>();
  placements.forEach((placement, index) => {
    for (let row = placement.range.startRow; row <= placement.range.endRow; row += 1) {
      const occupants = rowOccupancy.get(row) ?? [];
      occupants.push(index);
      rowOccupancy.set(row, occupants);
    }
  });

  const activityRanges: DailyActivityRange[] = [];
  const detailReferenceRows = new Set<number>();
  placements.forEach((placement) => {
    let safeToDisplayAsBlock = true;
    for (let row = placement.range.startRow; row <= placement.range.endRow; row += 1) {
      if ((rowOccupancy.get(row)?.length ?? 0) !== 1) {
        safeToDisplayAsBlock = false;
        break;
      }
    }

    if (!safeToDisplayAsBlock) {
      for (let row = placement.range.startRow; row <= placement.range.endRow; row += 1) {
        detailReferenceRows.add(row);
      }
      return;
    }

    const row = placement.range.startRow;
    const [hours, minutes] = splitMinutes(placement.durationMinutes);
    cells["C" + row] = placement.item.category;
    cells["G" + row] = placement.item.content;
    cells["K" + row] = hours
      ? hours + "時間" + (minutes ? minutes + "分" : "")
      : minutes + "分";
    cells["N" + row] = placement.item.deliverable;
    cells["P" + row] = placement.item.issueAndAction;
    if (placement.range.endRow > placement.range.startRow) {
      activityRanges.push(placement.range);
    }
  });

  for (const row of detailReferenceRows) {
    cells["C" + row] = "複数件";
    cells["G" + row] = "詳細は「作業明細」シートを参照";
    cells["K" + row] = "詳細参照";
  }

  const summary = calculateSummary(input.items, input.lateEarlyOutMinutes);
  const [workHours, workMinutes] = splitMinutes(summary.workMinutes);
  const [earlyHours, earlyMinutes] = splitMinutes(summary.earlyOvertimeMinutes);
  const [netHours, netMinutes] = splitMinutes(summary.netWorkMinutes);
  // 原紙では36行目が数値欄、37行目が「時間」「分」の単位表示です。
  // 単位ラベルを上書きしないよう、集計値は36行目へ出力します。
  Object.assign(cells, {
    D36: workHours, F36: workMinutes,
    J36: earlyHours, L36: earlyMinutes,
    R36: input.lateEarlyOutMinutes,
    V36: netHours, X36: netMinutes,
    AB36: summary.idleMinutes,
  });

  return {
    cells,
    activityRanges,
    detail: {
      targetDate: input.targetDate,
      userName,
      reflection: input.reflection,
      items: detailItems,
    },
  };
}
export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const daily = buildDailyReportCells(input, userName);
  return applyTemplate(
    { "xl/worksheets/sheet1.xml": daily.cells },
    { dailyActivityRanges: daily.activityRanges, dailyDetail: daily.detail, activeTab: 0 }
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
    return applyTemplate(sheetUpdates, { dailyActivityRanges: daily.activityRanges, dailyDetail: daily.detail, activeTab: 1 });
  }

  // 日報が未登録なら、日報シートには触れず業務計画書だけを出力します。
  return applyTemplate(sheetUpdates, { activeTab: 1 });
}
