"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

type UserRecord = { id: number; name: string };
type ApiResponse = { user?: UserRecord; error?: string };

export default function UserManagement({ users }: { users: UserRecord[] }) {
  const router = useRouter();
  const [newName, setNewName] = useState("");
  const [names, setNames] = useState<Record<number, string>>(() => {
    const initialNames: Record<number, string> = {};
    users.forEach((user) => { initialNames[user.id] = user.name; });
    return initialNames;
  });
  const [savingId, setSavingId] = useState<number | "new" | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function createUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSavingId("new");
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName }),
      });
      const result = await response.json() as ApiResponse;
      const user = result.user;
      if (!response.ok || !user) throw new Error(result.error ?? "社員名を登録できませんでした。");
      setNewName("");
      setNames((current) => ({ ...current, [user.id]: user.name }));
      setMessage(`「${user.name}」を登録しました。`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "社員名を登録できませんでした。");
    } finally {
      setSavingId(null);
    }
  }

  async function renameUser(userId: number) {
    const name = (names[userId] ?? "").trim();
    setError("");
    setMessage("");
    setSavingId(userId);
    try {
      const response = await fetch("/api/users", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: userId, name }),
      });
      const result = await response.json() as ApiResponse;
      const user = result.user;
      if (!response.ok || !user) throw new Error(result.error ?? "社員名を変更できませんでした。");
      setNames((current) => ({ ...current, [userId]: user.name }));
      setMessage(`社員名を「${user.name}」に変更しました。`);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "社員名を変更できませんでした。");
    } finally {
      setSavingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <section className="app-form-section rounded-xl border bg-white p-5">
        <h2 className="text-lg font-semibold">新しい名前を登録</h2>
        <p className="mt-1 text-sm text-slate-500">氏名は50文字以内で入力してください。</p>
        <form onSubmit={createUser} className="mt-4 flex flex-col gap-3 sm:flex-row">
          <label className="flex-1 text-sm font-medium">
            氏名
            <input
              type="text"
              required
              maxLength={50}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="例：山田 太郎"
              className="mt-1 block w-full rounded-lg border p-2.5 font-normal"
            />
          </label>
          <button
            type="submit"
            disabled={savingId !== null || !newName.trim()}
            className="self-end rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {savingId === "new" ? "登録中..." : "名前を登録"}
          </button>
        </form>
      </section>

      <section className="app-form-section rounded-xl border bg-white p-5">
        <h2 className="text-lg font-semibold">登録済みの名前</h2>
        {users.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">登録済みの名前はありません。上のフォームから登録してください。</p>
        ) : (
          <div className="mt-4 divide-y">
            {users.map((user) => (
              <form
                key={user.id}
                onSubmit={(event) => {
                  event.preventDefault();
                  void renameUser(user.id);
                }}
                className="flex flex-col gap-3 py-4 first:pt-0 sm:flex-row sm:items-end"
              >
                <label className="flex-1 text-sm font-medium">
                  氏名
                  <input
                    type="text"
                    required
                    maxLength={50}
                    value={names[user.id] ?? user.name}
                    onChange={(event) => setNames((current) => ({
                      ...current,
                      [user.id]: event.target.value,
                    }))}
                    className="mt-1 block w-full rounded-lg border p-2.5 font-normal"
                  />
                </label>
                <button
                  type="submit"
                  disabled={savingId !== null || !(names[user.id] ?? user.name).trim() ||
                    (names[user.id] ?? user.name).trim() === user.name}
                  className="rounded-lg border border-blue-700 px-5 py-2.5 text-sm font-semibold text-blue-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {savingId === user.id ? "変更中..." : "変更を保存"}
                </button>
              </form>
            ))}
          </div>
        )}
      </section>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {message && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{message}</p>}
    </div>
  );
}
