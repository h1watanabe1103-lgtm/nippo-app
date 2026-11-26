import { describe, expect, it } from "vitest";
import {
  calculateSummary,
  formatMinutes,
  timeToMinutes,
  timeToRow,
  validateDailyReport,
} from "./report-calculations";
import type { DailyReportInput, WorkRow } from "@/types/daily-report";

function workRow(startTime: string, endTime: string): WorkRow {
  return {
    id: `${startTime}-${endTime}`,
    startTime,
    endTime,
    category: "開発",
    content: "テスト作業",
    deliverable: "",
    isCompleted: false,
    issueAndAction: "",
  };
}

function dailyInput(items: WorkRow[]): DailyReportInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    reflection: "",
    lateEarlyOutMinutes: 0,
    items,
  };
}

describe("作業時間の合計・集計", () => {
  it("1行の作業時間を合計する", () => {
    expect(calculateSummary([workRow("09:00", "10:00")], 0).workMinutes).toBe(60);
  });
  it("複数行の作業時間を合計する", () => {
    expect(calculateSummary([workRow("09:00", "10:00"), workRow("10:30", "12:00")], 0).workMinutes).toBe(150);
  });
  it("休憩などの空き時間を作業時間に含めない", () => {
    expect(calculateSummary([workRow("09:00", "10:00"), workRow("11:00", "12:00")], 0).workMinutes).toBe(120);
  });
  it("空き時間を別に集計する", () => {
    expect(calculateSummary([workRow("09:00", "10:00"), workRow("11:00", "12:00")], 0).idleMinutes).toBe(60);
  });
  it("遅刻・早退分を差し引いた実働時間を計算する", () => {
    expect(calculateSummary([workRow("09:00", "10:00")], 15).netWorkMinutes).toBe(45);
  });
  it("差し引き時間が作業時間を超えても実働時間は0分", () => {
    expect(calculateSummary([workRow("09:00", "09:15")], 30).netWorkMinutes).toBe(0);
  });
  it("作業行が0件なら合計は0分", () => {
    expect(calculateSummary([], 0).workMinutes).toBe(0);
  });
  it("0分の作業行は合計に含めない", () => {
    expect(calculateSummary([workRow("09:00", "09:00")], 0).workMinutes).toBe(0);
  });
  it("分数を時間表示に変換する", () => {
    expect(formatMinutes(90)).toBe("1時間30分");
  });
  it("0分を表示できる", () => {
    expect(formatMinutes(0)).toBe("0時間00分");
  });
});

describe("時刻から分・行番号への変換", () => {
  it("08:00を480分に変換する", () => expect(timeToMinutes("08:00")).toBe(480));
  it("20:00を1200分に変換する", () => expect(timeToMinutes("20:00")).toBe(1200));
  it("24:00を1440分に変換する", () => expect(timeToMinutes("24:00")).toBe(1440));
  it("不正な時刻形式をnullにする", () => expect(timeToMinutes("8:00")).toBeNull());
  it("分が60以上ならnullにする", () => expect(timeToMinutes("09:60")).toBeNull());
  it("25時はnullにする", () => expect(timeToMinutes("25:00")).toBeNull());
  it("08:00は先頭行（0）に変換する", () => expect(timeToRow("08:00")).toBe(0));
  it("08:15は次の行（1）に変換する", () => expect(timeToRow("08:15")).toBe(1));
  it("09:00は4行目の位置（4）に変換する", () => expect(timeToRow("09:00")).toBe(4));
  it("20:00は最終境界（48）に変換する", () => expect(timeToRow("20:00")).toBe(48));
  it("08:07のような15分単位でない時刻はnullにする", () => expect(timeToRow("08:07")).toBeNull());
  it("08:00より前はnullにする", () => expect(timeToRow("07:45")).toBeNull());
  it("20:00より後はnullにする", () => expect(timeToRow("20:15")).toBeNull());
});

describe("日報の入力チェック", () => {
  it("08:00開始を許可する", () => expect(validateDailyReport(dailyInput([workRow("08:00", "08:15")]))).toHaveLength(0));
  it("20:00終了を許可する", () => expect(validateDailyReport(dailyInput([workRow("19:45", "20:00")]))).toHaveLength(0));
  it("20:00開始は許可しない", () => expect(validateDailyReport(dailyInput([workRow("20:00", "20:15")])).join()).toContain("範囲"));
  it("08:00より前の開始時刻を拒否する", () => expect(validateDailyReport(dailyInput([workRow("07:45", "08:15")])).join()).toContain("範囲"));
  it("20:00より後の終了時刻を拒否する", () => expect(validateDailyReport(dailyInput([workRow("19:45", "20:15")])).join()).toContain("範囲"));
  it("15分未満の作業時間を拒否する", () => expect(validateDailyReport(dailyInput([workRow("09:00", "09:10")])).join()).toContain("15分単位"));
  it("開始と終了が同じ0分の作業を拒否する", () => expect(validateDailyReport(dailyInput([workRow("09:00", "09:00")])).join()).toContain("終了時刻より前"));
  it("時間が重なっている2行を拒否する", () => expect(validateDailyReport(dailyInput([workRow("09:00", "10:00"), workRow("09:45", "10:30")])).join()).toContain("重なっています"));
  it("前の行の終了と次の行の開始が同じなら許可する", () => expect(validateDailyReport(dailyInput([workRow("09:00", "10:00"), workRow("10:00", "10:30")]))).toHaveLength(0));
  it("作業行が0件なら拒否する", () => expect(validateDailyReport(dailyInput([])).join()).toContain("1件以上"));
  it("15分単位の遅刻・早退時間を許可する", () => expect(validateDailyReport({ ...dailyInput([workRow("09:00", "09:15")]), lateEarlyOutMinutes: 15 })).toHaveLength(0));
  it("15分単位でない遅刻・早退時間を拒否する", () => expect(validateDailyReport({ ...dailyInput([workRow("09:00", "09:15")]), lateEarlyOutMinutes: 10 }).join()).toContain("15分単位"));
});
