import { addDays, beijingDate } from "@aihot/contracts/time";
import type { MerchantAgenda, MerchantDate } from "@aihot/contracts/merchant-agenda";

const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** Compare the publisher's calendar days. Reading a schedule never makes it a news event. */
export function merchantAgenda(notes: readonly MerchantDate[], now = new Date()): MerchantAgenda {
  const day = beijingDate(now);
  const active: MerchantDate[] = [], upcoming: MerchantDate[] = [];
  for (const row of notes) {
    if (!(Date.parse(row.checkedAt) <= now.getTime()) || row.to < row.from) continue;
    const local = row.zone === "Asia/Shanghai" ? day : eastern.format(now);
    if (row.to < local || (row.endsAt && Date.parse(row.endsAt) <= now.getTime())) continue;
    if (row.from <= local) active.push(row);
    else if (row.from <= addDays(local, 30)) upcoming.push(row);
  }
  active.sort((a,b) => a.to.localeCompare(b.to) || a.platform.localeCompare(b.platform));
  upcoming.sort((a,b) => a.from.localeCompare(b.from) || a.platform.localeCompare(b.platform));
  return { day, active, upcoming };
}
