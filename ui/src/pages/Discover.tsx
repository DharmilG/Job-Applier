import { useMemo, useState } from "react";
import { Building2, ChevronRight, FileSpreadsheet, Globe2, Plus, Search, Twitter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { StatusBadge } from "@/components/Status";
import { useDashboard } from "@/lib/dashboard";
import { useToast } from "@/components/Toasts";
import { api, errorText, type EngineJob } from "@/lib/api";
import { date } from "@/lib/format";

const SOURCES = [
  { label: "Greenhouse", source: "greenhouse", icon: "GH" },
  { label: "Lever", source: "lever", icon: "LV" },
  { label: "Ashby", source: "ashby", icon: "AS" },
  { label: "Y Combinator", source: "yc", icon: "YC" },
  { label: "India Trackers", source: "indiaLists", icon: "IN" },
  { label: "Remotive", source: "remoteApis", icon: "RM" },
  { label: "Jobicy", source: "jobswithpay", icon: "JI" },
  { label: "Himalayas", source: "remoteApis", icon: "HM" },
  { label: "X Imports", source: "", icon: "X" },
  { label: "Manual CSV Imports", source: "", icon: "CSV" },
] as const;

export default function Discover({ onGoOutreach }: { onGoOutreach: () => void }) {
  const { companies, status, refresh } = useDashboard();
  const { notify } = useToast();
  const [url, setUrl] = useState("");
  const [query, setQuery] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [form, setForm] = useState({ ats: "greenhouse", slug: "", company: "", region: "" });

  const lastRun = useMemo(() => {
    const found = [...(status?.jobs ?? [])].reverse().find((j: EngineJob) => j.command === "discover");
    return found ? { at: found.startedAt, found: Array.isArray(found.result) ? found.result.length : null } : null;
  }, [status?.jobs]);

  const run = async (body: unknown, label: string) => {
    try { await api.post("/api/discover", body); notify(`${label} started`, "ok"); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const addUrl = async () => {
    if (!url.trim()) return;
    try { await api.post("/api/jobs/add", { url: url.trim() }); notify("Job added to the queue", "ok"); setUrl(""); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const addCompany = async () => {
    if (!form.slug.trim()) return;
    try {
      await api.post("/api/companies", { action: "add", ats: form.ats, slug: form.slug.trim(), company: form.company.trim() || form.slug.trim(), region: form.region.trim() });
      notify("Company added", "ok"); setAddOpen(false); setForm({ ats: "greenhouse", slug: "", company: "", region: "" }); await refresh();
    } catch (e) { notify(errorText(e), "warn"); }
  };
  const boards = companies.boards.filter((b) => `${b.company} ${b.slug}`.toLowerCase().includes(query.toLowerCase()));

  return (
    <div className="space-y-5">
      <div><h1 className="page-title">Discover</h1><p className="mt-0.5 text-xs text-muted">Add a posting by URL or scan a source. Every job is rated before it enters the queue.</p></div>

      <Card className="flex flex-wrap items-center gap-2 p-3">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Paste a job URL (Greenhouse, Lever, Ashby…)" onKeyDown={(e) => { if (e.key === "Enter") void addUrl(); }} className="min-w-64 flex-1" />
        <Button variant="default" size="sm" onClick={() => void addUrl()}>Add job</Button>
        <Button size="sm" onClick={() => void run({ source: "all" }, "Full discovery")}>Run Full Discovery</Button>
        {lastRun && <span className="text-[11px] text-muted">Last run {date(lastRun.at)}{lastRun.found !== null ? ` · ${lastRun.found} found` : ""}</span>}
      </Card>

      <div>
        <div className="section-label mb-2">Individual sources</div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {SOURCES.map((s) => (
            <Card key={s.label} className="flex flex-col justify-between p-3">
              <div className="mb-3 flex items-center gap-2">
                <div className="flex size-8 items-center justify-center rounded-md border border-hairline bg-surface font-mono text-[10px]">{s.icon}</div>
                <span className="text-[12px] font-medium">{s.label}</span>
              </div>
              {s.source ? (
                <Button size="sm" onClick={() => void run({ source: s.source }, `${s.label} scan`)}><Search className="size-3.5" /> Scan</Button>
              ) : (
                <span className="text-[10px] leading-relaxed text-muted">{s.source === "" && s.label === "X Imports" ? "Manual: use /x-discover in OpenCode" : "Read from data/imports automatically"}</span>
              )}
            </Card>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between"><span className="section-label">Companies directory</span><Button size="sm" onClick={() => setAddOpen(true)}><Plus className="size-3.5" /> Add Company</Button></div>
        <Card className="overflow-hidden">
          <div className="border-b border-hairline p-3"><Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search companies" className="max-w-sm" /></div>
          <table className="w-full text-left text-xs">
            <thead className="bg-surface text-[10px] uppercase tracking-wide text-muted"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">ATS</th><th className="px-3 py-2 text-right">Open fresher roles</th><th className="px-3 py-2 text-right">Actions</th></tr></thead>
            <tbody>
              {boards.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-center text-muted">No companies yet. Add one or run discovery.</td></tr>}
              {boards.map((b) => (
                <tr key={`${b.ats}-${b.slug}`} className="border-t border-hairline">
                  <td className="px-3 py-2"><div className="flex items-center gap-2"><Building2 className="size-3.5 text-muted" /><span className="font-medium">{b.company}</span>{b.source === "target" && <span className="text-[10px] text-faint">seed</span>}</div></td>
                  <td className="px-3 py-2"><StatusBadge label={b.ats} /></td>
                  <td className="px-3 py-2 text-right font-mono tabular">{b.openRoles}</td>
                  <td className="px-3 py-2"><div className="flex justify-end gap-2">
                    <Button size="sm" onClick={() => void run({ source: b.ats, company: b.company }, `${b.company} scan`)}>Scan</Button>
                    <Button size="sm" variant="ghost" onClick={onGoOutreach}>Find Contacts <ChevronRight className="size-3" /></Button>
                  </div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        {companies.ycSlugs.length > 0 && <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted"><Globe2 className="size-3" /> {companies.ycSlugs.length} YC slugs loaded · <Twitter className="size-3" /> X scans run manually via x-discover · <FileSpreadsheet className="size-3" /> CSV imports are read from data/imports</p>}
      </div>

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add a company</DialogTitle><DialogDescription>Seed a public ATS board. Nothing here is personal data.</DialogDescription></DialogHeader>
          <div className="space-y-3">
            <div><Label>ATS</Label><Select value={form.ats} onValueChange={(v) => setForm((f) => ({ ...f, ats: v }))}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="greenhouse">Greenhouse</SelectItem><SelectItem value="lever">Lever</SelectItem><SelectItem value="ashby">Ashby</SelectItem></SelectContent></Select></div>
            <div><Label>Company</Label><Input value={form.company} onChange={(e) => setForm((f) => ({ ...f, company: e.target.value }))} placeholder="Display name" /></div>
            <div><Label>Board slug</Label><Input value={form.slug} onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value }))} placeholder="e.g. sarvam" /></div>
            <div><Label>Region</Label><Input value={form.region} onChange={(e) => setForm((f) => ({ ...f, region: e.target.value }))} placeholder="India / Remote / enabled" /></div>
          </div>
          <DialogFooter><Button onClick={() => setAddOpen(false)}>Cancel</Button><Button variant="default" onClick={() => void addCompany()}>Add</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
