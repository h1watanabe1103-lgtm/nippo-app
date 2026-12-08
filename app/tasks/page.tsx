import { getDb } from "@/lib/db";
import type { UserOption } from "@/types/daily-report";
import SavedWorkManager from "./saved-work-manager";

export const dynamic = "force-dynamic";

type SearchParams = {
  userId?: string;
};

export default async function SavedWorkPage({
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

  const requestedUserId = Number(params.userId);
  const initialUserId = users.some((user) => user.id === requestedUserId)
    ? requestedUserId
    : users[0]?.id;

  return <SavedWorkManager users={users} initialUserId={initialUserId} />;
}
