import { describe, expect, it } from "vitest";
import {
  calculateSummary,
  formatMinutes,
  timeToMinutes,
  validateDailyReport,
} from "./report-calculations";
import { templateRowForMinute } from "./excel-print";
import type { DailyReportInput, WorkRow } from "@/types/daily-report";

function makeWorkRow(
  startTime: string,
  endTime: string,
  overrides: Partial<WorkRow> = {}
): WorkRow {
  return {
    id: `${startTime}-${endTime}`,
    startTime,
    endTime,
    category: "開発",
    content: "単体テスト用の作業",
    deliverable: "",
    isCompleted: true,
    issueAndAction: "",
    ...overrides,
  };
}

function makeDailyReport(
  items: WorkRow[],
  overrides: Partial<DailyReportInput> = {}
): DailyReportInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    reflection: "",
    lateEarlyOutMinutes: 0,
    items,
    ...overrides,
  };
}

function toClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

describe("timeToMinutes: 時刻を分へ変換する", () => {
  it("08:00ちょうどを480分に変換する", () => {
    expect(timeToMinutes("08:00")).toBe(480);
  });

  it("20:00ちょうどを1200分に変換する", () => {
    expect(timeToMinutes("20:00")).toBe(1200);
  });

  it("24:00ちょうどを1440分に変換する", () => {
    expect(timeToMinutes("24:00")).toBe(1440);
  });

  it("24:15は変換できない", () => {
    expect(timeToMinutes("24:15")).toBeNull();
  });

  it("25:00は変換できない", () => {
    expect(timeToMinutes("25:00")).toBeNull();
  });

  it("分が60以上の場合は変換できない", () => {
    expect(timeToMinutes("09:60")).toBeNull();
  });

  it("1桁の時刻は形式不正として扱う", () => {
    expect(timeToMinutes("9:00")).toBeNull();
  });
});

describe("templateRowForMinute: 時刻を日報Excelの行へ変換する", () => {
  it("08:00ちょうどは9行目になる", () => {
    expect(templateRowForMinute(8 * 60)).toBe(9);
  });

  it("08:29は08:00と同じ9行目になる", () => {
    expect(templateRowForMinute(8 * 60 + 29)).toBe(9);
  });

  it("08:30ちょうどは10行目になる", () => {
    expect(templateRowForMinute(8 * 60 + 30)).toBe(10);
  });

  it("17:59は18:00より前の時間枠として28行目になる", () => {
    expect(templateRowForMinute(17 * 60 + 59)).toBe(28);
  });

  it("18:00ちょうどは1時間単位の29行目になる", () => {
    expect(templateRowForMinute(18 * 60)).toBe(29);
  });

  it("19:00ちょうどは30行目になる", () => {
    expect(templateRowForMinute(19 * 60)).toBe(30);
  });

  it("20:00ちょうどは31行目になる", () => {
    expect(templateRowForMinute(20 * 60)).toBe(31);
  });

  it("08:00より前は行へ変換しない", () => {
    expect(templateRowForMinute(8 * 60 - 1)).toBeNull();
  });

  it("24:00ちょうどは開始行として使わない", () => {
    expect(templateRowForMinute(24 * 60)).toBeNull();
  });
});

describe("calculateSummary: 日報の作業時間を集計する", () => {
  it("複数作業の合計時間を計算する", () => {
    const rows = [
      makeWorkRow("09:00", "10:00"),
      makeWorkRow("10:30", "10:45"),
    ];

    expect(calculateSummary(rows, 0).workMinutes).toBe(75);
  });

  it("作業が0件なら合計時間は0分になる", () => {
    expect(calculateSummary([], 0).workMinutes).toBe(0);
  });

  it("15分ちょうどの作業を15分として集計する", () => {
    const rows = [makeWorkRow("08:00", "08:15")];

    expect(calculateSummary(rows, 0).workMinutes).toBe(15);
  });

  it("作業間の空き時間を計算する", () => {
    const rows = [
      makeWorkRow("09:00", "10:00"),
      makeWorkRow("11:00", "12:00"),
    ];

    expect(calculateSummary(rows, 0).idleMinutes).toBe(60);
  });

  it("早出と残業を別々に計算して合算する", () => {
    const rows = [
      makeWorkRow("08:30", "09:15"),
      makeWorkRow("17:15", "18:00"),
    ];
    const result = calculateSummary(rows, 15);

    expect(result.workMinutes).toBe(90);
    expect(result.earlyMinutes).toBe(30);
    expect(result.overtimeMinutes).toBe(30);
    expect(result.earlyOvertimeMinutes).toBe(60);
    expect(result.netWorkMinutes).toBe(75);
  });

  it("遅刻・早退などの控除が合計時間を超えても実働は0分を下回らない", () => {
    const rows = [makeWorkRow("09:00", "10:00")];

    expect(calculateSummary(rows, 90).netWorkMinutes).toBe(0);
  });

  it("不正な時刻や0分の作業を合計時間に含めない", () => {
    const rows = [
      makeWorkRow("09:00", "09:00"),
      makeWorkRow("25:00", "26:00"),
      makeWorkRow("09:00", "09:15"),
    ];

    expect(calculateSummary(rows, 0).workMinutes).toBe(15);
  });
});

