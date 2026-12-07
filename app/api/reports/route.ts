import { getDb, saveDb } from "@/lib/db";
import { validateDailyReport } from "@/lib/report-calculations";
import { WORK_CATEGORIES, type DailyReportInput, type WorkRow } from "@/types/daily-report";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDailyReportInput(value: unknown): value is DailyReportInput {
  if (!isRecord(value) ||
      typeof value.targetDate !== "string" ||
      typeof value.userId !== "number" ||
      typeof value.reflection !== "string" ||
      typeof value.earlyMinutes !== "number" ||
      typeof value.overtimeMinutes !== "number" ||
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
    typeof item.isCompleted === "boolean" &&
    typeof item.issueAndAction === "string"
  );
}

/**
 * 指定した社員・日付の日報を取得します。
 * 日報が未登録の場合は report:null を返します。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const targetDate = params.get("targetDate") ?? "";
  const userIdText = params.get("userId") ?? "";
  const userId = Number(userIdText);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate) ||
      !/^\d+$/.test(userIdText) ||
      !Number.isInteger(userId) ||
      userId <= 0) {
    return Response.json({ error: "日付または社員の指定が正しくありません。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    const reportStatement = db.prepare(
      `SELECT id, user_id, target_date, reflection, early_minutes, overtime_minutes,
              late_early_out_minutes, report_status,
              (SELECT COUNT(*) FROM report_items WHERE daily_report_id = daily_reports.id) AS report_item_count
       FROM daily_reports
       WHERE user_id = ? AND target_date = ?`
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

    if (!report) return Response.json({ report: null });

    // 業務計画書だけが保存されている日付は、作業日報の編集対象として扱いません。
    const hasDailyReport =
      ["saved", "submitted"].includes(String(report.report_status)) ||
      Number(report.report_item_count ?? 0) > 0 ||
      String(report.reflection ?? "") !== "" ||
      Number(report.early_minutes ?? 0) !== 0 ||
      Number(report.overtime_minutes ?? 0) !== 0 ||
      Number(report.late_early_out_minutes ?? 0) !== 0;
    if (!hasDailyReport) return Response.json({ report: null });

    const reportId = Number(report.id);
    const itemStatement = db.prepare(
`SELECT id, start_time, end_time, category, content, is_completed, deliverable, issue_and_action
       FROM report_items
       WHERE daily_report_id = ?
       ORDER BY sort_order, id`
    );

    const items: WorkRow[] = [];
    try {
      itemStatement.bind([reportId]);
      while (itemStatement.step()) {
        const item = itemStatement.getAsObject() as Record<string, unknown>;
        items.push({
          id: `saved-${String(item.id)}`,
          startTime: String(item.start_time ?? ""),
          endTime: String(item.end_time ?? ""),
          category: String(item.category ?? "その他") as WorkRow["category"],
          content: String(item.content ?? ""),
          deliverable: String(item.deliverable ?? ""),
          isCompleted: Number(item.is_completed) === 1,
          issueAndAction: String(item.issue_and_action ?? ""),
        });
      }
    } finally {
      itemStatement.free();
    }

    return Response.json({
      report: {
        reportId,
        targetDate: String(report.target_date),
        userId: Number(report.user_id),
        reflection: String(report.reflection ?? ""),
        earlyMinutes: Number(report.early_minutes ?? 0),
        overtimeMinutes: Number(report.overtime_minutes ?? 0),
        lateEarlyOutMinutes: Number(report.late_early_out_minutes ?? 0),
        items,
      },
    });
  } catch (error) {
    console.error("日報の取得に失敗しました:", error);
    return Response.json({ error: "日報の読み込みに失敗しました。" }, { status: 500 });
  }
}

/**
 * 同じ社員・日付の日報があれば更新し、なければ新規登録します。
 * 既存の日報IDを維持するため、関連する業務計画書データは残ります。
 */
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
  const createOnly = isRecord(body) && body.createOnly === true;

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

    // 標準分類と、選択中の社員に登録された分類だけを保存できます。
    const allowedCategories = new Set<string>(WORK_CATEGORIES);
    const categoryStatement = db.prepare(
      "SELECT name FROM user_work_categories WHERE user_id = ?"
    );
    try {
      categoryStatement.bind([body.userId]);
      while (categoryStatement.step()) {
        const row = categoryStatement.getAsObject() as Record<string, unknown>;
        allowedCategories.add(String(row.name ?? ""));
      }
    } finally {
      categoryStatement.free();
    }
    const invalidCategoryIndex = body.items.findIndex(
      (item) => !allowedCategories.has(item.category)
    );
    if (invalidCategoryIndex >= 0) {
      return Response.json({
        error: `${invalidCategoryIndex + 1}行目：選択中の社員に登録されていない作業分類です。`,
      }, { status: 400 });
    }

    db.run("BEGIN TRANSACTION");
    try {
      const duplicate = db.prepare(
        "SELECT id FROM daily_reports WHERE user_id = ? AND target_date = ?"
      );
      let reportId = 0;
      try {
        duplicate.bind([body.userId, body.targetDate]);
        if (duplicate.step()) {
          reportId = Number((duplicate.getAsObject() as { id: number }).id);
        }
      } finally {
        duplicate.free();
      }

      const mode = reportId > 0 ? "updated" : "created";
      if (reportId > 0) {
        if (createOnly) {
          throw new Error("DUPLICATE_TARGET_EXISTS");
        }
        db.run(
          `UPDATE daily_reports
           SET reflection = ?, early_minutes = ?, overtime_minutes = ?,
               late_early_out_minutes = ?, report_status = 'saved',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [body.reflection, body.earlyMinutes, body.overtimeMinutes, body.lateEarlyOutMinutes, reportId]
        );
        db.run("DELETE FROM report_items WHERE daily_report_id = ?", [reportId]);
      } else {
        db.run(
          `INSERT INTO daily_reports
            (user_id, target_date, submit_date, reflection, early_minutes, overtime_minutes,
             late_early_out_minutes, report_status, plan_status)
           VALUES (?, ?, NULL, ?, ?, ?, ?, 'saved', 'draft')`,
          [body.userId, body.targetDate, body.reflection, body.earlyMinutes, body.overtimeMinutes,
            body.lateEarlyOutMinutes]
        );

        const idResult = db.exec("SELECT last_insert_rowid()");
        reportId = Number(idResult[0]?.values[0]?.[0]);
        if (!Number.isInteger(reportId) || reportId <= 0) {
          throw new Error("日報IDを取得できませんでした。");
        }
      }

      for (const [index, item] of body.items.entries()) {
        db.run(
          `INSERT INTO report_items
            (daily_report_id, start_time, end_time, category, content, is_completed, deliverable, issue_and_action, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [reportId, item.startTime, item.endTime, item.category, item.content,
            item.isCompleted ? 1 : 0, item.deliverable, item.issueAndAction, index + 1]
        );
      }

      db.run("COMMIT");
      saveDb(db);
      return Response.json({
        message: mode === "updated" ? "既存の日報を更新しました。" : "日報を保存しました。",
        reportId,
        mode,
      }, { status: mode === "updated" ? 200 : 201 });
    } catch (error) {
      try { db.run("ROLLBACK"); } catch { /* 既に確定済みの場合 */ }
      throw error;
    }
  } catch (error) {
    if (error instanceof Error && error.message === "DUPLICATE_TARGET_EXISTS") {
      return Response.json(
        { error: "この日付には既存の日報または業務計画書があります。別の日付を選択してください。" },
        { status: 409 }
      );
    }
    if (String(error).includes("UNIQUE constraint failed: daily_reports.user_id")) {
      return Response.json({ error: "この社員・日付の日報を同時に保存できませんでした。再度保存してください。" }, { status: 409 });
    }
    console.error("日報の保存に失敗しました:", error);
    return Response.json({ error: "日報の保存に失敗しました。" }, { status: 500 });
  }
}
