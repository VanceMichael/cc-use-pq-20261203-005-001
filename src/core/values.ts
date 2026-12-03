import { createHash } from "node:crypto";

export type Role = "coordinator" | "enumerator" | "reviewer" | "publisher";
export interface Actor {
  role: Role;
  id: string;
  districts: string[];
}
export interface Mark {
  who: string;
  when: number;
}
export class CensusError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number = 409,
  ) {
    super(message);
  }
}
export function need(condition: unknown, code: string, detail: string, status = 409): asserts condition {
  if (!condition) {
    throw new CensusError(code, detail, status);
  }
}
export function permission(actor: Actor, ...roles: Role[]): void {
  need(roles.includes(actor.role), "ROLE", "当前角色不能执行此操作", 403);
}
export function inDistrict(actor: Actor, district: string): void {
  need(actor.districts.includes(district), "DISTRICT", "当前人员无权办理该区域", 403);
}
export function object(value: unknown, label: string): Record<string, unknown> {
  need(typeof value === "object" && value !== null && !Array.isArray(value),
    "INPUT", label + "应为对象", 400);
  return value as Record<string, unknown>;
}
export function string(value: unknown, label: string, limit = 250): string {
  need(typeof value === "string" && value.trim().length > 0 && value.trim().length <= limit,
    "INPUT", label + "为空或超过长度限制", 400);
  return value.trim();
}
export function code(value: unknown, label = "编号"): string {
  const normalized = string(value, label, 56);
  need(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(normalized) && !Object.hasOwn(Object.prototype, normalized),
    "INPUT", label + "格式错误", 400);
  return normalized;
}
export function number(value: unknown, label: string, min: number, max: number): number {
  need(typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max,
    "INPUT", label + "超出整数范围", 400);
  return value;
}
export function time(value: unknown, label: string): number {
  return number(value, label, 0, 8_640_000_000_000_000);
}
export function boolean(value: unknown, label: string): boolean {
  need(typeof value === "boolean", "INPUT", label + "应为真假值", 400);
  return value;
}
export function enumeration<T extends string>(value: unknown, options: readonly T[], label: string): T {
  need(typeof value === "string" && options.includes(value as T), "INPUT", label + "取值无效", 400);
  return value as T;
}
export function list<T>(value: unknown, label: string, parse: (x: unknown) => T, min = 0, max = 2000): T[] {
  need(Array.isArray(value) && value.length >= min && value.length <= max,
    "INPUT", label + "项目数超限", 400);
  return value.map(parse);
}
export function unique<T>(items: readonly T[], label: string): void {
  need(new Set(items).size === items.length, "DUPLICATE", label + "有重复项", 400);
}
export function present<T>(value: T | undefined, label: string): T {
  need(value !== undefined, "MISSING", label + "不存在", 404);
  return value;
}
export function digest(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return "[" + value.map(canonical).join(",") + "]";
  }
  if (value && typeof value === "object") {
    return "{" + Object.entries(value).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => JSON.stringify(key) + ":" + canonical(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}
export function boundedSum(values: Iterable<number>): number {
  let result = 0;
  for (const item of values) {
    result += item;
    need(Number.isSafeInteger(result), "OVERFLOW", "合计超出安全整数范围", 400);
  }
  return result;
}
export function sha(value: unknown, label: string): string {
  need(typeof value === "string" && /^[a-f0-9]{64}$/.test(value), "INPUT", label + "不是有效摘要", 400);
  return value;
}
export function mark(actor: Actor, when: number): Mark {
  return {who: actor.id, when};
}
