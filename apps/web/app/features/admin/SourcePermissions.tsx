import { useState } from "react";
import { SOURCE_CAPABILITIES, type SourceCapability, type SourcePermission, type SourcePermissionUpdate, type SourceReviewState } from "@aihot/contracts/source-permissions";
import { useAdminAction } from "./action";
import { Badge, Button, Card, Field, Input, Select, Textarea } from "./ui";

const STATE_LABELS: Record<SourceReviewState, string> = { pending: "待审核", approved: "已批准", rejected: "已拒绝", revoked: "已撤销" };
const CAPABILITY_LABELS: Record<SourceCapability, string> = {
  collect: "采集条目", fetch_body: "抓取正文", store_body: "存储正文", send_model: "发送模型",
  use_images: "使用图片", publish_summary: "发布摘要", site_fulltext: "站内全文", syndicate_fulltext: "对外全文",
};

/** Each right is reviewed separately; existing source settings cannot grant a permission. */
export function SourcePermissions({ permission }: { permission: SourcePermission }) {
  const { run, busy } = useAdminAction();
  const [draft, setDraft] = useState<SourcePermissionUpdate>(() => ({
    expectedRevision: permission.revision, state: permission.state, capabilities: permission.capabilities,
    evidence: permission.evidence, validFrom: permission.validFrom, expiresAt: permission.expiresAt, bodyRetentionDays: permission.bodyRetentionDays, reason: "",
  }));
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const save = async () => {
    setError(null);
    if (!draft.reason.trim()) { setError("请填写本次审核或撤销的原因。"); return; }
    if (draft.bodyRetentionDays !== null && (!Number.isInteger(draft.bodyRetentionDays) || draft.bodyRetentionDays <= 0)) {
      setError("正文保留天数须为正整数；留空表示仅以许可有效期限制。"); return;
    }
    for (const date of [draft.validFrom, draft.expiresAt]) {
      if (date && (!/(Z|[+-]\d{2}:\d{2})$/.test(date) || !Number.isFinite(Date.parse(date)))) {
        setError("日期必须是带时区的 ISO 时间，例如 2026-12-01T00:00:00Z。"); return;
      }
    }
    if (draft.state === "approved" && (!draft.evidence.trim() || !draft.validFrom || !draft.expiresAt || Date.parse(draft.expiresAt) <= Date.now() || Date.parse(draft.expiresAt) <= Date.parse(draft.validFrom))) {
      setError("批准前请提供授权证据、明确生效时间及晚于生效时间的未来到期时间。"); return;
    }
    const result = await run<SourcePermission>("PUT", `/api/admin/source-permissions/${encodeURIComponent(permission.sourceId)}`, draft, { success: "权限审核已保存", label: "source-permission" });
    setFailed(!result);
  };
  return <Card title="信源权限审核" right={<Badge tone={permission.state === "approved" ? "accent" : "muted"}>{STATE_LABELS[permission.state]} · 版本 {permission.revision}</Badge>}>
    <p className="mb-4 text-[12.5px] leading-relaxed text-ink-3">默认不授权，八项能力独立审核。RSS、robots、可访问性、付费账号或下方的全文配置均不代表授权。批准状态也须同时满足证据、有效期和对应能力；全站安全阀仍独立生效。</p>
    <fieldset disabled={busy} className="space-y-4 disabled:opacity-60">
      <Field label="审核状态">
        <Select aria-label="权限审核状态" value={draft.state} onChange={(e) => { const state = e.target.value as SourceReviewState; setDraft({ ...draft, state, capabilities: state === "revoked" || state === "rejected" ? [] : draft.capabilities }); }}>
          {Object.entries(STATE_LABELS).map(([state, label]) => <option key={state} value={state}>{label}</option>)}
        </Select>
      </Field>
      <fieldset className="grid gap-2 sm:grid-cols-2"><legend className="mb-2 text-[12.5px] font-medium text-ink-2">独立能力（未勾选即不授权）</legend>
        {SOURCE_CAPABILITIES.map((capability) => <label key={capability} className="flex min-h-9 items-center gap-2 text-[13px] text-ink-2">
          <input type="checkbox" className="size-4 accent-[var(--accent)]" checked={draft.capabilities.includes(capability)} onChange={(e) => setDraft({ ...draft, capabilities: SOURCE_CAPABILITIES.filter((key) => key === capability ? e.target.checked : draft.capabilities.includes(key)) })} />
          {CAPABILITY_LABELS[capability]}
        </label>)}
      </fieldset>
      <Field label="授权证据" hint="记录授权文件、范围、权利人及可复核地址；请勿填入密钥或个人敏感信息。">
        <Textarea aria-label="授权证据" rows={3} maxLength={20000} value={draft.evidence} onChange={(e) => setDraft({ ...draft, evidence: e.target.value })} />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="生效时间（ISO，必须带时区）"><Input aria-label="权限生效时间" placeholder="2026-12-01T00:00:00Z" value={draft.validFrom ?? ""} onChange={(e) => setDraft({ ...draft, validFrom: e.target.value || null })} /></Field>
        <Field label="到期时间（ISO，必须带时区）"><Input aria-label="权限到期时间" placeholder="2027-01-01T00:00:00Z" value={draft.expiresAt ?? ""} onChange={(e) => setDraft({ ...draft, expiresAt: e.target.value || null })} /></Field>
      </div>
      <Field label="正文保留天数（可留空）" hint="正整数；留空仅按许可有效期限制，不代表永久保存。填写后按首次发现/回执创建时间额外限制正文年龄，不自动推断合法期限。"><Input aria-label="正文保留天数" type="number" min={1} step={1} value={draft.bodyRetentionDays ?? ""} onChange={(e) => setDraft({ ...draft, bodyRetentionDays: e.target.value === "" ? null : Number(e.target.value) })} /></Field>
      <p className="text-[12px] leading-relaxed text-ink-4">到期、撤销或超过正文保留期限即停止相应访问。权限更新触发清理；worker 运行时每天执行物理清理，停机后需恢复 worker 完成清理。已审核：{permission.reviewedBy ?? "尚无"}{permission.reviewedAt ? ` · ${permission.reviewedAt}` : ""}</p>
      <Field label="本次操作原因（审计必填）"><Textarea aria-label="权限操作原因" rows={2} maxLength={2000} value={draft.reason} onChange={(e) => setDraft({ ...draft, reason: e.target.value })} /></Field>
      {error && <p role="alert" className="text-[12.5px] text-hot">{error}</p>}
      {failed && <p role="alert" className="text-[12.5px] text-hot">未保存。若提示版本冲突，请刷新页面读取最新审核，勿覆盖他人的修改。</p>}
      <div className="flex justify-end"><Button tone={draft.state === "revoked" ? "danger" : "primary"} busy={busy} onClick={save}>保存权限审核</Button></div>
    </fieldset>
  </Card>;
}
