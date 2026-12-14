import { SITE } from "../site.ts";

/** An original E/echo mark: three signal bars with a warm signal point. */
export function Wordmark({ size = 24, className = "", title = SITE.name }: { size?: number; className?: string; title?: string }) {
  return <span className={`inline-flex items-center gap-[0.3em] leading-none ${className}`} style={{ fontSize: size }} aria-label={title} role="img">
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true" className="shrink-0 text-accent">
      <path d="M7 7h14M7 16h11M7 25h14M7 7v18" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
      <circle cx="26" cy="9" r="3" fill="#c9583c" />
    </svg>
    <span aria-hidden="true" className="flex flex-col gap-[0.28em]">
      <span style={{ fontSize: size * 0.79 }} className="whitespace-nowrap font-black tracking-[-0.04em]">ECHO HOT</span>
      <span style={{ fontSize: size * 0.35 }} className="whitespace-nowrap font-medium tracking-[0.08em] text-ink-3">{SITE.tagline}</span>
    </span>
  </span>;
}

export function RingMark({ className = "", spinning = false }: { className?: string; spinning?: boolean }) {
  return <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <g style={spinning ? { transformOrigin: "12px 12px", animation: "spin-slow 1.1s linear infinite" } : undefined}>
      <path d="M18.4 5.6a9 9 0 1 0 2.3 9.1" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M9 8h5M9 12h4M9 16h5M9 8v8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </g>
  </svg>;
}
