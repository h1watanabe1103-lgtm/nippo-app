import { getDb, saveDb } from "@/lib/db";
import { WORK_CATEGORIES } from "@/types/daily-report";

export const runtime = "nodejs";

type SavedWorkInput = {
  userId: number;
  name: string;
  startTime: string;
  endTime: string;
  category: string;
  content: string;
  deliverable: string;
  isCompleted: boolean;
  issueAndAction: string;
};

type SavedWorkRecord = SavedWorkInput & { id: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function toMinutes(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours === 24 && minutes === 0) return 1440;
  if (hours > 23 || ![0, 15, 30, 45].includes(minutes)) return null;
  return hours * 60 + minutes;
}

function parseInput(value: unknown): SavedWorkInput | null {
  if (!isRecord(value) ||
      !isPositiveId(value.userId) ||
      typeof value.name !== "string" ||
      typeof value.startTime !== "string" ||
      typeof value.endTime !== "string" ||
      typeof value.category !== "string" ||
      typeof value.content !== "string" ||
      typeof value.deliverable !== "string" ||
      typeof value.isCompleted !== "boolean" ||
      typeof value.issueAndAction !== "string") return null;

  const name = value.name.trim();
  const startTime = value.startTime;
  const endTime = value.endTime;
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  if (!name || [...name].length > 60 ||
      /[\u0000-\u001F\u007F]/u.test(name) ||
      start === null || end === null ||
      start < 8 * 60 || start >= 24 * 60 ||
      end <= start || end > 24 * 60 ||
      !value.content.trim() || [...value.content].length > 2000 ||
      [...value.deliverable].length > 1000 ||
      [...value.issueAndAction].length > 2000) return null;

  return {
    userId: value.userId,
    name,
    startTime,
    endTime,
    category: value.category.trim(),
    content: value.content.trim(),
    deliverable: value.deliverable.trim(),
    isCompleted: value.isCompleted,
    issueAndAction: value.issueAndAction.trim(),
  };
}

function findUser(db: Awaited<ReturnType<typeof getDb>>, userId: number): boolean {
  const statement = db.prepare("SELECT id FROM users WHERE id = ? LIMIT 1");
  try {
    statement.bind([userId]);
    return statement.step();
  } finally {
    statement.free();
  }
}

function getAllowedCategories(db: Awaited<ReturnType<typeof getDb>>, userId: number): string[] {
  const categories: string[] = [...WORK_CATEGORIES];
  const statement = db.prepare(
    "SELECT name FROM user_work_categories WHERE user_id = ? ORDER BY id"
  );
  try {
    statement.bind([userId]);
    while (statement.step()) {
      const name = String((statement.getAsObject() as Record<string, unknown>).name ?? "");
      if (name && !categories.includes(name)) categories.push(name);
    }
  } finally {
    statement.free();
  }
  return categories;
}

function mapRecord(row: Record<string, unknown>): SavedWorkRecord {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    name: String(row.name ?? ""),
    startTime: String(row.start_time ?? ""),
    endTime: String(row.end_time ?? ""),
    category: String(row.category ?? ""),
    content: String(row.content ?? ""),
    deliverable: String(row.deliverable ?? ""),
    isCompleted: Number(row.is_completed) === 1,
    issueAndAction: String(row.issue_and_action ?? ""),
  };
}

function isCategoryAllowed(db: Awaited<ReturnType<typeof getDb>>, userId: number, category: string): boolean {
  return getAllowedCategories(db, userId).includes(category);
}

