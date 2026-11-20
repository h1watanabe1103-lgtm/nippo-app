import { getDb } from "@/lib/db";
import { validateBusinessPlan } from "@/lib/business-plan";
import { createBusinessPlanExcel } from "@/lib/excel-print";
import type { BusinessPlanInput } from "@/types/business-plan";

export const runtime = "nodejs";

function isBusinessPlanInput(value: unknown): value is BusinessPlanInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (typeof body.targetDate !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(body.targetDate) ||
      typeof body.userId !== "number" ||
      typeof body.proposalCount !== "number" ||
      typeof body.resultCheckCount !== "number" ||
      typeof body.priorityResponse !== "string" ||
      !body.slots || typeof body.slots !== "object" || Array.isArray(body.slots)) return false;

  const slots = body.slots as Record<string, unknown>;
  return ([1, 2, 3] as const).every((id) => Array.isArray(slots[id]) &&
    (slots[id] as unknown[]).every((task) => {
      if (!task || typeof task !== "object" || Array.isArray(task)) return false;
      const row = task as Record<string, unknown>;
      return typeof row.id === "string" &&
        typeof row.category === "string" &&
        typeof row.taskName === "string" &&
        (row.estimatedMinutes === null || typeof row.estimatedMinutes === "number") &&
        typeof row.deadline === "string" &&
        typeof row.remarks === "string";
    }));
}

function safeFilenamePart(value: string): string {
  return value.replace(/[\\\\/:*?"<>|]/g, "").replace(/\\s+/g, "");
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }
  if (!isBusinessPlanInput(body)) {
    return Response.json({ error: "業務計画データの形式が正しくありません。" }, { status: 400 });
  }
  const errors = validateBusinessPlan(body);
  if (errors.length) return Response.json({ errors }, { status: 400 });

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

    const file = await createBusinessPlanExcel(body, userName);
    const dateCode = body.targetDate.slice(5).replace("-", "");
    const filename = `${dateCode}業務計画書${safeFilenamePart(userName)}.xlsx`;
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("業務計画書Excelの作成に失敗しました:", error);
    return Response.json({
      error: "原紙Excelを作成できませんでした。テンプレートファイルの配置を確認してください。",
    }, { status: 500 });
  }
}
