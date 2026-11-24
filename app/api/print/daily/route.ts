import { getDb } from "@/lib/db";
import { validateDailyReport } from "@/lib/report-calculations";
import { createDailyReportExcel } from "@/lib/excel-print";
import type { DailyReportInput } from "@/types/daily-report";

export const runtime = "nodejs";

function isDailyReportInput(value: unknown): value is DailyReportInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  return typeof body.targetDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(body.targetDate) &&
    typeof body.userId === "number" &&
    typeof body.reflection === "string" &&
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

    const file = await createDailyReportExcel(body, userName);
    const dateCode = body.targetDate.slice(5).replace("-", "");
    const filename = `${dateCode}日報${safeFilenamePart(userName)}.xlsx`;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("日報Excelの作成に失敗しました:", error);
    return Response.json({
      error: "原紙Excelを作成できませんでした。テンプレートファイルの配置を確認してください。",
    }, { status: 500 });
  }
}
