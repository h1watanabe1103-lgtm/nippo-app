export interface SavedWorkItem {
  id: number;
  userId: number;
  name: string;
  startTime: string;
  endTime: string;
  category: string;
  content: string;
  deliverable: string;
  isCompleted: boolean;
  issueAndAction: string;
}

export type SavedWorkItemInput = Omit<SavedWorkItem, "id" | "userId">;
