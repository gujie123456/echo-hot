import { SITE } from "@aihot/site";
import { useState } from "react";
import { Form, Link } from "react-router";
import type { LocalPublicationEditions } from "@aihot/contracts/admin";
import type { Route } from "./+types/editions";
import { useAdminAction } from "../../features/admin/action";
import { bj, num } from "../../features/admin/format";
import { AdminPage, Badge, Button, ButtonLink, Card, Empty, Input, KV, ReasonDialog } from "../../features/admin/ui";
import { adminGet } from "../../lib/admin.server";

const PAGE_API = "/api/admin/local-publication/editions";
type HeldEdition = LocalPublicationEditions["held"][number];
type RepairResult = Pick<HeldEdition, "kind" | "key"> & { entries: number };

const EDITION_NAME = { daily: "日报", weekly: "周报", monthly: "月报" } as const;
const REASON_LABEL: Readonly<Record<string, string>> = {
  factual_correction_requires_regeneration: "引用稿件已更正，需要重新核验刊物",
  citation_not_public: "引用稿件当前不可公开",
  title_not_current_source_fact: "标题与稿件现行版本不一致",
  summary_not_current_source_fact: "摘要与稿件现行版本不一致",
  source_not_traceable: "出处或原文链接无法核对",
  fact_without_current_evidence: "事件缺少当前的原文依据",
  publication_date_mismatch: "原文发布日期不一致",
  timeline_date_mismatch: "稿件归属日期不一致",
  missing_impact_facts: "缺少可以核验的经营事实",
  high_risk_or_invalid_impact_requires_review: "经营影响需要人工复核",
  unverified_fact: "稿件中的事实尚未核实",
  date_without_original_evidence: "原文未能支持所写日期",
  impact_dimensions_exceed_limit: "经营影响范围超出已核对的内容",
  duplicate_main_citation: "主稿引用重复",
  lead_not_cited: "头条稿件缺少引用",
  headline_not_lead_fact: "刊物标题与头条稿件不一致",
  highlight_not_cited: "重点稿件缺少引用",
  story_order_not_cited_set: "稿件顺序与引用清单不一致",
  generation_failed: "重新编排未通过",
};

export async function loader({ request }: Route.LoaderArgs) {
  const day = new URL(request.url).searchParams.get("day");
  return adminGet<LocalPublicationEditions>(request, day ? `${PAGE_API}?${new URLSearchParams({ day })}` : PAGE_API);
}

export const meta: Route.MetaFunction = () => [{ title: `出刊管理 · ${SITE.name} 后台` }];

function Reasons({ reasons }: { reasons: string[] }) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-ink-2">
      {reasons.map((reason) => {
        const citation = /^([a-zA-Z0-9_-]+): ([a-z_]+)$/.exec(reason);
        const code = citation?.[2] ?? reason.split(":", 1)[0];
        const label = Object.hasOwn(REASON_LABEL, code) ? REASON_LABEL[code] : "该项还需复核";
        const item = citation?.[1];
        return (
          <li key={reason}>
            {label}
            {item && item !== "missing-item" && <Link to={`/admin/content/${item}`} className="ml-2 text-accent hover:underline">查看引用稿件</Link>}
          </li>
        );
      })}
    </ul>
  );
}

function Preflight({ check }: { check: LocalPublicationEditions["preflight"] }) {
  const status = check.quality?.status;
  return (
    <Card
      title="日报出刊预检"
      right={status === "failed" ? <Badge tone="bad">核验未通过</Badge>
        : status === "passed" ? <Badge tone="ok">核验通过</Badge> : <Badge>暂无材料可核验</Badge>}
    >
      <div className="space-y-4">
        <Form method="get" className="flex flex-wrap items-end gap-2" key={check.key}>
          <div>
            <label htmlFor="edition-day" className="mb-1 block text-[12.5px] font-medium text-ink-2">日报刊期</label>
            <Input id="edition-day" type="date" name="day" defaultValue={check.key} required />
          </div>
          <Button type="submit">检查刊期</Button>
        </Form>
        <KV items={[
          ["截稿时间", `${bj(check.cutoffAt, true)}（北京时间）`],
          ["本次预检", `${bj(check.checkedAt, true)}（北京时间）`],
          ["已判断材料", `${num(check.judged)} 条`],
          ["当前预检的重点稿件", `${num(check.entries)} 条`],
        ]} />
        {check.quality?.status === "failed" && <Reasons reasons={check.quality.failedReasons} />}
        <p className="text-[13px] leading-relaxed text-ink-3">预检只检查当前材料。实际出刊由截稿后的定时任务决定。</p>
      </div>
    </Card>
  );
}

export default function Editions({ loaderData }: Route.ComponentProps) {
  const [target, setTarget] = useState<HeldEdition | null>(null);
  const [restored, setRestored] = useState<RepairResult | null>(null);
  const { run, busy } = useAdminAction();

  return (
    <AdminPage
      title="出刊管理"
      subtitle="检查日报准备情况，核对因稿件勘误暂停展示的刊物。"
      actions={<ButtonLink to="/admin/runs">查看运行记录</ButtonLink>}
    >
      <div className="space-y-5">
        <Preflight check={loaderData.preflight} />
        <Card title="待恢复的刊物" pad={false}>
          {restored && (
            <p role="status" className="border-b border-line px-4 py-3 text-[13px] text-ok">
              {`${EDITION_NAME[restored.kind]} ${restored.key} 已恢复展示，重点稿件 ${num(restored.entries)} 条。`}
              <Link to={`/${restored.kind}/${restored.key}`} className="ml-2 text-accent hover:underline">查看刊物</Link>
            </p>
          )}
          {loaderData.held.length ? (
            <ul className="divide-y divide-line">
              {loaderData.held.map((row) => (
                <li key={`${row.kind}-${row.key}`} className="space-y-2 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-[13.5px] font-medium text-ink">{EDITION_NAME[row.kind]} {row.key}</h3>
                    <Button size="sm" onClick={() => setTarget(row)} disabled={busy}>复核并恢复</Button>
                  </div>
                  <p className="text-[12.5px] text-ink-3">最近核验 {bj(row.checkedAt, true)}（北京时间）</p>
                  <Reasons reasons={row.failedReasons} />
                </li>
              ))}
            </ul>
          ) : <Empty>当前没有因勘误暂停展示的刊物。</Empty>}
        </Card>
      </div>
      <ReasonDialog
        open={target !== null}
        title={target ? `恢复${EDITION_NAME[target.kind]} ${target.key}` : "恢复刊物"}
        description={target?.kind === "daily"
          ? "请先核对引用稿件。刊物重新通过核验后恢复展示。"
          : "请先确认本期覆盖的日报已经恢复。刊物重新通过核验后恢复展示。"}
        confirmLabel="确认恢复"
        busy={busy}
        onClose={() => { if (!busy) setTarget(null); }}
        onSubmit={async (reason) => {
          if (!target || busy) return false;
          const { kind, key, revision, holdVersion } = target;
          const result = await run<RepairResult>("POST", `${PAGE_API}/repair`, { kind, key, revision, holdVersion, reason }, { label: `repair-${kind}-${key}` });
          if (!result) return false;
          setRestored(result);
          return true;
        }}
      />
    </AdminPage>
  );
}
