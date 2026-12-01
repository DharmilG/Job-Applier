import { useEffect, useMemo, useState } from "react";
import { Check, Contact, Copy, MailPlus, Plus, RotateCw, Search, Send, Twitter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ExternalLink, StatusBadge, StatusDot, type Tone } from "@/components/Status";
import { useDashboard, useJobEvents } from "@/lib/dashboard";
import { useToast } from "@/components/Toasts";
import { api, errorText, type OutreachView } from "@/lib/api";
import { date, time, words } from "@/lib/format";

const SORTS = [
  { value: "updated", label: "Updated" },
  { value: "lastContacted", label: "Last Contacted" },
  { value: "followUps", label: "Follow-ups" },
  { value: "score", label: "Score" },
  { value: "status", label: "Status" },
] as const;
const STATUSES = ["", "new", "emailed", "dmed", "replied", "interview", "ignored", "bounced"] as const;

/** A monochrome badge whose only colour is the 6px muted status dot. */
function TinyBadge({ label, tone }: { label: string; tone: Tone }) {
  return <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px] text-soft"><StatusDot tone={tone} />{label}</span>;
}

const VIA_LABEL: Record<string, string> = {
  html: "html", cloudflare_cfemail: "cf-decoded", json_ld: "json-ld", obfuscated_text: "obfuscated",
  github_public: "github", serper_domain_dork: "dork", sitemap_subdomain: "sitemap", hunter_api: "hunter", snov_api: "snov",
};
const viaLabel = (via?: string) => VIA_LABEL[via ?? "html"] ?? "html";