describe("formatMinutes: 分数を時間表示に変換する", () => {
  it("0分を0時間00分と表示する", () => {
    expect(formatMinutes(0)).toBe("0時間00分");
  });

  it("15分未満の端数を切り捨てず、分として表示する", () => {
    expect(formatMinutes(14)).toBe("0時間14分");
  });

  it("60分を1時間00分と表示する", () => {
    expect(formatMinutes(60)).toBe("1時間00分");
  });

  it("90分を1時間30分と表示する", () => {
    expect(formatMinutes(90)).toBe("1時間30分");
  });

  it("マイナスの時間は0として表示する", () => {
    expect(formatMinutes(-1)).toBe("0時間00分");
  });
});

describe("validateDailyReport: 日報の入力チェック", () => {
  it("08:00ちょうどから始まる作業を受け付ける", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("08:00", "08:15"),
    ]));

    expect(errors).toEqual([]);
  });

  it("20:00ちょうどに終了する作業を受け付ける", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("19:45", "20:00"),
    ]));

    expect(errors).toEqual([]);
  });

  it("08:00から20:00までの作業を受け付ける", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("08:00", "20:00"),
    ]));

    expect(errors).toEqual([]);
  });

  it("08:00より前の開始時刻を範囲外として扱う", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("07:45", "08:00"),
    ]));

    expect(errors.some((error) => error.includes("8:00〜24:00"))).toBe(true);
  });

  it("24:00より後の終了時刻を不正として扱う", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("23:45", "24:15"),
    ]));

    expect(errors.some((error) => error.includes("開始時刻と終了時刻"))).toBe(true);
  });

  it("15分未満の作業は15分単位エラーにする", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "09:14"),
    ]));

    expect(errors.some((error) => error.includes("15分単位"))).toBe(true);
  });

  it("15分ちょうどの作業は受け付ける", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "09:15"),
    ]));

    expect(errors).toEqual([]);
  });

  it("0分の作業は開始・終了時刻の順序エラーにする", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "09:00"),
    ]));

    expect(errors.some((error) => error.includes("開始時刻は終了時刻より前"))).toBe(true);
  });

  it("開始時刻と終了時刻が15分単位でない場合はエラーにする", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:05", "09:20"),
    ]));

    expect(errors.some((error) => error.includes("15分単位"))).toBe(true);
  });

  it("作業時間が重なっている場合はエラーにする", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "10:00"),
      makeWorkRow("09:45", "10:15"),
    ]));

    expect(errors).toContain("1行目と2行目の作業時間が重なっています。");
  });

  it("前の作業の終了と次の作業の開始が同じ時刻なら重複にしない", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "10:00"),
      makeWorkRow("10:00", "11:00"),
    ]));

    expect(errors).toEqual([]);
  });

  it("長い作業の内側にある別作業との重複も検出する", () => {
    const errors = validateDailyReport(makeDailyReport([
      makeWorkRow("09:00", "12:00"),
      makeWorkRow("10:00", "10:30"),
      makeWorkRow("11:00", "11:30"),
    ]));

    expect(errors).toContain("1行目と3行目の作業時間が重なっています。");
  });

  it("遅刻・早退時間が15分単位でない場合はエラーにする", () => {
    const errors = validateDailyReport(makeDailyReport(
      [makeWorkRow("09:00", "10:00")],
      { lateEarlyOutMinutes: 10 }
    ));

    expect(errors.some((error) => error.includes("15分単位"))).toBe(true);
  });

  it("遅刻・早退時間が15分ちょうどなら受け付ける", () => {
    const errors = validateDailyReport(makeDailyReport(
      [makeWorkRow("09:00", "10:00")],
      { lateEarlyOutMinutes: 15 }
    ));

    expect(errors).toEqual([]);
  });

  it("作業行が0件ならエラーにする", () => {
    const errors = validateDailyReport(makeDailyReport([]));

    expect(errors).toContain("作業行を1件以上追加してください。");
  });

  it("作業行が64件なら受け付ける", () => {
    const rows = Array.from({ length: 64 }, (_, index) =>
      makeWorkRow(toClock(8 * 60 + index * 15), toClock(8 * 60 + (index + 1) * 15))
    );

    expect(validateDailyReport(makeDailyReport(rows))).toEqual([]);
  });

  it("作業行が65件なら上限エラーにする", () => {
    const rows = Array.from({ length: 65 }, () =>
      makeWorkRow("09:00", "09:15")
    );
    const errors = validateDailyReport(makeDailyReport(rows));

    expect(errors).toContain("作業行は最大64件です（08:00〜24:00を15分単位で管理します）。");
  });
});
