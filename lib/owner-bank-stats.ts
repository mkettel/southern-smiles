export const OWNER_BANK_PRACTICE = "4410400a-84eb-4984-a7f9-68661bdb5213";
export const OWNER_BANK_CONNECTION = "e0e099f2-1339-4d85-b44e-77676038ff65";
export const OWNER_BANK_STAT_IDS = [
  "a0e7b507-9449-48d8-b8e4-211c76f48619",
  "cd30c545-6f28-4479-9cb0-0a9989653a64",
] as const;

export function isOwnerBankStat(statId: string, weekStart: string) {
  return weekStart >= "2026-11-30" && OWNER_BANK_STAT_IDS.some(id => id === statId);
}
