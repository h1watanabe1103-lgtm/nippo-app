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

  const existing = Array.from(mergeBlock[0].matchAll(/<mergeCell ref="([^"]+)"\s*\/>/g))
    .map((match) => match[1] as string)
    .filter((reference) => !remove.has(reference));
  // 一日の反省及び所感は、原紙右側の大きな記入欄を1つの結合セルとして使います。
  if (!existing.includes("U9:AB35")) existing.push("U9:AB35");
  // 原紙の作業内容・時間詳細は、39行目と41行目の1行ずつに6枠を配置します。
  // 各枠は「番号」「作業名」「計 ○時間○分」を同じ行に収めます。
  const workDetailMerges = [
    "G39:I39", "J39:L39",
    "G41:I41", "J41:L41",
    "O39:Q39", "R39:T39",
    "O41:Q41", "R41:T41",
    "W39:Y39", "Z39:AB39",
    "W41:Y41", "Z41:AB41",
  ];
  const oldVerticalDetailMerges = new Set([
    "G39:I40", "G41:I42",
    "O39:Q40", "O41:Q42",
    "W39:Y40", "W41:Y42",
  ]);
  for (let index = existing.length - 1; index >= 0; index -= 1) {
    if (oldVerticalDetailMerges.has(existing[index])) existing.splice(index, 1);
  }
  for (const range of workDetailMerges) {
    if (!existing.includes(range)) existing.push(range);
  }
  const merged = [...existing, ...add];
  const replacement = '<mergeCells count="' + merged.length + '">' +
    merged.map((reference) => '<mergeCell ref="' + reference + '"/>').join("") +
    "</mergeCells>";
  return xml.replace(mergeBlock[0], replacement);
}

function addReflectionCellStyle(xml: string): string {
  const cellXfs = xml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
  if (!cellXfs) throw new Error("Excelテンプレートのセル書式を読み取れません。");
  const count = Number(cellXfs[1]);
  if (count !== 171) {
    throw new Error("Excelテンプレートのセル書式数が想定と異なります: " + count);
  }
  const style = '<xf numFmtId="0" fontId="0" fillId="0" borderId="3" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="top" wrapText="1" indent="1"/></xf>';
  return xml.replace(cellXfs[0], '<cellXfs count="172">' + cellXfs[2] + style + '</cellXfs>');
}

function addTaskDividerStyles(xml: string): string {
  const borderBlock = xml.match(/<borders count="(\d+)">([\s\S]*?)<\/borders>/);
  const xfBlock = xml.match(/<cellXfs count="(\d+)">([\s\S]*?)<\/cellXfs>/);
  if (!borderBlock || !xfBlock) throw new Error("Excelテンプレートの罫線設定を読み取れません。");

  const borderCount = Number(borderBlock[1]);
  const baseStyleCount = Number(xfBlock[1]);
  if (baseStyleCount !== 172) {
    throw new Error("Excelテンプレートのセル書式数が想定と異なります: " + baseStyleCount);
  }
  const borderEntries = Array.from(borderBlock[2].matchAll(/<border\b[\s\S]*?<\/border>/g))
    .map((match) => match[0]);
  if (borderEntries.length !== borderCount) {
    throw new Error("Excelテンプレートの罫線定義数が一致しません。");
  }

  const dividerBorders = borderEntries.map((border) => {
    const bottom = border.match(/<bottom\b[^>]*>[\s\S]*?<\/bottom>|<bottom\b[^>]*\/>/);
    if (bottom?.[0].includes('style="medium"') || bottom?.[0].includes('style="thin"')) {
      return border;
    }
    const thinBottom = '<bottom style="thin"><color indexed="64"/></bottom>';
    if (bottom) return border.replace(bottom[0], thinBottom);
    return border.replace("</border>", thinBottom + "</border>");
  });
  const updatedBorders = '<borders count="' + (borderCount + dividerBorders.length) + '">' +
    borderBlock[2] + dividerBorders.join("") + "</borders>";

  const styleEntries = Array.from(xfBlock[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g))
    .map((match) => match[0]);
  if (styleEntries.length !== baseStyleCount) {
    throw new Error("Excelテンプレートのセル書式定義数が一致しません。");
  }
  const dividerStyles = styleEntries.map((style) => {
    const existingBorderId = style.match(/\bborderId="(\d+)"/);
    const originalBorderId = Number(existingBorderId?.[1] ?? "0");
    const dividerBorderId = borderCount + originalBorderId;

    // 既存のborderIdがある場合は置換し、ない場合だけ追加します。
    // self-closingのxfでも属性を重複させないよう、分岐を共通化します。
    if (existingBorderId) {
      return style.replace(/\bborderId="\d+"/, 'borderId="' + dividerBorderId + '"');
    }
    if (style.endsWith("/>")) {
      return style.replace(/\s*\/>$/, ' borderId="' + dividerBorderId + '"/>');
    }
    return style.replace("<xf", '<xf borderId="' + dividerBorderId + '"');
  });

  // 生成した書式のborderIdが必ず1つだけであることを検証し、壊れたXMLの出力を防ぎます。
  for (const style of dividerStyles) {
    const borderIdCount = (style.match(/\bborderId=/g) ?? []).length;
    if (borderIdCount !== 1) {
      throw new Error("作業区切り線のセル書式でborderIdが重複しています。");
    }
  }
  const updatedXfs = '<cellXfs count="' + (baseStyleCount + dividerStyles.length) + '">' +
    xfBlock[2] + dividerStyles.join("") + "</cellXfs>";

  return xml.replace(borderBlock[0], updatedBorders).replace(xfBlock[0], updatedXfs);
}

