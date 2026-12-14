import type { SiteItemDetail } from "@aihot/contracts/site";
import { addDays } from "@aihot/contracts/time";

function calendarText(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\r\n|\r|\n/g, "\\n").replace(/[,;]/g, "\\$&")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
}

function foldLine(line: string) {
  const encoder = new TextEncoder();
  let output = "", bytes = 0;
  for (const char of line) {
    const size = encoder.encode(char).length;
    if (bytes + size > 75) {
      output += "\r\n ";
      bytes = 1;
    }
    output += char;
    bytes += size;
  }
  return output;
}

export function EffectiveDateDownload({ item }: { item: SiteItemDetail }) {
  const event = item.officialEvidence?.effectiveDate;
  if (!event || !item.selected || !item.officialEvidence?.quote.trim()) return null;
  let original: URL;
  try { original = new URL(item.links.original); } catch { return null; }
  const stamp = new Date(event.checkedAt);
  const date = new Date(event.day + "T00:00:00Z");
  if (original.protocol !== "https:" || original.username || original.password
    || !Number.isFinite(date.getTime()) || !Number.isFinite(stamp.getTime()) || date.toISOString().slice(0, 10) !== event.day
    || (event.phase !== "announced" && event.phase !== "effective")) return null;
  const context = event.expected ? "预计生效，仍待平台正式通知" : event.phase === "announced" ? "平台公告列明的主要调整生效日" : "已按官方原文核实的规则生效日";
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ECHO HOT//Merchant Rules//ZH-CN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", "UID:" + encodeURIComponent(item.id) + ".effective@echo-hot",
    "DTSTAMP:" + stamp.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z"),
    "DTSTART;VALUE=DATE:" + event.day.replace(/-/g, ""),
    "DTEND;VALUE=DATE:" + addDays(event.day, 1).replace(/-/g, ""),
    "SUMMARY:" + calendarText((event.expected ? "预计生效日 · " : "生效日 · ") + item.title),
    "DESCRIPTION:" + calendarText(context + "。来源：" + item.source.name + "\n" + item.officialEvidence.quote),
    "URL:" + original.href, "TRANSP:TRANSPARENT", "END:VEVENT", "END:VCALENDAR",
  ];
  const document = lines.map(foldLine).join("\r\n") + "\r\n";
  return <a className="inline-flex items-center gap-1 text-[13px] font-medium text-accent underline-offset-4 hover:underline focus-visible:underline"
    href={"data:text/calendar;charset=utf-8," + encodeURIComponent(document)} download={"echo-hot-" + event.day + ".ics"}>
    {event.expected ? "加入预计生效日历" : "加入生效日历"}
  </a>;
}
