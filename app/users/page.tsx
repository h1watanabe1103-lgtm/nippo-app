import Link from "next/link";
import AppNavigation from "@/components/app-navigation";
import { getDb } from "@/lib/db";
import UserManagement from "./user-management";

export const dynamic = "force-dynamic";

type UserRecord = { id: number; name: string };

export default async function UserManagementPage() {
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

  return (
    <main className="app-page min-h-screen bg-slate-50 px-4 py-8 text-slate-900 sm:px-6">
      <AppNavigation activePage="users" />
      <div className="mx-auto max-w-3xl">
        <header className="app-page-heading mb-6">
          <div>
            <p className="app-page-eyebrow">EMPLOYEE SETTINGS</p>
            <h1>名前の設定・管理</h1>
            <p className="mt-2 text-sm text-slate-600">日報・業務計画書で使用する氏名を登録・変更できます。</p>
          </div>
          <Link href="/" className="dashboard-back-link">← 日報一覧へ戻る</Link>
        </header>
        <section className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-semibold">利用上の注意</p>
          <p className="mt-1">
            この機能は名前の登録・変更であり、ログイン認証ではありません。
            現在のアプリでは、利用者を選択するだけで他の利用者による閲覧・編集を防ぐことはできません。
          </p>
        </section>
        <UserManagement users={users} />
        <p className="mt-6 text-xs leading-6 text-slate-500">
          名前を変更しても社員IDは変わらないため、これまでの日報・業務計画書は同じ利用者に紐づいたままです。
          過去データを保護するため、登録済みの社員を削除する機能は設けていません。
        </p>
      </div>
    </main>
  );
}
