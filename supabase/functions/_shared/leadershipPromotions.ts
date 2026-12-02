export const promotionRoles = {
  am: "Assistant Manager",
  gm: "General Manager",
  area_supervisor: "Area Supervisor",
} as const;

export type PromotionRole = keyof typeof promotionRoles;
export type FollowupDays = 60 | 90;

export function promotionDueDate(effectiveDate: string, days: FollowupDays) {
  const date = new Date(`${effectiveDate}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function promotionReviewStatus(dueDate: string, completedAt: string | null, today: string) {
  if (completedAt) return "Completed";
  if (dueDate < today) return "Past due";
  return dueDate === today ? "Due today" : "Upcoming";
}