export async function GET(request: Request) {
  const userIdText = new URL(request.url).searchParams.get("userId") ?? "";
  const userId = Number(userIdText);
  if (!/^\d+$/.test(userIdText) || !isPositiveId(userId)) {
    return Response.json({ error: "社員の指定が正しくありません。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }

    const statement = db.prepare(
      `SELECT id, user_id, name, start_time, end_time, category, content,
              deliverable, is_completed, issue_and_action
       FROM saved_work_items
       WHERE user_id = ?
       ORDER BY name COLLATE NOCASE, id`
    );
    const items: SavedWorkRecord[] = [];
    try {
      statement.bind([userId]);
      while (statement.step()) {
        items.push(mapRecord(statement.getAsObject() as Record<string, unknown>));
      }
    } finally {
      statement.free();
    }

    return Response.json({ items, categories: getAllowedCategories(db, userId) });
  } catch (error) {
    console.error("登録済み作業の取得に失敗しました:", error);
    return Response.json({ error: "登録済み作業を取得できませんでした。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }

  const input = parseInput(body);
  if (!input) {
    return Response.json({ error: "登録名・時間・作業分類・作業内容を確認してください。時間は15分単位で入力してください。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, input.userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }
    if (!isCategoryAllowed(db, input.userId, input.category)) {
      return Response.json({ error: "選択した作業分類は、この社員に登録されていません。" }, { status: 400 });
    }

    db.run(
      `INSERT INTO saved_work_items
        (user_id, name, start_time, end_time, category, content, deliverable, is_completed, issue_and_action)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [input.userId, input.name, input.startTime, input.endTime, input.category,
        input.content, input.deliverable, input.isCompleted ? 1 : 0, input.issueAndAction]
    );
    const id = Number(db.exec("SELECT last_insert_rowid()")[0]?.values[0]?.[0]);
    saveDb(db);
    return Response.json({
      item: { id, ...input },
      message: "作業を登録しました。",
    }, { status: 201 });
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) {
      return Response.json({ error: "同じ登録名の作業が既にあります。登録名を変更してください。" }, { status: 409 });
    }
    console.error("作業の登録に失敗しました:", error);
    return Response.json({ error: "作業を登録できませんでした。" }, { status: 500 });
  }
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }

  if (!isRecord(body) || !isPositiveId(body.id)) {
    return Response.json({ error: "編集する作業を指定してください。" }, { status: 400 });
  }
  const input = parseInput(body);
  if (!input) {
    return Response.json({ error: "登録名・時間・作業分類・作業内容を確認してください。時間は15分単位で入力してください。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, input.userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }
    if (!isCategoryAllowed(db, input.userId, input.category)) {
      return Response.json({ error: "選択した作業分類は、この社員に登録されていません。" }, { status: 400 });
    }

    db.run(
      `UPDATE saved_work_items
       SET name = ?, start_time = ?, end_time = ?, category = ?, content = ?,
           deliverable = ?, is_completed = ?, issue_and_action = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND user_id = ?`,
      [input.name, input.startTime, input.endTime, input.category, input.content,
        input.deliverable, input.isCompleted ? 1 : 0, input.issueAndAction, body.id, input.userId]
    );
    const verify = db.prepare(
      `SELECT id, user_id, name, start_time, end_time, category, content,
              deliverable, is_completed, issue_and_action
       FROM saved_work_items WHERE id = ? AND user_id = ?`
    );
    let item: SavedWorkRecord | null = null;
    try {
      verify.bind([body.id, input.userId]);
      if (verify.step()) item = mapRecord(verify.getAsObject() as Record<string, unknown>);
    } finally {
      verify.free();
    }
    if (!item) return Response.json({ error: "編集する作業が見つかりません。" }, { status: 404 });

    saveDb(db);
    return Response.json({ item, message: "登録済み作業を更新しました。" });
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed")) {
      return Response.json({ error: "同じ登録名の作業が既にあります。登録名を変更してください。" }, { status: 409 });
    }
    console.error("登録済み作業の更新に失敗しました:", error);
    return Response.json({ error: "登録済み作業を更新できませんでした。" }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }
  if (!isRecord(body) || !isPositiveId(body.userId) || !isPositiveId(body.id)) {
    return Response.json({ error: "削除する作業の指定が正しくありません。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, body.userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }
    const statement = db.prepare("DELETE FROM saved_work_items WHERE id = ? AND user_id = ?");
    let deleted = false;
    try {
      statement.bind([body.id, body.userId]);
      statement.step();
      deleted = db.getRowsModified() > 0;
    } finally {
      statement.free();
    }
    if (!deleted) return Response.json({ error: "削除する作業が見つかりません。" }, { status: 404 });
    saveDb(db);
    return Response.json({ message: "登録済み作業を削除しました。" });
  } catch (error) {
    console.error("登録済み作業の削除に失敗しました:", error);
    return Response.json({ error: "登録済み作業を削除できませんでした。" }, { status: 500 });
  }
}