function applyTaskDividerStyles(xml: string, endRows: number[]): string {
  if (endRows.length === 0) return xml;
  const rowSet = new Set(endRows);
  const baseStyleCount = 172;
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cell) => {
    const reference = cell.match(/\br="([A-Z]+)(\d+)"/);
    if (!reference) return cell;
    const columnNumber = reference[1].split("").reduce(
      (total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0
    );
    const rowNumber = Number(reference[2]);
    if (columnNumber < 3 || columnNumber > 20 || !rowSet.has(rowNumber)) return cell;

    const currentStyle = Number(cell.match(/\bs="(\d+)"/)?.[1] ?? "0");
    const dividerStyle = baseStyleCount + currentStyle;
    if (/\bs="\d+"/.test(cell)) {
      return cell.replace(/\bs="\d+"/, 's="' + dividerStyle + '"');
    }
    return cell.replace(/^<c\b/, '<c s="' + dividerStyle + '"');
  });
}

function addDailyReportStyles(xml: string): string {
  return addTaskDividerStyles(addReflectionCellStyle(xml));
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
    dailyTaskEndRows?: number[];
    activeTab?: 0 | 1;
  }
): Promise<Buffer> {
  const source = await readFile(TEMPLATE_PATH);
  const updates = new Map<string, (xml: string) => string>();

  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile === "xl/worksheets/sheet1.xml") {
        result = updateDailyActivityMerges(result, options?.dailyActivityRanges ?? []);
        result = applyTaskDividerStyles(result, options?.dailyTaskEndRows ?? []);
        result = result.replace(/(<c\b[^>]*\br="U9"[^>]*\bs=")\d+(")/, "$1" + "171" + "$2");
        for (const address of ["G39", "G41", "O39", "O41", "W39", "W41"]) {
          const cellPattern = new RegExp('(<c\\b[^>]*\\br="' + address + '"[^>]*\\bs=")\\d+(")');
          result = result.replace(cellPattern, "$1" + "171" + "$2");
        }
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }

  if (sheetUpdates["xl/worksheets/sheet1.xml"]) {
    updates.set("xl/styles.xml", addDailyReportStyles);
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
  taskEndRows: number[];
} {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    X1: year, W1: "年",
    Z1: month, Y1: "月",
    AB1: day, AA1: "日",
    X2: userName,
    A35: "24:00",
  };

  // 原紙の日報欄は08:00～18:00が30分ごと、18:00～24:00が1時間ごとの構成です。
  // 所感はU9:AB35の結合セル1つに全文を出力し、折り返して左上から表示します。
  cells.U9 = input.reflection || "";

  type Placement = {
    item: DailyReportInput["items"][number];
    range: DailyActivityRange;
    durationMinutes: number;
  };
  const placements: Placement[] = [];

  // 開始時刻を分単位へ変換して昇順に並べ、同時刻は入力順を維持します。
  const sortedItems = input.items
    .map((item, originalIndex) => ({
      item,
      originalIndex,
      startMinutes: timeToMinutes(item.startTime),
    }))
    .sort((a, b) =>
      (a.startMinutes ?? Number.MAX_SAFE_INTEGER) -
        (b.startMinutes ?? Number.MAX_SAFE_INTEGER) ||
      a.originalIndex - b.originalIndex
    )
    .map(({ item }) => item);
  for (const item of sortedItems) {
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);
    if (start === null || end === null || end <= start) continue;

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

  const overlappingItems = new Set<number>();
  for (const occupants of rowOccupancy.values()) {
    if (occupants.length > 1) occupants.forEach((index) => overlappingItems.add(index));
  }

  const placementsByRow = new Map<number, Array<{ placement: Placement; index: number }>>();
  placements.forEach((placement, index) => {
    const row = placement.range.startRow;
    const rowItems = placementsByRow.get(row) ?? [];
    rowItems.push({ placement, index });
    placementsByRow.set(row, rowItems);
  });

  const activityRanges: DailyActivityRange[] = [];
  const taskEndRows = new Set<number>();
  const lastPlacement = [...placements].sort((a, b) =>
    a.item.startTime.localeCompare(b.item.startTime)
  ).at(-1);

  for (const [row, rowItems] of placementsByRow) {
    const categories = rowItems.map(({ placement }) => placement.item.category).filter(Boolean);
    const contents = rowItems.map(({ placement }) => placement.item.content).filter(Boolean);
    const durations = rowItems.map(({ placement }) => {
      const [hours, minutes] = splitMinutes(placement.durationMinutes);
      return hours
        ? hours + "時間" + (minutes ? minutes + "分" : "")
        : minutes + "分";
    });
    const deliverables = rowItems.map(({ placement }) => placement.item.deliverable).filter(Boolean);
    const issues = rowItems.map(({ placement }) => placement.item.issueAndAction).filter(Boolean);

    // 同じ原紙時間枠に複数作業が入る場合も、内容欄に区切り線を入れます。
    const joinWithDivider = (values: string[]) => values.join("\n──────────\n");
    cells["C" + row] = joinWithDivider(categories);
    cells["G" + row] = joinWithDivider(contents);
    cells["K" + row] = durations.join("\n");
    cells["N" + row] = joinWithDivider(deliverables);
    cells["P" + row] = joinWithDivider(issues);

    rowItems.forEach(({ placement, index }) => {
      if (!overlappingItems.has(index) && placement.range.endRow > placement.range.startRow) {
        activityRanges.push(placement.range);
      }
      if (lastPlacement && placement !== lastPlacement) {
        taskEndRows.add(placement.range.endRow);
      }
    });
  }

  // 原紙下部の「作業内容・時間詳細」6枠には、開始時刻の早い順で作業を記載します。
  const detailSlots = [
    { text: "G39", total: "J39", clear: ["K39", "L39"] },
    { text: "G41", total: "J41", clear: ["K41", "L41"] },
    { text: "O39", total: "R39", clear: ["S39", "T39"] },
    { text: "O41", total: "R41", clear: ["S41", "T41"] },
    { text: "W39", total: "Z39", clear: ["AA39", "AB39"] },
    { text: "W41", total: "Z41", clear: ["AA41", "AB41"] },
  ] as const;

  placements.slice(0, detailSlots.length).forEach((placement, index) => {
    const slot = detailSlots[index];
    const item = placement.item;
    // 番号・作業名・合計時間を同じ行に横並びで表示します。
    cells[slot.text] = item.content.trim() || item.category;

    const [hours, minutes] = splitMinutes(placement.durationMinutes);
    cells[slot.total] = "計 " + hours + "時間 " + minutes + "分";
    slot.clear.forEach((address) => {
      cells[address] = "";
    });
  });

  const summary = calculateSummary(input.items, input.lateEarlyOutMinutes);
  const [workHours, workMinutes] = splitMinutes(summary.workMinutes);
  const [earlyHours, earlyMinutes] = splitMinutes(summary.earlyOvertimeMinutes);
  const [netHours, netMinutes] = splitMinutes(summary.netWorkMinutes);
  // 原紙の37行目では、数値欄が単位ラベルの1列左に配置されています。
  // 数値を単位ラベルと同じ行に置き、原紙の並び「数値・時間／数値・分」を維持します。
  Object.assign(cells, {
    C37: workHours, E37: workMinutes,
    I37: earlyHours, K37: earlyMinutes,
    Q37: input.lateEarlyOutMinutes,
    U37: netHours, W37: netMinutes,
    AA37: summary.idleMinutes,
  });

  return {
    cells,
    activityRanges,
    taskEndRows: [...taskEndRows].sort((a, b) => a - b),
  };
}
export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const daily = buildDailyReportCells(input, userName);
  return applyTemplate(
    { "xl/worksheets/sheet1.xml": daily.cells },
    { dailyActivityRanges: daily.activityRanges, dailyTaskEndRows: daily.taskEndRows, activeTab: 0 }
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
    return applyTemplate(sheetUpdates, { dailyActivityRanges: daily.activityRanges, dailyTaskEndRows: daily.taskEndRows, activeTab: 1 });
  }

  // 日報が未登録なら、日報シートには触れず業務計画書だけを出力します。
  return applyTemplate(sheetUpdates, { activeTab: 1 });
}
