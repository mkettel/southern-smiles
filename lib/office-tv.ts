import type { SupabaseClient } from "@supabase/supabase-js";
import { getCurrentWeekStart, getLastNWeeks, formatWeekLabel } from "./constants";
import { type ConditionName } from "./conditions";
import { computeOverall } from "./dashboard-overall";
import { isNewPatientBookingsInput } from "./stat-formulas";

import type { GoodDirection } from "./conditions";
import type { StatType } from "./types";

export async function officeDisplay(db: SupabaseClient, practice: string) {
  const week = getCurrentWeekStart();
  const weeks = getLastNWeeks(week, 5);
  const { data: divisions } = await db.from("divisions").select("id,number,name,color")
    .eq("practice_id", practice).eq("is_private", false).in("number", [1,2,3,4,5,6]).order("number").throwOnError();
  const { data: posts } = await db.from("posts").select("id,division_id").eq("practice_id", practice)
    .in("division_id", divisions.map(d => d.id)).throwOnError();
  const { data: raw } = await db.from("stats")
    .select("id,name,post_id,stat_type,good_direction,overall_condition")
    .eq("practice_id", practice).eq("is_active", true).eq("is_private", false)
    .in("post_id", posts.map(p => p.id)).order("display_order").throwOnError();
  const stats = raw.filter(s => !isNewPatientBookingsInput(s));
  const ids = stats.map(s => s.id);
  type Entry = { stat_id: string; week_start: string; value: number; previous_value: number | null;
    final_condition: ConditionName | null; auto_condition: ConditionName | null };
  const history = new Map<string, Map<string, Entry>>();
  for (let offset = 0; ids.length; offset += 500) {
    const { data } = await db.from("stat_entries")
      .select("stat_id,week_start,value,previous_value,final_condition,auto_condition")
      .eq("practice_id", practice).in("stat_id", ids).lte("week_start", week)
      .order("id").range(offset, offset + 499).throwOnError();
    for (const row of data as Entry[]) {
      const series = history.get(row.stat_id) ?? new Map<string, Entry>();
      const existing = series.get(row.week_start);
      if (existing) existing.value += Number(row.value);
      else series.set(row.week_start, { ...row, value: Number(row.value) });
      history.set(row.stat_id, series);
    }
    if (data.length < 500) break;
  }
  return { week: formatWeekLabel(week), divisions: divisions.map(d => {
    const postIds = new Set(posts.filter(p => p.division_id === d.id).map(p => p.id));
    return { number: d.number, name: d.name, color: d.color, cards: stats.filter(s => postIds.has(s.post_id)).map(s => {
      const series = history.get(s.id);
      const recent = weeks.map(w => series?.get(w));
      const current = recent.at(-1);
      const previous = recent.slice(0,-1).reverse().find(Boolean);
      const totals = Array.from(series?.values() ?? [], e => ({ week_start: e.week_start, total: e.value }));
      return {
        stat: { id: String(s.id), name: String(s.name), good_direction: s.good_direction as GoodDirection,
          stat_type: s.stat_type as StatType, overall_condition: s.overall_condition as ConditionName | null },
        division: { color: String(d.color) },
        currentEntry: current ? { value: current.value, previous_value: previous?.value ?? current.previous_value,
          final_condition: current.final_condition, auto_condition: current.auto_condition } : null,
        previousEntry: previous ? { value: previous.value, final_condition: previous.final_condition, auto_condition: previous.auto_condition } : null,
        sparklineData: weeks.map((w,i) => ({ week: w, value: recent[i]?.value ?? 0 })),
        overallAuto: computeOverall(totals, s.good_direction as GoodDirection),
      };
    }) };
  }) };
}

export type OfficeFeed = Awaited<ReturnType<typeof officeDisplay>>;
