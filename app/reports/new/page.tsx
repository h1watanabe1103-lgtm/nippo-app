import { getDb } from "@/lib/db";
import { WORK_CATEGORIES, type UserOption } from "@/types/daily-report";
import DailyReportForm from "./report-form";

export const dynamic = "force-dynamic";

type SearchParams = {
  date?: string;
  userId?: string;
  copyFrom?: string;
};

export default async function NewDailyReportPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const db = await getDb();
  const statement = db.prepare("SELECT id, name FROM users ORDER BY id");
  const users: UserOption[] = [];
  try {
    while (statement.step()) {
      const row = statement.getAsObject() as Record<string, unknown>;
      users.push({ id: Number(row.id), name: String(row.name) });
    }
  } finally {
    statement.free();
  }

  const copyFrom = params.copyFrom && /^\d{4}-\d{2}-\d{2}$/.test(params.copyFrom)
    ? params.copyFrom
    : undefined;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  const initialDate = copyFrom
    ? today
    : params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)
      ? params.date
      : today;
  const requestedUserId = Number(params.userId);
  const initialUserId = users.some((user) => user.id === requestedUserId)
    ? requestedUserId
    : users[0]?.id;

  const initialCategories: string[] = [...WORK_CATEGORIES];
  if (initialUserId !== undefined) {
    const categoryStatement = db.prepare(
      "SELECT name FROM user_work_categories WHERE user_id = ? ORDER BY id"
    );
    try {
      categoryStatement.bind([initialUserId]);
      while (categoryStatement.step()) {
        const row = categoryStatement.getAsObject() as Record<string, unknown>;
        const name = String(row.name ?? "");
        if (name && !initialCategories.includes(name)) initialCategories.push(name);
      }
    } finally {
      categoryStatement.free();
    }
  }

  return (
    <DailyReportForm
      users={users}
      initialDate={initialDate}
      initialUserId={initialUserId}
      initialCategories={initialCategories}
      copyFrom={copyFrom}
    />
  );
}
