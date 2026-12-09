// Sample from Quillbeam: the SEO research agent (rules only, no AI model).
// Shortened copy of src/lib/agents/analysers.ts. The full application code is private.
/**
 * The agents' rules. Plain functions: records in, findings out. There is no AI model here and nothing is invented: every
 * finding is computed from a record, links to where that record lives, and says what rule produced it. Agents only suggest;
 * a person decides what to do.
 */
export type Level = "alert" | "warn" | "info";
export type Finding = { level: Level; text: string; href?: string };
export type AgentResult = { counts: Record<string, number>; findings: Finding[]; suggestions: string[]; limitations: string[] };

const DAY = 86_400_000;
const ageDays = (iso: string | null | undefined, now: number) => (iso ? Math.floor((now - Date.parse(iso)) / DAY) : Number.POSITIVE_INFINITY);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const empty = (limitations: string[]): AgentResult => ({ counts: {}, findings: [], suggestions: [], limitations });
const CLOSED = ["completed", "cancelled", "approved"];

type Named = { id: string; name: string };

// ---------------------------------------------------------------- SEO research
export function analyseSeo(i: { clients: Named[]; audits: { client_org_id: string; created_at: string }[]; findings: { client_org_id: string; severity: string; status: string; title: string }[] }, now: number): AgentResult {
  const r = empty(["Reads the audits and findings recorded in this system. It does not crawl websites by itself: use \"Run automated homepage audit\" on a client's SEO page."]);
  r.counts = { clients: i.clients.length, audits: i.audits.length, open_findings: 0 };
  if (i.clients.length === 0) r.findings.push({ level: "info", text: "No clients are assigned to you, so there is nothing to review yet." });
  for (const c of i.clients) {
    const href = `/seo/${c.id}`;
    const audits = i.audits.filter((a) => a.client_org_id === c.id);
    const last = audits.map((a) => a.created_at).sort().at(-1);
    if (!last) {
      r.findings.push({ level: "warn", text: `${c.name}: no SEO audit has been recorded yet.`, href });
      r.suggestions.push(`Run an automated homepage audit for ${c.name}.`);
    } else if (ageDays(last, now) > 30) {
      r.findings.push({ level: "warn", text: `${c.name}: the last audit is ${ageDays(last, now)} days old.`, href });
      r.suggestions.push(`Re-audit ${c.name}: the site may have changed since.`);
    }
    const open = i.findings.filter((f) => f.client_org_id === c.id && (f.status === "open" || f.status === "in_progress"));
    r.counts.open_findings = (r.counts.open_findings ?? 0) + open.length;
    const high = open.filter((f) => f.severity === "high");
    const medium = open.filter((f) => f.severity === "medium");
    if (high.length) r.findings.push({ level: "alert", text: `${c.name}: ${plural(high.length, "high-severity finding is", "high-severity findings are")} still open (for example: ${high[0]!.title}).`, href });
    if (medium.length >= 3) r.findings.push({ level: "warn", text: `${c.name}: ${medium.length} medium-severity findings are open.`, href });
  }
  return r;
}
