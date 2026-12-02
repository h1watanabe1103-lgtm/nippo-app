import { getDb } from "@/lib/db";
import { validateDailyReport } from "@/lib/report-calculations";
import { createBusinessPlanExcel } from "@/lib/excel-print";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput, PlanTaskInput, PlanTimeBandId } from "@/types/business-plan";

export const runtime = "nodejs";

function isDailyReportInput(value: unknown): value is DailyReportInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  return typeof body.targetDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(body.targetDate) &&
    typeof body.userId === "number" &&
    typeof body.reflection === "string" &&
    typeof body.earlyMinutes === "number" &&
    typeof body.overtimeMinutes === "number" &&
    typeof body.lateEarlyOutMinutes === "number" &&
    Array.isArray(body.items) &&
    body.items.every((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const row = item as Record<string, unknown>;
      return typeof row.id === "string" &&
        typeof row.startTime === "string" &&
        typeof row.endTime === "string" &&
        typeof row.category === "string" &&
        typeof row.content === "string" &&
        typeof row.deliverable === "string" &&
        typeof row.isCompleted === "boolean" &&
        typeof row.issueAndAction === "string";
    });
}

function safeFilenamePart(value: string): string {
  return value.replace(/[<>:"|?*\/\\]/g, "").replace(/\s+/g, "");
}

function loadSavedBusinessPlan(
  db: Awaited<ReturnType<typeof getDb>>,
  userId: number,
  targetDate: string
): { plan: BusinessPlanInput; included: boolean } {
  const plan: BusinessPlanInput = {
    targetDate,
    userId,
    proposalCount: 0,
    resultCheckCount: 0,
    priorityResponse: "",
    slots: { 1: [], 2: [], 3: [] },
  };

  const reportStatement = db.prepare(
    "SELECT id, plan_status, proposal_count, result_check_count, priority_response " +
    "FROM daily_reports WHERE user_id = ? AND target_date = ?"
  );
  let report: Record<string, unknown> | null = null;
  try {
    reportStatement.bind([userId, targetDate]);
    if (reportStatement.step()) {
      report = reportStatement.getAsObject() as Record<string, unknown>;
    }
  } finally {
    reportStatement.free();
  }

  // 保存済みの業務計画がない場合も、空の業務計画書シートをブックに含めます。
  if (!report || String(report.plan_status) !== "saved") {
    return { plan, included: false };
  }

  plan.proposalCount = Number(report.proposal_count ?? 0);
  plan.resultCheckCount = Number(report.result_check_count ?? 0);
  plan.priorityResponse = String(report.priority_response ?? "");

  const itemStatement = db.prepare(
    "SELECT id, time_slot, category, task_name, estimated_minutes, deadline, remarks " +
    "FROM plan_items WHERE daily_report_id = ? ORDER BY time_slot, sort_order, id"
  );
  try {
    itemStatement.bind([Number(report.id)]);
    while (itemStatement.step()) {
      const item = itemStatement.getAsObject() as Record<string, unknown>;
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
    itemStatement.free();
  }

  return { plan, included: true };
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }
  if (!isDailyReportInput(body)) {
    return Response.json({ error: "日報データの形式が正しくありません。" }, { status: 400 });
  }
  const errors = validateDailyReport(body);
  if (errors.length) return Response.json({ errors }, { status: 400 });
  if (body.items.length > 64) {
    return Response.json({ errors: ["8:00～24:00を15分単位で管理するため、作業行は最大64件です。"] }, { status: 400 });
  }

  try {
    const db = await getDb();
    const statement = db.prepare("SELECT name FROM users WHERE id = ?");
    let userName = "";
    try {
      statement.bind([body.userId]);
      if (statement.step()) userName = String(statement.getAsObject().name ?? "");
    } finally {
      statement.free();
    }
    if (!userName) return Response.json({ error: "選択された社員が見つかりません。" }, { status: 404 });

    const savedPlan = loadSavedBusinessPlan(db, body.userId, body.targetDate);
    // 日報画面からも、同じ社員・同じ日付の保存済み業務計画を同じブックへ反映します。
    // 業務計画が未保存の場合も、原紙どおり2シート構成で空の業務計画書を含めます。
    const file = await createBusinessPlanExcel(savedPlan.plan, userName, body, 0);
    const dateCode = body.targetDate.slice(5).replace("-", "");
    const filename = `${dateCode}日報${safeFilenamePart(userName)}.xlsx`;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
        "X-Business-Plan-Included": savedPlan.included ? "true" : "false",
      },
    });
  } catch (error) {
    console.error("日報Excelの作成に失敗しました:", error);
    return Response.json({
      error: "原紙Excelを作成できませんでした。テンプレートファイルの配置を確認してください。",
    }, { status: 500 });
  }
}
