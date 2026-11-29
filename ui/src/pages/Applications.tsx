import { useMemo, useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { StatusBadge } from "@/components/Status";
import { useDashboard } from "@/lib/dashboard";
import { FeedbackButtons } from "@/components/FeedbackButtons";
import { useToast } from "@/components/Toasts";
import { ExternalLink } from "@/components/Status";
import { fit } from "@/lib/format";

const FILTERS = ["All", "Sent", "Approved", "Held", "By Hand", "Skipped"] as const;
type Filter = (typeof FILTERS)[number];
const HELD = /needs_review|blocked|awaiting_user_action|awaiting_email_verification|submission_unknown|login_required/;

export default function Applications() {
  const { report, queue, profile } = useDashboard();
  const { notify } = useToast();
  const [filter, setFilter] = useState<Filter>("All");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState("");

  const rows = useMemo(() => {
    const all = report?.rows ?? [];
    const approved = new Set(queue.filter((q) => q.approved).map((q) => q.id));
    const picked = filter === "Sent" ? all.filter((r) => r.status_key === "applied")
      : filter === "Approved" ? all.filter((r) => approved.has(r.job_id))
      : filter === "Held" ? all.filter((r) => HELD.test(r.status_key))
      : filter === "Skipped" ? all.filter((r) => r.status_key === "skipped")
      : all;
    return picked.filter((r) => `${r.company} ${r.role} ${r.ats} ${r.source}`.toLowerCase().includes(search.toLowerCase()));
  }, [report?.rows, queue, filter, search]);

  const byHand = useMemo(() => (report?.byHand ?? []).filter((b) => `${b.company} ${b.role} ${b.source}`.toLowerCase().includes(search.toLowerCase())), [report?.byHand, search]);
  const audit = queue.find((q) => q.id === openId) ?? null;
  const bank = profile?.bank ?? {};

  const copy = (key: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => notify(`Copied: ${key}`, "ok")).catch((e) => notify(String(e), "warn"));
  };

  return (
    <div className="space-y-5">
      <div><h1 className="page-title">Applications</h1><p className="mt-0.5 text-xs text-muted">Every job considered, with the verified record behind it.</p></div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={filter} onValueChange={(v) => setFilter(v as Filter)}><TabsList>{FILTERS.map((f) => <TabsTrigger key={f} value={f}>{f}</TabsTrigger>)}</TabsList></Tabs>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company, role, board" className="w-64" />
      </div>

      {filter === "By Hand" ? (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface text-[10px] uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">Reason</th><th className="px-3 py-2">Source</th><th className="px-3 py-2">Fit</th><th className="px-3 py-2">Posting</th></tr></thead>
            <tbody>{byHand.map((b) => <tr key={b.id} className="border-t border-hairline"><td className="px-3 py-2"><div className="font-medium">{b.company}</div><div className="text-[10px] text-muted">{b.role}</div></td><td className="px-3 py-2 text-muted">{b.reason}</td><td className="px-3 py-2">{b.source}</td><td className="px-3 py-2 font-mono tabular">{fit(b.fit)}</td><td className="px-3 py-2"><ExternalLink href={b.link}>Open</ExternalLink></td></tr>)}</tbody>
          </table>
          {byHand.length === 0 && <div className="px-3 py-8 text-center text-xs text-muted">Nothing on the by-hand list.</div>}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <table className="w-full text-left text-xs">
            <thead className="bg-surface text-[10px] uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Fit</th><th className="px-3 py-2">Resume</th><th className="px-3 py-2">Updated</th></tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td colSpan={5} className="px-3 py-8 text-center text-muted">No applications match this filter.</td></tr>}
              {rows.map((r) => {
                const q = queue.find((x) => x.id === r.job_id);
                return (
                  <tr key={r.job_id || `${r.company}-${r.role}`} className="cursor-pointer border-t border-hairline hover:bg-surface" onClick={() => setOpenId(r.job_id)}>
                    <td className="px-3 py-2"><div className="font-medium">{r.company}</div><div className="text-[10px] text-muted">{r.role} · {r.ats || r.source}</div></td>
                    <td className="px-3 py-2"><StatusBadge label={r.status.split(":")[0] ?? r.status} solid={r.status_key === "applied"} /></td>
                    <td className="px-3 py-2 text-right font-mono tabular">{fit(r.fit_score)}</td>
                    <td className="px-3 py-2"><span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px]">{q?.resumeVariant === "go" ? "go" : "default"}</span></td>
                    <td className="px-3 py-2 text-muted">{r.applied_on || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}

      <Sheet open={!!openId} onOpenChange={(v) => { if (!v) setOpenId(""); }}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{audit?.company ?? "Audit"}</SheetTitle>
            <SheetDescription>{audit?.title ?? "Verified fill snapshot and notes"}</SheetDescription>
            <div className="mt-2"><FeedbackButtons id={openId} /></div>
          </SheetHeader>
          <div className="space-y-4 px-5 py-4 text-xs">
            {!audit && <p className="text-muted">No queue snapshot for this record. The CSV row above is the record kept on this machine.</p>}
            {audit && <>
              <div className="flex flex-wrap items-center gap-2"><StatusBadge label={audit.status.replace(/_/g, " ")} /><span className="rounded-full border border-hairline bg-surface px-2 py-0.5 font-mono text-[10px]">match: {audit.matchBand}</span><span className="font-mono tabular text-muted">fit {fit(audit.fit)}</span></div>
              {audit.statusReason && <p className="rounded-md border border-hairline bg-surface p-3 text-muted">{audit.statusReason}</p>}
              <div><div className="section-label mb-1">Verified fields</div>
                <div className="overflow-hidden rounded-md border border-hairline">{audit.fields.map((f, i) => <div key={`${f.label}-${i}`} className="grid grid-cols-[130px_1fr] gap-2 border-b border-hairline px-3 py-1.5 last:border-0"><span className="text-muted">{f.label}</span><span className="break-words">{f.shown || <em className="text-faint">left empty</em>}</span></div>)}</div>
              </div>
              {(audit.missingRequired.length > 0 || audit.leftBlank.length > 0) && <div className="rounded-md border border-hairline p-3 text-muted"><div>Missing required: {audit.missingRequired.join(", ") || "none"}</div><div>Left empty on purpose: {audit.leftBlank.join(", ") || "none"}</div></div>}
              <div><ExternalLink href={audit.url}>Open original posting</ExternalLink></div>
              {audit.answers.length > 0 && <div><div className="section-label mb-1">Answers given for this job</div>{audit.answers.map((a) => <div key={a.question} className="border-b border-hairline py-1"><span className="text-muted">{a.question}</span><div>{a.answer}</div></div>)}</div>}
            </>}
            <div><div className="section-label mb-1">Standing answers (data/bank.json)</div>
              {Object.keys(bank).length === 0 ? <p className="text-muted">No saved answers yet.</p> : Object.entries(bank).map(([key, value]) => (
                <div key={key} className="flex items-start gap-2 border-b border-hairline py-1.5"><span className="flex-1"><span className="text-muted">{key}</span><div className="truncate">{value}</div></span><Button size="icon" variant="ghost" onClick={() => copy(key, value)} aria-label={`Copy ${key}`}><Copy className="size-3.5" /></Button></div>
              ))}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
