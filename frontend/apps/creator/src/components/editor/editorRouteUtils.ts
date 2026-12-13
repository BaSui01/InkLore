import { RecoveryRepository } from "@inklore/recovery";

export const WORKBENCH_OPEN_STORAGE_KEY = "inklore.creator.workbenchOpen";
export const DEFAULT_SIDEBAR_WIDTH = 252;
export const MIN_SIDEBAR_WIDTH = 210;
export const MAX_SIDEBAR_WIDTH = 380;

export type MobileTab = "chapters" | "writing" | "ai";

export function clampSidebarWidth(value: number): number {
  return Math.min(Math.max(value, MIN_SIDEBAR_WIDTH), MAX_SIDEBAR_WIDTH);
}

export function readStoredWorkbenchOpen(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(WORKBENCH_OPEN_STORAGE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
    return null;
  } catch {
    return null;
  }
}

export function writeStoredWorkbenchOpen(open: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WORKBENCH_OPEN_STORAGE_KEY, open ? "1" : "0");
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function formatRecoveryHHMM(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return "--:--";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

export async function deleteChapterRecoveryDrafts(
  repo: RecoveryRepository,
  tenantId: string,
  userId: string,
  novelId: string,
  chapterId: string
): Promise<void> {
  const drafts = await repo.listDrafts(tenantId, userId, novelId);
  const matching = drafts.filter((item) => item.chapter_id === chapterId);
  await Promise.all(matching.map((item) => repo.removeDraft(item.recovery_id)));
}
