import {
  PLAN_CATEGORIES,
  PLAN_TIME_BANDS,
  type BusinessPlanInput,
  type PlanTaskInput,
  type PlanTimeBandId,
} from "@/types/business-plan";

export function emptyPlanTasks(): Record<PlanTimeBandId, PlanTaskInput[]> {
  return { 1: [], 2: [], 3: [] };
}

export function minutesToLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest}分`;
  if (rest === 0) return `${hours}時間`;
  return `${hours}時間${rest}分`;
}

export function countPlanMinutes(slots: BusinessPlanInput["slots"]): number {
  return PLAN_TIME_BANDS.reduce((total, band) =>
    total + slots[band.id].reduce((sum, item) => sum + (item.estimatedMinutes ?? 0), 0), 0);
}

export function validateBusinessPlan(value: BusinessPlanInput): string[] {
  const errors: string[] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.targetDate)) {
    errors.push("提出日を正しく入力してください。");
  } else {
    const date = new Date(`${value.targetDate}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value.targetDate) {
      errors.push("提出日が正しい日付ではありません。");
    }
  }
  if (!Number.isInteger(value.userId) || value.userId <= 0) errors.push("氏名を選択してください。");
  if (!Number.isInteger(value.proposalCount) || value.proposalCount < 0) errors.push("提案数は0以上の整数で入力してください。");
  if (!Number.isInteger(value.resultCheckCount) || value.resultCheckCount < 0) errors.push("結果確認数は0以上の整数で入力してください。");
  if (typeof value.priorityResponse !== "string" || value.priorityResponse.length > 1000) {
    errors.push("優先対応は1000文字以内で入力してください。");
  }

  for (const band of PLAN_TIME_BANDS) {
    const rows = value.slots[band.id];
    if (!Array.isArray(rows)) {
      errors.push(`${band.label}の入力内容が正しくありません。`);
      continue;
    }
    if (rows.length > 6) {
      errors.push(`${band.label}は6行まで入力できます。`);
    }
    rows.forEach((row, index) => {
      const hasAnyValue = Boolean(row.category || row.taskName.trim() || row.deadline.trim() ||
        row.remarks.trim() || row.estimatedMinutes !== null);
      if (!hasAnyValue) return;
      if (!row.category || !PLAN_CATEGORIES.includes(row.category)) {
        errors.push(`${band.label} ${index + 1}行目：作業分類を選択してください。`);
      }
      if (!row.taskName.trim()) errors.push(`${band.label} ${index + 1}行目：作業名を入力してください。`);
      if (row.taskName.length > 200) errors.push(`${band.label} ${index + 1}行目：作業名は200文字以内で入力してください。`);
      if (row.estimatedMinutes === null || !Number.isInteger(row.estimatedMinutes) || row.estimatedMinutes < 0) {
        errors.push(`${band.label} ${index + 1}行目：所要時間は0以上の分数で入力してください。`);
      }
      if (row.deadline.length > 100) errors.push(`${band.label} ${index + 1}行目：納期は100文字以内で入力してください。`);
      if (row.remarks.length > 1000) errors.push(`${band.label} ${index + 1}行目：備考は1000文字以内で入力してください。`);
    });
  }
  return errors;
}