export default function ColdOutreach() {
  const { outreach, watchlist, profile, refresh } = useDashboard();
  const { notify } = useToast();
  const [tab, setTab] = useState("leads");
  const [sort, setSort] = useState<string>("updated");
  const [status, setStatus] = useState<string>("");
  const [fundedOnly, setFundedOnly] = useState(false);
  const [emailOnly, setEmailOnly] = useState(false);
  const [leads, setLeads] = useState<OutreachView[]>(outreach);
  const [selectedId, setSelectedId] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ input: "", company: "", email: "", note: "" });
  const [draft, setDraft] = useState({ subject: "", body: "", kind: "initial" as "initial" | "followup", approved: false, recipient: "" });
  const [domainInput, setDomainInput] = useState("");
  const [jobState, setJobState] = useState("");

  useJobEvents((event) => { if (/people|domain|funded/.test(event.state)) setJobState(event.state); });

  useEffect(() => {
    let live = true;
    void api.get<OutreachView[]>(`/api/outreach?sort=${sort}&status=${encodeURIComponent(status)}`)
      .then((list) => { if (live) setLeads(list.filter((l) => (!fundedOnly || !!l.funding) && (!emailOnly || l.sourceKind === "email_hiring"))); })
      .catch(() => { if (live) setLeads(outreach.filter((l) => (!fundedOnly || !!l.funding) && (!emailOnly || l.sourceKind === "email_hiring"))); });
    return () => { live = false; };
  }, [sort, status, outreach, fundedOnly, emailOnly]);

  const findPeople = (lead: OutreachView) => void run("/api/outreach/find-people", { id: lead.id }, "Finding people");
  const setDomain = (lead: OutreachView) => {
    if (!domainInput.trim()) return;
    void run("/api/outreach/set-domain", { id: lead.id, domain: domainInput.trim() }, "Verifying domain");
    setDomainInput("");
  };

  const selected = useMemo(() => leads.find((l) => l.id === selectedId) ?? leads[0] ?? null, [leads, selectedId]);
  const policy = profile?.policy ?? {};
  const cap = policy.outreachDailyCap ?? 10;
  const autoBatch = !!policy.outreachAutoSend && (policy.mode === "auto" || policy.mode === "hands_free");
  const tier3Ready = !!policy.outreachSendEnabled && !!selected?.draftApproved;
  const limit = draft.kind === "initial" ? 160 : 90;
  const count = words(draft.body);

  const run = async (path: string, body: unknown, label: string) => {
    try { const r = await api.post<{ ok: true; jobId?: string }>(path, body); notify(`${label} started${r.jobId ? ` · ${r.jobId.slice(0, 8)}` : ""}`, "ok"); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const add = async () => {
    if (!form.input.trim()) return;
    await run("/api/outreach/add", { input: form.input.trim(), ...(form.company.trim() ? { company: form.company.trim() } : {}), ...(form.email.trim() ? { email: form.email.trim() } : {}), ...(form.note.trim() ? { note: form.note.trim() } : {}) }, "Startup scan");
    setAddOpen(false); setForm({ input: "", company: "", email: "", note: "" });
  };
  const generate = async (kind: "initial" | "followup") => {
    if (!selected) return;
    try {
      const r = await api.post<{ ok: true; subject: string; body: string; resumeVariant: string }>("/api/outreach/draft", { id: selected.id, kind });
      setDraft({ subject: r.subject, body: r.body, kind, approved: false, recipient: selected.email || selected.contacts[0]?.email || "" });
      notify(`Draft written with ${r.resumeVariant} resume`, "ok"); await refresh();
    } catch (e) { notify(errorText(e), "warn"); }
  };
  const saveEdits = async () => {
    if (!selected) return;
    await run("/api/outreach/draft", { id: selected.id, kind: draft.kind, subject: draft.subject, body: draft.body, approved: draft.approved }, "Draft saved");
  };
  const deliver = async (tier: "tier1_manual" | "tier2_draft" | "tier3_send", markSent = false) => {
    if (!selected) return;
    try {
      const r = await api.post<{ ok: true; composeUrl?: string; messageId?: string; attachments: string[] }>("/api/outreach/deliver", {
        id: selected.id, tier, subject: draft.subject, body: draft.body, ...(draft.recipient ? { to: draft.recipient } : {}), ...(markSent ? { markSent: true } : {}),
        ...(selected.threadId ? { inReplyTo: `<${selected.threadId}@gmail.com>`, references: `<${selected.threadId}@gmail.com>` } : {}),
      });
      if (r.composeUrl) window.open(r.composeUrl, "_blank", "noopener,noreferrer");
      notify(`${tier} ready${r.attachments.length ? ` · attach ${r.attachments.join(", ")}` : ""}`, "ok");
      await refresh();
    } catch (e) { notify(errorText(e), "warn"); }
  };
  const copy = () => void navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`).then(() => notify("Email copied", "ok")).catch((e) => notify(String(e), "warn"));

  const sent = leads.filter((l) => l.followUpCount > 0 || ["emailed", "replied", "interview", "dmed"].includes(l.status));
  const stageLabel = (stage: string) => stage === "pre_seed" ? "Pre-Seed" : stage === "series_a" ? "Series A" : stage === "series_b" ? "Series B" : stage === "seed" ? "Seed" : "Bootstrapped";
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="page-title">Cold Outreach</h1><p className="mt-0.5 text-xs text-muted">Public contacts only. Nothing is sent without your action.</p></div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void run("/api/inbox/check", {}, "Reply check")}><Check className="size-3.5" /> Check Replies</Button>
          <Button size="sm" onClick={() => void run("/api/outreach/search", { pack: "all" }, "Search only")}>Search Only</Button>
          <Button size="sm" onClick={() => selected ? void run("/api/outreach/harness", { id: selected.id }, "Draft via harness") : notify("Pick a lead first", "warn")}>Draft via Harness</Button>
          <Button size="sm" onClick={() => void run("/api/outreach/run", { dry: false }, autoBatch ? "Auto-send batch" : "Draft batch")}>
            {autoBatch ? `Auto-Send Batch · ${cap}/day` : "Draft Batch (Manual)"}
          </Button>
          <Button size="sm" variant="default" onClick={() => setAddOpen(true)}><Plus className="size-3.5" /> Add Startup / Paste Domains</Button>
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4"><TabsTrigger value="leads">Leads</TabsTrigger><TabsTrigger value="composer">Research &amp; Composer</TabsTrigger><TabsTrigger value="sent">Sent &amp; Replies</TabsTrigger><TabsTrigger value="watch">X Watchlist</TabsTrigger></TabsList>

        <TabsContent value="leads" className="space-y-4">
          <Card className="flex flex-wrap items-center gap-2 p-3">
            <Select value={sort} onValueChange={setSort}><SelectTrigger className="w-44"><SelectValue /></SelectTrigger><SelectContent>{SORTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent></Select>
            <Select value={status} onValueChange={setStatus}><SelectTrigger className="w-36"><SelectValue placeholder="All statuses" /></SelectTrigger><SelectContent>{STATUSES.map((s) => <SelectItem key={s || "all"} value={s}>{s || "All statuses"}</SelectItem>)}</SelectContent></Select>
            <Button size="sm" variant={fundedOnly ? "default" : "outline"} onClick={() => setFundedOnly((v) => !v)}>Funded</Button>
            <Button size="sm" variant={emailOnly ? "default" : "outline"} onClick={() => setEmailOnly((v) => !v)}>Email Hiring</Button>
            {jobState && <span className="font-mono text-[10px] tabular text-muted">{jobState}</span>}
            <span className="ml-auto text-[11px] text-muted">{leads.length} leads · no automatic overdue flags</span>
          </Card>
          <div className="space-y-2">
            {leads.length === 0 && <Card className="px-4 py-8 text-center text-xs text-muted">No leads yet. Add a startup domain to begin.</Card>}
            {leads.map((l) => (
              <Card key={l.id} className="p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold">{l.company || l.domain}</span>
                      <StatusBadge label={l.status} solid={l.status === "emailed"} />
                      {l.templateUsed && <TinyBadge label={l.templateUsed === "founder_startup" ? "Founder" : l.templateUsed === "role_hiring" ? "Role/HR" : l.templateUsed === "referral" ? "Referral" : l.templateUsed === "followup" ? "Follow-up" : "DM"} tone="dark" />}
                      {l.writerUsed && <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px] text-soft">via {l.writerUsed}</span>}
                      {(l.draftSubject || l.draftBody) && <TinyBadge label={`Playbook Gate ${l.playbookGate}`} tone={l.playbookGate === "pass" ? "good" : l.playbookGate === "hold" ? "warn" : "slate"} />}
                      {l.funding && (
                        <span className={`rounded-full border px-2 py-0.5 text-[10px] ${l.funding.stage === "bootstrapped" ? "border-hairline bg-surface text-muted" : "border-ink bg-ink text-white"}`}>
                          {stageLabel(l.funding.stage)}{l.funding.amount ? ` · ${l.funding.amount}` : ""}
                        </span>
                      )}
                      {!l.domain && <span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px] text-muted">Domain unverified</span>}
                      {l.sourceKind !== "x" && <span className="text-[10px] text-muted">{l.sourceKind.replace(/_/g, " ")}</span>}
                      {l.mxStatus === "valid" && <TinyBadge label="MX valid" tone="good" />}
                      {l.mxStatus === "invalid" && <TinyBadge label="MX invalid" tone="warn" />}
                      {l.draftEval && (l.draftEval.passed
                        ? <TinyBadge label="Eval Pass" tone="good" />
                        : l.draftEval.deterministicPassed
                          ? <TinyBadge label="Draft ready · Review personalization" tone="gray" />
                          : <TinyBadge label="Eval Hold" tone="warn" />)}
                      {l.status === "bounced" && <TinyBadge label="Bounced" tone="warn" />}
                    </div>
                    <div className="mt-1 text-[11px] text-muted">{l.domain || l.founderHandle} · {l.roleSummary || "no role note"} · follow-ups <span className="font-mono tabular">{l.followUpCount}</span> · updated {date(l.updatedAt)}</div>
                    {l.funding && (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-muted">
                        {l.funding.investors.length > 0 && <span title={l.funding.investors.join(", ")}>{l.funding.investors.slice(0, 2).join(", ")}</span>}
                        <ExternalLink href={l.funding.articleUrl}>Article</ExternalLink>
                      </div>
                    )}
                    {!l.domain && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Input value={domainInput} onChange={(e) => setDomainInput(e.target.value)} placeholder="verified domain, e.g. acme.dev" className="h-8 w-56 text-[11px]" />
                        <Button size="sm" onClick={() => setDomain(l)}>Set domain &amp; enrich</Button>
                      </div>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => { setSelectedId(l.id); setTab("composer"); }}>Research / Draft</Button>
                    <Button size="sm" onClick={() => findPeople(l)}><Contact className="size-3.5" /> Find People / Referrals</Button>
                    <Button size="sm" onClick={() => void run("/api/outreach/find", { id: l.id }, "Contact scan")}><RotateCw className="size-3.5" /> Find</Button>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {l.contacts.map((c) => <span key={c.email} className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px] text-soft"><StatusDot tone={c.mxStatus === "invalid" ? "warn" : c.mxStatus === "valid" ? "good" : "slate"} />{viaLabel(c.discoveredVia)} · {c.roleKind}: {c.email}</span>)}
                  {l.people.map((p) => <ExternalLink key={p.profileUrl} href={p.profileUrl} className="rounded-full border border-hairline px-2 py-0.5 text-[10px]">{p.platform} · {p.name}</ExternalLink>)}
                  {l.atsLinks.map((link) => <span key={link} className="inline-flex items-center gap-1 rounded-full border border-hairline px-2 py-0.5 text-[10px]"><ExternalLink href={link}>ATS board</ExternalLink><button onClick={() => void run("/api/jobs/add", { url: link }, "Board queued")} className="underline">queue</button></span>)}
                </div>
                {l.replySnippet && <p className="mt-2 text-[11px] text-soft">Reply · {l.replyKind}: {l.replySnippet}</p>}
              </Card>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="composer">
          {!selected ? <Card className="px-4 py-10 text-center text-xs text-muted">Pick a lead in the Leads tab first.</Card> : (
            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold">{selected.company || selected.domain}</span>{selected.funding && <span className={`rounded-full border px-2 py-0.5 text-[10px] ${selected.funding.stage === "bootstrapped" ? "border-hairline bg-surface text-muted" : "border-ink bg-ink text-white"}`}>{stageLabel(selected.funding.stage)}{selected.funding.amount ? ` · ${selected.funding.amount}` : ""}</span>}</div>
                    <div className="text-[11px] text-muted">{selected.domain || "Domain unverified"}</div>
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => findPeople(selected)}><Contact className="size-3.5" /> Find People / Referrals</Button>
                    <Button size="sm" onClick={() => void run("/api/outreach/research", { id: selected.id }, "Research refresh")}><RotateCw className="size-3.5" /> Refresh</Button>
                  </div>
                </div>
                <div className="section-label mb-1">Research brief</div>
                <p className="whitespace-pre-wrap rounded-md border border-hairline bg-surface p-3 text-xs text-soft">{selected.researchBrief || "No brief yet. Run Research refresh or add this startup again."}</p>
                <div className="section-label mb-1 mt-4">Contacts</div>
                {selected.contacts.map((c) => <div key={c.email} className="flex flex-wrap items-center gap-2 border-b border-hairline py-1 text-[11px]"><StatusDot tone={c.mxStatus === "invalid" ? "warn" : c.mxStatus === "valid" ? "good" : "slate"} /><span className="rounded border border-hairline bg-surface px-1.5 py-0.5 font-mono text-[10px] text-muted">{viaLabel(c.discoveredVia)}</span><span>{c.email} · {c.roleKind}</span></div>)}
                <div className="section-label mb-1 mt-4">Referral profiles</div>
                {selected.people.map((p) => <div key={p.profileUrl} className="flex flex-wrap items-center gap-2 border-b border-hairline py-1 text-[11px]"><span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px] text-muted">{p.roleKind === "founder" ? "Founder" : p.roleKind === "hr" ? "Recruiter" : p.roleKind === "engineering" ? "Engineering Manager" : "Other"}</span><ExternalLink href={p.profileUrl}>{p.platform} ↗ · {p.name}</ExternalLink></div>)}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void navigator.clipboard.writeText(`Hi ${selected.founderHandle || "there"}, I am a backend intern building production APIs and would love to hear about roles on your team.`).then(() => notify("DM draft copied", "ok"))}>Copy DM draft</Button>
                  <Button size="sm" onClick={() => void navigator.clipboard.writeText(`Interesting role. I build TypeScript backends and would be glad to share my portfolio if useful.`).then(() => notify("Comment draft copied", "ok"))}>Copy comment draft</Button>
                  <ExternalLink href={`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(selected.company || selected.domain)}`} className="rounded-md border border-hairline px-3 py-1.5 text-xs">Find LinkedIn Profile</ExternalLink>
                </div>
                <p className="mt-1 text-[10px] text-muted">Draft and open only. Nothing is sent or posted automatically.</p>
              </Card>
              <Card className="p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><div className="section-label">Email composer</div><span className="rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px]">{selected.resumeVariant === "go" ? "resume-with-go.pdf" : "resume.pdf"}</span></div>
                <Label className="mb-1 block">Recipient</Label>
                <Select value={draft.recipient} onValueChange={(v) => setDraft((d) => ({ ...d, recipient: v }))}>
                  <SelectTrigger><SelectValue placeholder="Choose a public email" /></SelectTrigger>
                  <SelectContent>{[...new Set([selected.email, ...selected.contacts.map((c) => c.email)].filter(Boolean))].map((email) => <SelectItem key={email} value={email}>{email}</SelectItem>)}</SelectContent>
                </Select>
                <div className="mt-3 flex items-center justify-between"><Label>Subject</Label><span className="font-mono text-[10px] tabular text-muted">{count}/{limit}w</span></div>
                <Input value={draft.subject} onChange={(e) => setDraft((d) => ({ ...d, subject: e.target.value }))} className="mt-1" placeholder="Subject" />
                <Label className="mb-1 mt-3 block">Body</Label>
                <Textarea value={draft.body} onChange={(e) => setDraft((d) => ({ ...d, body: e.target.value }))} className="min-h-40" placeholder="Short, specific, from the profile only" />
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void generate("initial")}><MailPlus className="size-3.5" /> Generate Draft</Button>
                  <Button size="sm" onClick={() => void generate("followup")}>Draft Follow-up</Button>
                  <Button size="sm" onClick={() => void run("/api/outreach/verify", { id: selected.id }, "MX verification")}>Verify MX</Button>
                  <Button size="sm" onClick={() => void run("/api/outreach/eval", { id: selected.id }, "Draft eval")}>Eval Draft</Button>
                  <Button size="sm" onClick={() => void saveEdits()}>Save Edits</Button>
                  <label className="ml-auto flex items-center gap-2 text-[11px] text-muted"><Switch checked={draft.approved} onCheckedChange={(v) => setDraft((d) => ({ ...d, approved: v }))} /> Approve Draft</label>
                </div>
                <div className="mt-4 space-y-2 border-t border-hairline pt-4">
                  <div className="section-label">Deliver</div>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" onClick={copy}><Copy className="size-3.5" /> Copy Email</Button>
                    <Button size="sm" onClick={() => void deliver("tier1_manual")}>Open in Gmail</Button>
                    <Button size="sm" onClick={() => void deliver("tier1_manual", true)}>Mark Sent</Button>
                    <Button size="sm" onClick={() => void deliver("tier2_draft")}>Create Gmail Draft (with PDF)</Button>
                    {tier3Ready && <Button size="sm" variant="default" onClick={() => void deliver("tier3_send")}><Send className="size-3.5" /> Send via Gmail · {Math.max(0, cap - selected.followUpCount)} left</Button>}
                  </div>
                  <p className="text-[10px] text-muted">Attach {selected.resumeVariant === "go" ? "resume-with-go.pdf" : "resume.pdf"} yourself on Tier 1. Tier 2 attaches it for you. Tier 3 is off until you enable it in Settings and approve this draft.</p>
                </div>
              </Card>
            </div>
          )}
        </TabsContent>

        <TabsContent value="sent">
          <Card className="overflow-hidden">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface text-[10px] uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">Status</th><th className="px-3 py-2">Thread</th><th className="px-3 py-2">Timeline</th></tr></thead>
              <tbody>
                {sent.length === 0 && <tr><td colSpan={4} className="px-3 py-8 text-center text-muted">No outreach sent or replied to yet.</td></tr>}
                {sent.map((l) => (
                  <tr key={l.id} className="border-t border-hairline align-top">
                    <td className="px-3 py-2 font-medium">{l.company || l.domain}</td>
                    <td className="px-3 py-2"><StatusBadge label={l.replyKind || l.status} solid={!!l.replyKind} /></td>
                    <td className="px-3 py-2 font-mono text-[10px]">{l.threadId ? `${l.threadId.slice(0, 12)}…` : "—"}</td>
                    <td className="px-3 py-2">{l.followUps.map((f, i) => <div key={i} className="text-[11px] text-muted">{date(f.sentAt)} {time(f.sentAt)} · {f.deliveryTier} · {f.subject}</div>)}{l.replySnippet && <div className="mt-1 text-[11px]">Reply: {l.replySnippet}</div>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </TabsContent>

        <TabsContent value="watch">
          <Card className="overflow-hidden">
            <div className="border-b border-hairline p-3 text-[11px] text-muted"><Twitter className="mr-1 inline size-3" /> X scans run manually through the <code className="font-mono">x-discover</code> skill in OpenCode. This table is read-only.</div>
            <table className="w-full text-left text-xs">
              <thead className="bg-surface text-[10px] uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Handle</th><th className="px-3 py-2 text-right">Hits</th><th className="px-3 py-2">Last checked</th><th className="px-3 py-2">Last tweet</th></tr></thead>
              <tbody>{watchlist.accounts.map((a) => <tr key={a.handle} className="border-t border-hairline"><td className="px-3 py-2 font-medium">@{a.handle.replace(/^@/, "")}</td><td className="px-3 py-2 text-right font-mono tabular">{a.hitCount}</td><td className="px-3 py-2 text-muted">{date(a.lastCheckedAt ?? undefined)}</td><td className="px-3 py-2 font-mono text-[10px] text-muted">{a.lastSeenTweetId ?? "—"}</td></tr>)}</tbody>
            </table>
            {watchlist.accounts.length === 0 && <div className="px-3 py-8 text-center text-xs text-muted">No watched accounts yet.</div>}
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add startup / paste domains</DialogTitle><DialogDescription>Only public pages are read. Separate several domains with commas or new lines.</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <div><Label>Domain or list</Label><Textarea value={form.input} onChange={(e) => setForm((f) => ({ ...f, input: e.target.value }))} placeholder={"sarvam.ai, composio.dev\none-per-line.com"} /></div>
            <div className="grid grid-cols-2 gap-3"><div><Label>Company name (optional)</Label><Input value={form.company} onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))} /></div><div><Label>Email (optional)</Label><Input value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} /></div></div>
            <div><Label>Note (optional)</Label><Input value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} /></div>
          </div>
          <DialogFooter><Button onClick={() => setAddOpen(false)}>Cancel</Button><Button variant="default" onClick={() => void add()}><Search className="size-3.5" /> Scan</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
