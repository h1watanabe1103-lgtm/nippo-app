export const WORK_CATEGORIES = ["設計", "開発", "テスト", "調査", "会議", "お客様対応", "面談", "顔合せ", "その他"] as const;

export type WorkCategory = (typeof WORK_CATEGORIES)[number];

export interface WorkRow {
  id: string;
  startTime: string;
  endTime: string;
  category: WorkCategory;
  content: string;
  deliverable: string;
  isCompleted: boolean;
  issueAndAction: string;
}

export interface DailyReportInput {
  targetDate: string;
  userId: number;
  reflection: string;
  earlyMinutes: number;
  overtimeMinutes: number;
  lateEarlyOutMinutes: number;
  items: WorkRow[];
}

export interface UserOption {
  id: number;
  name: string;
}

export interface DailyReportSummary {
  workMinutes: number;
  earlyMinutes: number;
  overtimeMinutes: number;
  earlyOvertimeMinutes: number;
  netWorkMinutes: number;
  idleMinutes: number;
}
