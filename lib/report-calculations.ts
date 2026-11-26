import {
  WORK_CATEGORIES,
  type DailyReportInput,
  type DailyReportSummary,
  type WorkRow,
} from "@/types/daily-report";

const MIN_WORK_TIME = 8 * 60;
const MAX_WORK_TIME = 20 * 60;
// 通常勤務時間は暫定で9:00〜17:30。実際の社内ルールに合わせて変更します。
const NORMAL_START_TIME = 9 * 60;
const NORMAL_END_TIME = 17 * 60 + 30;

/**
 * HH:mm形式の時刻を、0時からの経過分に変換します。
 * 24:00は日付の終端として許可します。
 */
export function timeToMinutes(time: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24) return null;
  if (hours === 24) return minutes === 0 ? 24 * 60 : null;
  return hours * 60 + minutes;
}

/**
 * 8:00を0行目として、15分ごとの行番号に変換します。
 * 8:00〜20:00を対象とし、20:00は最終境界（48）として扱います。
 * 書式・範囲・15分単位のいずれかが不正な場合はnullを返します。
 */
export function timeToRow(time: string): number | null {
  const minutes = timeToMinutes(time);
  if (minutes === null || minutes < MIN_WORK_TIME || minutes > MAX_WORK_TIME) return null;
  if (minutes % 15 !== 0) return null;
  return (minutes - MIN_WORK_TIME) / 15;
}

export function formatMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes));
  return `${Math.floor(safe / 60)}時間${String(safe % 60).padStart(2, "0")}分`;
}

function overlapMinutes(start: number, end: number, rangeStart: number, rangeEnd: number) {
  return Math.max(0, Math.min(end, rangeEnd) - Math.max(start, rangeStart));
}

export function calculateSummary(items: WorkRow[], lateEarlyOutMinutes: number): DailyReportSummary {
  const rows = items
    .map((item) => ({ start: timeToMinutes(item.startTime), end: timeToMinutes(item.endTime) }))
    .filter((row): row is { start: number; end: number } =>
      row.start !== null && row.end !== null && row.end > row.start
    );

  const workMinutes = rows.reduce((sum, row) => sum + row.end - row.start, 0);
  const earlyMinutes = rows.reduce(
    (sum, row) => sum + overlapMinutes(row.start, row.end, MIN_WORK_TIME, NORMAL_START_TIME), 0
  );
  const overtimeMinutes = rows.reduce(
    (sum, row) => sum + overlapMinutes(row.start, row.end, NORMAL_END_TIME, 24 * 60), 0
  );

  const firstStart = rows.length ? Math.min(...rows.map((row) => row.start)) : 0;
  const lastEnd = rows.length ? Math.max(...rows.map((row) => row.end)) : 0;
  const idleMinutes = Math.max(0, lastEnd - firstStart - workMinutes);

  return {
    workMinutes,
    earlyMinutes,
    overtimeMinutes,
    earlyOvertimeMinutes: earlyMinutes + overtimeMinutes,
    netWorkMinutes: Math.max(0, workMinutes - lateEarlyOutMinutes),
    idleMinutes,
  };
}

export function validateDailyReport(input: DailyReportInput): string[] {
  const errors: string[] = [];

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.targetDate)) {
    errors.push("作成日を正しく入力してください。");
  } else {
    const date = new Date(`${input.targetDate}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input.targetDate) {
      errors.push("作成日が正しい日付ではありません。");
    }
  }

  if (!Number.isInteger(input.userId) || input.userId <= 0) errors.push("氏名を選択してください。");
  if (!Number.isInteger(input.lateEarlyOutMinutes) || input.lateEarlyOutMinutes < 0 ||
      input.lateEarlyOutMinutes % 15 !== 0) {
    errors.push("遅・早・外時間は0以上の15分単位で入力してください。");
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    errors.push("作業行を1件以上追加してください。");
    return errors;
  }
  if (input.items.length > 64) {
    errors.push("作業行は最大64件です（08:00〜24:00を15分単位で管理します）。");
  }

  const checked: Array<{ index: number; start: number; end: number }> = [];
  input.items.forEach((item, index) => {
    const row = index + 1;
    const start = timeToMinutes(item.startTime);
    const end = timeToMinutes(item.endTime);

    if (start === null || end === null) {
      errors.push(`${row}行目：開始時刻と終了時刻を入力してください。`);
      return;
    }
    if (start < MIN_WORK_TIME || start >= MAX_WORK_TIME ||
        end <= MIN_WORK_TIME || end > MAX_WORK_TIME) {
      errors.push(`${row}行目：時刻は8:00〜20:00の範囲で入力してください（20:00は終了時刻のみ指定できます）。`);
    }
    if (start % 15 !== 0 || end % 15 !== 0) errors.push(`${row}行目：時刻は15分単位で入力してください。`);
    if (start >= end) errors.push(`${row}行目：開始時刻は終了時刻より前にしてください。`);
    if (!WORK_CATEGORIES.includes(item.category)) errors.push(`${row}行目：作業分類を選択してください。`);
    if (start < end) checked.push({ index, start, end });
  });

  checked.sort((a, b) => a.start - b.start);
  for (let i = 1; i < checked.length; i += 1) {
    if (checked[i].start < checked[i - 1].end) {
      errors.push(`${checked[i - 1].index + 1}行目と${checked[i].index + 1}行目の作業時間が重なっています。`);
    }
  }
  return errors;
}
