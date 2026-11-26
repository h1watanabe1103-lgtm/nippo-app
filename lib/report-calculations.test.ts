import { describe, expect, it } from "vitest";
import {
  calculateSummary,
  timeToMinutes,
  timeToRow,
  validateDailyReport,
} from "./report-calculations";
import type { DailyReportInput, WorkRow } from "@/types/daily-report";

function row(startTime: string, endTime: string): WorkRow {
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

function input(items: WorkRow[], lateEarlyOutMinutes = 0): DailyReportInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    reflection: "",
    lateEarlyOutMinutes,
    items,
  };
}

describe("日報の単体テスト（21件）", () => {
  it("T01: 1行の作業時間を合計する", () => {
    expect(calculateSummary([row("09:00", "10:00")], 0).workMinutes).toBe(60);
  });
  it("T02: 複数行の作業時間を合計する", () => {
    expect(calculateSummary([row("09:00", "10:00"), row("10:30", "12:00")], 0).workMinutes).toBe(150);
  });
  it("T03: 行間の空き時間を作業時間に含めず別集計する", () => {
    const result = calculateSummary([row("09:00", "10:00"), row("11:00", "12:00")], 0);
    expect(result.workMinutes).toBe(120);
    expect(result.idleMinutes).toBe(60);
  });
  it("T04: 遅刻・早退時間を差し引いた実働時間を計算する", () => {
    expect(calculateSummary([row("09:00", "10:00")], 15).netWorkMinutes).toBe(45);
  });
  it("T05: 作業行がない場合の合計は0分", () => {
    expect(calculateSummary([], 0).workMinutes).toBe(0);
  });
  it("T06: 08:00ちょうどを480分に変換する", () => {
    expect(timeToMinutes("08:00")).toBe(480);
  });
  it("T07: 20:00ちょうどを1200分に変換する", () => {
    expect(timeToMinutes("20:00")).toBe(1200);
  });
  it("T08: 不正な時刻形式・分を拒否する", () => {
    expect(timeToMinutes("8:00")).toBeNull();
    expect(timeToMinutes("09:60")).toBeNull();
  });
  it("T09: 08:00を先頭行番号0に変換する", () => {
    expect(timeToRow("08:00")).toBe(0);
  });
  it("T10: 09:00を行番号4に変換する", () => {
    expect(timeToRow("09:00")).toBe(4);
  });
  it("T11: 20:00を最終行境界48に変換する", () => {
    expect(timeToRow("20:00")).toBe(48);
  });
  it("T12: 15分単位でない時刻は行番号に変換しない", () => {
    expect(timeToRow("08:10")).toBeNull();
  });
  it("T13: 08:00開始の作業を許可する", () => {
    expect(validateDailyReport(input([row("08:00", "08:15")])).length).toBe(0);
  });
  it("T14: 20:00終了の作業を許可する", () => {
    expect(validateDailyReport(input([row("19:45", "20:00")])).length).toBe(0);
  });
  it("T15: 08:00より前の時刻を範囲外として拒否する", () => {
    expect(validateDailyReport(input([row("07:45", "08:15")])).join()).toContain("範囲");
  });
  it("T16: 20:00より後の時刻を範囲外として拒否する", () => {
    expect(validateDailyReport(input([row("19:45", "20:15")])).join()).toContain("範囲");
  });
  it("T17: 15分未満の作業時間を拒否する", () => {
    expect(validateDailyReport(input([row("09:00", "09:10")])).join()).toContain("15分単位");
  });
  it("T18: 開始と終了が同じ0分の作業を拒否する", () => {
    expect(validateDailyReport(input([row("09:00", "09:00")])).join()).toContain("終了時刻より前");
  });
  it("T19: 作業時間が重複する行を拒否する", () => {
    expect(validateDailyReport(input([row("09:00", "10:00"), row("09:45", "10:30")])).join()).toContain("重なっています");
  });
  it("T20: 前の行の終了と次の行の開始が同時刻なら許可する", () => {
    expect(validateDailyReport(input([row("09:00", "10:00"), row("10:00", "10:30")])).length).toBe(0);
  });
  it("T21: 遅刻・早退時間が15分単位でない場合は拒否する", () => {
    expect(validateDailyReport(input([row("09:00", "09:15")], 10)).join()).toContain("15分単位");
  });
});
