import { getDb, saveDb } from "@/lib/db";

export const runtime = "nodejs";

type UserRecord = { id: number; name: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateName(value: unknown): { name?: string; error?: string } {
  if (typeof value !== "string") return { error: "氏名を入力してください。" };
  const name = value.trim();
  if (!name) return { error: "氏名を入力してください。" };
  if ([...name].length > 50) return { error: "氏名は50文字以内で入力してください。" };
  if (/[\u0000-\u001F\u007F]/u.test(name)) {
    return { error: "氏名に改行や制御文字は使用できません。" };
  }
  return { name };
}

function findDuplicate(
  db: Awaited<ReturnType<typeof getDb>>,
  name: string,
  exceptId?: number
): boolean {
  const statement = db.prepare(
    exceptId === undefined
      ? "SELECT id FROM users WHERE name = ? COLLATE NOCASE LIMIT 1"
      : "SELECT id FROM users WHERE name = ? COLLATE NOCASE AND id <> ? LIMIT 1"
  );
  try {
    statement.bind(exceptId === undefined ? [name] : [name, exceptId]);
    return statement.step();
  } finally {
    statement.free();
  }
}

export async function GET() {
  try {
    const db = await getDb();
    const statement = db.prepare("SELECT id, name FROM users ORDER BY id");
    const users: UserRecord[] = [];
    try {
      while (statement.step()) {
        const row = statement.getAsObject() as Record<string, unknown>;
        users.push({ id: Number(row.id), name: String(row.name ?? "") });
      }
    } finally {
      statement.free();
    }
    return Response.json({ users });
  } catch (error) {
    console.error("社員情報の取得に失敗しました:", error);
    return Response.json({ error: "社員情報を取得できませんでした。" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }
  if (!isRecord(body)) {
    return Response.json({ error: "入力データの形式が正しくありません。" }, { status: 400 });
  }
  const validation = validateName(body.name);
  const name = validation.name;
  if (!name) return Response.json({ error: validation.error }, { status: 400 });

  try {
    const db = await getDb();
    if (findDuplicate(db, name)) {
      return Response.json({ error: "同じ名前が既に登録されています。" }, { status: 409 });
    }
    db.run("INSERT INTO users (name) VALUES (?)", [name]);
    const id = Number(db.exec("SELECT last_insert_rowid() AS id")[0]?.values[0]?.[0]);
    if (!Number.isInteger(id) || id <= 0) throw new Error("登録した社員IDを取得できませんでした。");
    saveDb(db);
    return Response.json({ user: { id, name } satisfies UserRecord }, { status: 201 });
  } catch (error) {
    console.error("社員情報の登録に失敗しました:", error);
    return Response.json({ error: "社員情報を登録できませんでした。" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "送信データを読み取れませんでした。" }, { status: 400 });
  }
  if (!isRecord(body) || typeof body.id !== "number" ||
      !Number.isSafeInteger(body.id) || body.id <= 0) {
    return Response.json({ error: "社員の指定が正しくありません。" }, { status: 400 });
  }
  const userId = body.id;
  const validation = validateName(body.name);
  const name = validation.name;
  if (!name) return Response.json({ error: validation.error }, { status: 400 });

  try {
    const db = await getDb();
    const userStatement = db.prepare("SELECT id FROM users WHERE id = ? LIMIT 1");
    let exists = false;
    try {
      userStatement.bind([userId]);
      exists = userStatement.step();
    } finally {
      userStatement.free();
    }
    if (!exists) {
      return Response.json({ error: "指定された社員が見つかりません。" }, { status: 404 });
    }
    if (findDuplicate(db, name, userId)) {
      return Response.json({ error: "同じ名前が既に登録されています。" }, { status: 409 });
    }
    db.run("UPDATE users SET name = ? WHERE id = ?", [name, userId]);
    saveDb(db);
    return Response.json({ user: { id: userId, name } satisfies UserRecord });
  } catch (error) {
    console.error("社員名の変更に失敗しました:", error);
    return Response.json({ error: "社員名を変更できませんでした。" }, { status: 500 });
  }
}
