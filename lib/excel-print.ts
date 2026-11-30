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


function addTaskRowBoundaryBorderStyles(xml: string): { xml: string; baseStyleCount: number } {
  const bordersBlock = xml.match(/<borders\b([^>]*)>([\s\S]*?)<\/borders>/);
  const xfsBlock = xml.match(/<cellXfs\b([^>]*)>([\s\S]*?)<\/cellXfs>/);
  if (!bordersBlock || !xfsBlock) throw new Error("Excelテンプレートの罫線・セル書式を読み取れません。");

  const borderCount = Number(bordersBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  const styleCount = Number(xfsBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  if (borderCount < 1 || styleCount < 174) {
    throw new Error("Excelテンプレートの罫線・セル書式数が想定より少なくなっています。");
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

  // C:T（作業分類～問題点と対策）のみ。U:ABの所感欄には線を伸ばしません。
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cell) => {
    const reference = cell.match(/\br="([A-Z]+)(\d+)"/);
    if (!reference) return cell;
    const columnNumber = reference[1].split("").reduce(
      (total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0
    );
    const rowNumber = Number(reference[2]);
    if (columnNumber < 3 || columnNumber > 20) return cell;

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

interface ExcelTextStylePlan {
  xml: string;
  dailyStyles: Record<string, number>;
  planStyles: Record<string, number>;
  baseStyleCount: number;
}

interface TextAlignment {
  horizontal?: "left" | "center" | "right";
  vertical?: "top" | "center" | "bottom";
  wrapText?: "0" | "1";
  indent?: "0" | "1" | "2";
}

function applyCellStyleAssignments(xml: string, assignments: Record<string, number>): string {
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cell) => {
    const address = cell.match(/\br="([A-Z]+\d+)"/)?.[1];
    const style = address ? assignments[address] : undefined;
    if (style === undefined) return cell;
    if (/\bs="\d+"/.test(cell)) return cell.replace(/\bs="\d+"/, 's="' + style + '"');
    return cell.replace(/^<c\b/, '<c s="' + style + '"');
  });
}

function addWatanabeTextStyles(
  xml: string,
  dailySheetXml: string,
  planSheetXml: string
): {
  xml: string;
  dailyStyles: Record<string, number>;
  planStyles: Record<string, number>;
  baseStyleCount: number;
} {
  const fontsBlock = xml.match(/<fonts\b([^>]*)>([\s\S]*?)<\/fonts>/);
  const xfsBlock = xml.match(/<cellXfs\b([^>]*)>([\s\S]*?)<\/cellXfs>/);
  if (!fontsBlock || !xfsBlock) throw new Error("Excelテンプレートのフォント・セル書式を読み取れません。");

  const fontCount = Number(fontsBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  const styleCount = Number(xfsBlock[1].match(/\bcount="(\d+)"/)?.[1] ?? "0");
  const originalFonts = Array.from(fontsBlock[2].matchAll(/<font\b[\s\S]*?<\/font>/g))
    .map((match) => match[0]);
  const originalStyles = Array.from(xfsBlock[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g))
    .map((match) => match[0]);
  if (originalFonts.length !== fontCount || originalStyles.length !== styleCount) {
    throw new Error("Excelテンプレートのフォント・セル書式の定義数が一致しません。");
  }

  const setTagAttribute = (tag: string, name: string, value: string): string => {
    const attribute = new RegExp("\\b" + name + '="[^"]*"');
    return attribute.test(tag)
      ? tag.replace(attribute, name + '="' + value + '"')
      : tag.replace(/\/>$/, ' ' + name + '="' + value + '"/>');
  };

  const makeFont = (size: string, name: string): string => {
    let font = originalFonts[0];
    const sizeTag = font.match(/<sz\b[^>]*\/>/);
    if (sizeTag) {
      font = font.replace(sizeTag[0], setTagAttribute(sizeTag[0], "val", size));
    } else {
      font = font.replace("<font>", '<font><sz val="' + size + '"/>');
    }

    const colorTag = font.match(/<color\b[^>]*\/>/);
    if (colorTag) {
      font = font.replace(colorTag[0], '<color rgb="FF000000"/>');
    } else {
      const updatedSize = font.match(/<sz\b[^>]*\/>/)?.[0];
      if (updatedSize) font = font.replace(updatedSize, updatedSize + '<color rgb="FF000000"/>');
    }

    const nameTag = font.match(/<name\b[^>]*\/>/);
    if (nameTag) {
      font = font.replace(nameTag[0], setTagAttribute(nameTag[0], "val", name));
    } else {
      const sizeAndColor = font.match(/<color\b[^>]*\/>/)?.[0];
      if (sizeAndColor) font = font.replace(sizeAndColor, sizeAndColor + '<name val="' + name + '"/>');
    }
    return font;
  };

  const fontIds = {
    title: fontCount,
    header: fontCount + 1,
    body: fontCount + 2,
    time: fontCount + 3,
  };
  const newFonts = [
    makeFont("20", "ＭＳ Ｐゴシック"),
    makeFont("12", "ＭＳ Ｐゴシック"),
    makeFont("8", "ＭＳ Ｐゴシック"),
    makeFont("8", "メイリオ"),
  ];
  const updatedFonts = "<fonts" +
    fontsBlock[1].replace(/\bcount="\d+"/, 'count="' + (fontCount + newFonts.length) + '"') +
    ">" + fontsBlock[2] + newFonts.join("") + "</fonts>";

  const addedStyles: string[] = [];
  const styleCache = new Map<string, number>();

  const createTextStyle = (
    baseStyleId: number,
    fontId: number,
    alignment: TextAlignment
  ): number => {
    if (baseStyleId < 0 || baseStyleId >= originalStyles.length) {
      throw new Error("文字表示を変更する元セル書式が範囲外です: " + baseStyleId);
    }
    const key = baseStyleId + ":" + fontId + ":" + JSON.stringify(alignment);
    const cached = styleCache.get(key);
    if (cached !== undefined) return cached;

    const style = originalStyles[baseStyleId];
    const opening = style.match(/^<xf([^>]*)>/);
    if (!opening) throw new Error("セル書式の開始タグを読み取れません。");
    let attributes = opening[1].replace(/\/\s*$/, "");
    const setXfAttribute = (name: string, value: string) => {
      const attribute = new RegExp("\\b" + name + '="[^"]*"');
      attributes = attribute.test(attributes)
        ? attributes.replace(attribute, name + '="' + value + '"')
        : attributes + " " + name + '="' + value + '"';
    };
    setXfAttribute("fontId", String(fontId));
    setXfAttribute("applyFont", "1");
    setXfAttribute("applyAlignment", "1");

    const existingAlignment = style.match(/<alignment\b[^>]*\/>/);
    const alignmentAttributes: Record<string, string> = {};
    if (existingAlignment) {
      for (const match of existingAlignment[0].matchAll(/([A-Za-z]+)="([^"]*)"/g)) {
        const name = match[1];
        if (!["horizontal", "vertical", "wrapText", "indent"].includes(name)) {
          alignmentAttributes[name] = match[2];
        }
      }
    }
    if (alignment.horizontal) alignmentAttributes.horizontal = alignment.horizontal;
    if (alignment.vertical) alignmentAttributes.vertical = alignment.vertical;
    if (alignment.wrapText !== undefined) alignmentAttributes.wrapText = alignment.wrapText;
    if (alignment.indent !== undefined) alignmentAttributes.indent = alignment.indent;
    const alignmentTag = "<alignment" +
      Object.entries(alignmentAttributes).map(([name, value]) => " " + name + '="' + value + '"').join("") +
      "/>";

    const selfClosing = style.endsWith("/>");
    const innerContent = selfClosing ? "" : style.slice(opening[0].length);
    const innerWithoutOldAlignment = existingAlignment
      ? innerContent.replace(existingAlignment[0], "")
      : innerContent;
    const contentWithoutClosingTag = innerWithoutOldAlignment.replace(/<\/xf>\s*$/, "");
    const protectionPosition = contentWithoutClosingTag.indexOf("<protection");
    const orderedInnerContent = protectionPosition >= 0
      ? contentWithoutClosingTag.slice(0, protectionPosition) + alignmentTag +
        contentWithoutClosingTag.slice(protectionPosition)
      : contentWithoutClosingTag + alignmentTag;
    const updatedStyle = "<xf" + attributes + ">" +
      (selfClosing ? alignmentTag : orderedInnerContent) +
      "</xf>";
    const styleId = styleCount + addedStyles.length;
    addedStyles.push(updatedStyle);
    styleCache.set(key, styleId);
    return styleId;
  };

  const toColumnNumber = (letters: string): number => letters.split("").reduce(
    (total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0
  );

  const buildAssignments = (
    sheetXml: string,
    getRole: (address: string, column: number, row: number) =>
      { fontId: number; alignment: TextAlignment } | null
  ): Record<string, number> => {
    const assignments: Record<string, number> = {};
    const cells = sheetXml.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? [];
    for (const cell of cells) {
      const reference = cell.match(/\br="([A-Z]+)(\d+)"/);
      if (!reference) continue;
      const address = reference[1] + reference[2];
      const column = toColumnNumber(reference[1]);
      const row = Number(reference[2]);
      const role = getRole(address, column, row);
      if (!role) continue;
      const baseStyleId = Number(cell.match(/\bs="(\d+)"/)?.[1] ?? "0");
      assignments[address] = createTextStyle(baseStyleId, role.fontId, role.alignment);
    }
    return assignments;
  };

  const centered = { horizontal: "center", vertical: "center" } as const;
  const centeredWrapped = { horizontal: "center", vertical: "center", wrapText: "1" } as const;
  const leftCentered = { horizontal: "left", vertical: "center" } as const;
  const wrappedLeft = { horizontal: "left", vertical: "center", wrapText: "1" } as const;
  const wrappedTop = { horizontal: "left", vertical: "top", wrapText: "1" } as const;
  const dailyStyles = buildAssignments(dailySheetXml, (address, column, row) => {
    if (address === "F2") return { fontId: fontIds.title, alignment: centered };
    if (address === "X2") return { fontId: 0, alignment: centered };
    if (address === "U9") return {
      fontId: fontIds.header,
      alignment: { horizontal: "left", vertical: "top", wrapText: "1", indent: "0" },
    };
    if (row === 1 && column >= 21 && column <= 28) {
      return { fontId: 3, alignment: centered };
    }
    if (row === 8) {
      return { fontId: fontIds.header, alignment: column === 1 ? centeredWrapped : centered };
    }
    if (row >= 9 && row <= 35) {
      if (column === 1) return { fontId: fontIds.time, alignment: { horizontal: "right", vertical: "center" } };
      if (column >= 3 && column <= 6) return { fontId: 3, alignment: leftCentered };
      if (column >= 7 && column <= 10) return { fontId: fontIds.body, alignment: wrappedLeft };
      if (column >= 11 && column <= 12) return { fontId: fontIds.body, alignment: leftCentered };
      if (column === 13) return { fontId: fontIds.body, alignment: centered };
      if (column >= 14 && column <= 15) return { fontId: fontIds.body, alignment: wrappedLeft };
      if (column >= 16 && column <= 20) return { fontId: fontIds.body, alignment: wrappedTop };
    }
    return null;
  });

  const planStyles = buildAssignments(planSheetXml, (address, column, row) => {
    if (address === "C1") return { fontId: fontIds.title, alignment: centered };
    if (row === 3 && column >= 6 && column <= 7) {
      return { fontId: 3, alignment: leftCentered };
    }
    if (address === "G4") return { fontId: 0, alignment: centered };
    if (row === 5 && column >= 2 && column <= 8) {
      return { fontId: 3, alignment: leftCentered };
    }
    if (row === 6 && column >= 2 && column <= 8) {
      return { fontId: fontIds.header, alignment: centeredWrapped };
    }
    if (column === 1 && row >= 9 && row <= 25) {
      return { fontId: fontIds.time, alignment: { horizontal: "right", vertical: "center" } };
    }
    if (row >= 7 && row <= 27) {
      if (column === 2) return { fontId: 3, alignment: leftCentered };
      if (column >= 3 && column <= 8) return { fontId: fontIds.body, alignment: wrappedLeft };
    }
    if (address === "D28") return { fontId: fontIds.body, alignment: centered };
    return null;
  });

  const updatedXfs = "<cellXfs" +
    xfsBlock[1].replace(/\bcount="\d+"/, 'count="' + (styleCount + addedStyles.length) + '"') +
    ">" + xfsBlock[2] + addedStyles.join("") + "</cellXfs>";

  return {
    xml: xml.replace(fontsBlock[0], updatedFonts).replace(xfsBlock[0], updatedXfs),
    dailyStyles,
    planStyles,
    baseStyleCount: styleCount + addedStyles.length,
  };
}

function addDailyReportStyles(
  xml: string,
  dailySheetXml: string,
  planSheetXml: string
): ExcelTextStylePlan {
  const withReflection = addReflectionCellStyle(xml);
  const withTaskNames = addTaskUnderlineStyles(withReflection);
  const withText = addWatanabeTextStyles(withTaskNames, dailySheetXml, planSheetXml);
  const withBoundaryStyles = addTaskRowBoundaryBorderStyles(withText.xml);
  return {
    xml: withBoundaryStyles.xml,
    dailyStyles: withText.dailyStyles,
    planStyles: withText.planStyles,
    baseStyleCount: withBoundaryStyles.baseStyleCount,
  };
}
function addTaskUnderlineStyles(xml: string): string {
  // 原紙のfontsタグにはx14ac:knownFontsなどの属性があるため、
  // count属性だけでなく、開始タグ全体を読み取って既存属性を保持します。
  const fontsBlock = xml.match(/<fonts\b([^>]*)>([\s\S]*?)<\/fonts>/);
  const xfsBlock = xml.match(/<cellXfs\b([^>]*)>([\s\S]*?)<\/cellXfs>/);
  const fontCountMatch = fontsBlock?.[1].match(/\bcount="(\d+)"/);
  const xfCountMatch = xfsBlock?.[1].match(/\bcount="(\d+)"/);
  if (!fontsBlock || !xfsBlock || !fontCountMatch || !xfCountMatch) {
    throw new Error("Excelテンプレートのフォント・セル書式を読み取れません。");
  }

  const fontCount = Number(fontCountMatch[1]);
  const xfCount = Number(xfCountMatch[1]);
  if (fontCount !== 8 || xfCount !== 172) {
    throw new Error("Excelテンプレートの書式数が想定と異なります。");
  }

  const originalFonts = Array.from(fontsBlock[2].matchAll(/<font\b[\s\S]*?<\/font>/g))
    .map((match) => match[0]);
  if (originalFonts.length !== fontCount) {
    throw new Error("Excelテンプレートのフォント定義数が一致しません。");
  }

  const makeUnderlineFont = (fontId: number) => {
    const base = originalFonts[fontId];
    if (!base) throw new Error("下線用フォントの元定義がありません。");
    if (/<u(?:\s|\/|>)/.test(base)) return base;
    // SpreadsheetMLの要素順に合わせ、下線をサイズ要素の直後へ挿入します。
    return base.replace("</sz>", "</sz><u/>");
  };

  // 作業名セルの元の文字サイズ・書体を維持し、下線だけを追加します。
  const underlinedFonts = [makeUnderlineFont(3), makeUnderlineFont(0)];
  const updatedFontsAttributes = fontsBlock[1].replace(/\bcount="\d+"/, 'count="10"');
  const updatedFonts = "<fonts" + updatedFontsAttributes + ">" +
    fontsBlock[2] + underlinedFonts.join("") + "</fonts>";

  const originalStyles = Array.from(xfsBlock[2].matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g))
    .map((match) => match[0]);
  if (originalStyles.length !== xfCount) {
    throw new Error("Excelテンプレートのセル書式定義数が一致しません。");
  }

  const makeUnderlineStyle = (baseStyleId: number, fontId: number) => {
    const base = originalStyles[baseStyleId];
    if (!base) throw new Error("下線用セル書式の元定義がありません。");

    let style = /\bfontId="\d+"/.test(base)
      ? base.replace(/\bfontId="\d+"/, 'fontId="' + fontId + '"')
      : base.replace("<xf", '<xf fontId="' + fontId + '"');

    // 下線は維持し、業務名セルだけを明示的に左揃えにします。
    const alignmentSelfClosing = style.match(/<alignment\b[^>]*\/>/);
    if (alignmentSelfClosing) {
      const nextAlignment = /\bhorizontal="[^"]*"/.test(alignmentSelfClosing[0])
        ? alignmentSelfClosing[0].replace(/\bhorizontal="[^"]*"/, 'horizontal="left"')
        : alignmentSelfClosing[0].replace("/>", ' horizontal="left"/>');
      style = style.replace(alignmentSelfClosing[0], nextAlignment);
    } else {
      const alignmentOpen = style.match(/<alignment\b[^>]*>/);
      if (alignmentOpen) {
        const nextAlignment = /\bhorizontal="[^"]*"/.test(alignmentOpen[0])
          ? alignmentOpen[0].replace(/\bhorizontal="[^"]*"/, 'horizontal="left"')
          : alignmentOpen[0].replace(">", ' horizontal="left">');
        style = style.replace(alignmentOpen[0], nextAlignment);
      } else if (style.endsWith("/>")) {
        const xfOpening = style.match(/^<xf([^>]*)\/>$/);
        if (!xfOpening) throw new Error("業務名セルの書式を左揃えに変更できません。");
        const attributes = /\bapplyAlignment="[^"]*"/.test(xfOpening[1])
          ? xfOpening[1].replace(/\bapplyAlignment="[^"]*"/, 'applyAlignment="1"')
          : xfOpening[1] + ' applyAlignment="1"';
        style = "<xf" + attributes + '><alignment horizontal="left"/></xf>';
      } else {
        const xfOpening = style.match(/^<xf([^>]*)>/);
        if (!xfOpening) throw new Error("業務名セルの書式を左揃えに変更できません。");
        const attributes = /\bapplyAlignment="[^"]*"/.test(xfOpening[1])
          ? xfOpening[1].replace(/\bapplyAlignment="[^"]*"/, 'applyAlignment="1"')
          : xfOpening[1] + ' applyAlignment="1"';
        style = "<xf" + attributes + ">" +
          style.slice(xfOpening[0].length).replace("</xf>", '<alignment horizontal="left"/></xf>');
      }
    }

    if (!/horizontal="left"/.test(style)) {
      throw new Error("業務名セルの左揃え設定に失敗しました。");
    }
    return style;
  };

  const underlineStyles = [
    makeUnderlineStyle(3, 8),
    makeUnderlineStyle(165, 9),
  ];
  const updatedXfsAttributes = xfsBlock[1].replace(/\bcount="\d+"/, 'count="174"');
  const updatedXfs = "<cellXfs" + updatedXfsAttributes + ">" +
    xfsBlock[2] + underlineStyles.join("") + "</cellXfs>";

  return xml.replace(fontsBlock[0], updatedFonts).replace(xfsBlock[0], updatedXfs);
}

