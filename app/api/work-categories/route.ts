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
    const customCategories: Array<{ name: string; usageCount: number }> = [];
    const statement = db.prepare(
      `SELECT
         uwc.name,
         (
           SELECT COUNT(*)
           FROM report_items ri
           INNER JOIN daily_reports dr ON dr.id = ri.daily_report_id
           WHERE dr.user_id = uwc.user_id AND ri.category = uwc.name
         ) + (
           SELECT COUNT(*)
           FROM saved_work_items swi
           WHERE swi.user_id = uwc.user_id AND swi.category = uwc.name
         ) AS usage_count
       FROM user_work_categories uwc
       WHERE uwc.user_id = ?
       ORDER BY uwc.id`
    );
    try {
      statement.bind([userId]);
      while (statement.step()) {
        const row = statement.getAsObject() as Record<string, unknown>;
        const name = String(row.name ?? "");
        if (!name) continue;
        if (!categories.includes(name)) categories.push(name);
        customCategories.push({
          name,
          usageCount: Number(row.usage_count ?? 0),
        });
      }
    } finally {
      statement.free();
    }

    return Response.json({ categories, customCategories });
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


/**
 * 社員ごとに追加された作業分類を削除します。
 * 標準分類と、保存済み日報または登録済み作業で使用中の分類は削除できません。
 */
export async function DELETE(request: Request) {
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
  if (!name) {
    return Response.json({ error: "削除する作業分類を指定してください。" }, { status: 400 });
  }
  if (WORK_CATEGORIES.some((category) => category.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    return Response.json({ error: "標準作業分類は削除できません。" }, { status: 403 });
  }

  try {
    const db = await getDb();
    if (!findUser(db, body.userId)) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }

    db.run("BEGIN TRANSACTION");
    try {
      const findCategory = db.prepare(
        "SELECT id FROM user_work_categories WHERE user_id = ? AND name = ? COLLATE NOCASE LIMIT 1"
      );
      let categoryId = 0;
      try {
        findCategory.bind([body.userId, name]);
        if (findCategory.step()) {
          categoryId = Number((findCategory.getAsObject() as Record<string, unknown>).id);
        }
      } finally {
        findCategory.free();
      }

      if (categoryId <= 0) {
        db.run("ROLLBACK");
        return Response.json({ error: "削除する作業分類が見つかりません。" }, { status: 404 });
      }

      const usageStatement = db.prepare(
        `SELECT COUNT(*) AS usage_count
         FROM (
           SELECT ri.id
           FROM report_items ri
           INNER JOIN daily_reports dr ON dr.id = ri.daily_report_id
           WHERE dr.user_id = ? AND ri.category = (
             SELECT name FROM user_work_categories WHERE id = ? AND user_id = ?
           )
           UNION ALL
           SELECT swi.id
           FROM saved_work_items swi
           WHERE swi.user_id = ? AND swi.category = (
             SELECT name FROM user_work_categories WHERE id = ? AND user_id = ?
           )
         )`
      );
      let usageCount = 0;
      try {
        usageStatement.bind([body.userId, categoryId, body.userId, body.userId, categoryId, body.userId]);
        if (usageStatement.step()) {
          usageCount = Number((usageStatement.getAsObject() as Record<string, unknown>).usage_count ?? 0);
        }
      } finally {
        usageStatement.free();
      }

      if (usageCount > 0) {
        db.run("ROLLBACK");
        return Response.json({
          error: "この作業分類は保存済みの日報または登録済み作業で使用中のため削除できません。該当する作業の分類を変更してから削除してください。",
          usageCount,
        }, { status: 409 });
      }

      db.run("DELETE FROM user_work_categories WHERE id = ? AND user_id = ?", [categoryId, body.userId]);
      db.run("COMMIT");
      saveDb(db);
      return Response.json({ category: name, message: "作業分類を削除しました。" });
    } catch (error) {
      try { db.run("ROLLBACK"); } catch { /* 既に確定済みの場合 */ }
      throw error;
    }
  } catch (error) {
    console.error("作業分類の削除に失敗しました:", error);
    return Response.json({ error: "作業分類を削除できませんでした。" }, { status: 500 });
  }
}
