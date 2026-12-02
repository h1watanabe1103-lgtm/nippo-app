import { getDb } from "@/lib/db";
import { createBusinessPlanExcel } from "@/lib/excel-print";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput, PlanTaskInput, PlanTimeBandId } from "@/types/business-plan";

export const runtime = "nodejs";

function safeFilenamePart(value: string): string {
  return value
    .replace(/[<>:"|?*]/g, "")
    .replaceAll("/", "")
    .replaceAll(String.fromCharCode(92), "")
    .split(" ").join("");
}

function isValidDate(value: string): boolean {
  const parts = value.split("-");
  if (parts.length !== 3 ||
      parts[0].length !== 4 ||
      parts[1].length !== 2 ||
      parts[2].length !== 2 ||
      parts.some((part) => part.length === 0 || [...part].some((character) => character < "0" || character > "9"))) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * 一覧で選択した社員・日付の保存済み日報と業務計画を1つのExcelに出力します。
 * 片方だけ保存されている場合も、公式原紙の2シート構成を維持します。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const targetDate = params.get("date") ?? "";
  const userIdText = params.get("userId") ?? "";
  const userId = Number(userIdText);

  if (!isValidDate(targetDate) ||
      userIdText.length === 0 ||
      [...userIdText].some((character) => character < "0" || character > "9") ||
      !Number.isInteger(userId) ||
      userId <= 0) {
    return Response.json({ error: "日付または社員の指定が正しくありません。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    const reportStatement = db.prepare(`
      SELECT id, user_id, target_date, reflection, early_minutes, overtime_minutes,
             late_early_out_minutes, report_status, plan_status, proposal_count, result_check_count, priority_response
      FROM daily_reports
      WHERE user_id = ? AND target_date = ?
    `);

    let report: Record<string, unknown> | null = null;
    try {
      reportStatement.bind([userId, targetDate]);
      if (reportStatement.step()) {
        report = reportStatement.getAsObject() as Record<string, unknown>;
      }
    } finally {
      reportStatement.free();
    }

    if (!report) {
      return Response.json({ error: "指定した日付のデータが見つかりません。" }, { status: 404 });
    }

    const userStatement = db.prepare("SELECT name FROM users WHERE id = ?");
    let userName = "";
    try {
      userStatement.bind([userId]);
      if (userStatement.step()) {
        userName = String((userStatement.getAsObject() as Record<string, unknown>).name ?? "");
      }
    } finally {
      userStatement.free();
    }
    if (!userName) {
      return Response.json({ error: "選択された社員が見つかりません。" }, { status: 404 });
    }

    const reportId = Number(report.id);
    const plan: BusinessPlanInput = {
      targetDate,
      userId,
      proposalCount: Number(report.proposal_count ?? 0),
      resultCheckCount: Number(report.result_check_count ?? 0),
      priorityResponse: String(report.priority_response ?? ""),
      slots: { 1: [], 2: [], 3: [] },
    };

    const hasBusinessPlan = String(report.plan_status) === "saved";
    if (hasBusinessPlan) {
      const planStatement = db.prepare(`
        SELECT id, time_slot, category, task_name, estimated_minutes, deadline, remarks
        FROM plan_items
        WHERE daily_report_id = ?
        ORDER BY time_slot, sort_order, id
      `);
      try {
        planStatement.bind([reportId]);
        while (planStatement.step()) {
          const item = planStatement.getAsObject() as Record<string, unknown>;
          const bandId = Number(item.time_slot) as PlanTimeBandId;
          if (bandId !== 1 && bandId !== 2 && bandId !== 3) continue;
          const task: PlanTaskInput = {
            id: String(item.id),
            category: String(item.category ?? "") as PlanTaskInput["category"],
            taskName: String(item.task_name ?? ""),
            estimatedMinutes: Number(item.estimated_minutes ?? 0),
            deadline: String(item.deadline ?? ""),
            remarks: String(item.remarks ?? ""),
          };
          plan.slots[bandId].push(task);
        }
      } finally {
        planStatement.free();
      }
    }

    const itemCountStatement = db.prepare(
      "SELECT COUNT(*) AS item_count FROM report_items WHERE daily_report_id = ?"
    );
    let itemCount = 0;
    try {
      itemCountStatement.bind([reportId]);
      if (itemCountStatement.step()) {
        itemCount = Number((itemCountStatement.getAsObject() as Record<string, unknown>).item_count ?? 0);
      }
    } finally {
      itemCountStatement.free();
    }

    const hasDailyReport =
      ["saved", "submitted"].includes(String(report.report_status)) ||
      itemCount > 0 ||
      String(report.reflection ?? "") !== "" ||
      Number(report.early_minutes ?? 0) !== 0 ||
      Number(report.overtime_minutes ?? 0) !== 0 ||
      Number(report.late_early_out_minutes ?? 0) !== 0;

    let dailyReport: DailyReportInput | undefined;
    if (hasDailyReport) {
      const itemStatement = db.prepare(`
        SELECT id, start_time, end_time, category, content, is_completed, deliverable, issue_and_action
        FROM report_items
        WHERE daily_report_id = ?
        ORDER BY sort_order, id
      `);
      const items: DailyReportInput["items"] = [];
      try {
        itemStatement.bind([reportId]);
        while (itemStatement.step()) {
          const item = itemStatement.getAsObject() as Record<string, unknown>;
          items.push({
            id: String(item.id),
            startTime: String(item.start_time ?? ""),
            endTime: String(item.end_time ?? ""),
            category: String(item.category ?? "その他") as DailyReportInput["items"][number]["category"],
            content: String(item.content ?? ""),
            deliverable: String(item.deliverable ?? ""),
            isCompleted: Number(item.is_completed) === 1,
            issueAndAction: String(item.issue_and_action ?? ""),
          });
        }
      } finally {
        itemStatement.free();
      }

      dailyReport = {
        targetDate,
        userId,
        reflection: String(report.reflection ?? ""),
        earlyMinutes: Number(report.early_minutes ?? 0),
        overtimeMinutes: Number(report.overtime_minutes ?? 0),
        lateEarlyOutMinutes: Number(report.late_early_out_minutes ?? 0),
        items,
      };
    }

    const file = await createBusinessPlanExcel(plan, userName, dailyReport, 0);
    const dateCode = targetDate.slice(5).replace("-", "");
    const filename = `${dateCode}日報${safeFilenamePart(userName)}.xlsx`;

    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
        "X-Daily-Report-Included": hasDailyReport ? "true" : "false",
        "X-Business-Plan-Included": hasBusinessPlan ? "true" : "false",
      },
    });
  } catch (error) {
    console.error("日報・業務計画書Excelの作成に失敗しました:", error);
    return Response.json(
      { error: "日報・業務計画書Excelを作成できませんでした。テンプレートファイルを確認してください。" },
      { status: 500 }
    );
  }
}