function applyTaskNameUnderlines(xml: string): string {
  const styleByAddress: Record<string, number> = {
    G39: 172, G41: 172,
    O39: 172, O41: 172,
    W39: 173, W41: 173,
  };
  return xml.replace(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g, (cell) => {
    const address = cell.match(/\br="([A-Z]+\d+)"/)?.[1];
    const style = address ? styleByAddress[address] : undefined;
    if (style === undefined) return cell;
    if (/\bs="\d+"/.test(cell)) {
      return cell.replace(/\bs="\d+"/, 's="' + style + '"');
    }
    return cell.replace(/^<c\b/, '<c s="' + style + '"');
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
function setColumnWidthPixels(xml: string, columnNumber: number, pixelWidth: number): string {
  if (!Number.isInteger(columnNumber) || columnNumber < 1 || columnNumber > 16384) {
    throw new Error("列番号が正しくありません。");
  }
  if (!Number.isFinite(pixelWidth) || pixelWidth < 1) {
    throw new Error("列幅のピクセル数が正しくありません。");
  }

  const width = ((pixelWidth - 5) / 7).toFixed(10).replace(/0+$/, "").replace(/\.$/, "");
  const colsBlock = xml.match(/<cols\b([^>]*)>([\s\S]*?)<\/cols>/);
  const columns = colsBlock
    ? Array.from(colsBlock[2].matchAll(/<col\b[^>]*\/>/g)).map((match) => match[0])
    : [];

  const setAttribute = (tag: string, name: string, value: string): string => {
    const attribute = new RegExp("\\b" + name + "=\"[^\"]*\"");
    return attribute.test(tag)
      ? tag.replace(attribute, name + "=\"" + value + "\"")
      : tag.replace(/\s*\/>$/, " " + name + "=\"" + value + "\"/>");
  };

  const updatedColumns: Array<{ min: number; xml: string }> = [];
  let found = false;

  for (const column of columns) {
    const min = Number(column.match(/\bmin="(\d+)"/)?.[1]);
    const max = Number(column.match(/\bmax="(\d+)"/)?.[1]);
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min) {
      throw new Error("Excelテンプレートの列幅定義を読み取れません。");
    }

    if (columnNumber < min || columnNumber > max) {
      updatedColumns.push({ min, xml: column });
      continue;
    }

    if (found) throw new Error("Excelテンプレートで対象列の幅が重複して定義されています。");
    found = true;

    const makeColumn = (from: number, to: number, setTargetWidth: boolean): string => {
      let tag = setAttribute(column, "min", String(from));
      tag = setAttribute(tag, "max", String(to));
      if (setTargetWidth) {
        tag = setAttribute(tag, "width", width);
        tag = setAttribute(tag, "customWidth", "1");
      }
      return tag;
    };

    if (min < columnNumber) {
      updatedColumns.push({ min, xml: makeColumn(min, columnNumber - 1, false) });
    }
    updatedColumns.push({
      min: columnNumber,
      xml: makeColumn(columnNumber, columnNumber, true),
    });
    if (columnNumber < max) {
      updatedColumns.push({ min: columnNumber + 1, xml: makeColumn(columnNumber + 1, max, false) });
    }
  }

  if (!found) {
    updatedColumns.push({
      min: columnNumber,
      xml: '<col min="' + columnNumber + '" max="' + columnNumber +
        '" width="' + width + '" customWidth="1"/>',
    });
  }

  updatedColumns.sort((a, b) => a.min - b.min);
  const replacement = "<cols" + (colsBlock?.[1] ?? "") + ">" +
    updatedColumns.map((column) => column.xml).join("") + "</cols>";

  if (colsBlock) return xml.replace(colsBlock[0], replacement);
  const sheetData = xml.match(/<sheetData\b/);
  if (!sheetData) throw new Error("Excelテンプレートのシートデータを読み取れません。");
  return xml.slice(0, sheetData.index) + replacement + xml.slice(sheetData.index);
}

function setPlanPrintToOneA4Page(xml: string): string {
  const setAttribute = (tag: string, name: string, value: string): string => {
    const attribute = new RegExp("\\b" + name + "=\"[^\"]*\"");
    return attribute.test(tag)
      ? tag.replace(attribute, name + "=\"" + value + "\"")
      : tag.replace(/\s*\/>$/, " " + name + "=\"" + value + "\"/>");
  };

  // Excelに「ページ数に合わせて印刷する」ことを明示します。
  // sheetPrがない原紙にも対応し、既存のtabColorなどの設定は残します。
  const sheetPr = xml.match(/<sheetPr\b[^>]*\/>|<sheetPr\b[^>]*>[\s\S]*?<\/sheetPr>/);
  if (sheetPr) {
    let updated = sheetPr[0];
    const pageSetUpPr = updated.match(/<pageSetUpPr\b[^>]*\/>/);
    if (pageSetUpPr) {
      updated = updated.replace(
        pageSetUpPr[0],
        setAttribute(pageSetUpPr[0], "fitToPage", "1")
      );
    } else if (/\/>$/.test(updated)) {
      const opening = updated.replace(/\/>$/, ">");
      updated = opening + '<pageSetUpPr fitToPage="1"/></sheetPr>';
    } else {
      updated = updated.replace(
        /<\/sheetPr>$/,
        '<pageSetUpPr fitToPage="1"/></sheetPr>'
      );
    }
    xml = xml.replace(sheetPr[0], updated);
  } else {
    const insertion = xml.match(/<dimension\b/);
    if (!insertion || insertion.index === undefined) {
      throw new Error("業務計画書シートの設定位置を特定できません。");
    }
    xml = xml.slice(0, insertion.index) +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      xml.slice(insertion.index);
  }

  // A4（paperSize=9）に指定し、横幅・縦幅ともに1ページへ縮小します。
  // 原紙にorientationが設定されている場合はその向きを維持します。
  const pageSetup = xml.match(/<pageSetup\b[^>]*\/>/);
  if (pageSetup) {
    let updated = pageSetup[0]
      .replace(/\s+scale="[^"]*"/, "");
    updated = setAttribute(updated, "paperSize", "9");
    updated = setAttribute(updated, "fitToWidth", "1");
    updated = setAttribute(updated, "fitToHeight", "1");
    xml = xml.replace(pageSetup[0], updated);
  } else {
    const setup = '<pageSetup paperSize="9" fitToWidth="1" fitToHeight="1"/>';
    const margins = xml.match(/<pageMargins\b[^>]*\/>/);
    if (margins) {
      xml = xml.replace(margins[0], margins[0] + setup);
    } else {
      // pageMarginsがない場合は、pageSetupより後に並ぶ要素の直前へ挿入します。
      // worksheet XMLの要素順序を保つため、sheetData直後には挿入しません。
      const laterElements = [
        "<headerFooter",
        "<rowBreaks",
        "<colBreaks",
        "<customProperties",
        "<cellWatches",
        "<ignoredErrors",
        "<smartTags",
        "<drawing",
        "<legacyDrawing",
        "<legacyDrawingHF",
        "<picture",
        "<oleObjects",
        "<controls",
        "<webPublishItems",
        "<tableParts",
        "<extLst",
        "</worksheet>",
      ];
      const positions = laterElements
        .map((element) => xml.indexOf(element))
        .filter((position) => position >= 0);
      if (positions.length === 0) {
        throw new Error("業務計画書シートの印刷設定を挿入できません。");
      }
      const position = Math.min(...positions);
      xml = xml.slice(0, position) + setup + xml.slice(position);
    }
  }

  return xml;
}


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
  const templateDailyXml = readZipEntryText(source, "xl/worksheets/sheet1.xml");
  const templatePlanXml = readZipEntryText(source, "xl/worksheets/sheet2.xml");
  const stylePlan = addDailyReportStyles(
    readZipEntryText(source, "xl/styles.xml"),
    templateDailyXml,
    templatePlanXml
  );
  const updates = new Map<string, (xml: string) => string>();

  for (const [sheetFile, values] of Object.entries(sheetUpdates)) {
    updates.set(sheetFile, (xml) => {
      let result = xml;
      if (sheetFile === "xl/worksheets/sheet2.xml") {
        result = applyCellStyleAssignments(result, stylePlan.planStyles);
        // 業務計画書の既存印刷設定・列幅の調整は従来どおり維持します。
        result = setColumnWidthPixels(result, 4, 123);
        result = setPlanPrintToOneA4Page(result);
      }
      if (sheetFile === "xl/worksheets/sheet1.xml") {
        result = applyCellStyleAssignments(result, stylePlan.dailyStyles);
        result = updateDailyActivityMerges(result, options?.dailyActivityRanges ?? []);
        result = applyTaskNameUnderlines(result);
        result = applyTaskRowBoundaryBorders(
          result,
          options?.dailyTaskStartRows ?? [],
          options?.dailyTaskEndRows ?? [],
          stylePlan.baseStyleCount
        );
      }
      for (const [address, value] of Object.entries(values)) {
        result = patchCell(result, address, value);
      }
      return result;
    });
  }

  // Keep the template's worksheets, dimensions, merges, and page definitions.
  // Only append derived fonts/styles for output text and dynamic task separators.
  updates.set("xl/styles.xml", () => stylePlan.xml);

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
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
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
    W1: year, X1: "年",
    Y1: month, Z1: "月",
    AA1: day, AB1: "日",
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
  // すべての作業の開始行に上線、終了行に下線を付けます。
  // 同じ行から始まる作業は1本の線にまとめ、作業欄（C:T）だけに適用します。
  const taskStartRows = [...new Set(
    placements.map((placement) => placement.range.startRow)
  )].sort((a, b) => a - b);
  const taskEndRows = [...new Set(
    placements.map((placement) => placement.range.endRow)
  )].sort((a, b) => a - b);

  for (const [row, rowItems] of placementsByRow) {
    const categories = rowItems.map(({ placement }) => placement.item.category).filter(Boolean);
    const contents = rowItems.map(({ placement }) => placement.item.content).filter(Boolean);
    const durations = rowItems.map(({ placement }) => {
      const [hours, minutes] = splitMinutes(placement.durationMinutes);
      return hours
        ? hours + "時間" + (minutes ? minutes + "分" : "")
        : minutes + "分";
    });
    const deliverables = rowItems.map(({ placement }) => {
      const status = placement.item.isCompleted ? "完了" : "未完了";
      const description = placement.item.deliverable.trim();
      return `${formatClockDuration(placement.durationMinutes)} (${status})${description ? ` ${description}` : ""}`;
    });
    const completionMarks = rowItems.map(({ placement }) =>
      placement.item.isCompleted ? "完" : "未"
    );
    const issues = rowItems.map(({ placement }) => placement.item.issueAndAction).filter(Boolean);

    // 同じ原紙時間枠に複数作業が入る場合は、既存セル内で改行して表示します。
    cells["C" + row] = categories.join("\n");
    cells["G" + row] = contents.join("\n");
    cells["K" + row] = durations.join("\n");
    cells["M" + row] = completionMarks.join("\n");
    cells["N" + row] = deliverables.join("\n");
    cells["P" + row] = issues.join("\n");

    rowItems.forEach(({ placement, index }) => {
      if (!overlappingItems.has(index) && placement.range.endRow > placement.range.startRow) {
        activityRanges.push(placement.range);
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
