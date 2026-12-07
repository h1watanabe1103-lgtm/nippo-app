import Link from "next/link";
import AppNavigation from "@/components/app-navigation";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type SearchParams = {
  userId?: string;
};

type Employee = {
  id: number;
  name: string;
};

type ReportRow = {
  targetDate: string;
  hasDailyReport: number;
  hasBusinessPlan: number;
  reflection: string;
};

export default async function DailyReportListPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const db = await getDb();
  const employeesStatement = db.prepare("SELECT id, name FROM users ORDER BY id");
  const employees: Employee[] = [];
  try {
    while (employeesStatement.step()) {
      const row = employeesStatement.getAsObject() as Record<string, unknown>;
      employees.push({ id: Number(row.id), name: String(row.name) });
    }
  } finally {
    employeesStatement.free();
  }

  const requestedUserId = Number(params.userId);
  const selectedUser = employees.find((employee) => employee.id === requestedUserId) ?? employees[0];
  const reports: ReportRow[] = [];

  if (selectedUser) {
    const statement = db.prepare(`
      SELECT
        dr.target_date AS targetDate,
        CASE
          WHEN dr.report_status IN ('saved', 'submitted')
            OR EXISTS (SELECT 1 FROM report_items ri WHERE ri.daily_report_id = dr.id)
            OR COALESCE(dr.reflection, '') <> ''
            OR COALESCE(dr.late_early_out_minutes, 0) <> 0
          THEN 1 ELSE 0
        END AS hasDailyReport,
        CASE WHEN dr.plan_status = 'saved' THEN 1 ELSE 0 END AS hasBusinessPlan,
        COALESCE(dr.reflection, '') AS reflection
      FROM daily_reports dr
      WHERE dr.user_id = ?
      ORDER BY dr.target_date DESC, dr.id DESC
    `);
    try {
      statement.bind([selectedUser.id]);
      while (statement.step()) reports.push(statement.getAsObject() as ReportRow);
    } finally {
      statement.free();
    }
  }

  const userQuery = selectedUser ? `?userId=${selectedUser.id}` : "";

  return (
    <main className="app-page min-h-screen bg-slate-50 p-6 text-slate-900 sm:p-8">
      <AppNavigation activePage="list" userId={selectedUser?.id} />
      <div className="mx-auto max-w-6xl">
        <header className="mb-6">
          <p className="app-page-eyebrow">REPORT MANAGEMENT</p>
          <h1>日報・業務計画書一覧</h1>
          <p className="mt-2 text-sm text-slate-500">社員ごとの提出状況を確認し、日報や業務計画書を作成できます。</p>
        </header>

        <section className="mb-6 rounded-xl border bg-white p-5">
          <h2 className="mb-4">表示する社員</h2>
          <form action="/" method="get" className="flex flex-wrap items-end gap-3">
            <label className="min-w-56 flex-1 text-sm font-semibold">
              利用する社員を選択
              <select name="userId" defaultValue={selectedUser?.id ?? ""} required
                className="mt-1 block w-full rounded-lg border bg-white p-2.5 font-normal">
                {employees.map((employee) => (
                  <option key={employee.id} value={employee.id}>{employee.name}</option>
                ))}
              </select>
            </label>
            <button type="submit" className="rounded-lg bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white">
              この社員の日報を表示
            </button>
          </form>
          {selectedUser && (
            <p className="mt-3 text-sm text-slate-600">
              表示中：<span className="font-semibold text-slate-900">{selectedUser.name}</span> の日報・業務計画書
            </p>
          )}
          <p className="mt-1 text-xs text-slate-500">
            名前の追加・変更は「名前の設定・管理」から行えます。現在はログイン認証や社員ごとのアクセス制限はありません。
          </p>
        </section>

        {selectedUser && (
          <section className="home-create-section mb-6 rounded-xl border bg-white p-5" aria-labelledby="home-create-title">
            <div className="home-create-heading">
              <div>
                <p className="app-page-eyebrow">QUICK ACTIONS</p>
                <h2 id="home-create-title">新しく作成する</h2>
                <p className="mt-1 text-sm text-slate-500">
                  {selectedUser.name} さんの書類を作成します。作りたいものを選択してください。
                </p>
              </div>
              <span className="home-create-target">作成対象：{selectedUser.name}</span>
            </div>

            <div className="home-create-grid">
              <Link href={`/reports/new${userQuery}`} className="home-create-card">
                <span className="home-create-icon" aria-hidden="true">日</span>
                <span className="home-create-copy">
                  <span className="home-create-label">DAILY REPORT</span>
                  <strong>作業日報を作成</strong>
                  <span className="home-create-description">その日の作業時間や作業内容を記録します。</span>
                </span>
                <span className="home-create-arrow" aria-hidden="true">→</span>
              </Link>

              <Link href={`/plans${userQuery}`} className="home-create-card">
                <span className="home-create-icon" aria-hidden="true">予</span>
                <span className="home-create-copy">
                  <span className="home-create-label">BUSINESS PLAN</span>
                  <strong>業務計画書を作成</strong>
                  <span className="home-create-description">これから行う業務や予定を登録します。</span>
                </span>
                <span className="home-create-arrow" aria-hidden="true">→</span>
              </Link>
            </div>
          </section>
        )}

        <section className="overflow-x-auto rounded-xl border bg-white">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-slate-100">
              <tr>
                <th className="p-4">日付</th>
                <th className="p-4">作業日報</th>
                <th className="p-4">業務計画書</th>
                <th className="p-4">所感</th>
                <th className="p-4">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {!selectedUser || reports.length === 0 ? (
                <tr><td colSpan={5} className="p-8 text-center text-slate-500">この社員の日報・業務計画書はまだありません。</td></tr>
              ) : reports.map((report) => (
                <tr key={report.targetDate}>
                  <td className="whitespace-nowrap p-4 font-semibold">{report.targetDate}</td>
                  <td className="p-4">
                    <span className={report.hasDailyReport ? "font-semibold text-emerald-700" : "text-slate-400"}>
                      {report.hasDailyReport ? "保存済み" : "未作成"}
                    </span>
                    <div className="mt-1">
                      <Link href={`/reports/new?date=${encodeURIComponent(report.targetDate)}&userId=${selectedUser.id}`}
                        className="text-blue-700 hover:underline">
                        {report.hasDailyReport ? "開いて編集" : "作成する"}
                      </Link>
                    </div>
                  </td>
                  <td className="p-4">
                    <span className={report.hasBusinessPlan ? "font-semibold text-emerald-700" : "text-slate-400"}>
                      {report.hasBusinessPlan ? "保存済み" : "未作成"}
                    </span>
                    <div className="mt-1">
                      <Link href={`/plans?date=${encodeURIComponent(report.targetDate)}&userId=${selectedUser.id}`}
                        className="text-blue-700 hover:underline">
                        {report.hasBusinessPlan ? "開いて編集" : "作成する"}
                      </Link>
                    </div>
                  </td>
                  <td className="max-w-xs truncate p-4 text-slate-600">{report.reflection}</td>
                  <td className="p-4">
                    <div className="flex flex-col items-start gap-2">
                      <a href={`/api/print/report?date=${encodeURIComponent(report.targetDate)}&userId=${selectedUser.id}`}
                        className="font-semibold text-blue-700 hover:underline">
                        2シートをExcel出力
                      </a>
                      {report.hasDailyReport && (
                        <Link href={`/reports/new?copyFrom=${encodeURIComponent(report.targetDate)}&userId=${selectedUser.id}`}
                          className="font-semibold text-emerald-700 hover:underline">
                          複製して新しい日報を作成
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>
    </main>
  );
}
