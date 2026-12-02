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


function readZipEntryText(zip: Buffer, wantedName: string): string {
  const eocdOffset = findEocd(zip);
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  let centralOffset = zip.readUInt32LE(eocdOffset + 16);

  for (let index = 0; index < totalEntries; index += 1) {
    if (zip.readUInt32LE(centralOffset) !== CENTRAL) {
      throw new Error("ExcelテンプレートのZIP目録が壊れています。");
    }
    const nameLength = zip.readUInt16LE(centralOffset + 28);
    const extraLength = zip.readUInt16LE(centralOffset + 30);
    const commentLength = zip.readUInt16LE(centralOffset + 32);
    const centralLength = 46 + nameLength + extraLength + commentLength;
    const name = zip.subarray(centralOffset + 46, centralOffset + 46 + nameLength).toString("utf8");

    if (name === wantedName) {
      const method = zip.readUInt16LE(centralOffset + 10);
      const compressedSize = zip.readUInt32LE(centralOffset + 20);
      const uncompressedSize = zip.readUInt32LE(centralOffset + 24);
      const localOffset = zip.readUInt32LE(centralOffset + 42);
      if (zip.readUInt32LE(localOffset) !== LOCAL) {
        throw new Error("ZIP内の " + wantedName + " を読み取れません。");
      }
      const localNameLength = zip.readUInt16LE(localOffset + 26);
      const localExtraLength = zip.readUInt16LE(localOffset + 28);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      const compressed = zip.subarray(dataOffset, dataOffset + compressedSize);
      const raw = method === 8 ? inflateRawSync(compressed)
        : method === 0 ? Buffer.from(compressed)
        : (() => { throw new Error("未対応の圧縮方式です: " + method); })();
      if (raw.length !== uncompressedSize) {
        throw new Error("Excelテンプレートの " + wantedName + " の展開サイズが一致しません。");
      }
      return raw.toString("utf8");
    }
    centralOffset += centralLength;
  }
  throw new Error("Excelテンプレートに " + wantedName + " がありません。");
}

interface DailyActivityRange {
  startRow: number;
  endRow: number;
}

function templateRowForMinute(minute: number): number | null {
  if (minute < 8 * 60 || minute >= 24 * 60) return null;
  // 新しい原紙は08:00〜09:00が30分単位、09:00〜18:00が15分単位、
  // 18:00〜24:00が1時間単位の行構成です。
  if (minute < 9 * 60) return 9 + Math.floor((minute - 8 * 60) / 30);
  if (minute < 18 * 60) return 11 + Math.floor((minute - 9 * 60) / 15);
  return 47 + Math.floor((minute - 18 * 60) / 60);
}

