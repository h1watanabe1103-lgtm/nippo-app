"use client";

import Link from "next/link";
import AppNavigation from "@/components/app-navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { calculateSummary, formatMinutes, timeToMinutes, validateDailyReport } from "@/lib/report-calculations";
import {
  WORK_CATEGORIES,
  type DailyReportInput,
  type UserOption,
  type WorkRow,
} from "@/types/daily-report";
import type { SavedWorkItem } from "@/types/saved-work-item";

function newRow(): WorkRow {
  return {
    id: `row-${Date.now()}-${Math.random()}`,
    startTime: "",
    endTime: "",
    category: "設計",
    content: "",
    deliverable: "",
    isCompleted: false,
    issueAndAction: "",
  };
}

/** 開始時刻の早い順に並べ、未入力の行は最後に置きます。 */
function sortWorkRowsByStartTime(rows: WorkRow[]): WorkRow[] {
  return [...rows].sort((a, b) => {
    const aStart = timeToMinutes(a.startTime);
    const bStart = timeToMinutes(b.startTime);

    if (aStart === null) return bStart === null ? 0 : 1;
    if (bStart === null) return -1;
    return aStart - bStart;
  });
}

function today(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function formatTimeOption(totalMinutes: number): string {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

// 日報の時間帯は08:00〜24:00を15分単位で選択します。
// 開始時刻は23:45まで、終了時刻は24:00まで選択できます。
const START_TIME_OPTIONS = Array.from({ length: 64 }, (_, index) =>
  formatTimeOption(8 * 60 + index * 15)
);
const END_TIME_OPTIONS = Array.from({ length: 64 }, (_, index) =>
  formatTimeOption(8 * 60 + (index + 1) * 15)
);

function getWorkDuration(startTime: string, endTime: string): string {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  if (start === null || end === null || end <= start) return "";
  return formatMinutes(end - start);
}

function getClockDuration(startTime: string, endTime: string): string {
  const start = timeToMinutes(startTime);
  const end = timeToMinutes(endTime);
  if (start === null || end === null || end <= start) return "";
  const duration = end - start;
  const hours = Math.floor(duration / 60);
  const minutes = duration % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export default function DailyReportForm({
  users,
  initialDate,
  initialUserId,
  initialCategories,
  copyFrom,
}: {
  users: UserOption[];
  initialDate?: string;
  initialUserId?: number;
  initialCategories: string[];
  copyFrom?: string;
}) {
  const [form, setForm] = useState<DailyReportInput>(() => ({
    targetDate: initialDate ?? today(),
    userId: initialUserId ?? users[0]?.id ?? 0,
    reflection: "",
    earlyMinutes: 0,
    overtimeMinutes: 0,
    lateEarlyOutMinutes: 0,
    items: [newRow()],
  }));
  const [errors, setErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [loadingExisting, setLoadingExisting] = useState(
    Boolean((initialDate ?? today()) && (initialUserId ?? users[0]?.id ?? 0) > 0)
  );
  const [hasExistingReport, setHasExistingReport] = useState(false);
  const [categories, setCategories] = useState<string[]>(initialCategories);
  const [customCategories, setCustomCategories] = useState<Array<{ name: string; usageCount: number }>>([]);
  const [categoryTargetRowId, setCategoryTargetRowId] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [deletingCategory, setDeletingCategory] = useState<string | null>(null);
  const [savedWorkItems, setSavedWorkItems] = useState<SavedWorkItem[]>([]);
  const [selectedSavedWorkId, setSelectedSavedWorkId] = useState("");
  const [loadingSavedWorkItems, setLoadingSavedWorkItems] = useState(false);
  const [savedWorkError, setSavedWorkError] = useState("");

  // 選択中の社員に登録された作業分類を読み込みます。
  useEffect(() => {
    if (form.userId <= 0) return;

    const controller = new AbortController();
    let active = true;
    fetch(`/api/work-categories?userId=${encodeURIComponent(String(form.userId))}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const result = await response.json() as {
          categories?: string[];
          customCategories?: Array<{ name: string; usageCount: number }>;
          error?: string;
        };
        if (!response.ok) throw new Error(result.error ?? "作業分類を読み込めませんでした。");
        return result;
      })
      .then((result) => {
        if (!active) return;
        setCategories(result.categories ?? [...WORK_CATEGORIES]);
        setCustomCategories(result.customCategories ?? []);
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setCategories([...WORK_CATEGORIES]);
        setCustomCategories([]);
        setCategoryError(error instanceof Error ? error.message : "作業分類を読み込めませんでした。");
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [form.userId]);

  // 社員ごとに登録された作業テンプレートを読み込みます。
  useEffect(() => {
    if (form.userId <= 0) return;

    const controller = new AbortController();
    let active = true;
    fetch(`/api/saved-work-items?userId=${encodeURIComponent(String(form.userId))}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const result = await response.json() as {
          items?: SavedWorkItem[];
          error?: string;
        };
        if (!response.ok) throw new Error(result.error ?? "登録済み作業を読み込めませんでした。");
        return result;
      })
      .then((result) => {
        if (!active) return;
        setSavedWorkItems(result.items ?? []);
        setSelectedSavedWorkId("");
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        setSavedWorkItems([]);
        setSavedWorkError(cause instanceof Error ? cause.message : "登録済み作業を読み込めませんでした。");
      })
      .finally(() => {
        if (active) setLoadingSavedWorkItems(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [form.userId]);

  // 編集時は選択日、複製時は複製元の日付から保存済みの日報を読み込みます。
  const lookupDate = copyFrom ?? form.targetDate;
  useEffect(() => {
    if (!lookupDate || form.userId <= 0) return;

    const controller = new AbortController();
    let active = true;
    const params = new URLSearchParams({
      targetDate: lookupDate,
      userId: String(form.userId),
    });

    fetch(`/api/reports?${params.toString()}`, { signal: controller.signal })
      .then(async (response) => {
        const result = await response.json() as {
          error?: string;
          report?: {
            reflection: string;
            earlyMinutes: number;
            overtimeMinutes: number;
            lateEarlyOutMinutes: number;
            items: WorkRow[];
          } | null;
        };
        if (!response.ok) {
          throw new Error(result.error ?? "既存の日報を読み込めませんでした。");
        }
        return result;
      })
      .then((result) => {
        if (!active) return;
        const report = result.report;
        if (report) {
          setForm((current) => {
            if (current.userId !== form.userId) return current;
            if (!copyFrom && current.targetDate !== lookupDate) return current;
            return {
              ...current,
              reflection: report.reflection,
              earlyMinutes: Number(report.earlyMinutes ?? 0),
              overtimeMinutes: Number(report.overtimeMinutes ?? 0),
              lateEarlyOutMinutes: Number(report.lateEarlyOutMinutes),
              items: report.items.length > 0
                ? sortWorkRowsByStartTime(report.items)
                : [newRow()],
            };
          });
          setHasExistingReport(!copyFrom);
        } else {
          setHasExistingReport(false);
        }
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        setErrors([error instanceof Error ? error.message : "既存の日報を読み込めませんでした。"]);
      })
      .finally(() => {
        if (active) setLoadingExisting(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [lookupDate, form.userId, copyFrom]);

  const summary = useMemo(
    () => calculateSummary(
      form.items,
      form.earlyMinutes,
      form.overtimeMinutes,
      form.lateEarlyOutMinutes
    ),
    [form.items, form.earlyMinutes, form.overtimeMinutes, form.lateEarlyOutMinutes]
  );
  const printRows = Array.from(
    { length: Math.max(27, form.items.length) },
    (_, index) => form.items[index] ?? null
  );
  const [dateYear, dateMonth, dateDay] = form.targetDate.split("-");
  const userName = users.find((user) => user.id === form.userId)?.name ?? "";

  function updateRow(id: string, changes: Partial<WorkRow>) {
    setForm((current) => ({
      ...current,
      items: sortWorkRowsByStartTime(
        current.items.map((row) => row.id === id ? { ...row, ...changes } : row)
      ),
    }));
  }

  function updateField<K extends keyof DailyReportInput>(key: K, value: DailyReportInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function changeTargetDate(targetDate: string) {
    setLoadingExisting(Boolean(!copyFrom && targetDate && form.userId > 0));
    setHasExistingReport(false);
    setErrors([]);
    setForm((current) => copyFrom
      ? { ...current, targetDate }
      : {
          ...current,
          targetDate,
          reflection: "",
          earlyMinutes: 0,
          overtimeMinutes: 0,
          lateEarlyOutMinutes: 0,
          items: [newRow()],
        }
    );
  }

  function changeUserId(userId: number) {
    setLoadingExisting(Boolean(form.targetDate && userId > 0));
    setHasExistingReport(false);
    setErrors([]);
    setCategories([...WORK_CATEGORIES]);
    setCustomCategories([]);
    setLoadingSavedWorkItems(userId > 0);
    setSavedWorkItems([]);
    setSelectedSavedWorkId("");
    setSavedWorkError("");
    setCategoryTargetRowId(null);
    setNewCategoryName("");
    setCategoryError("");
    setForm((current) => ({
      ...current,
      userId,
      reflection: "",
      earlyMinutes: 0,
      overtimeMinutes: 0,
      lateEarlyOutMinutes: 0,
      items: [newRow()],
    }));
  }

  async function addCategory() {
    const name = newCategoryName.trim();
    if (!name) {
      setCategoryError("追加する作業分類を入力してください。");
      return;
    }
    if (!categoryTargetRowId) return;

    setSavingCategory(true);
    setCategoryError("");
    try {
      const response = await fetch("/api/work-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: form.userId, name }),
      });
      const result = await response.json() as { category?: string; error?: string };
      if (!response.ok || typeof result.category !== "string") {
        setCategoryError(result.error ?? "作業分類を追加できませんでした。");
        return;
      }

      const addedCategory = result.category;
      setCategories((current) => current.includes(addedCategory)
        ? current
        : [...current, addedCategory]
      );
      setCustomCategories((current) => current.some((item) => item.name === addedCategory)
        ? current
        : [...current, { name: addedCategory, usageCount: 0 }]
      );
      updateRow(categoryTargetRowId, { category: addedCategory });
      setNewCategoryName("");
      setCategoryTargetRowId(null);
    } catch {
      setCategoryError("サーバーに接続できませんでした。");
    } finally {
      setSavingCategory(false);
    }
  }

  async function deleteCategory(name: string) {
    const isUsedInCurrentForm = form.items.some((item) => item.category === name);
    const customCategory = customCategories.find((item) => item.name === name);
    if (!customCategory || customCategory.usageCount > 0 || isUsedInCurrentForm) return;
    if (!window.confirm(`作業分類「${name}」を削除しますか？`)) return;

    setDeletingCategory(name);
    setCategoryError("");
    try {
      const response = await fetch("/api/work-categories", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: form.userId, name }),
      });
      const result = await response.json() as { category?: string; error?: string; usageCount?: number };
      if (!response.ok || typeof result.category !== "string") {
        setCategoryError(result.error ?? "作業分類を削除できませんでした。");
        if (typeof result.usageCount === "number") {
          setCustomCategories((current) => current.map((item) => item.name === name
            ? { ...item, usageCount: result.usageCount ?? item.usageCount }
            : item
          ));
        }
        return;
      }

      setCategories((current) => current.filter((category) => category !== name));
      setCustomCategories((current) => current.filter((item) => item.name !== name));
    } catch {
      setCategoryError("サーバーに接続できませんでした。");
    } finally {
      setDeletingCategory(null);
    }
  }

  function addSavedWorkItem() {
    const savedItem = savedWorkItems.find((item) => String(item.id) === selectedSavedWorkId);
    if (!savedItem || form.items.length >= 64) return;

    const row: WorkRow = {
      id: `row-${Date.now()}-${Math.random()}`,
      startTime: savedItem.startTime,
      endTime: savedItem.endTime,
      category: savedItem.category,
      content: savedItem.content,
      deliverable: savedItem.deliverable,
      isCompleted: savedItem.isCompleted,
      issueAndAction: savedItem.issueAndAction,
    };
    setCategories((current) => current.includes(savedItem.category)
      ? current
      : [...current, savedItem.category]);
    setForm((current) => ({
      ...current,
      items: sortWorkRowsByStartTime([...current.items, row]),
    }));
    setSelectedSavedWorkId("");
  }

  async function exportExcel() {
    setExporting(true);
    setErrors([]);
    try {
      const response = await fetch("/api/print/daily", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!response.ok) {
        const result = await response.json() as { error?: string; errors?: string[] };
        setErrors(result.errors ?? [result.error ?? "原紙Excelを作成できませんでした。"]);
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const dateCode = form.targetDate.slice(5).replace("-", "");
      const safeUserName = userName.replace(/[<>:"|?*\/\\]/g, "").replace(/\s+/g, "");
      anchor.download = `${dateCode}日報${safeUserName}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setErrors(["原紙Excelのダウンロードに失敗しました。"]);
    } finally {
      setExporting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationErrors = validateDailyReport(form);
    if (validationErrors.length) {
      setErrors(validationErrors);
      return;
    }
    setErrors([]);
    setSaving(true);
    try {
      const response = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, createOnly: Boolean(copyFrom) }),
      });
      const result = await response.json() as { error?: string; errors?: string[] };
      if (!response.ok) {
        setErrors(result.errors ?? [result.error ?? "日報を保存できませんでした。"]);
        return;
      }
      // 保存APIの完了後にページ全体を再読み込みし、サーバー側で最新DBを取得します。
      // router.push と router.refresh を連続実行すると、遷移先ではなく遷移前を
      // refresh してしまい、一覧に古い表示が残る場合があります。
      window.location.assign(`/?userId=${encodeURIComponent(String(form.userId))}`);
    } catch {
      setErrors(["サーバーに接続できませんでした。"]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="app-page min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
      <AppNavigation activePage="report" userId={form.userId} />
      <div className="mx-auto max-w-5xl">
        <header className="no-print app-page-heading mb-6">
          <div>
            <p className="app-page-eyebrow">DAILY REPORT</p>
            <h1>作業日報入力</h1>
            <p className="mt-2 text-sm text-slate-500">作業時間・分類・成果物を入力して日報を作成します。</p>
          </div>
        </header>
        <div className="no-print app-status-banner mb-6 rounded-lg border bg-white px-4 py-3 text-sm" aria-live="polite">
          {loadingExisting
            ? "指定した日付・社員の日報を確認しています..."
            : copyFrom
              ? `${copyFrom}の日報を複製しました。新しい作成日を選んで保存してください。既存の日報がある日付には上書きせず、保存を拒否します。`
              : hasExistingReport
                ? "登録済みの日報を読み込みました。内容を編集して保存すると、既存の日報が更新されます。"
                : "この日付・社員の日報は未登録です。新しい日報として保存できます。"}
        </div>

        {errors.length > 0 && (
          <div role="alert" className="no-print mb-5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <p className="mb-2 font-semibold">入力内容を確認してください。</p>
            <ul className="list-inside list-disc">{errors.map((error, i) => <li key={i}>{error}</li>)}</ul>
          </div>
        )}

        {users.length === 0 ? (
          <p className="no-print rounded-lg bg-white p-5 text-amber-800">
            社員名が登録されていません。<Link href="/users" className="font-semibold text-blue-700 underline">名前の設定・管理</Link>から氏名を登録してください。
          </p>
        ) : (
          <>
          <form onSubmit={submit} className="no-print space-y-5">
            <section className="app-form-section grid gap-4 rounded-xl border bg-white p-5 sm:grid-cols-2">
              <label className="text-sm font-medium">
                作成日 *
                <input type="date" required value={form.targetDate}
                  onChange={(e) => changeTargetDate(e.target.value)}
                  className="mt-1 block w-full rounded border p-2" />
              </label>
              <label className="text-sm font-medium">
                氏名 *
                <select required value={form.userId}
                  onChange={(e) => changeUserId(Number(e.target.value))}
                  className="mt-1 block w-full rounded border p-2">
                  {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
                </select>
              </label>
            </section>

            <section className="app-form-section rounded-xl border bg-white p-5">
              <div className="sticky top-[116px] z-20 -mx-5 -mt-5 mb-4 md:top-[88px] flex items-center justify-between gap-3 rounded-t-xl border-b bg-white/95 px-5 pb-3 pt-5 backdrop-blur">
                <div>
                  <h2 className="font-semibold">作業行</h2>
                  <p className="mt-1 text-xs text-slate-500">08:00〜24:00を15分単位で入力できます。作業内容は任意です。</p>
                </div>
                <button type="button" onClick={() => setForm((v) => ({ ...v, items: [...v.items, newRow()] }))}
                  disabled={form.items.length >= 64}
                  className="shrink-0 rounded bg-blue-50 px-3 py-2 text-sm text-blue-700 shadow-sm disabled:cursor-not-allowed disabled:opacity-40">
                  {form.items.length >= 64 ? "最大64行です" : "＋ 作業行を追加"}
                </button>
              </div>
              <div className="mb-4 rounded-lg border border-blue-100 bg-blue-50 p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-800">登録済み作業から追加</p>
                    <p className="mt-1 text-xs text-slate-600">登録した時間・作業分類・作業内容などを、作業行にまとめて反映します。</p>
                  </div>
                  <Link href={`/tasks?userId=${form.userId}`}
                    className="rounded-lg border border-blue-200 bg-white px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100">
                    作業を登録・管理
                  </Link>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select value={selectedSavedWorkId}
                    onChange={(event) => setSelectedSavedWorkId(event.target.value)}
                    disabled={loadingSavedWorkItems || savedWorkItems.length === 0 || form.items.length >= 64}
                    className="min-w-0 flex-1 rounded-lg border bg-white p-2.5 text-sm disabled:bg-slate-100">
                    <option value="">
                      {loadingSavedWorkItems
                        ? "登録済み作業を読み込み中..."
                        : savedWorkItems.length === 0
                          ? "登録済み作業はありません"
                          : "追加する作業を選択してください"}
                    </option>
                    {savedWorkItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}（{item.startTime}〜{item.endTime}／{item.category}）
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={addSavedWorkItem}
                    disabled={!selectedSavedWorkId || form.items.length >= 64}
                    className="shrink-0 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40">
                    選択した作業を追加
                  </button>
                </div>
                {savedWorkError && <p role="alert" className="mt-2 text-xs text-red-700">{savedWorkError}</p>}
                {form.items.length >= 64 && <p className="mt-2 text-xs text-amber-700">作業行は最大64行です。</p>}
              </div>
              <div className="space-y-4">
                {form.items.map((row, index) => (
                  <div key={row.id} className="app-item-card app-work-row rounded-lg border bg-slate-50 p-4">
                    <div className="mb-3 flex justify-between">
                      <h3 className="font-medium">作業 {index + 1}</h3>
                      <button type="button" onClick={() => setForm((v) => ({
                        ...v, items: v.items.filter((item) => item.id !== row.id),
                      }))} className="text-sm text-red-600">削除</button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <label className="text-sm">開始 *
                        <select required value={row.startTime}
                          onChange={(e) => updateRow(row.id, { startTime: e.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2">
                          <option value="">選択してください</option>
                          {START_TIME_OPTIONS.map((time) => <option key={time} value={time}>{time}</option>)}
                        </select>
                      </label>
                      <label className="text-sm">終了 *
                        <select required value={row.endTime}
                          onChange={(e) => updateRow(row.id, { endTime: e.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2">
                          <option value="">選択してください</option>
                          {END_TIME_OPTIONS.map((time) => <option key={time} value={time}>{time}</option>)}
                        </select>
                      </label>
                      <div className="text-sm">
                        <label htmlFor={`category-${row.id}`}>作業分類 *</label>
                        <div className="mt-1 flex gap-2">
                          <select id={`category-${row.id}`} value={row.category}
                            onChange={(e) => updateRow(row.id, { category: e.target.value })}
                            className="min-w-0 flex-1 rounded border bg-white p-2">
                            {categories.map((category) => <option key={category} value={category}>{category}</option>)}
                          </select>
                          <button type="button" onClick={() => {
                            setCategoryTargetRowId(row.id);
                            setNewCategoryName("");
                            setCategoryError("");
                          }} className="shrink-0 rounded border bg-white px-3 text-xs text-blue-700">
                            ＋追加
                          </button>
                        </div>
                      </div>
                    </div>
                    {categoryTargetRowId === row.id && (
                      <div className="no-print mt-3 rounded-lg border border-blue-200 bg-blue-50 p-4">
                        <p className="mb-1 text-sm font-semibold">新しい作業分類を追加</p>
                        <p className="mb-3 text-xs text-slate-600">
                          {userName || "選択中の社員"}さん用の分類として登録されます。
                        </p>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <input
                            type="text"
                            maxLength={30}
                            value={newCategoryName}
                            onChange={(e) => setNewCategoryName(e.target.value)}
                            placeholder="例：受託業務"
                            className="min-w-0 flex-1 rounded border bg-white p-2 text-sm"
                          />
                          <button type="button" onClick={addCategory} disabled={savingCategory}
                            className="rounded bg-blue-700 px-4 py-2 text-sm text-white disabled:opacity-50">
                            {savingCategory ? "追加中..." : "追加する"}
                          </button>
                          <button type="button" onClick={() => {
                            setCategoryTargetRowId(null);
                            setNewCategoryName("");
                            setCategoryError("");
                          }} disabled={savingCategory}
                            className="rounded border bg-white px-4 py-2 text-sm">
                            キャンセル
                          </button>
                        </div>
                        <div className="mt-4 border-t border-blue-200 pt-3">
                          <div className="mb-2 flex items-center justify-between gap-2">
                            <p className="text-sm font-semibold text-slate-800">追加済みの個人分類</p>
                            <span className="text-xs text-slate-500">{customCategories.length}件</span>
                          </div>
                          {customCategories.length === 0 ? (
                            <p className="rounded-md bg-white/70 px-3 py-2 text-xs text-slate-500">
                              追加した作業分類はまだありません。
                            </p>
                          ) : (
                            <ul className="space-y-2">
                              {customCategories.map((customCategory) => {
                                const usedInCurrentForm = form.items.some(
                                  (item) => item.category === customCategory.name
                                );
                                const cannotDelete = customCategory.usageCount > 0 || usedInCurrentForm;
                                return (
                                  <li key={customCategory.name}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-100 bg-white px-3 py-2">
                                    <div className="min-w-0">
                                      <p className="break-words text-sm font-medium text-slate-800">
                                        {customCategory.name}
                                      </p>
                                      <p className="mt-0.5 text-xs text-slate-500">
                                        {customCategory.usageCount > 0
                                          ? `保存済みの日報・登録済み作業で使用：${customCategory.usageCount}件`
                                          : usedInCurrentForm
                                            ? "現在の入力で使用中"
                                            : "未使用"}
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => deleteCategory(customCategory.name)}
                                      disabled={savingCategory || deletingCategory !== null || cannotDelete}
                                      className="rounded-md border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 transition hover:bg-red-50 disabled:cursor-not-allowed disabled:border-slate-200 disabled:text-slate-400 disabled:hover:bg-white"
                                    >
                                      {deletingCategory === customCategory.name
                                        ? "削除中..."
                                        : customCategory.usageCount > 0
                                          ? "日報で使用中"
                                          : usedInCurrentForm
                                            ? "入力中"
                                            : "削除"}
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                          <p className="mt-2 text-xs leading-5 text-slate-500">
                            保存済みの日報や現在の入力で使用中の分類は、データ保護のため削除できません。
                          </p>
                        </div>
                        {categoryError && <p role="alert" className="mt-2 text-sm text-red-700">{categoryError}</p>}
                      </div>
                    )}
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <label className="text-sm">作業内容
                        <textarea rows={2} value={row.content}
                          onChange={(e) => updateRow(row.id, { content: e.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                      <label className="text-sm">成果物
                        <textarea rows={2} value={row.deliverable}
                          onChange={(e) => updateRow(row.id, { deliverable: e.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                      <label className="text-sm">完了状況
                        <select value={row.isCompleted ? "completed" : "incomplete"}
                          onChange={(e) => updateRow(row.id, { isCompleted: e.target.value === "completed" })}
                          className="mt-1 block w-full rounded border bg-white p-2">
                          <option value="incomplete">未完了</option>
                          <option value="completed">完了</option>
                        </select>
                      </label>
                      <label className="text-sm sm:col-span-2">問題点と対策
                        <textarea rows={2} value={row.issueAndAction}
                          onChange={(e) => updateRow(row.id, { issueAndAction: e.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="app-form-section rounded-xl border bg-white p-5">
              <h2 className="mb-3 font-semibold">時間集計</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Summary label="作業時間計" value={formatMinutes(summary.workMinutes)} />
                <Summary label="早出・残業時間計" value={formatMinutes(summary.earlyOvertimeMinutes)} />
                <Summary label="作業正味時間" value={formatMinutes(summary.netWorkMinutes)} />
                <Summary label="アイドル時間" value={formatMinutes(summary.idleMinutes)} />
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="block text-sm">早出時間（分・15分単位）
                  <input type="number" min="0" step="15" value={form.earlyMinutes}
                    onChange={(e) => updateField("earlyMinutes", Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 block w-full rounded border p-2" />
                </label>
                <label className="block text-sm">残業時間（分・15分単位）
                  <input type="number" min="0" step="15" value={form.overtimeMinutes}
                    onChange={(e) => updateField("overtimeMinutes", Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 block w-full rounded border p-2" />
                </label>
                <label className="block text-sm sm:col-span-2">遅・早・外時間（分）
                  <input type="number" min="0" step="15" value={form.lateEarlyOutMinutes}
                    onChange={(e) => updateField("lateEarlyOutMinutes", Math.max(0, Number(e.target.value) || 0))}
                    className="mt-1 block w-full rounded border p-2" />
                </label>
              </div>
              <p className="mt-2 text-xs text-slate-500">
                早出・残業は作業時間から自動計算しません。必要な時間だけ入力してください。未入力は0分として扱います。
              </p>
            </section>

            <section className="app-form-section rounded-xl border bg-white p-5">
              <h2 className="mb-3 font-semibold">一日の反省及び所感</h2>
              <textarea rows={4} value={form.reflection}
                onChange={(e) => updateField("reflection", e.target.value)}
                className="block w-full rounded border p-2" />
            </section>

            <div className="no-print app-sticky-actions flex flex-wrap justify-end gap-3">
              <Link href={`/?userId=${form.userId}`} className="rounded-lg border bg-white px-4 py-2 text-center text-sm font-semibold text-slate-700">キャンセル</Link>
              <button type="button" onClick={exportExcel} disabled={exporting || loadingExisting}
                className="rounded-lg border bg-white px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50">
                {exporting ? "Excel作成中..." : "原紙Excelをダウンロード"}
              </button>
              <button type="submit" disabled={saving || loadingExisting}
                className="rounded-lg bg-slate-900 px-5 py-2 text-sm font-semibold text-white disabled:opacity-50">
                {saving ? "保存中..." : hasExistingReport ? "日報を更新する" : "日報を保存する"}
              </button>
            </div>
          </form>
          <section className="print-only daily-paper" aria-label="原紙形式の日報">
            <div className="daily-paper-date">
              <span>作成年月日</span>
              <span>{dateYear}年</span>
              <span>{dateMonth}月</span>
              <span>{dateDay}日</span>
            </div>
            <div className="daily-paper-title-line">
              <h2>作 業 日 報</h2>
              <p>氏　名　{userName}</p>
            </div>
            <table className="daily-paper-grid">
              <colgroup>
                {Array.from({ length: 28 }, (_, index) => (
                  <col
                    key={index}
                    style={{
                      width: index === 0 ? "3.723%" : index === 14 ? "3.983%" : "3.55%",
                    }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th colSpan={2}>作 業 時 間</th>
                  <th colSpan={4}>作 業 分 類</th>
                  <th colSpan={4}>作 業 内 容</th>
                  <th colSpan={2}>作 業 時 間</th>
                  <th>完or未</th>
                  <th colSpan={2}>成 果 物</th>
                  <th colSpan={5}>問 題 点 と 対 策</th>
                  <th colSpan={8}>一 日 の 反 省 及 び 所 感</th>
                </tr>
              </thead>
              <tbody>
                {printRows.map((row, index) => (
                  <tr className="daily-paper-body-row" key={row?.id ?? `empty-${index}`}>
                    <td colSpan={2}>{row ? `${row.startTime} ～ ${row.endTime}` : ""}</td>
                    <td colSpan={4}>{row?.category ?? ""}</td>
                    <td colSpan={4}>{row?.content ?? ""}</td>
                    <td colSpan={2}>{row ? getWorkDuration(row.startTime, row.endTime) : ""}</td>
                    <td>{row ? (row.isCompleted ? "完" : "未") : ""}</td>
                    <td colSpan={2}>
                      {row
                        ? `${getClockDuration(row.startTime, row.endTime)} (${row.isCompleted ? "完了" : "未完了"})${row.deliverable.trim() ? ` ${row.deliverable.trim()}` : ""}`
                        : ""}
                    </td>
                    <td colSpan={5}>{row?.issueAndAction ?? ""}</td>
                    {index === 0 && (
                      <td colSpan={8} rowSpan={printRows.length} className="daily-paper-reflection">
                        {form.reflection}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="daily-paper-summary">
              <div><span>作業時間計</span><strong>{formatMinutes(summary.workMinutes)}</strong></div>
              <div><span>早・残業時間</span><strong>{formatMinutes(summary.earlyOvertimeMinutes)}</strong></div>
              <div><span>遅・早・外時間</span><strong>{formatMinutes(form.lateEarlyOutMinutes)}</strong></div>
              <div><span>作業正味時間</span><strong>{formatMinutes(summary.netWorkMinutes)}</strong></div>
              <div><span>アイドル時間</span><strong>{formatMinutes(summary.idleMinutes)}</strong></div>
            </div>
            <div className="daily-paper-detail-title">作業内容・時間詳細</div>
            <table className="daily-paper-detail-grid">
              <tbody>
                <tr>
                  <th>計</th><th>時間</th><th>分</th>
                  <th>計</th><th>時間</th><th>分</th>
                  <th>計</th><th>時間</th><th>分</th>
                </tr>
                <tr>
                  {Array.from({ length: 9 }, (_, index) => <td key={index}></td>)}
                </tr>
              </tbody>
            </table>
          </section>
          </>
        )}
      </div>
    </main>
  );
}

function Summary({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="app-summary-card rounded-lg bg-slate-50 p-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-lg font-bold">{value}</p>
      {detail && <p className="mt-1 text-xs text-slate-500">{detail}</p>}
    </div>
  );
}
