export const PLAN_TIME_BANDS = [
  { id: 1, label: "午前", start: "09:00", end: "12:30" },
  { id: 2, label: "午後（前半）", start: "13:15", end: "15:15" },
  { id: 3, label: "午後（後半）", start: "15:25", end: "18:00" },
] as const;

export const PLAN_CATEGORIES = ["開発", "設計", "調査", "会議", "レビュー", "問い合わせ対応", "その他"] as const;

export type PlanTimeBandId = (typeof PLAN_TIME_BANDS)[number]["id"];
export type PlanCategory = (typeof PLAN_CATEGORIES)[number];

export interface PlanTaskInput {
  id: string;
  category: PlanCategory | "";
  taskName: string;
  estimatedMinutes: number | null;
  deadline: string;
  remarks: string;
}

export type PlanTasksByBand = Record<PlanTimeBandId, PlanTaskInput[]>;

export interface BusinessPlanInput {
  targetDate: string;
  userId: number;
  proposalCount: number;
  resultCheckCount: number;
  priorityResponse: string;
  slots: PlanTasksByBand;
}

export interface BusinessPlanUser {
  id: number;
  name: string;
}

export interface BusinessPlanRecord extends BusinessPlanInput {
  reportId: number;
}
