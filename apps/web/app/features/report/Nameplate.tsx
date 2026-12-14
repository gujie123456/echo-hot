const NAMEPLATES = { daily: "电商日报", weekly: "电商周报", monthly: "电商月报", archive: "电商情报档案" } as const;

/** Live text keeps the new industry's nameplate legible without reusing the old brand artwork. */
export function Nameplate({ which, className = "" }: { which: keyof typeof NAMEPLATES; className?: string }) {
  const title = NAMEPLATES[which];
  return <svg viewBox={`0 0 ${title.length * 100 + 8} 112`} className={className} aria-hidden="true" focusable="false">
    <text x="0" y="88" fontSize="96" fontWeight="900" fontFamily="Songti SC, STSong, SimSun, Georgia, serif" className="fill-ink">{title}</text>
  </svg>;
}
