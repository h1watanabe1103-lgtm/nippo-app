import { getDb, DEMO_EMPLOYEE_NAMES } from "@/lib/db";
import type { BusinessPlanUser } from "@/types/business-plan";
import BusinessPlanForm from "./plan-form";

export const dynamic = "force-dynamic";

type SearchParams = {
  date?: string;
  userId?: string;
};

export default async function BusinessPlanPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const db = await getDb();
  const statement = db.prepare(
    `SELECT id, name FROM users WHERE name IN (${DEMO_EMPLOYEE_NAMES.map(() => "?").join(",")}) ORDER BY id`
  );
  const users: BusinessPlanUser[] = [];
  try {
    statement.bind([...DEMO_EMPLOYEE_NAMES]);
    while (statement.step()) {
      const row = statement.getAsObject() as Record<string, unknown>;
      users.push({ id: Number(row.id), name: String(row.name) });
    }
  } finally {
    statement.free();
  }

  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  const initialDate = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : today;
  const requestedUserId = Number(params.userId);
  const initialUserId = users.some((user) => user.id === requestedUserId)
    ? requestedUserId
    : users[0]?.id;

  return <BusinessPlanForm users={users} initialDate={initialDate} initialUserId={initialUserId} />;
}
