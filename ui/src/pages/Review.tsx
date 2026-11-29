import { useEffect, useMemo, useState } from "react";
import { Check, ExternalLink as ExternalIcon, FileText, Play, Radio, RotateCw, Search, Send, SkipForward, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label, Textarea } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BadgeCheck, CircleHelp, FileCheck2 } from "lucide-react";
import { useDashboard } from "@/lib/dashboard";
import { FeedbackButtons } from "@/components/FeedbackButtons";
import { useToast } from "@/components/Toasts";
import { LiveSheet } from "@/components/LiveSheet";
import { ResumeDialog } from "@/components/ResumeDialog";
import { ExternalLink, StatusBadge, StatusDot, toneFor } from "@/components/Status";
import { api, errorText, type Mode, type Pace, type Policy, type QueueView } from "@/lib/api";
import { date, fit } from "@/lib/format";

const PACE_TEXT: Record<Pace, string> = {
  careful: "3 every 30 min · 5 per board a day · 1 per company a week",
  steady: "5 every 15 min · 8 per board a day · 1 per company a day",
  fast: "8 every 5 min · 12 per board a day · 2 per company a day",
};

function ModeAndPace({ policy, onSave }: { policy: Policy; onSave: (patch: Partial<Policy>) => Promise<void> }) {
  const { status } = useDashboard();
  const { notify } = useToast();
  const mode = policy.mode ?? "manual";
  const pace = policy.pace ?? status?.pace ?? "careful";
  const explanation: Record<Mode, string> = {
    manual: "Holds each filled form for your approval. Nothing is submitted automatically.",
    auto: "Submits exact matches automatically, still verified and paced.",
    hands_free: "Runs the daily policy unattended on its schedule.",
  };
  const setMode = (m: Mode) => void onSave({ mode: m }).catch((e) => notify(errorText(e), "warn"));
  const setPace = (p: Pace) => void onSave({ pace: p }).catch((e) => notify(errorText(e), "warn"));
  return (
    <Card className="p-3">
      <div className="section-label mb-2">Engine mode</div>
      <div className="grid grid-cols-3 gap-1 rounded-md border border-hairline bg-surface p-1">
        {(["manual", "auto", "hands_free"] as Mode[]).map((m) => (
          <button key={m} onClick={() => setMode(m)} className={`rounded px-1 py-1.5 text-[11px] font-medium transition-colors ${mode === m ? "bg-ink text-white" : "text-muted hover:text-ink"}`}>
            {m === "hands_free" ? "Hands-free" : m === "manual" ? "Manual" : "Auto"}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-muted">{explanation[mode]}</p>
      <div className="mt-4 section-label mb-2">Pace</div>
      <Select value={pace} onValueChange={(v) => setPace(v as Pace)}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="careful">Careful</SelectItem>
          <SelectItem value="steady">Steady</SelectItem>
          <SelectItem value="fast">Fast</SelectItem>
        </SelectContent>
      </Select>
      <p className="mt-2 font-mono text-[11px] tabular text-soft">{PACE_TEXT[pace]}</p>
      {pace === "fast" && <p className="mt-2 rounded border border-hairline bg-surface px-2 py-1.5 text-[11px] text-soft">Boards may ask for emailed codes when many go out quickly.</p>}
    </Card>
  );
}

function QueueGroup({ title, rows, selected, onSelect }: { title: string; rows: QueueView[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between"><span className="section-label">{title}</span><span className="font-mono text-[10px] tabular text-muted">{rows.length}</span></div>
      <div className="space-y-1">
        {rows.length === 0 && <div className="rounded-md border border-dashed border-hairline px-3 py-2 text-[11px] text-faint">None</div>}
        {rows.map((q) => (
          <button key={q.id} onClick={() => onSelect(q.id)} className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left transition-colors ${selected === q.id ? "border-neutral-400 bg-surface" : "border-hairline bg-pane hover:bg-surface"}`}>
            <StatusDot tone={toneFor(q.status)} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-medium">{q.company}</span>
              <span className="block truncate text-[10px] text-muted">{q.title} · {q.ats || "other"}</span>
            </span>
            <span className="font-mono text-[11px] tabular text-soft">{fit(q.fit)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Inspector({ selected, policy }: { selected: QueueView | null; policy: Policy }) {
  const { needs, profile, refresh } = useDashboard();
  const { notify } = useToast();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setAnswers({});
    setRemember({});
  }, [selected?.id]);
  if (!selected) return <Card className="flex min-h-[420px] items-center justify-center text-sm text-muted">Select a job to inspect its verified fields.</Card>;

  const questions = needs?.questions?.find((q) => q.id === selected.id)?.items ?? [];
  const goEnabled = !!profile?.profile.resumeVariants?.go?.enabled;
  const act = async (path: string, body: unknown, ok: string) => {
    try { await api.post(path, body); notify(ok, "ok"); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const mode = policy.mode ?? "manual";
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-hairline px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-hairline bg-surface text-[12px] font-semibold">{selected.company.slice(0, 2).toUpperCase()}</div>
              <div className="min-w-0"><div className="truncate text-sm font-semibold">{selected.company}</div><div className="truncate text-xs text-muted">{selected.title}</div></div>
            </div>
          </div>
          <StatusBadge label={selected.approved ? "Approved" : selected.status.replace(/_/g, " ")} solid={selected.approved} />
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-muted">
          <span>{selected.ats || "other"}</span><span>·</span><span>{selected.location || "location unknown"}</span><span>·</span>
          <span className="font-mono tabular">fit {fit(selected.fit)}</span><span>·</span>
          <ExternalLink href={selected.url}>Posting</ExternalLink>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface px-2 py-0.5 text-[10px]"><FileText className="size-3" />{selected.resumeVariant === "go" ? (profile?.profile.resumeVariants?.go?.filename ?? "resume-with-go.pdf") : (profile?.profile.resume?.filename ?? "resume.pdf")}</span>
          {goEnabled && (
            <Select value={selected.resumeVariant} onValueChange={(v) => void act("/api/apply/fill", { ids: [selected.id], count: 1, mode, resume: v }, `Resume set to ${v} for the next fill`)}>
              <SelectTrigger className="h-7 w-36 text-[11px]"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="default">Use default</SelectItem><SelectItem value="go">Use Go variant</SelectItem></SelectContent>
            </Select>
          )}
        </div>
      </div>

      <div className="px-5 py-4">
        <div className="section-label mb-2">Verified fields</div>
        <div className="overflow-hidden rounded-md border border-hairline">
          <div className="grid grid-cols-[160px_1fr_28px] bg-surface px-3 py-2 text-[10px] font-semibold uppercase tracking-wide text-muted"><span>Field</span><span>Filled value</span><span>Check</span></div>
          {selected.fields.length === 0 && <div className="px-3 py-3 text-[11px] text-muted">No fill yet. Run “Re-fill” to produce a verified snapshot.</div>}
          {selected.fields.map((f, i) => (
            <div key={`${f.label}-${i}`} className="grid grid-cols-[160px_1fr_28px] items-start border-t border-hairline px-3 py-2 text-[11px]">
              <span className="text-muted">{f.label}</span>
              <span className={f.shown ? "break-words" : "italic text-faint"}>{f.shown || "left empty"}{f.note && <span className="block text-[10px] text-muted">{f.note}</span>}</span>
              <span className="text-center text-soft">{f.shown ? <Check className="ml-auto size-3.5" /> : "—"}</span>
            </div>
          ))}
        </div>
        {(selected.missingRequired.length > 0 || selected.leftBlank.length > 0) && (
          <div className="mt-2 text-[11px] text-soft">
            {selected.missingRequired.length > 0 && <div>Required and unfilled: {selected.missingRequired.join(", ")}</div>}
            {selected.leftBlank.length > 0 && <div>Left empty on purpose: {selected.leftBlank.join(", ")}</div>}
          </div>
        )}
      </div>

      {questions.length > 0 && (
        <div className="border-t border-hairline px-5 py-4">
          <div className="mb-2 flex items-center gap-2"><CircleHelp className="size-3.5" /><span className="section-label">Needs you</span></div>
          <p className="mb-3 text-[11px] text-muted">{selected.statusReason || "The form asked something the profile cannot answer."}</p>
          <div className="space-y-3">
            {questions.map((q) => (
              <div key={q.question}>
                <Label className="mb-1 block">{q.question}</Label>
                {q.options.length > 0 ? (
                  <Select value={answers[q.question] ?? ""} onValueChange={(v) => setAnswers((old) => ({ ...old, [q.question]: v }))}>
                    <SelectTrigger><SelectValue placeholder="Select an option" /></SelectTrigger>
                    <SelectContent>{q.options.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}</SelectContent>
                  </Select>
                ) : (
                  <Textarea value={answers[q.question] ?? ""} onChange={(e) => setAnswers((old) => ({ ...old, [q.question]: e.target.value }))} placeholder={q.kind === "sign" ? "Sign this on the live form" : "Your answer"} disabled={q.kind === "sign"} />
                )}
                {q.note && <p className="mt-1 text-[10px] text-muted">{q.note}</p>}
                {q.canRemember && <label className="mt-1 flex items-center gap-1.5 text-[11px] text-muted"><input type="checkbox" checked={!!remember[q.question]} onChange={(e) => setRemember((old) => ({ ...old, [q.question]: e.target.checked }))} /> Remember in profile</label>}
              </div>
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="default" size="sm" onClick={() => {
              const list = Object.entries(answers).filter(([, v]) => v.trim()).map(([question, answer]) => ({ question, answer, remember: !!remember[question] }));
              if (list.length) void act("/api/answer", { id: selected.id, answers: list }, "Saved and re-queued");
            }}><RotateCw className="size-3.5" /> Save &amp; Re-queue</Button>
            <Button size="sm" onClick={() => {
              const list = Object.entries(answers).filter(([, v]) => v.trim()).map(([question, answer]) => ({ question, answer }));
              if (list.length) void act("/api/write", { id: selected.id, answers: list }, "Written to the live tab");
            }}><ExternalIcon className="size-3.5" /> Write to Live Tab</Button>
          </div>
          <p className="mt-2 text-[10px] text-muted">Drafting outside the browser? Use <code className="font-mono">npx jev resolve --import</code> with your written answers.</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-hairline px-5 py-3">
        {selected.approved ? (
          <Button size="sm" variant="default" onClick={() => void act("/api/apply/undo", { ids: [selected.id] }, "Approval undone")}><Undo2 className="size-3.5" /> Undo</Button>
        ) : (
          <Button size="sm" variant="default" onClick={() => void act("/api/apply/approve", { ids: [selected.id] }, "Approved")}><BadgeCheck className="size-3.5" /> Approve</Button>
        )}
        <Button size="sm" onClick={() => void act("/api/apply/fill", { ids: [selected.id], count: 1, mode }, "Filling now")}><RotateCw className="size-3.5" /> Re-fill</Button>
        <Button size="sm" onClick={() => void act("/api/status", { id: selected.id, status: "skipped", was: selected.status }, "Skipped")}><SkipForward className="size-3.5" /> Skip</Button>
        <Button size="sm" onClick={() => void act("/api/show", { id: selected.id }, "Form brought to front")}><ExternalIcon className="size-3.5" /> Open Form</Button>
        <div className="ml-auto"><FeedbackButtons id={selected.id} /></div>
      </div>
    </Card>
  );
}

export default function Review() {
  const { queue, needs, status, profile, refresh } = useDashboard();
  const { notify } = useToast();
  const [selectedId, setSelectedId] = useState("");
  const [live, setLive] = useState(false);
  const [resumeOpen, setResumeOpen] = useState(false);
  const policy = profile?.policy ?? {};
  const approved = queue.filter((q) => q.approved && q.status !== "applied");
  const needsYou = queue.filter((q) => /needs_review|awaiting_user_action|submission_unknown|blocked|failed/.test(q.status));
  const queued = queue.filter((q) => q.status === "queued" && !q.approved);
  const selected = useMemo(() => queue.find((q) => q.id === selectedId) ?? approved[0] ?? needsYou[0] ?? queued[0] ?? null, [queue, selectedId, approved, needsYou, queued]);

  const start = async (path: string, body: unknown, label: string) => {
    try { const r = await api.post<{ ok: true; jobId?: string }>(path, body); notify(`${label} started${r.jobId ? ` · ${r.jobId.slice(0, 8)}` : ""}`); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const savePolicy = async (patch: Partial<Policy>) => {
    await api.post("/api/policy", { ...policy, ...patch });
    await refresh();
  };
  const sendCount = approved.length;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="page-title">Review</h1><p className="mt-0.5 text-xs text-muted">Verify what was filled, then approve what goes out.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => setResumeOpen(true)}><FileCheck2 className="size-3.5" /> Your resume</Button>
          <Button size="sm" onClick={() => void start("/api/discover", { source: "all" }, "Find jobs")}><Search className="size-3.5" /> Find jobs</Button>
          <Button size="sm" onClick={() => void start("/api/apply/fill", { count: 10, mode: policy.mode ?? "manual" }, "Fill top 10")}><Play className="size-3.5" /> Fill top 10</Button>
          <Button size="sm" onClick={() => setLive(true)}><Radio className="size-3.5" /> Watch live</Button>
          <Button size="sm" variant="default" disabled={sendCount === 0} onClick={() => void start("/api/apply/send", {}, `Send ${sendCount} approved`)}><Send className="size-3.5" /> Send {sendCount} approved</Button>
        </div>
      </div>

      <div className="grid gap-5 lg:grid-cols-[300px_1fr]">
        <div className="space-y-4">
          <ModeAndPace policy={policy} onSave={savePolicy} />
          <Card className="max-h-[62vh] space-y-4 overflow-y-auto p-3">
            <QueueGroup title="Approved" rows={approved} selected={selected?.id ?? ""} onSelect={setSelectedId} />
            <QueueGroup title="Needs you" rows={needsYou} selected={selected?.id ?? ""} onSelect={setSelectedId} />
            <QueueGroup title="Queued" rows={queued} selected={selected?.id ?? ""} onSelect={setSelectedId} />
            {needs?.mail?.length ? <div className="border-t border-hairline pt-3"><div className="section-label mb-1">Mail to place</div>{needs.mail.map((m) => <div key={m.id} className="text-[11px] text-muted">{m.from} · {m.subject}</div>)}</div> : null}
            <div className="border-t border-hairline pt-3 text-[10px] text-muted">Updated {date(status?.run ? new Date().toISOString() : undefined)} · {queue.length} in queue</div>
          </Card>
        </div>
        <div className="min-w-0"><Inspector selected={selected} policy={policy} /></div>
      </div>
      <LiveSheet open={live} onOpenChange={setLive} />
      <ResumeDialog open={resumeOpen} onOpenChange={setResumeOpen} profile={profile?.profile ?? null} />
    </div>
  );
}
