"use client";

import Link from "next/link";

type ActivePage = "list" | "report" | "plan" | "tasks" | "users";

export default function AppNavigation({
  activePage,
  userId,
}: {
  activePage: ActivePage;
  userId?: number;
}) {
  const userQuery = userId && userId > 0 ? `?userId=${userId}` : "";

  const links: Array<{ href: string; label: string; page: ActivePage }> = [
    { href: `/${userQuery}`, label: "日報一覧", page: "list" },
    { href: `/reports/new${userQuery}`, label: "日報入力", page: "report" },
    { href: `/tasks${userQuery}`, label: "作業登録", page: "tasks" },
    { href: `/plans${userQuery}`, label: "業務計画書", page: "plan" },
    { href: "/users", label: "名前管理", page: "users" },
  ];

  return (
    <nav className="app-navigation no-print" aria-label="メインナビゲーション">
      <Link href={`/${userQuery}`} className="app-brand" aria-label="社内日報トップ">
        <span className="app-brand-mark" aria-hidden="true">日</span>
        <span className="app-brand-copy">
          <strong>社内日報</strong>
          <small>DAILY REPORT WORKSPACE</small>
        </span>
      </Link>
      <div className="app-nav-links">
        {links.map((link) => (
          <Link
            key={link.page}
            href={link.href}
            className={`app-nav-link${activePage === link.page ? " is-active" : ""}`}
            aria-current={activePage === link.page ? "page" : undefined}
          >
            {link.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
