import Link from "next/link";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type ReportRow = {
  id: number;
  userId: number;
  userName: string;
  targetDate: string;
  reportStatus: string;
  planStatus: string;
  reflection: string;
};

export default async function DailyReportListPage() {
  const db = await getDb();
  const statement = db.prepare(`
    SELECT dr.id, dr.user_id AS userId, u.name AS userName, dr.target_date AS targetDate,
           dr.report_status AS reportStatus, dr.plan_status AS planStatus, dr.reflection
    FROM daily_reports dr
    JOIN users u ON u.id = dr.user_id
    ORDER BY dr.target_date DESC, dr.id DESC
  `);

  const reports: ReportRow[] = [];
  try {
    while (statement.step()) reports.push(statement.getAsObject() as ReportRow);
  } finally {
    statement.free();
  }

  return (
    <main className="min-h-screen bg-slate-50 p-6 text-slate-900 sm:p-8">
      <div className="mx-auto max-w-5xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold">社内日報・業務計画システム</h1>
            <p className="text-sm text-slate-500">日報一覧</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link href="/plans" className="rounded-lg border border-emerald-700 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-800">
              業務計画書を作成
            </Link>
            <Link href="/reports/new" className="rounded-lg bg-slate-900 px-4 py-2 text-sm text-white">
              ＋ 新規日報作成
            </Link>
          </div>
        </header>
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-100">
              <tr><th className="p-4">対象日</th><th className="p-4">氏名</th><th className="p-4">状態</th><th className="p-4">所感</th><th className="p-4">操作</th></tr>
            </thead>
            <tbody className="divide-y">
              {reports.length === 0 ? (
                <tr><td colSpan={5} className="p-8 text-center text-slate-500">日報はまだありません。</td></tr>
              ) : reports.map((report) => (
                <tr key={report.id}>
                  <td className="p-4">{report.targetDate}</td>
                  <td className="p-4">{report.userName}</td>
                  <td className="p-4">{report.reportStatus === "submitted" ? "日報提出済み" : report.planStatus === "saved" ? "計画保存済み" : "下書き"}</td>
                  <td className="max-w-sm truncate p-4">{report.reflection}</td>
                  <td className="p-4">
                    <Link
                      href={`/reports/new?date=${encodeURIComponent(report.targetDate)}&userId=${report.userId}`}
                      className="font-semibold text-blue-700 hover:underline"
                    >
                      編集・印刷
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </main>
  );
}
