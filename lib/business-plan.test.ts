import { describe, expect, it } from "vitest";
import { countPlanMinutes, validateBusinessPlan } from "./business-plan";
import { PLAN_TIME_BANDS, type BusinessPlanInput, type PlanTaskInput } from "@/types/business-plan";

function task(index: number): PlanTaskInput {
  return {
    id: String(index),
    category: "開発",
    taskName: `作業${index}`,
    estimatedMinutes: 30,
    deadline: "",
    remarks: "",
  };
}

function planInput(): BusinessPlanInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    proposalCount: 0,
    resultCheckCount: 0,
    priorityResponse: "",
    slots: { 1: [], 2: [], 3: [] },
  };
}

describe("業務計画書の作業時間合計", () => {
  it("3つの時間帯の見積時間を合計する", () => {
    const input = planInput();
    input.slots[1] = [task(1), task(2)];
    input.slots[2] = [task(3)];
    expect(countPlanMinutes(input.slots)).toBe(90);
  });
  it("すべて空なら合計0分", () => {
    expect(countPlanMinutes(planInput().slots)).toBe(0);
  });
  it("見積時間0分も合計に正しく含める", () => {
    const input = planInput();
    input.slots[1] = [{ ...task(1), estimatedMinutes: 0 }, task(2)];
    expect(countPlanMinutes(input.slots)).toBe(30);
  });
});

describe("業務計画書の6行制限", () => {
  it.each(PLAN_TIME_BANDS.map((band) => [band.id, band.label] as const))(
    "%sの時間帯は6行ちょうどなら許可する",
    (bandId) => {
      const input = planInput();
      input.slots[bandId] = Array.from({ length: 6 }, (_, index) => task(index + 1));
      expect(validateBusinessPlan(input)).toHaveLength(0);
    },
  );
  it.each(PLAN_TIME_BANDS.map((band) => [band.id, band.label] as const))(
    "%sの時間帯は7行ならエラーにする",
    (bandId) => {
      const input = planInput();
      input.slots[bandId] = Array.from({ length: 7 }, (_, index) => task(index + 1));
      expect(validateBusinessPlan(input).join()).toContain("6行まで");
    },
  );
  it("午前6行・午後前半6行・午後後半6行の合計18行を許可する", () => {
    const input = planInput();
    input.slots[1] = Array.from({ length: 6 }, (_, index) => task(index + 1));
    input.slots[2] = Array.from({ length: 6 }, (_, index) => task(index + 7));
    input.slots[3] = Array.from({ length: 6 }, (_, index) => task(index + 13));
    expect(validateBusinessPlan(input)).toHaveLength(0);
  });
});
