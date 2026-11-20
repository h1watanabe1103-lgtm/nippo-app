import { getDb } from "@/lib/db";
import { getNextJapaneseBusinessDay } from "@/lib/japanese-business-day";
import type { BusinessPlanUser } from "@/types/business-plan";
import BusinessPlanForm from "./plan-form";

export const dynamic = "force-dynamic";

export default async function BusinessPlanPage() {
  const db = await getDb();
  const result = db.exec("SELECT id, name FROM users ORDER BY id");
  const users: BusinessPlanUser[] = (result[0]?.values ?? []).map((row) => ({
    id: Number(row[0]),
    name: String(row[1]),
  }));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  const initialDate = getNextJapaneseBusinessDay(today);

  return <BusinessPlanForm users={users} initialDate={initialDate} />;
}
