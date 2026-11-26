import { describe, expect, it } from "vitest";
import { countPlanMinutes, validateBusinessPlan } from "./business-plan";
import type { BusinessPlanInput, PlanTaskInput } from "@/types/business-plan";

function task(index: number, estimatedMinutes = 30): PlanTaskInput {
  return {
    id: String(index),
    category: "開発",
    taskName: `作業${index}`,
    estimatedMinutes,
    deadline: "",
    remarks: "",
  };
}

function plan(): BusinessPlanInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    proposalCount: 0,
    resultCheckCount: 0,
    priorityResponse: "",
    slots: { 1: [], 2: [], 3: [] },
  };
}

describe("業務計画書の単体テスト（4件）", () => {
  it("T22: 3つの時間帯に入力した作業時間を合計する", () => {
    const value = plan();
    value.slots[1] = [task(1), task(2)];
    value.slots[2] = [task(3)];
    expect(countPlanMinutes(value.slots)).toBe(90);
  });
  it("T23: 見積時間0分を含めて正しく合計する", () => {
    const value = plan();
    value.slots[1] = [task(1, 0), task(2, 15)];
    expect(countPlanMinutes(value.slots)).toBe(15);
  });
  it("T24: 6行目まで入力した場合はエラーにしない", () => {
    const value = plan();
    value.slots[1] = Array.from({ length: 6 }, (_, index) => task(index + 1));
    expect(validateBusinessPlan(value)).toHaveLength(0);
  });
  it("T25: 7行目を追加した場合は6行制限エラーにする", () => {
    const value = plan();
    value.slots[1] = Array.from({ length: 7 }, (_, index) => task(index + 1));
    expect(validateBusinessPlan(value).join()).toContain("6行まで");
  });
});
