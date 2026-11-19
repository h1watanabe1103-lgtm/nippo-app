import { getDb } from "@/lib/db";
import type { UserOption } from "@/types/daily-report";
import DailyReportForm from "./report-form";

export const dynamic = "force-dynamic";

export default async function NewDailyReportPage() {
  const db = await getDb();
  const result = db.exec("SELECT id, name FROM users ORDER BY id");
  const users: UserOption[] = (result[0]?.values ?? []).map((row) => ({
    id: Number(row[0]),
    name: String(row[1]),
  }));
  return <DailyReportForm users={users} />;
}
