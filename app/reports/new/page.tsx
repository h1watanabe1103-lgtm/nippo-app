import { getDb, DEMO_EMPLOYEE_NAMES } from "@/lib/db";
import type { UserOption } from "@/types/daily-report";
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
  const statement = db.prepare(
    `SELECT id, name FROM users WHERE name IN (${DEMO_EMPLOYEE_NAMES.map(() => "?").join(",")}) ORDER BY id`
  );
  const users: UserOption[] = [];
  try {
    statement.bind([...DEMO_EMPLOYEE_NAMES]);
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

  return (
    <DailyReportForm
      users={users}
      initialDate={initialDate}
      initialUserId={initialUserId}
      copyFrom={copyFrom}
    />
  );
}
