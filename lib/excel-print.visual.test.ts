import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { createBusinessPlanExcel, createDailyReportExcel } from "./excel-print";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput } from "@/types/business-plan";

const dailyInput: DailyReportInput = {
  targetDate: "2026-11-27",
  userId: 9001,
  reflection:
    "本日はExcel出力の文字サイズ、配置、折り返し表示を確認しました。作業ごとの区切り線が開始位置と終了位置に正しく表示されることも確認します。長い文章が所感欄で読みやすく折り返されることを検証します。",
  lateEarlyOutMinutes: 0,
  items: [
    {
      id: "visual-task-1",
      startTime: "09:00",
      endTime: "10:00",
      category: "開発",
      content: "Excel出力の文字表示と区切り線を確認",
      deliverable: "日報シートの出力結果",
      isCompleted: true,
      issueAndAction: "長文がセル内で折り返されることを確認し、見切れがあれば表示設定を見直す",
    },
    {
      id: "visual-task-2",
      startTime: "10:15",
      endTime: "11:30",
      category: "テスト",
      content: "複数作業の開始線・終了線を確認",
      deliverable: "区切り線の検証結果",
      isCompleted: true,
      issueAndAction: "所感欄に作業区切り線が伸びていないことを確認する",
    },
  ],
};

const planInput: BusinessPlanInput = {
  targetDate: "2026-11-27",
  userId: 9001,
  proposalCount: 1,
  resultCheckCount: 1,
  priorityResponse: "",
  slots: {
    1: [
      {
        id: "plan-task-1",
        category: "開発",
        taskName: "Excel帳票の文字表示を確認",
        estimatedMinutes: 60,
        deadline: "2026-11-27",
        remarks: "日報と業務計画書の両方を確認",
      },
    ],
    2: [],
    3: [],
  },
};

describe("Excel print appearance", () => {
  it("keeps the template sheets and applies the reference typography and task hairlines", async () => {
    const output = await createBusinessPlanExcel(planInput, "検証 太郎", dailyInput, 0);
    const artifactDirectory = path.join(process.cwd(), "artifacts");
    await mkdir(artifactDirectory, { recursive: true });
    await writeFile(
      path.join(artifactDirectory, "20261127日報業務計画書_出力検証.xlsx"),
      output
    );

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(output);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["日報", "業務計画書"]);

    const daily = workbook.getWorksheet("日報");
    const plan = workbook.getWorksheet("業務計画書");
    if (!daily || !plan) throw new Error("出力ブックの2シートを取得できませんでした。");

    expect(daily.getCell("F2").font?.size).toBe(20);
    expect(daily.getCell("F2").font?.bold).not.toBe(true);
    expect(daily.getCell("A8").font?.size).toBe(12);
    expect(daily.getCell("X2").font?.size).toBe(11);
    expect(daily.getCell("A11").font?.size).toBe(8);
    expect(daily.getCell("A11").font?.name).toBe("メイリオ");
    expect(daily.getCell("C11").font?.size).toBe(9);
    expect(daily.getCell("G11").font?.size).toBe(8);
    expect(daily.getCell("G11").alignment?.wrapText).toBe(true);
    expect(daily.getCell("N11").font?.size).toBe(8);
    expect(daily.getCell("P11").font?.size).toBe(8);
    expect(daily.getCell("P11").alignment?.wrapText).toBe(true);
    expect(daily.getCell("U9").font?.size).toBe(12);
    expect(daily.getCell("U9").alignment).toMatchObject({
      horizontal: "left",
      vertical: "top",
      wrapText: true,
    });

    expect(daily.getCell("G11").border.top?.style).toBe("hair");
    expect(daily.getCell("G12").border.bottom?.style).toBe("hair");
    expect(daily.getCell("G13").border.top?.style).toBe("hair");
    expect(daily.getCell("G15").border.bottom?.style).toBe("hair");
    expect(daily.getCell("U9").border.top?.style).not.toBe("hair");
    expect(daily.getCell("G11").value).toBe("Excel出力の文字表示と区切り線を確認");
    expect(daily.getCell("P11").value).toContain("長文がセル内で折り返される");
    expect(daily.getCell("U9").value).toContain("長い文章が所感欄で読みやすく折り返される");

    expect(plan.getCell("C1").font?.size).toBe(20);
    expect(plan.getCell("B6").font?.size).toBe(12);
    expect(plan.getCell("B7").font?.size).toBe(9);
    expect(plan.getCell("C7").font?.size).toBe(8);
    expect(plan.getCell("C7").alignment?.wrapText).toBe(true);
    expect(plan.getCell("C7").value).toBe("Excel帳票の文字表示を確認");

    const template = new ExcelJS.Workbook();
    await template.xlsx.readFile(path.join(process.cwd(), "public/templates/print-template.xlsx"));
    const templateDaily = template.getWorksheet("日報");
    const templatePlan = template.getWorksheet("業務計画書");
    if (!templateDaily || !templatePlan) throw new Error("原紙の2シートを取得できませんでした。");

    expect(daily.rowCount).toBe(templateDaily.rowCount);
    expect(daily.columnCount).toBe(templateDaily.columnCount);
    expect(daily.columns.map((column) => column.width)).toEqual(
      templateDaily.columns.map((column) => column.width)
    );
    expect(daily.pageSetup.orientation).toBe(templateDaily.pageSetup.orientation);
    expect(plan.rowCount).toBe(templatePlan.rowCount);
    expect(plan.columnCount).toBe(templatePlan.columnCount);
  });

  it("also produces a valid daily-only workbook with both template tabs", async () => {
    const output = await createDailyReportExcel(dailyInput, "検証 太郎");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(output);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["日報", "業務計画書"]);
    expect(workbook.getWorksheet("日報")?.getCell("U9").font?.size).toBe(12);
  });
});
