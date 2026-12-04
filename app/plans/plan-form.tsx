"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { countPlanMinutes, minutesToLabel, validateBusinessPlan } from "@/lib/business-plan";
import { getNextJapaneseBusinessDay } from "@/lib/japanese-business-day";
import {
  PLAN_CATEGORIES,
  PLAN_TIME_BANDS,
  type BusinessPlanInput,
  type BusinessPlanUser,
  type PlanTaskInput,
  type PlanTimeBandId,
} from "@/types/business-plan";

function newTask(): PlanTaskInput {
  return {
    id: `plan-row-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    category: "",
    taskName: "",
    estimatedMinutes: null,
    deadline: "",
    remarks: "",
  };
}

function blankSlots(): BusinessPlanInput["slots"] {
  return { 1: [newTask()], 2: [newTask()], 3: [newTask()] };
}

function normalizeSlots(slots: BusinessPlanInput["slots"]): BusinessPlanInput["slots"] {
  return {
    1: slots[1].map((row) => ({ ...row, id: newTask().id })),
    2: slots[2].map((row) => ({ ...row, id: newTask().id })),
    3: slots[3].map((row) => ({ ...row, id: newTask().id })),
  };
}

function formatJapaneseDate(dateText: string): string {
  const [year, month, day] = dateText.split("-").map(Number);
  if (!year || !month || !day) return dateText;
  return `${year}年${month}月${day}日`;
}

function formatPlanDateSentence(dateText: string): string {
  const nextBusinessDate = getNextJapaneseBusinessDay(dateText);
  const [, month, day] = nextBusinessDate.split("-").map(Number);
  if (!month || !day) return "";
  return `${month}月 ${day}日に行なう業務です`;
}

export default function BusinessPlanForm({
  users,
  initialDate,
  initialUserId,
}: {
  users: BusinessPlanUser[];
  initialDate: string;
  initialUserId?: number;
}) {
  const router = useRouter();
  const [form, setForm] = useState<BusinessPlanInput>(() => ({
    targetDate: initialDate,
    userId: initialUserId ?? users[0]?.id ?? 0,
    proposalCount: 0,
    resultCheckCount: 0,
    priorityResponse: "",
    slots: blankSlots(),
  }));

  const [errors, setErrors] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [copying, setCopying] = useState(false);
  const [loadingCurrent, setLoadingCurrent] = useState(false);

  const totalMinutes = useMemo(() => countPlanMinutes(form.slots), [form.slots]);
  const selectedUserName = users.find((user) => user.id === form.userId)?.name ?? "";


  useEffect(() => {
    let active = true;
    async function loadCurrentPlan() {
      if (!form.targetDate || !form.userId) return;
      setLoadingCurrent(true);
      try {
        const params = new URLSearchParams({
          date: form.targetDate,
          userId: String(form.userId),
        });
        const response = await fetch(`/api/plans?${params.toString()}`);
        const result = await response.json() as {
          plan?: {
            proposalCount: number;
            resultCheckCount: number;
            priorityResponse: string;
            slots: BusinessPlanInput["slots"];
          } | null;
          error?: string;
        };
        if (!active) return;
        if (!response.ok) {
          setMessage(result.error ?? "保存済み計画を読み込めませんでした。");
        } else if (result.plan) {
          setForm((current) => ({
            ...current,
            proposalCount: result.plan!.proposalCount,
            resultCheckCount: result.plan!.resultCheckCount,
            priorityResponse: result.plan!.priorityResponse,
            slots: normalizeSlots(result.plan!.slots),
          }));
          setMessage("保存済みの計画を読み込みました。");
        } else {
          setForm((current) => ({
            ...current,
            proposalCount: 0,
            resultCheckCount: 0,
            priorityResponse: "",
            slots: blankSlots(),
          }));
          setMessage("");
        }
      } catch {
        if (active) setMessage("保存済み計画の読み込みに失敗しました。");
      } finally {
        if (active) setLoadingCurrent(false);
      }
    }
    void loadCurrentPlan();
    return () => { active = false; };
  }, [form.targetDate, form.userId]);

  function updateField<K extends keyof BusinessPlanInput>(key: K, value: BusinessPlanInput[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function updateTask(bandId: PlanTimeBandId, taskId: string, changes: Partial<PlanTaskInput>) {
    setForm((current) => ({
      ...current,
      slots: {
        ...current.slots,
        [bandId]: current.slots[bandId].map((task) =>
          task.id === taskId ? { ...task, ...changes } : task
        ),
      },
    }));
  }

  function addTask(bandId: PlanTimeBandId) {
    setForm((current) => {
      if (current.slots[bandId].length >= 6) return current;
      return {
        ...current,
        slots: {
          ...current.slots,
          [bandId]: [...current.slots[bandId], newTask()],
        },
      };
    });
  }

  function removeTask(bandId: PlanTimeBandId, taskId: string) {
    setForm((current) => {
      const nextRows = current.slots[bandId].filter((task) => task.id !== taskId);
      return {
        ...current,
        slots: {
          ...current.slots,
          [bandId]: nextRows.length > 0 ? nextRows : [newTask()],
        },
      };
    });
  }

  async function copyPreviousDay() {
    if (!form.targetDate || !form.userId) {
      setMessage("提出日と氏名を選択してください。");
      return;
    }
    setCopying(true);
    setMessage("");
    try {
      const params = new URLSearchParams({
        date: form.targetDate,
        userId: String(form.userId),
        source: "previous",
      });
      const response = await fetch(`/api/plans?${params.toString()}`);
      const result = await response.json() as {
        plan?: {
          targetDate: string;
          proposalCount: number;
          resultCheckCount: number;
          priorityResponse: string;
          slots: BusinessPlanInput["slots"];
        } | null;
        sourceDate?: string;
        error?: string;
      };
      if (!response.ok) {
        setMessage(result.error ?? "前日の計画を取得できませんでした。");
      } else if (!result.plan) {
        setMessage(`${result.sourceDate ?? "前日"}の計画が見つかりませんでした。`);
      } else {
        setForm((current) => ({
          ...current,
          proposalCount: result.plan!.proposalCount,
          resultCheckCount: result.plan!.resultCheckCount,
          priorityResponse: result.plan!.priorityResponse,
          slots: normalizeSlots(result.plan!.slots),
        }));
        setMessage(`${result.sourceDate}の計画を複製しました。提出日を確認して保存してください。`);
      }
    } catch {
      setMessage("前日の計画の複製に失敗しました。");
    } finally {
      setCopying(false);
    }
  }

  async function exportExcel() {
    setMessage("");
    setErrors([]);
    setExporting(true);
    try {
      const response = await fetch("/api/print/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!response.ok) {
        const result = await response.json() as { error?: string; errors?: string[] };
        setErrors(result.errors ?? [result.error ?? "原紙Excelを作成できませんでした。"]);
        return;
      }
      const dailyReportIncluded = response.headers.get("X-Daily-Report-Included") === "true";
      const exportedReportDate = response.headers.get("X-Daily-Report-Date") ?? form.targetDate;
      setMessage(dailyReportIncluded
        ? `業務計画書と${exportedReportDate}の日報を同じExcelに出力しました。`
        : `同じ社員・${exportedReportDate}の日報が保存されていないため、業務計画書のみ出力しました。`);
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      const dateCode = form.targetDate.slice(5).replace("-", "");
      const safeUserName = selectedUserName.replace(/[<>:"|?*\/\\]/g, "").replace(/\s+/g, "");
      anchor.download = `${dateCode}日報${safeUserName}.xlsx`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch {
      setErrors(["原紙Excelのダウンロードに失敗しました。"]);
    } finally {
      setExporting(false);
    }
  }

  async function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationErrors = validateBusinessPlan(form);
    if (validationErrors.length > 0) {
      setErrors(validationErrors);
      setMessage("");
      return;
    }

    setErrors([]);
    setSaving(true);
    setMessage("");
    try {
      const response = await fetch("/api/plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const result = await response.json() as { message?: string; error?: string; errors?: string[] };
      if (!response.ok) {
        setErrors(result.errors ?? [result.error ?? "業務計画を保存できませんでした。"]);
        return;
      }
      setMessage(result.message ?? "業務計画を保存しました。");
      router.refresh();
    } catch {
      setErrors(["サーバーに接続できませんでした。"]);
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
      <div className="no-print mx-auto mb-5 flex max-w-6xl items-center justify-between gap-4">
        <Link href={`/?userId=${form.userId}`} className="text-sm text-blue-700 hover:underline">← 日報一覧に戻る</Link>
        <div className="flex gap-2">
          <button type="button" onClick={exportExcel} disabled={exporting || loadingCurrent}
            className="rounded-lg border bg-white px-4 py-2 text-sm disabled:opacity-50">
            {exporting ? "Excel作成中..." : "原紙Excelをダウンロード"}
          </button>
        </div>
      </div>

      <div className="mx-auto max-w-6xl">
        <header className="no-print mb-6">
          <p className="text-sm font-semibold text-emerald-700">業務計画書</p>
          <h1 className="mt-1 text-2xl font-bold">業務計画書の入力</h1>
          <p className="mt-2 text-sm text-slate-600">
            3つの時間帯に分けて予定を入力します。各時間帯は最大6行です。
          </p>
        </header>

        {users.length === 0 && (
          <p className="no-print mb-5 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            社員名が登録されていません。<Link href="/users" className="font-semibold text-blue-700 underline">名前の設定・管理</Link>から氏名を登録してください。
          </p>
        )}
        {errors.length > 0 && (
          <div role="alert" className="no-print mb-5 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            <p className="mb-2 font-semibold">入力内容を確認してください。</p>
            <ul className="list-inside list-disc">{errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
          </div>
        )}
        {message && (
          <p role="status" className="no-print mb-5 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
            {loadingCurrent ? "保存済み計画を確認しています..." : message}
          </p>
        )}

        <form onSubmit={savePlan} className="space-y-5">
          <section className="no-print grid gap-4 rounded-xl border bg-white p-5 sm:grid-cols-2">
            <label className="text-sm font-medium">
              提出日 *
              <input type="date" required value={form.targetDate}
                onChange={(event) => updateField("targetDate", event.target.value)}
                className="mt-1 block w-full rounded border p-2" />
              <span className="mt-1 block text-xs font-normal text-emerald-700">
                業務予定日：{formatPlanDateSentence(form.targetDate)}
              </span>
            </label>
            <p className="text-xs text-slate-600 sm:col-span-2">
              提出日は実際に記入する日です。業務計画書本文の日付は、提出日の翌営業日（土日・祝日を除く）になります。
            </p>
            <label className="text-sm font-medium">
              氏名 *
              <select required value={form.userId}
                onChange={(event) => updateField("userId", Number(event.target.value))}
                className="mt-1 block w-full rounded border p-2">
                {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
              </select>
            </label>
          </section>

          <section className="no-print rounded-xl border bg-white p-5">
            <h2 className="mb-3 font-semibold">KPI</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                提案数
                <input type="number" min="0" step="1" value={form.proposalCount}
                  onChange={(event) => updateField("proposalCount", Math.max(0, Number(event.target.value) || 0))}
                  className="mt-1 block w-full rounded border p-2" />
              </label>
              <label className="text-sm">
                結果確認数
                <input type="number" min="0" step="1" value={form.resultCheckCount}
                  onChange={(event) => updateField("resultCheckCount", Math.max(0, Number(event.target.value) || 0))}
                  className="mt-1 block w-full rounded border p-2" />
              </label>
              <label className="text-sm sm:col-span-2">
                優先対応
                <textarea rows={2} value={form.priorityResponse}
                  onChange={(event) => updateField("priorityResponse", event.target.value)}
                  placeholder="優先して対応する内容"
                  className="mt-1 block w-full rounded border p-2" />
              </label>
            </div>
          </section>

          <div className="no-print flex flex-wrap items-center justify-between gap-3">
            <button type="button" onClick={copyPreviousDay} disabled={copying || loadingCurrent}
              className="rounded-lg border border-emerald-700 bg-emerald-50 px-4 py-2 text-sm font-semibold text-emerald-800 disabled:opacity-50">
              {copying ? "前日の計画を取得中..." : "前日の計画を複製"}
            </button>
            <p className="text-sm text-slate-600">複製後は提出日を確認してから保存してください。</p>
          </div>

          {PLAN_TIME_BANDS.map((band) => (
            <section key={band.id} className="no-print rounded-xl border bg-white p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold">{band.label}（{band.start}〜{band.end}）</h2>
                  <p className="text-xs text-slate-500">{form.slots[band.id].length}/6行</p>
                </div>
                <button type="button" onClick={() => addTask(band.id)}
                  disabled={form.slots[band.id].length >= 6}
                  className="no-print rounded bg-emerald-50 px-3 py-2 text-sm text-emerald-800 disabled:cursor-not-allowed disabled:opacity-40">
                  ＋ 行を追加
                </button>
              </div>

              <div className="space-y-3">
                {form.slots[band.id].map((task, index) => (
                  <div key={task.id} className="rounded-lg border bg-slate-50 p-3">
                    <div className="mb-2 flex items-center justify-between">
                      <span className="text-sm font-semibold">作業 {index + 1}</span>
                      <button type="button" onClick={() => removeTask(band.id, task.id)}
                        className="no-print text-sm text-red-600">削除</button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                      <label className="text-sm">
                        作業分類
                        <select value={task.category}
                          onChange={(event) => updateTask(band.id, task.id, { category: event.target.value as PlanTaskInput["category"] })}
                          className="mt-1 block w-full rounded border bg-white p-2">
                          <option value="">選択してください</option>
                          {PLAN_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                        </select>
                      </label>
                      <label className="text-sm lg:col-span-1">
                        作業名
                        <input type="text" maxLength={200} value={task.taskName}
                          onChange={(event) => updateTask(band.id, task.id, { taskName: event.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                      <label className="text-sm">
                        所要時間（分）
                        <input type="number" min="0" step="5"
                          value={task.estimatedMinutes ?? ""}
                          onChange={(event) => updateTask(band.id, task.id, {
                            estimatedMinutes: event.target.value === "" ? null : Math.max(0, Number(event.target.value) || 0),
                          })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                      <label className="text-sm">
                        納期
                        <input type="text" maxLength={100} value={task.deadline}
                          placeholder="例：11/20"
                          onChange={(event) => updateTask(band.id, task.id, { deadline: event.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                      <label className="text-sm">
                        備考
                        <input type="text" maxLength={1000} value={task.remarks}
                          onChange={(event) => updateTask(band.id, task.id, { remarks: event.target.value })}
                          className="mt-1 block w-full rounded border bg-white p-2" />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}

          <section className="no-print rounded-xl border border-emerald-200 bg-emerald-50 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm text-emerald-900">所要時間の合計</p>
                <p className="text-2xl font-bold text-emerald-950">{minutesToLabel(totalMinutes)}</p>
              </div>
              <div className="text-right text-xs text-emerald-900">
                {PLAN_TIME_BANDS.map((band) => (
                  <p key={band.id}>{band.label}：{minutesToLabel(form.slots[band.id].reduce((sum, row) => sum + (row.estimatedMinutes ?? 0), 0))}</p>
                ))}
              </div>
            </div>
          </section>

          <section className="print-only original-plan-print">
            <table className="original-plan-sheet" aria-label="原紙形式の業務計画書">
              <colgroup>
                <col className="plan-col-time" />
                <col className="plan-col-category" />
                <col className="plan-col-task" />
                <col className="plan-col-minutes" />
                <col className="plan-col-effort" />
                <col className="plan-col-deadline" />
                <col className="plan-col-remarks" />
                <col className="plan-col-stamp" />
              </colgroup>
              <tbody>
                <tr className="plan-title-row">
                  <td colSpan={2}></td>
                  <th colSpan={4}>業 務 計 画 書</th>
                  <td colSpan={2}></td>
                </tr>
                <tr className="plan-meta-row">
                  <td colSpan={5}></td>
                  <th>提出日</th>
                  <td colSpan={2}>： {formatJapaneseDate(form.targetDate)}</td>
                </tr>
                <tr className="plan-meta-row">
                  <td colSpan={5}></td>
                  <th>氏　名</th>
                  <td colSpan={2}>{users.find((user) => user.id === form.userId)?.name ?? ""}</td>
                </tr>
                <tr className="plan-statement-row">
                  <td></td>
                  <td colSpan={7}>{formatPlanDateSentence(form.targetDate)}</td>
                </tr>
                <tr className="plan-column-heading-row">
                  <th></th>
                  <th>作業分類</th>
                  <th>作業名</th>
                  <th>所要時間</th>
                  <th>予工数</th>
                  <th>納期</th>
                  <th>備考</th>
                  <th>終了印</th>
                </tr>
              </tbody>
              {PLAN_TIME_BANDS.map((band) => {
                const rows = form.slots[band.id].slice(0, 6);
                const printableRows: Array<PlanTaskInput | null> = [
                  ...rows,
                  ...Array.from({ length: Math.max(0, 6 - rows.length) }, () => null),
                ];
                return (
                  <tbody key={band.id}>
                    {printableRows.map((task, index) => (
                      <tr className="plan-task-row" key={`print-${band.id}-${index}`}>
                        <td className="plan-time-mark">
                          {index === 2 ? band.start : index === 3 ? "～" : index === 4 ? band.end : ""}
                        </td>
                        <td>{task?.category ?? ""}</td>
                        <td>{task?.taskName ?? ""}</td>
                        <td className="plan-number-cell">
                          {task?.estimatedMinutes === null || task?.estimatedMinutes === undefined
                            ? ""
                            : minutesToLabel(task.estimatedMinutes)}
                        </td>
                        <td></td>
                        <td>{task?.deadline ?? ""}</td>
                        <td>{task?.remarks ?? ""}</td>
                        <td></td>
                      </tr>
                    ))}
                    {band.id !== 3 && (
                      <tr className="plan-spacer-row">
                        <td colSpan={8}></td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
              <tbody>
                <tr className="plan-total-row">
                  <th>計</th>
                  <td></td>
                  <td></td>
                  <td className="plan-number-cell">{minutesToLabel(totalMinutes)}</td>
                  <td></td>
                  <td></td>
                  <td></td>
                  <td></td>
                </tr>
                <tr className="plan-bottom-row"><td colSpan={8}></td></tr>
                <tr className="plan-bottom-row"><td colSpan={8}></td></tr>
              </tbody>
            </table>
          </section>

          <div className="no-print flex flex-wrap justify-end gap-3 pb-8">
            <Link href={`/?userId=${form.userId}`} className="rounded-lg border bg-white px-4 py-2">キャンセル</Link>
            <button type="button" onClick={exportExcel} disabled={exporting || loadingCurrent}
              className="rounded-lg border bg-white px-4 py-2 disabled:opacity-50">
              {exporting ? "Excel作成中..." : "原紙Excelをダウンロード"}
            </button>
            <button type="submit" disabled={saving || loadingCurrent || users.length === 0}
              className="rounded-lg bg-slate-900 px-5 py-2 font-semibold text-white disabled:opacity-50">
              {saving ? "保存中..." : "業務計画を保存"}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
