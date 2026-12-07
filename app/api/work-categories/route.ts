import { getDb, saveDb } from "@/lib/db";
import { WORK_CATEGORIES } from "@/types/daily-report";

export const runtime = "nodejs";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidUserId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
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

export async function GET(request: Request) {
  const userIdText = new URL(request.url).searchParams.get("userId") ?? "";
  const userId = Number(userIdText);
  if (!/^\d+$/.test(userIdText) || !Number.isSafeInteger(userId) || userId <= 0) {
    return Response.json({ error: "社員の指定が正しくありません。" }, { status: 400 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }

    const categories: string[] = [...WORK_CATEGORIES];
    const statement = db.prepare(
      "SELECT name FROM user_work_categories WHERE user_id = ? ORDER BY id"
    );
    try {
      statement.bind([userId]);
      while (statement.step()) {
        const row = statement.getAsObject() as Record<string, unknown>;
        const name = String(row.name ?? "");
        if (name && !categories.includes(name)) categories.push(name);
      }
    } finally {
      statement.free();
    }

    return Response.json({ categories });
  } catch (error) {
    console.error("作業分類の取得に失敗しました:", error);
    return Response.json({ error: "作業分類を取得できませんでした。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }

  if (!isRecord(body) || !isValidUserId(body.userId) || typeof body.name !== "string") {
    return Response.json({ error: "入力データの形式が正しくありません。" }, { status: 400 });
  }

  const name = body.name.trim();
  if (!name) return Response.json({ error: "作業分類を入力してください。" }, { status: 400 });
  if ([...name].length > 30) {
    return Response.json({ error: "作業分類は30文字以内で入力してください。" }, { status: 400 });
  }
  if (/[\u0000-\u001F\u007F]/u.test(name)) {
    return Response.json({ error: "作業分類に改行や制御文字は使用できません。" }, { status: 400 });
  }
  if (WORK_CATEGORIES.some((category) => category.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    return Response.json({ error: "この作業分類は標準分類に登録済みです。" }, { status: 409 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, body.userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }

    const duplicate = db.prepare(
      "SELECT id FROM user_work_categories WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1"
    );
    let alreadyExists = false;
    try {
      duplicate.bind([body.userId, name]);
      alreadyExists = duplicate.step();
    } finally {
      duplicate.free();
    }
    if (alreadyExists) {
      return Response.json({ error: "この社員には同じ作業分類が既に登録されています。" }, { status: 409 });
    }

    db.run("INSERT INTO user_work_categories (user_id, name) VALUES (?, ?)", [body.userId, name]);
    saveDb(db);
    return Response.json({ category: name }, { status: 201 });
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed: user_work_categories.user_id")) {
      return Response.json({ error: "この社員には同じ作業分類が既に登録されています。" }, { status: 409 });
    }
    console.error("作業分類の登録に失敗しました:", error);
    return Response.json({ error: "作業分類を登録できませんでした。" }, { status: 500 });
  }
}
