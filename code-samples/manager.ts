import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { RunInfo } from "./digest";

/**
 * The Manager Assistant. After the agents have run, it turns each agent's findings that need action into real tasks for the right people.
 * The rules are fixed and written here; there is no AI model. A finding becomes at most one open task at a time (the database refuses a second
 * one until the first is closed) and at most one new task per finding per week. A person owns every task and can close it.
 */
export type TaskPlan = {
  agent: string; baseKey: string; findingKey: string; title: string; instructions: string; roles: string[];
  client: string | null; priority: "high" | "normal"; dueDays: number;
};

/** Who receives the task, in order: the first role that has active staff gets it (the owner if nobody does). The Manager's own findings are about tasks, so it makes none. */
const ROUTE: Record<string, { label: string; roles: string[] }> = {
  seo_research: { label: "SEO", roles: ["seo_specialist", "general_manager"] },
  aeo_research: { label: "AEO", roles: ["aeo_specialist", "general_manager"] },
  client_success_assistant: { label: "Client", roles: ["client_success", "general_manager"] },
  reporting_assistant: { label: "Reports", roles: ["general_manager"] },
  // HR findings name staff and dates. The General Manager has no HR access, so an HR task goes to the HR Manager only (the owner if there is none)
  // and its text carries no names or dates: whoever opens the link needs HR access to see the detail.
  hr_assistant: { label: "HR", roles: ["hr_manager"] },
  business_development: { label: "Sales", roles: ["sales_manager", "sales_specialist", "general_manager"] },
};

export const MAX_TASKS_PER_RUN = 25;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const clientFromHref = (href?: string): string | null => new RegExp(`^/(?:seo|clients)/(${UUID})(?:/|$)`, "i").exec(href ?? "")?.[1] ?? null;

/** ISO week, so a finding that stays true can produce a fresh task next week, but never two in the same week. */
export function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const start = Date.UTC(t.getUTCFullYear(), 0, 1);
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - start) / 86_400_000 + 1) / 7)).padStart(2, "0")}`;
}

const hash = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 24);
/** Numbers in a finding change every day ("45 days old", "46 days old"); the key ignores them so it is still the same finding. */
const stable = (text: string) => text.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();

/** What kind of HR item it is, without naming anyone. */
function hrKind(text: string): string {
  if (/training/i.test(text)) return "a training record";
  if (/contract/i.test(text)) return "a contract date";
  if (/leave/i.test(text)) return "a leave request";
  if (/checklist/i.test(text)) return "an onboarding or offboarding checklist";
  return "an item";
}

/** Within each priority, take one finding from each agent in turn, so one busy client or one noisy agent cannot use up the whole budget. */
function interleave(plans: TaskPlan[]): TaskPlan[] {
  const out: TaskPlan[] = [];
  for (const priority of ["high", "normal"] as const) {
    const byAgent = new Map<string, TaskPlan[]>();
    for (const p of plans.filter((x) => x.priority === priority)) byAgent.set(p.agent, [...(byAgent.get(p.agent) ?? []), p]);
    const queues = [...byAgent.values()];
    for (let i = 0; queues.some((q) => i < q.length); i++) for (const q of queues) if (q[i]) out.push(q[i]!);
  }
  return out;
}

export function planTasks(runs: RunInfo[], appUrl: string, now: Date): TaskPlan[] {
  const week = isoWeek(now);
  const day = now.toISOString().slice(0, 10);
  const plans: TaskPlan[] = [];
  const seen = new Set<string>();
  for (const r of runs) {
    const route = ROUTE[r.key];
    if (!route) continue;
    for (const f of r.summary.findings) {
      if (f.level === "info") continue;
      const baseKey = `${r.key}:${hash(`${f.href ?? ""}|${stable(f.text)}`)}`;
      if (seen.has(baseKey)) continue;
      seen.add(baseKey);
      const where = f.href ? `\nWhere to look: ${appUrl}${f.href}` : "";
      const suggested = r.summary.suggestions.slice(0, 2).map((s) => `\nSuggested: ${s}`).join("");
      const hr = r.key === "hr_assistant";
      const what = hr ? `${hrKind(f.text)} needs attention` : f.text;
      plans.push({
        agent: r.key, baseKey, findingKey: `${baseKey}:${week}`,
        title: `${route.label}: ${what}`.slice(0, 190),
        instructions: `${hr ? `An HR item (${hrKind(f.text)}) needs attention. The details are on the HR page, which needs HR access.` : f.text}${where}${hr ? "" : suggested}\n\nFound by the ${r.name} on ${day} and assigned by the Manager Assistant from a fixed rule (no AI model). A person decides what to do; close this task if it does not apply.`,
        roles: route.roles, client: clientFromHref(f.href), priority: f.level === "alert" ? "high" : "normal", dueDays: f.level === "alert" ? 2 : 5,
      });
    }
  }
  return interleave(plans);
}

export type Assignment = { agent: string; title: string };
export type AssignResult = { created: Assignment[]; skipped: number; errors: number; firstError?: string; leftOver: number };

/**
 * Creates the tasks, up to `maxNew` NEW ones per run. A finding that already has an open task, or already had one this week, is skipped by the
 * database and does not use up the budget, so older findings can never starve newer ones. Errors are counted and reported, never hidden.
 */
export async function assignTasks(admin: SupabaseClient, plans: TaskPlan[], maxNew = MAX_TASKS_PER_RUN): Promise<AssignResult> {
  const created: Assignment[] = [];
  let skipped = 0, errors = 0, firstError: string | undefined, i = 0;
  for (; i < plans.length && created.length < maxNew; i++) {
    const p = plans[i]!;
    const { data, error } = await admin.rpc("agent_create_task", {
      p_agent: p.agent, p_base_key: p.baseKey, p_finding_key: p.findingKey, p_title: p.title, p_instructions: p.instructions,
      p_roles: p.roles, p_client: p.client, p_priority: p.priority, p_due_days: p.dueDays,
    });
    if (error) {
      errors += 1;
      firstError ??= error.message.slice(0, 160);
    } else if (data) created.push({ agent: p.agent, title: p.title });
    else skipped += 1;
  }
  return { created, skipped, errors, firstError, leftOver: plans.length - i };
}
