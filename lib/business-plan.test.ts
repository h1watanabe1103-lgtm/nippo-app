import { describe, expect, it } from "vitest";
import {
  countPlanMinutes,
  minutesToLabel,
  validateBusinessPlan,
} from "./business-plan";
import type {
  BusinessPlanInput,
  PlanTaskInput,
  PlanTasksByBand,
} from "@/types/business-plan";

function makePlanTask(overrides: Partial<PlanTaskInput> = {}): PlanTaskInput {
  return {
    id: "task-1",
    category: "開発",
    taskName: "テスト用作業",
    estimatedMinutes: 15,
    deadline: "",
    remarks: "",
    ...overrides,
  };
}

function makePlan(
  slots: Partial<PlanTasksByBand> = {}
): BusinessPlanInput {
  return {
    targetDate: "2026-11-26",
    userId: 1,
    proposalCount: 0,
    resultCheckCount: 0,
    priorityResponse: "",
    slots: {
      1: [],
      2: [],
      3: [],
      ...slots,
    },
  };
}

describe("minutesToLabel: 業務計画書の所要時間表示", () => {
  it("0分を0分と表示する", () => {
    expect(minutesToLabel(0)).toBe("0分");
  });

  it("15分を15分と表示する", () => {
    expect(minutesToLabel(15)).toBe("15分");
  });

  it("60分ちょうどを1時間と表示する", () => {
    expect(minutesToLabel(60)).toBe("1時間");
  });

  it("90分を1時間30分と表示する", () => {
    expect(minutesToLabel(90)).toBe("1時間30分");
  });
});

describe("countPlanMinutes: 業務計画書の合計時間", () => {
  it("午前・午後の各時間帯の所要時間を合計する", () => {
    const slots: PlanTasksByBand = {
      1: [makePlanTask({ estimatedMinutes: 30 })],
      2: [makePlanTask({ id: "task-2", estimatedMinutes: 45 })],
      3: [makePlanTask({ id: "task-3", estimatedMinutes: 60 })],
    };

    expect(countPlanMinutes(slots)).toBe(135);
  });

  it("すべての所要時間が0分なら合計も0分になる", () => {
    const slots: PlanTasksByBand = {
      1: [makePlanTask({ estimatedMinutes: 0 })],
      2: [makePlanTask({ id: "task-2", estimatedMinutes: 0 })],
      3: [],
    };

    expect(countPlanMinutes(slots)).toBe(0);
  });

  it("所要時間が未設定の行は合計に0分として扱う", () => {
    const slots: PlanTasksByBand = {
      1: [makePlanTask({ estimatedMinutes: null })],
      2: [],
      3: [],
    };

    expect(countPlanMinutes(slots)).toBe(0);
  });
});

describe("validateBusinessPlan: 業務計画書の入力チェック", () => {
  it("作業が未入力でも基本情報が正しければ受け付ける", () => {
    expect(validateBusinessPlan(makePlan())).toEqual([]);
  });

  it("午前の6行目まで入力できる", () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      makePlanTask({ id: `morning-${index + 1}`, taskName: `午前の作業${index + 1}` })
    );

    expect(validateBusinessPlan(makePlan({ 1: rows }))).toEqual([]);
  });

  it("午前に7行入力すると6行上限エラーになる", () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      makePlanTask({ id: `morning-${index + 1}`, taskName: `午前の作業${index + 1}` })
    );
    const errors = validateBusinessPlan(makePlan({ 1: rows }));

    expect(errors).toContain("午前は6行まで入力できます。");
  });

  it("6行目の入力内容も個別にチェックする", () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      makePlanTask({
        id: `morning-${index + 1}`,
        taskName: index === 5 ? "" : `午前の作業${index + 1}`,
      })
    );
    const errors = validateBusinessPlan(makePlan({ 1: rows }));

    expect(errors).toContain("午前 6行目：作業名を入力してください。");
  });

  it("午後（前半）も6行まで入力できる", () => {
    const rows = Array.from({ length: 6 }, (_, index) =>
      makePlanTask({ id: `afternoon-a-${index + 1}` })
    );

    expect(validateBusinessPlan(makePlan({ 2: rows }))).toEqual([]);
  });

  it("午後（後半）も7行目を拒否する", () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      makePlanTask({ id: `afternoon-b-${index + 1}` })
    );
    const errors = validateBusinessPlan(makePlan({ 3: rows }));

    expect(errors).toContain("午後（後半）は6行まで入力できます。");
  });

  it("所要時間が0分の作業を受け付ける", () => {
    const plan = makePlan({
      1: [makePlanTask({ estimatedMinutes: 0 })],
    });

    expect(validateBusinessPlan(plan)).toEqual([]);
  });

  it("所要時間がマイナスの場合はエラーにする", () => {
    const plan = makePlan({
      1: [makePlanTask({ estimatedMinutes: -15 })],
    });
    const errors = validateBusinessPlan(plan);

    expect(errors).toContain("午前 1行目：所要時間は0以上の分数で入力してください。");
  });

  it("所要時間が未入力の場合はエラーにする", () => {
    const plan = makePlan({
      1: [makePlanTask({ estimatedMinutes: null })],
    });
    const errors = validateBusinessPlan(plan);

    expect(errors).toContain("午前 1行目：所要時間は0以上の分数で入力してください。");
  });

  it("作業名が空欄の場合はエラーにする", () => {
    const plan = makePlan({
      1: [makePlanTask({ taskName: "" })],
    });
    const errors = validateBusinessPlan(plan);

    expect(errors).toContain("午前 1行目：作業名を入力してください。");
  });

  it("作業名が200文字を超える場合はエラーにする", () => {
    const plan = makePlan({
      1: [makePlanTask({ taskName: "あ".repeat(201) })],
    });
    const errors = validateBusinessPlan(plan);

    expect(errors).toContain("午前 1行目：作業名は200文字以内で入力してください。");
  });

  it("提出日が実在しない日付の場合はエラーにする", () => {
    const errors = validateBusinessPlan(makePlan({ targetDate: "2026-02-30" }));

    expect(errors).toContain("提出日が正しい日付ではありません。");
  });

  it("提案数がマイナスの場合はエラーにする", () => {
    const errors = validateBusinessPlan(makePlan({ proposalCount: -1 }));

    expect(errors).toContain("提案数は0以上の整数で入力してください。");
  });

  it("結果確認数がマイナスの場合はエラーにする", () => {
    const errors = validateBusinessPlan(makePlan({ resultCheckCount: -1 }));

    expect(errors).toContain("結果確認数は0以上の整数で入力してください。");
  });
});
