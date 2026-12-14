import { useId, useState } from "react";
import { estimateSavings, validAmount, type SavingsInputs } from "./savings";
import "./savings.css";

const fields = [
  ["tasks", "每月同类任务量", "次/月"],
  ["before", "原来每次用时", "分钟/次"],
  ["after", "AI 后每次用时（含复核）", "分钟/次"],
  ["hourly", "人工时薪", "元/小时"],
  ["fee", "每月工具费", "元/月"],
] as const;

function yuan(cents: bigint) {
  const abs = cents < 0n ? -cents : cents;
  return (cents < 0n ? "−" : "") + (abs / 100n).toLocaleString("zh-CN") + "." + String(abs % 100n).padStart(2, "0");
}

export function SavingsCalculator({ workflow }: { workflow: string }) {
  const [inputs, setInputs] = useState<SavingsInputs>({tasks:"", before:"", after:"", hourly:"", fee:""});
  const id = useId();
  if (!["内容制作", "直播运营", "店铺运营"].includes(workflow)) return null;
  const result = estimateSavings(inputs);
  return (
    <details className="savings-tool">
      <summary>试算这项应用是否省钱</summary>
      <div className="savings-inner">
        <p>选一项质量要求相同的任务，填入实际用时和成本。节省的工时按时薪折算。</p>
        <div className="savings-fields">
          {fields.map(([key, label, unit]) => {
            const invalid = !!inputs[key].trim() && !validAmount(key, inputs[key]);
            return <div key={key}>
              <label htmlFor={id+key}>{label}</label>
              <div className="savings-input"><input id={id+key} type="text" inputMode={key==="tasks"?"numeric":"decimal"}
                value={inputs[key]} maxLength={18} autoComplete="off" aria-invalid={invalid || undefined}
                aria-describedby={id+key+"-unit"+(invalid ? " "+id+key+"-error" : "")}
                onChange={e=>setInputs({...inputs,[key]:e.target.value})} />
                <span id={id+key+"-unit"}>{unit}</span></div>
              {invalid && <span id={id+key+"-error"} className="savings-error">{key==="tasks"?"请填零或正整数。":"请填非负数，最多两位小数。"}</span>}
            </div>;
          })}
        </div>
        <div className="savings-answer" aria-live="polite" aria-atomic="true">
          {result ? <dl>
            <div><dt>当月净节省</dt><dd>{yuan(result.netCents)} <small>元</small></dd></div>
            <div><dt>回本任务量</dt><dd>{result.breakEven===null ? "无法回本" : <>{result.breakEven.toLocaleString("zh-CN")} <small>次/月</small></>}</dd></div>
          </dl> : <p>填完整五项数据后查看试算结果。</p>}
        </div>
        <p className="savings-note">月净节省 = 每次省下的分钟数 ÷ 60 × 时薪 × 月任务量 − 月工具费。回本任务量按整次向上取整。</p>
      </div>
    </details>
  );
}
