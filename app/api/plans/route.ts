import { getDb, saveDb } from "@/lib/db";
import { validateBusinessPlan } from "@/lib/business-plan";
import { PLAN_TIME_BANDS, type BusinessPlanInput, type PlanTimeBandId } from "@/types/business-plan";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBusinessPlanInput(value: unknown): value is BusinessPlanInput {
  if (!isRecord(value) ||
      typeof value.targetDate !== "string" ||
      typeof value.userId !== "number" ||
      typeof value.proposalCount !== "number" ||
      typeof value.resultCheckCount !== "number" ||
      typeof value.priorityResponse !== "string" ||
      !isRecord(value.slots)) return false;

  return PLAN_TIME_BANDS.every((band) => {
    const rows = value.slots[band.id];
    return Array.isArray(rows) && rows.every((row) =>
      isRecord(row) &&
      typeof row.id === "string" &&
      (typeof row.category === "string") &&
      typeof row.taskName === "string" &&
      (row.estimatedMinutes === null || typeof row.estimatedMinutes === "number") &&
      typeof row.deadline === "string" &&
      typeof row.remarks === "string"
    );
  });
}

function addDays(dateText: string, days: number): string {
  const date = new Date(`${dateText}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function loadPlan(userId: number, targetDate: string) {
  const dbPromise = getDb();
  return dbPromise.then((db) => {
    const reportStatement = db.prepare(`
      SELECT id, target_date, plan_status, proposal_count, result_check_count, priority_response
      FROM daily_reports
      WHERE user_id = ? AND target_date = ?
    `);
    let report: Record<string, unknown> | null = null;
    try {
      reportStatement.bind([userId, targetDate]);
      if (reportStatement.step()) report = reportStatement.getAsObject();
    } finally {
      reportStatement.free();
    }
    if (!report || String(report.plan_status) !== "saved") return null;

    const slots: Record<PlanTimeBandId, Array<{
      id: string;
      category: string;
      taskName: string;
      estimatedMinutes: number | null;
      deadline: string;
      remarks: string;
    }>> = { 1: [], 2: [], 3: [] };

    const itemStatement = db.prepare(`
      SELECT id, time_slot, category, task_name, estimated_minutes, deadline, remarks
      FROM plan_items
      WHERE daily_report_id = ?
      ORDER BY time_slot, sort_order, id
    `);
    try {
      itemStatement.bind([Number(report.id)]);
      while (itemStatement.step()) {
        const item = itemStatement.getAsObject();
        const bandId = Number(item.time_slot) as PlanTimeBandId;
        if (bandId !== 1 && bandId !== 2 && bandId !== 3) continue;
        slots[bandId].push({
          id: String(item.id),
          category: String(item.category),
          taskName: String(item.task_name),
          estimatedMinutes: Number(item.estimated_minutes),
          deadline: String(item.deadline ?? ""),
          remarks: String(item.remarks ?? ""),
        });
      }
    } finally {
      itemStatement.free();
    }

    return {
      reportId: Number(report.id),
      targetDate: String(report.target_date),
      proposalCount: Number(report.proposal_count ?? 0),
      resultCheckCount: Number(report.result_check_count ?? 0),
      priorityResponse: String(report.priority_response ?? ""),
      slots,
    };
  });
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const date = searchParams.get("date") ?? "";
  const userId = Number(searchParams.get("userId"));
  const source = searchParams.get("source") ?? "current";

  const parsedDate = new Date(`${date}T00:00:00Z`);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === date;
  if (!validDate || !Number.isInteger(userId) || userId <= 0) {
    return Response.json({ error: "提出日と氏名を指定してください。" }, { status: 400 });
  }

  const lookupDate = source === "previous" ? addDays(date, -1) : date;
  try {
    const plan = await loadPlan(userId, lookupDate);
    return Response.json({
      plan,
      sourceDate: lookupDate,
      targetDate: date,
      isPrevious: source === "previous",
    });
  } catch (error) {
    console.error("業務計画の取得に失敗しました:", error);
    return Response.json({ error: "業務計画を取得できませんでした。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }

  if (!isBusinessPlanInput(body)) {
    return Response.json({ error: "入力データの形式が正しくありません。" }, { status: 400 });
  }

  const errors = validateBusinessPlan(body);
  if (errors.length) return Response.json({ errors }, { status: 400 });

  const db = await getDb();
  const userStatement = db.prepare("SELECT id FROM users WHERE id = ?");
  let userExists = false;
  try {
    userStatement.bind([body.userId]);
    userExists = userStatement.step();
  } finally {
    userStatement.free();
  }
  if (!userExists) return Response.json({ error: "選択された社員が見つかりません。" }, { status: 400 });

  db.run("BEGIN TRANSACTION");
  try {
    const existingStatement = db.prepare(
      "SELECT id FROM daily_reports WHERE user_id = ? AND target_date = ?"
    );
    let reportId = 0;
    try {
      existingStatement.bind([body.userId, body.targetDate]);
      if (existingStatement.step()) {
        reportId = Number(existingStatement.getAsObject().id);
      }
    } finally {
      existingStatement.free();
    }

    if (reportId > 0) {
      // 日報本体が既にあれば、日報の内容を残したままKPIと計画だけ更新します。
      db.run(
        `UPDATE daily_reports
         SET proposal_count = ?, result_check_count = ?, priority_response = ?,
             plan_status = 'saved', updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [body.proposalCount, body.resultCheckCount, body.priorityResponse, reportId]
      );
    } else {
      db.run(
        `INSERT INTO daily_reports
          (user_id, target_date, reflection, late_early_out_minutes,
           report_status, plan_status, proposal_count, result_check_count, priority_response)
         VALUES (?, ?, '', 0, 'draft', 'saved', ?, ?, ?)`,
        [body.userId, body.targetDate, body.proposalCount, body.resultCheckCount, body.priorityResponse]
      );
      const idResult = db.exec("SELECT last_insert_rowid()");
      reportId = Number(idResult[0]?.values[0]?.[0]);
    }

    if (!Number.isInteger(reportId) || reportId <= 0) {
      throw new Error("日報IDを取得できませんでした。");
    }

    db.run("DELETE FROM plan_items WHERE daily_report_id = ?", [reportId]);

    for (const band of PLAN_TIME_BANDS) {
      const tasks = body.slots[band.id];
      tasks.forEach((task, index) => {
        // 完全な空行は保存しません。実績工数・完了有無は印刷用の空欄として別表示します。
        if (!task.category && !task.taskName.trim() && task.estimatedMinutes === null &&
            !task.deadline.trim() && !task.remarks.trim()) return;
        db.run(
          `INSERT INTO plan_items
            (daily_report_id, time_slot, category, task_name, estimated_minutes, deadline, remarks, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [reportId, band.id, task.category, task.taskName.trim(),
            task.estimatedMinutes ?? 0, task.deadline.trim(), task.remarks.trim(), index + 1]
        );
      });
    }

    db.run("COMMIT");
    saveDb(db);
    return Response.json({ message: "業務計画を保存しました。", reportId }, { status: 201 });
  } catch (error) {
    try { db.run("ROLLBACK"); } catch { /* 既に確定済みの場合 */ }
    console.error("業務計画の保存に失敗しました:", error);
    return Response.json({ error: "業務計画の保存に失敗しました。" }, { status: 500 });
  }
}
