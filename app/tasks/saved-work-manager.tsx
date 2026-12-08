"use client";

import { useEffect, useState, type FormEvent } from "react";
import AppNavigation from "@/components/app-navigation";
import type { SavedWorkItem, SavedWorkItemInput } from "@/types/saved-work-item";
import type { UserOption } from "@/types/daily-report";

type Props = {
  users: UserOption[];
  initialUserId?: number;
};

type ApiResult = {
  items?: SavedWorkItem[];
  categories?: string[];
  item?: SavedWorkItem;
  message?: string;
  error?: string;
};

const START_TIMES = Array.from({ length: 64 }, (_, index) => {
  const minutes = 8 * 60 + index * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});
const END_TIMES = Array.from({ length: 64 }, (_, index) => {
  const minutes = 8 * 60 + (index + 1) * 15;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
});

function emptyForm(categories: string[] = []): SavedWorkItemInput {
  return {
    name: "",
    startTime: "09:00",
    endTime: "10:00",
    category: categories.includes("設計") ? "設計" : categories[0] ?? "その他",
    content: "",
    deliverable: "",
    isCompleted: false,
    issueAndAction: "",
  };
}

export default function SavedWorkManager({ users, initialUserId }: Props) {
  const [userId, setUserId] = useState(initialUserId ?? users[0]?.id ?? 0);
  const [items, setItems] = useState<SavedWorkItem[]>([]);
  const [categories, setCategories] = useState<string[]>([]);
  const [form, setForm] = useState<SavedWorkItemInput>(() => emptyForm());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [loading, setLoading] = useState(Boolean(initialUserId ?? users[0]?.id));
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (userId <= 0) return;

    const controller = new AbortController();
    let active = true;
    fetch(`/api/saved-work-items?userId=${encodeURIComponent(String(userId))}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (response) => {
        const result = await response.json() as ApiResult;
        if (!response.ok) throw new Error(result.error ?? "登録済み作業を読み込めませんでした。");
        return result;
      })
      .then((result) => {
        if (!active) return;
        const nextCategories = result.categories ?? [];
        setItems(result.items ?? []);
        setCategories(nextCategories);
        setForm((current) => ({
          ...current,
          category: nextCategories.includes(current.category)
            ? current.category
            : nextCategories.includes("設計")
              ? "設計"
              : nextCategories[0] ?? "その他",
        }));
        setEditingId(null);
      })
      .catch((cause: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : "登録済み作業を読み込めませんでした。");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [userId]);

  function resetForm() {
    setForm(emptyForm(categories));
    setEditingId(null);
  }

  async function saveItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSaving(true);
    try {
      const response = await fetch("/api/saved-work-items", {
        method: editingId === null ? "POST" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, ...form, ...(editingId === null ? {} : { id: editingId }) }),
      });
      const result = await response.json() as ApiResult;
      if (!response.ok || !result.item) {
        throw new Error(result.error ?? "作業を保存できませんでした。");
      }
      setItems((current) => {
        const updated = editingId === null
          ? [...current, result.item as SavedWorkItem]
          : current.map((item) => item.id === editingId ? result.item as SavedWorkItem : item);
        return updated.sort((a, b) => a.name.localeCompare(b.name, "ja"));
      });
      setMessage(result.message ?? "作業を保存しました。");
      resetForm();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "作業を保存できませんでした。");
    } finally {
      setSaving(false);
    }
  }

  function startEditing(item: SavedWorkItem) {
    setError("");
    setMessage("");
    setEditingId(item.id);
    setForm({
      name: item.name,
      startTime: item.startTime,
      endTime: item.endTime,
      category: item.category,
      content: item.content,
      deliverable: item.deliverable,
      isCompleted: item.isCompleted,
      issueAndAction: item.issueAndAction,
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function deleteItem(item: SavedWorkItem) {
    if (!window.confirm(`登録済み作業「${item.name}」を削除しますか？`)) return;
    setError("");
    setMessage("");
    setDeletingId(item.id);
    try {
      const response = await fetch("/api/saved-work-items", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, id: item.id }),
      });
      const result = await response.json() as ApiResult;
      if (!response.ok) throw new Error(result.error ?? "作業を削除できませんでした。");
      setItems((current) => current.filter((savedItem) => savedItem.id !== item.id));
      if (editingId === item.id) resetForm();
      setMessage(result.message ?? "登録済み作業を削除しました。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "作業を削除できませんでした。");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <main className="app-page min-h-screen bg-slate-50 px-4 py-8 text-slate-900">
      <AppNavigation activePage="tasks" userId={userId} />
      <div className="mx-auto max-w-5xl">
        <header className="no-print app-page-heading mb-6">
          <div>
            <p className="app-page-eyebrow">SAVED WORK</p>
            <h1>作業登録・管理</h1>
            <p className="mt-2 text-sm text-slate-500">
              よく使う作業を登録しておくと、日報入力時に時間・分類・作業内容をまとめて追加できます。
            </p>
          </div>
        </header>

        <section className="app-form-section mb-5 grid gap-3 rounded-xl border bg-white p-5 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="text-sm font-semibold">
            登録する社員
            <select value={userId} onChange={(event) => {
              const nextUserId = Number(event.target.value);
              setUserId(nextUserId);
              setLoading(nextUserId > 0);
              setItems([]);
              setCategories([]);
              setEditingId(null);
              setForm(emptyForm());
              setError("");
              setMessage("");
            }} className="mt-1 block w-full rounded-lg border bg-white p-2.5 font-normal">
              {users.map((user) => <option key={user.id} value={user.id}>{user.name}</option>)}
            </select>
          </label>
          <p className="text-xs text-slate-500">登録内容は選択した社員専用です。</p>
        </section>

        {users.length === 0 ? (
          <p className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            先に「名前管理」から社員名を登録してください。
          </p>
        ) : (
          <>
            <section className="app-form-section mb-5 rounded-xl border bg-white p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-lg font-semibold">{editingId === null ? "新しい作業を登録" : "登録済み作業を編集"}</h2>
                  <p className="mt-1 text-xs text-slate-500">時間は08:00〜24:00、15分単位で設定できます。</p>
                </div>
                {editingId !== null && (
                  <button type="button" onClick={resetForm} className="rounded-lg border px-3 py-2 text-sm">
                    編集をやめる
                  </button>
                )}
              </div>

              <form onSubmit={saveItem} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm font-medium">
                    登録名 *
                    <input required maxLength={60} value={form.name}
                      onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                      placeholder="例：朝会・進捗確認"
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5 font-normal" />
                  </label>
                  <label className="text-sm font-medium">
                    作業分類 *
                    <select required value={form.category}
                      onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5 font-normal">
                      {categories.map((category) => <option key={category} value={category}>{category}</option>)}
                    </select>
                  </label>
                  <label className="text-sm">
                    開始時刻 *
                    <select required value={form.startTime}
                      onChange={(event) => setForm((current) => ({ ...current, startTime: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5">
                      {START_TIMES.map((time) => <option key={time} value={time}>{time}</option>)}
                    </select>
                  </label>
                  <label className="text-sm">
                    終了時刻 *
                    <select required value={form.endTime}
                      onChange={(event) => setForm((current) => ({ ...current, endTime: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5">
                      {END_TIMES.map((time) => <option key={time} value={time}>{time}</option>)}
                    </select>
                  </label>
                </div>

                <label className="block text-sm">
                  作業内容 *
                  <textarea required rows={2} maxLength={2000} value={form.content}
                    onChange={(event) => setForm((current) => ({ ...current, content: event.target.value }))}
                    placeholder="例：朝会に参加し、当日の作業予定と進捗を確認"
                    className="mt-1 block w-full rounded-lg border bg-white p-2.5" />
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-sm">
                    成果物
                    <textarea rows={2} maxLength={1000} value={form.deliverable}
                      onChange={(event) => setForm((current) => ({ ...current, deliverable: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5" />
                  </label>
                  <label className="text-sm">
                    問題点と対策
                    <textarea rows={2} maxLength={2000} value={form.issueAndAction}
                      onChange={(event) => setForm((current) => ({ ...current, issueAndAction: event.target.value }))}
                      className="mt-1 block w-full rounded-lg border bg-white p-2.5" />
                  </label>
                </div>

                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={form.isCompleted}
                    onChange={(event) => setForm((current) => ({ ...current, isCompleted: event.target.checked }))} />
                  登録時の完了状況を「完了」にする
                </label>

                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" onClick={resetForm}
                    className="rounded-lg border bg-white px-4 py-2.5 text-sm font-semibold">
                    入力をクリア
                  </button>
                  <button type="submit" disabled={saving || loading || userId <= 0}
                    className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
                    {saving ? "保存中..." : editingId === null ? "この作業を登録" : "変更を保存"}
                  </button>
                </div>
              </form>
            </section>

            {error && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
            {message && <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}

            <section className="app-form-section rounded-xl border bg-white p-5">
              <div className="mb-4 flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold">登録済みの作業</h2>
                  <p className="mt-1 text-xs text-slate-500">日報入力画面から選択して、そのまま作業行に追加できます。</p>
                </div>
                <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{items.length}件</span>
              </div>
              {loading ? (
                <p className="py-8 text-center text-sm text-slate-500">登録済み作業を読み込んでいます...</p>
              ) : items.length === 0 ? (
                <p className="rounded-lg border border-dashed p-6 text-center text-sm text-slate-500">
                  登録済みの作業はありません。上のフォームからよく使う作業を登録してください。
                </p>
              ) : (
                <div className="divide-y">
                  {items.map((item) => (
                    <article key={item.id} className="flex flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-semibold text-slate-800">{item.name}</h3>
                          <span className="rounded-md bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-700">{item.category}</span>
                          <span className="text-xs tabular-nums text-slate-500">{item.startTime}〜{item.endTime}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap break-words text-sm text-slate-600">{item.content}</p>
                        {item.deliverable && <p className="mt-1 text-xs text-slate-500">成果物：{item.deliverable}</p>}
                      </div>
                      <div className="flex shrink-0 gap-2">
                        <button type="button" onClick={() => startEditing(item)}
                          className="rounded-lg border border-blue-200 px-3 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-50">
                          編集
                        </button>
                        <button type="button" onClick={() => void deleteItem(item)} disabled={deletingId !== null}
                          className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50">
                          {deletingId === item.id ? "削除中..." : "削除"}
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
