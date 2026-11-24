import { getDb } from "@/lib/db";
import type { UserOption } from "@/types/daily-report";
import DailyReportForm from "./report-form";

export const dynamic = "force-dynamic";

type SearchParams = {
  date?: string;
  userId?: string;
};

export default async function NewDailyReportPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const db = await getDb();
  const result = db.exec("SELECT id, name FROM users ORDER BY id");
  const users: UserOption[] = (result[0]?.values ?? []).map((row) => ({
    id: Number(row[0]),
    name: String(row[1]),
  }));

  const initialDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date)
    ? params.date
    : undefined;
  const requestedUserId = Number(params.userId);
  const initialUserId = users.some((user) => user.id === requestedUserId)
    ? requestedUserId
    : undefined;

  return (
    <DailyReportForm
      users={users}
      initialDate={initialDate}
      initialUserId={initialUserId}
    />
  );
}
