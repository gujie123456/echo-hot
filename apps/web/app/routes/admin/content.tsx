import { SITE } from "@aihot/site";
import { Form, Link, useNavigate } from "react-router";
import type { Route } from "./+types/content";
import type { AdminContentRow, AdminContentSearch } from "@aihot/contracts/admin";
import { adminGet } from "../../lib/admin.server";
import { VISIBILITY_LABEL } from "../../features/admin/labels";
import { AdminPage, Badge, Button, Card, DataTable, Empty, Input, Time } from "../../features/admin/ui";


export async function loader({ request }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  const blocked = params.get("prefilter") === "blocked";
  if (!q && !blocked) return { q, blocked, rows: [] as AdminContentRow[] };
  const query = new URLSearchParams({ q });
  if (blocked) query.set("prefilter", "blocked");
  const { rows } = await adminGet<AdminContentSearch>(request, `/api/admin/content?${query}`);
  return { q, blocked, rows };
}

export const meta: Route.MetaFunction = () => [{ title: `内容诊断 · ${SITE.name} 后台` }];

export default function Content({ loaderData }: Route.ComponentProps) {
  const { q, blocked, rows } = loaderData;
  const navigate = useNavigate();
  return (
    <AdminPage title="内容诊断" subtitle="按 ID、原文链接或标题找到任何一条内容，看它从信源到公开出口的完整链路；下架、仅摘要、人工修正和重处理都在详情页。">
      <Form key={JSON.stringify([q, blocked])} method="get" className="mb-5 max-w-2xl">
        <div className="flex gap-2">
          <Input name="q" defaultValue={q} placeholder="内容 ID、URL 或标题关键词" aria-label="搜索内容" autoFocus />
          <Button type="submit" tone="primary">查找</Button>
        </div>
        <label className="mt-3 inline-flex items-center gap-2 text-sm">
          <input type="checkbox" name="prefilter" value="blocked" defaultChecked={blocked} />
          只看因相关性被筛掉的内容
        </label>
      </Form>
      {(q || blocked) && (
        <Card pad={false} title={q ? `“${q}” 的结果` : "相关性筛除记录"} right={<span>{rows.length === 50 ? "仅显示最近 50 条" : `${rows.length} 条`}</span>}>
          <DataTable
            rows={rows}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/admin/content/${r.id}`)}
            empty="没有找到。URL 会先规范化再比对；标题支持中英文片段。"
            columns={[
              {
                key: "t",
                label: "标题",
                render: (r) => (
                  <div className="min-w-[320px]">
                    <Link to={`/admin/content/${r.id}`} className="font-medium text-ink hover:text-accent" onClick={(e) => e.stopPropagation()}>{r.title}</Link>
                    <div className="font-mono text-[11.5px] text-ink-4">{r.id}</div>
                  </div>
                ),
              },
              { key: "src", label: "信源", render: (r) => <span className="whitespace-nowrap">{r.source}</span> },
              {
                key: "st",
                label: "状态",
                render: (r) => (
                  <span className="flex flex-wrap gap-1">
                    {r.selected && <Badge tone="accent">精选</Badge>}
                    {r.visibility && <Badge tone={r.visibility === "public" ? "muted" : "warn"}>{VISIBILITY_LABEL[r.visibility] ?? r.visibility}</Badge>}
                    {r.processing_state === "blocked" ? <Badge>相关性筛除</Badge> : !r.visibility && <Badge>{r.processing_state}</Badge>}
                  </span>
                ),
              },
              { key: "sc", label: "分数", align: "right", render: (r) => r.score ?? "—" },
              { key: "d", label: "发现", render: (r) => <Time at={r.discovered_at} /> },
            ]}
          />
        </Card>
      )}
      {!q && !blocked && <Empty>输入关键词查找，或勾选相关性筛除记录后查找。</Empty>}
    </AdminPage>
  );
}
