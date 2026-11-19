import { getDb, saveDb } from "@/lib/db";
import { validateDailyReport } from "@/lib/report-calculations";
import type { DailyReportInput } from "@/types/daily-report";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDailyReportInput(value: unknown): value is DailyReportInput {
  if (!isRecord(value) ||
      typeof value.targetDate !== "string" ||
      typeof value.userId !== "number" ||
      typeof value.reflection !== "string" ||
      typeof value.lateEarlyOutMinutes !== "number" ||
      !Array.isArray(value.items)) return false;

  return value.items.every((item) =>
    isRecord(item) &&
    typeof item.id === "string" &&
    typeof item.startTime === "string" &&
    typeof item.endTime === "string" &&
    typeof item.category === "string" &&
    typeof item.content === "string" &&
    typeof item.deliverable === "string" &&
    typeof item.issueAndAction === "string"
  );
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }

  if (!isDailyReportInput(body)) {
    return Response.json({ error: "入力データの形式が正しくありません。" }, { status: 400 });
  }

  const errors = validateDailyReport(body);
  if (errors.length) return Response.json({ errors }, { status: 400 });

  try {
    const db = await getDb();

    const user = db.prepare("SELECT id FROM users WHERE id = ?");
    let userExists = false;
    try {
      user.bind([body.userId]);
      userExists = user.step();
    } finally {
      user.free();
    }
    if (!userExists) {
      return Response.json({ error: "選択された社員が見つかりません。" }, { status: 400 });
    }

    db.run("BEGIN TRANSACTION");
    try {
      const duplicate = db.prepare(
        "SELECT id FROM daily_reports WHERE user_id = ? AND target_date = ?"
      );
      let exists = false;
      try {
        duplicate.bind([body.userId, body.targetDate]);
        exists = duplicate.step();
      } finally {
        duplicate.free();
      }
      if (exists) {
        db.run("ROLLBACK");
        return Response.json({ error: "この社員・日付の日報はすでに登録されています。" }, { status: 409 });
      }

      // SQLを直接記述し、値はプレースホルダーにバインドします。
      db.run(
        `INSERT INTO daily_reports
          (user_id, target_date, submit_date, reflection, late_early_out_minutes, report_status, plan_status)
         VALUES (?, ?, NULL, ?, ?, 'draft', 'draft')`,
        [body.userId, body.targetDate, body.reflection, body.lateEarlyOutMinutes]
      );

      const idResult = db.exec("SELECT last_insert_rowid()");
      const reportId = Number(idResult[0]?.values[0]?.[0]);
      if (!Number.isInteger(reportId) || reportId <= 0) throw new Error("日報IDを取得できませんでした。");

      for (const [index, item] of body.items.entries()) {
        db.run(
          `INSERT INTO report_items
            (daily_report_id, start_time, end_time, category, content, is_completed, deliverable, issue_and_action, sort_order)
           VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          [reportId, item.startTime, item.endTime, item.category, item.content,
            item.deliverable, item.issueAndAction, index + 1]
        );
      }

      db.run("COMMIT");
      saveDb(db);
      return Response.json({ message: "日報を保存しました。", reportId }, { status: 201 });
    } catch (error) {
      try { db.run("ROLLBACK"); } catch { /* 既に確定済みの場合 */ }
      throw error;
    }
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed: daily_reports.user_id")) {
      return Response.json({ error: "この社員・日付の日報はすでに登録されています。" }, { status: 409 });
    }
    console.error("日報の保存に失敗しました:", error);
    return Response.json({ error: "日報の保存に失敗しました。" }, { status: 500 });
  }
}
