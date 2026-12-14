import { SITE } from "@aihot/site";

/** The filing numbers mainland-China sites must show at the bottom of the page, each linked to its registry:
 *  the public-security number first, then the ICP number. */
export function Filings({ className }: { className: string; badgeSize: number }) {
  return (
    <>
      {SITE.psb && (
        <a
          href={`https://beian.mps.gov.cn/#/query/webSearch?code=${SITE.psb.replace(/\D/g, "")}`}
          target="_blank"
          rel="noreferrer"
          className={`inline-flex items-center gap-1 ${className}`}
        >
          {SITE.psb}
        </a>
      )}
      {SITE.icp && (
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" className={className}>
          {SITE.icp}
        </a>
      )}
    </>
  );
}