function updateDailyActivityMerges(xml: string, activityRanges: DailyActivityRange[]): string {
  const mergeBlock = xml.match(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/);
  if (!mergeBlock) throw new Error("日報テンプレートのセル結合情報を読み取れません。");

  const fields = [
    { start: "G", end: "J" },  // 作業分類
    { start: "K", end: "M" },  // 作業内容
    { start: "N", end: "P" },  // 作業時間
    { start: "R", end: "S" },  // 成果物
    { start: "T", end: "Y" },  // 問題点と対策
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
    .filter((reference) => !remove.has(reference))
    .filter((reference) => {
      const statusRange = reference.match(/^Q(\d+):Q(\d+)$/);
      if (!statusRange) return true;
      const existingStart = Number(statusRange[1]);
      const existingEnd = Number(statusRange[2]);
      return !activityRanges.some((range) =>
        existingStart <= range.endRow && existingEnd >= range.startRow
      );
    });
  // 一日の反省及び所感は、原紙右側の大きな記入欄を1つの結合セルとして使います。
  if (!existing.includes("Z9:AJ53")) existing.push("Z9:AJ53");
  // 新しい原紙の作業内容・時間詳細は57行目・59行目に6枠あります。
  const workDetailMerges = [
    "J57:L57", "J59:L59",
    "S57:U57", "S59:U59",
    "AB57:AF57", "AB59:AF59",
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
  const statusMerges = activityRanges
    .filter((range) => range.endRow > range.startRow)
    .map((range) => "Q" + range.startRow + ":Q" + range.endRow);
  const merged = [...existing, ...add, ...statusMerges.filter((range) => !existing.includes(range))];
  const replacement = '<mergeCells count="' + merged.length + '">' +
    merged.map((reference) => '<mergeCell ref="' + reference + '"/>').join("") +
    "</mergeCells>";
  return xml.replace(mergeBlock[0], replacement);
}

function addTaskRowBoundaryBorderStyles(xml: string): { xml: string; baseStyleCount: number } {
  const bordersBlock = xml.match(/<borders\b([^>]*)>([\s\S]*?)<\/borders>/);
  const xfsBlock = xml.match(/<cellXfs\b([^>]*)>([\s\S]*?)<\/cellXfs>/);
  if (!bordersBlock || !xfsBlock) throw new Error("Excelテンプレートの罫線・セル書式を読み取れません。");

  const borderCount = Number(bordersBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  const styleCount = Number(xfsBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  if (borderCount < 1 || styleCount < 1) {
    throw new Error("Excelテンプレートの罫線・セル書式数を読み取れません。");
  }

  const originalBorders = Array.from(bordersBlock[2].matchAll(/<border\b[\s\S]*?<\/border>/g))
    .map((match) => match[0]);
  const originalStyles = Array.from(xfsBlock[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g))
    .map((match) => match[0]);
  if (originalBorders.length !== borderCount || originalStyles.length !== styleCount) {
    throw new Error("Excelテンプレートの罫線・セル書式の定義数が一致しません。");
  }

  const protectedLineStyles = new Set([
    "medium", "thick", "double", "mediumDashed", "mediumDashDot",
    "mediumDashDotDot", "slantDashDot",
  ]);

  const withHairline = (border: string, edge: "top" | "bottom"): string => {
    const edgeRegex = new RegExp(
      "<" + edge + "\\b[^>]*(?:>[\\s\\S]*?<\\/" + edge + ">|\\/>)"
    );
    const existing = border.match(edgeRegex);
    const line = '<' + edge + ' style="hair"><color rgb="FF000000"/></' + edge + '>';

    if (existing) {
      const existingStyle = existing[0].match(/\bstyle="([^"]+)"/)?.[1];
      // 外枠などの中太線・二重線はテンプレートの基本罫線として残します。
      if (existingStyle && protectedLineStyles.has(existingStyle)) return border;
      return border.replace(existing[0], line);
    }

    if (edge === "top") {
      const right = border.match(/<right\b[^>]*?(?:\/>|>[\s\S]*?<\/right>)/);
      if (right) return border.replace(right[0], right[0] + line);
      const bottom = border.match(/<bottom\b[^>]*?(?:\/>|>[\s\S]*?<\/bottom>)/);
      if (bottom) return border.replace(bottom[0], line + bottom[0]);
      const diagonal = border.match(/<diagonal\b[^>]*?(?:\/>|>[\s\S]*?<\/diagonal>)/);
      if (diagonal) return border.replace(diagonal[0], line + diagonal[0]);
      return border.replace("</border>", line + "</border>");
    }

    const diagonal = border.match(/<diagonal\b[^>]*?(?:\/>|>[\s\S]*?<\/diagonal>)/);
    if (diagonal) return border.replace(diagonal[0], line + diagonal[0]);
    return border.replace("</border>", line + "</border>");
  };

  // Watanabe reference uses black hairline task separators. Every other border
  // side is copied from the template; only the targeted top/bottom edge changes.
  const bottomBorders = originalBorders.map((border) => withHairline(border, "bottom"));
  const topBorders = originalBorders.map((border) => withHairline(border, "top"));
  const topBottomBorders = originalBorders.map((border) =>
    withHairline(withHairline(border, "top"), "bottom")
  );
  const allBorders = [...originalBorders, ...bottomBorders, ...topBorders, ...topBottomBorders];
  const updatedBorders = "<borders" +
    bordersBlock[1].replace(/\bcount="\d+"/, 'count="' + allBorders.length + '"') +
    ">" + allBorders.join("") + "</borders>";

  const cloneStyles = (borderOffset: number): string[] => originalStyles.map((style) => {
    const existing = style.match(/\bborderId="(\d+)"/);
    const oldBorderId = Number(existing?.[1] ?? "0");
    if (oldBorderId >= borderCount) {
      throw new Error("ExcelテンプレートのborderIdが範囲外です。");
    }
    const newBorderId = borderOffset + oldBorderId;
    if (existing) return style.replace(/\bborderId="\d+"/, 'borderId="' + newBorderId + '"');
    if (style.endsWith("/>")) {
      return style.replace(/\s*\/>$/, ' borderId="' + newBorderId + '"/>');
    }
    return style.replace("<xf", '<xf borderId="' + newBorderId + '"');
  });

  const bottomStyles = cloneStyles(borderCount);
  const topStyles = cloneStyles(borderCount * 2);
  const topBottomStyles = cloneStyles(borderCount * 3);
  for (const style of [...bottomStyles, ...topStyles, ...topBottomStyles]) {
    if ((style.match(/\bborderId=/g) ?? []).length !== 1) {
      throw new Error("作業区切り線のセル書式でborderIdが重複しています。");
    }
  }

  const addedStyles = [...bottomStyles, ...topStyles, ...topBottomStyles];
  const updatedXfs = "<cellXfs" +
    xfsBlock[1].replace(/\bcount="\d+"/, 'count="' + (styleCount + addedStyles.length) + '"') +
    ">" + xfsBlock[2] + addedStyles.join("") + "</cellXfs>";

  return {
    xml: xml.replace(bordersBlock[0], updatedBorders).replace(xfsBlock[0], updatedXfs),
    baseStyleCount: styleCount,
  };
}

function applyTaskRowBoundaryBorders(
  xml: string,
  startRows: number[],
  endRows: number[],
  baseStyleCount: number
): string {
  const topRows = new Set(startRows);
  const bottomRows = new Set(endRows);
  if (topRows.size === 0 && bottomRows.size === 0) return xml;

  // G:Y（作業分類～問題点と対策）のみ。Z:AJの所感欄には線を伸ばしません。
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cell) => {
    const reference = cell.match(/\br="([A-Z]+)(\d+)"/);
    if (!reference) return cell;
    const columnNumber = reference[1].split("").reduce(
      (total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0
    );
    const rowNumber = Number(reference[2]);
    if (columnNumber < 7 || columnNumber > 25) return cell;

    const hasTop = topRows.has(rowNumber);
    const hasBottom = bottomRows.has(rowNumber);
    if (!hasTop && !hasBottom) return cell;

    const oldStyle = Number(cell.match(/\bs="(\d+)"/)?.[1] ?? "0");
    if (oldStyle >= baseStyleCount) {
      throw new Error("作業区切り線の元セル書式が範囲外です: " + oldStyle);
    }
    const offset = hasTop && hasBottom
      ? baseStyleCount * 3
      : hasTop
        ? baseStyleCount * 2
        : baseStyleCount;
    const newStyle = offset + oldStyle;
    if (/\bs="\d+"/.test(cell)) return cell.replace(/\bs="\d+"/, 's="' + newStyle + '"');
    return cell.replace(/^<c\b/, '<c s="' + newStyle + '"');
  });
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


/**
 * Excelの列幅をピクセルで指定します。
 * 標準フォント（最大数字幅7px）の場合、列幅 = (ピクセル - 5) / 7 です。
 * 既存の列幅定義が複数列をまとめている場合は、対象列だけに分割します。
 */
async function applyTemplate(
  sheetUpdates: Record<string, Record<string, CellValue>>,
  options?: {
    dailyActivityRanges?: DailyActivityRange[];
    dailyTaskStartRows?: number[];
    dailyTaskEndRows?: number[];
    activeTab?: 0 | 1;
  }
): Promise<Buffer> {
  const source = await readFile(TEMPLATE_PATH);
  const hasTaskBoundaries = Boolean(
    options?.dailyTaskStartRows?.length || options?.dailyTaskEndRows?.length
  );
  const boundaryStyles = hasTaskBoundaries
    ? addTaskRowBoundaryBorderStyles(readZipEntryText(source, "xl/styles.xml"))
    : null;
  const updates = new Map<string, (xml: string) => string>();

  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile === "xl/worksheets/sheet1.xml") {
        result = updateDailyActivityMerges(result, options?.dailyActivityRanges ?? []);
        if (boundaryStyles) {
          result = applyTaskRowBoundaryBorders(
            result,
            options?.dailyTaskStartRows ?? [],
            options?.dailyTaskEndRows ?? [],
            boundaryStyles.baseStyleCount
          );
        }
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }

  // Only the requested task-boundary border variants are appended; every other template style remains unchanged.
  if (boundaryStyles) {
    updates.set("xl/styles.xml", () => boundaryStyles.xml);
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

function formatClockDuration(value: number): string {
  const [hours, minutes] = splitMinutes(value);
  return `${hours}:${String(minutes).padStart(2, "0")}`;
}

function dateParts(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  if (!year || !month || !day) throw new Error("日付が正しくありません。");
  return { year, month, day };
}

function buildDailyReportCells(input: DailyReportInput, userName: string): {
  cells: Record<string, CellValue>;
  activityRanges: DailyActivityRange[];
  taskStartRows: number[];
  taskEndRows: number[];
} {
  const { year, month, day } = dateParts(input.targetDate);
  const cells: Record<string, CellValue> = {
    AD1: year,
    AF1: month,
    AI1: day,
    AC2: userName,
  };

  // 新しい原紙の日報欄は08:00〜09:00が30分ごと、09:00〜18:00が15分ごと、
  // 18:00〜24:00が1時間ごとの構成です。所感はZ9:AJ53へ出力します。
  cells.Z9 = input.reflection || "";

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
  // 各作業の開始時刻・終了時刻に合わせて、作業欄の区切り線を引く行を記録します。
  const taskStartRows = [...new Set(
    placements.map((placement) => placement.range.startRow)
  )].sort((a, b) => a - b);
  const taskEndRows = [...new Set(
    placements.map((placement) => placement.range.endRow)
  )].sort((a, b) => a - b);

  for (const [row, rowItems] of placementsByRow) {
    const categories = rowItems.map(({ placement }) => placement.item.category).filter(Boolean);
    const contents = rowItems.map(({ placement }) => placement.item.content).filter(Boolean);
    const durations = rowItems.map(({ placement }) =>
      formatClockDuration(placement.durationMinutes)
    );
    const deliverables = rowItems
      .map(({ placement }) => placement.item.deliverable.trim())
      .filter(Boolean);
    const completionMarks = rowItems.map(({ placement }) =>
      placement.item.isCompleted ? "完" : "未"
    );
    const issues = rowItems.map(({ placement }) => placement.item.issueAndAction).filter(Boolean);

    // 同じ原紙時間枠に複数作業が入る場合は、既存セル内で改行して表示します。
    cells["G" + row] = categories.join("\n");
    cells["K" + row] = contents.join("\n");
    cells["N" + row] = durations.join("\n");
    cells["Q" + row] = completionMarks.join("\n");
    cells["R" + row] = deliverables.join("\n");
    cells["T" + row] = issues.join("\n");

    rowItems.forEach(({ placement, index }) => {
      if (!overlappingItems.has(index) && placement.range.endRow > placement.range.startRow) {
        activityRanges.push(placement.range);
      }
    });
  }

  // 原紙下部の「作業内容・時間詳細」6枠には、開始時刻の早い順で作業を記載します。
  const detailSlots = [
    { text: "J57", hours: "M57", minutes: "O57" },
    { text: "J59", hours: "M59", minutes: "O59" },
    { text: "S57", hours: "V57", minutes: "X57" },
    { text: "S59", hours: "V59", minutes: "X59" },
    { text: "AB57", hours: "AG57", minutes: "AI57" },
    { text: "AB59", hours: "AG59", minutes: "AI59" },
  ] as const;

  placements.slice(0, detailSlots.length).forEach((placement, index) => {
    const slot = detailSlots[index];
    const item = placement.item;
    cells[slot.text] = item.content.trim() || item.category;
    const [hours, minutes] = splitMinutes(placement.durationMinutes);
    cells[slot.hours] = hours;
    cells[slot.minutes] = minutes;
  });

  const summary = calculateSummary(
    input.items,
    input.earlyMinutes,
    input.overtimeMinutes,
    input.lateEarlyOutMinutes
  );
  const [workHours, workMinutes] = splitMinutes(summary.workMinutes);
  // 原紙の下部には早出・残業の合計欄が1つあるため、入力値の合計を出力します。
  const [earlyHours, earlyMinutes] = splitMinutes(summary.earlyOvertimeMinutes);
  const [netHours, netMinutes] = splitMinutes(summary.netWorkMinutes);
  // 原紙の37行目では、数値欄が単位ラベルの1列左に配置されています。
  // 数値を単位ラベルと同じ行に置き、原紙の並び「数値・時間／数値・分」を維持します。
  Object.assign(cells, {
    H55: workHours, J55: workMinutes,
    M55: earlyHours, O55: earlyMinutes,
    U55: input.lateEarlyOutMinutes,
    Z55: netHours, AB55: netMinutes,
    AI55: summary.idleMinutes,
  });

  return {
    cells,
    activityRanges,
    taskStartRows,
    taskEndRows,
  };
}
export async function createDailyReportExcel(input: DailyReportInput, userName: string): Promise<Buffer> {
  const daily = buildDailyReportCells(input, userName);
  return applyTemplate(
    { "xl/worksheets/sheet1.xml": daily.cells },
    {
      dailyActivityRanges: daily.activityRanges,
      dailyTaskStartRows: daily.taskStartRows,
      dailyTaskEndRows: daily.taskEndRows,
      activeTab: 0,
    }
  );
}

export async function createBusinessPlanExcel(
  input: BusinessPlanInput,
  userName: string,
  dailyReport?: DailyReportInput,
  activeTab: 0 | 1 = 1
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
    return applyTemplate(sheetUpdates, {
      dailyActivityRanges: daily.activityRanges,
      dailyTaskStartRows: daily.taskStartRows,
      dailyTaskEndRows: daily.taskEndRows,
      activeTab,
    });
  }

  // 日報データがない場合も原紙2シートを維持し、日報シート側はテンプレートの空欄を保ちます。
  return applyTemplate(sheetUpdates, { activeTab });
}
