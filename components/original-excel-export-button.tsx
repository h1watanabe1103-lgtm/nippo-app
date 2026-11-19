"use client";

import { useState } from "react";
import type { DailyReportInput } from "@/types/daily-report";
import type { BusinessPlanInput } from "@/types/business-plan";

type Props =
  | { kind: "daily"; payload: DailyReportInput; userName: string }
  | { kind: "plan"; payload: BusinessPlanInput; userName: string };

export default function OriginalExcelExportButton(props: Props) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function exportWorkbook() {
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/print-template", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(props),
      });
      if (!response.ok) {
        const result = await response.json() as { error?: string };
        throw new Error(result.error ?? "Excel出力に失敗しました。");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = props.kind === "daily"
        ? `日報_${props.payload.targetDate}.xlsx`
        : `業務計画書_${props.payload.targetDate}.xlsx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Excel出力に失敗しました。");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" onClick={exportWorkbook} disabled={loading}
        className="rounded-lg border border-blue-700 bg-blue-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {loading ? "Excel作成中..." : "原紙と同じ形式でExcel出力"}
      </button>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
