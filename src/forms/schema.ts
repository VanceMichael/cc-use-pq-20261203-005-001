import { code, digest, enumeration, list, need, number, object, present, string, time, unique } from "../core/values.js";
import type { Mark } from "../core/values.js";
import { kinds } from "../frame/directory.js";
import type { Campaign, Kind } from "../frame/directory.js";

export type Metric = "areaSqm" | "headCount" | "workers";
export const metrics = ["areaSqm", "headCount", "workers"] as const;
export interface Requirement {
  metric: Metric;
  label: string;
  min: number;
  max: number;
  required: boolean;
}
export interface Form {
  id: string;
  campaign: string;
  effectiveAt: number;
  byKind: Record<Kind, Requirement[]>;
  revisionHash: string;
  mark: Mark;
}
export interface Forms {
  versions: Record<string, Form>;
}
export type Answers = Partial<Record<Metric, number>>;

function requirement(input: unknown): Requirement {
  const row = object(input, "指标要求");
  const min = number(row.min, "下限", 0, 100_000_000);
  const max = number(row.max, "上限", min, 100_000_000);
  need(typeof row.required === "boolean", "INPUT", "应注明是否必填", 400);
  return {metric: enumeration(row.metric, metrics, "指标"), label: string(row.label, "指标名称"), min, max,
    required: row.required};
}

export function publishForm(forms: Forms, campaign: Campaign, raw: unknown, mark: Mark): Form {
  const data = object(raw, "登记表");
  const id = code(data.id, "表版本");
  need(!forms.versions[id], "FORM_EXISTS", "表版本编号已使用");
  const effectiveAt = time(data.effectiveAt, "生效时间");
  need(effectiveAt >= mark.when && effectiveAt >= campaign.opens && effectiveAt < campaign.closes,
    "FORM_WINDOW", "表版本的生效时间应在未来登记期内", 400);
  need(!Object.values(forms.versions).some(x => x.campaign === campaign.id && x.effectiveAt === effectiveAt),
    "FORM_DUPLICATE_TIME", "同批次已有同时生效的版本");
  const input = object(data.byKind, "分类表");
  need(Object.keys(input).length === kinds.length, "FORM_COVERAGE", "每种对象都应有表型", 400);
  const byKind = {} as Record<Kind, Requirement[]>;
  for (const kind of kinds) {
    const rules = list(input[kind], "指标要求", requirement, 1, metrics.length);
    unique(rules.map(x => x.metric), "指标");
    need(rules.some(x => x.required), "FORM_COVERAGE", "每种对象至少需登记一项指标", 400);
    byKind[kind] = rules;
  }
  const terms = { id, campaign: campaign.id, effectiveAt, byKind };
  const form = {...terms, revisionHash: digest(terms), mark};
  forms.versions[id] = form;
  return form;
}
export function formAt(forms: Forms, campaign: Campaign, id: unknown): Form {
  const form = present(forms.versions[code(id, "表版本")], "登记表");
  need(form.campaign === campaign.id, "FORM_SCOPE", "登记表不属于此批次");
  return form;
}
export function effectiveForm(forms: Forms, campaign: Campaign, observed: number): Form {
  const versions = Object.values(forms.versions).filter(x =>
    x.campaign === campaign.id && x.effectiveAt <= observed);
  versions.sort((a, b) => b.effectiveAt - a.effectiveAt);
  return present(versions[0], "该时刻生效的登记表");
}
export function validateAnswers(form: Form, kind: Kind, raw: unknown): Answers {
  const input = object(raw, "指标数据");
  const allowed = new Set<string>(form.byKind[kind].map(x => x.metric));
  for (const key of Object.keys(input)) {
    need(allowed.has(key), "FORM_UNKNOWN_ANSWER", "本表无该指标：" + key, 400);
  }
  const answers: Answers = {};
  for (const rule of form.byKind[kind]) {
    const rawValue = input[rule.metric];
    need(rawValue !== undefined || !rule.required, "FORM_REQUIRED", "缺少指标：" + rule.label, 400);
    if (rawValue !== undefined) {
      answers[rule.metric] = number(rawValue, rule.label, rule.min, rule.max);
    }
  }
  return answers;
}
export function previewForm(form: Form, kind: Kind) {
  return {id: form.id, hash: form.revisionHash, effectiveAt: form.effectiveAt, metrics: form.byKind[kind]};
}
