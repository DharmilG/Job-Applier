import { useEffect, useState } from "react";
import { Check, Clipboard, Cpu, HeartPulse, Mail, MonitorSmartphone, Radar, ShieldCheck, Twitter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { StatusDot } from "@/components/Status";
import { useDashboard } from "@/lib/dashboard";
import { useToast } from "@/components/Toasts";
import { api, errorText, OPENCODE_MODELS_DEFAULT, type Analytics, type Automation, type Mode, type Pace, type WriterProviderStatus } from "@/lib/api";

function Field({ label, value, tone }: { label: string; value: string; tone?: "good" | "slate" | "warn" | "dark" }) {
  return <div className="flex items-center justify-between gap-2 border-b border-hairline py-2 text-xs last:border-0"><span className="text-muted">{label}</span><span className="flex items-center gap-1.5 font-medium">{tone && <StatusDot tone={tone} />}{value}</span></div>;
}

export default function SettingsPage() {
  const { status, profile, refresh } = useDashboard();
  const { notify } = useToast();
  const [automation, setAutomation] = useState<Automation | null>(null);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [writers, setWriters] = useState<WriterProviderStatus[]>([]);
  const policy = profile?.policy ?? {};
  const writer = status?.writer ?? "unknown";
  const scheduleCommand = "npx jev schedule install --at 08:30";

  useEffect(() => {
    void api.get<Automation>("/api/automation").then(setAutomation).catch(() => undefined);
    void api.get<Analytics>("/api/analytics").then(setAnalytics).catch(() => undefined);
    void api.get<WriterProviderStatus[]>("/api/writer/status").then(setWriters).catch(() => undefined);
  }, []);

  const savePolicy = async (patch: Record<string, unknown>) => {
    try { await api.post("/api/policy", { ...policy, ...patch }); notify("Policy saved", "ok"); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const act = async (path: string, label: string) => {
    try { await api.post(path, {}); notify(label, "ok"); await refresh(); }
    catch (e) { notify(errorText(e), "warn"); }
  };
  const copy = (value: string) => void navigator.clipboard.writeText(value).then(() => notify("Copied", "ok")).catch((e) => notify(String(e), "warn"));

  return (
    <div className="space-y-5">
      <div><h1 className="page-title">Settings</h1><p className="mt-0.5 text-xs text-muted">Local engine, pacing and connections. No billing here.</p></div>
      <Tabs defaultValue="controls">
        <TabsList className="mb-4"><TabsTrigger value="controls">Controls</TabsTrigger><TabsTrigger value="analytics">Analytics &amp; Evals</TabsTrigger></TabsList>
        <TabsContent value="controls" className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between"><CardTitle className="flex items-center gap-2"><Cpu className="size-4" /> Local engine &amp; GPU slot</CardTitle><span className="text-[10px] text-muted">this machine only</span></CardHeader>
          <CardContent>
            <Field label="Decision" value={status?.decisionServer?.reachable ? `Local Kev-4B · ${new URL(status.decisionServer.endpoint).port}` : "OpenRouter free backup"} tone={status?.decisionServer?.reachable ? "good" : "slate"} />
            <Field label="Writer" value={writer === "human" ? "Human" : writer === "opencode" ? "OpenCode" : writer} tone={writer === "human" ? "dark" : "slate"} />
            <Field label="GPU slot" value={status?.gpu?.bothLocal ? "Shared, phases swap models" : "Idle"} tone={status?.gpu?.bothLocal ? "warn" : "good"} />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => void act("/api/gpu/release", "GPU slot released")}>Release GPU Slot</Button>
              <Button size="sm" onClick={() => void act("/api/chrome/close", "Runner Chrome closed")}>Close Runner Chrome</Button>
            </div>
            <div className="mt-4 rounded-md border border-hairline bg-surface p-3">
              <div className="mb-2 flex items-center gap-2"><HeartPulse className="size-3.5" /><span className="section-label">Doctor</span></div>
              <div className="space-y-1 text-[11px] text-soft">
                <div>Decision server {status?.decisionServer?.reachable ? "reachable" : "not reachable"}</div>
                <div>Writer {writer} · profile {profile?.profile ? "loaded" : "missing"}</div>
                <div>Queue {profile?.profile ? "ready" : "setup needed"}</div>
              </div>
              <code className="mt-2 block font-mono text-[10px] text-muted">npx jev doctor</code>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Pacing &amp; policy</CardTitle></CardHeader>
          <CardContent>
            <div className="mb-3"><Label>Default mode</Label><Select value={policy.mode ?? "manual"} onValueChange={(v) => void savePolicy({ mode: v as Mode })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="manual">Manual</SelectItem><SelectItem value="auto">Auto</SelectItem><SelectItem value="hands_free">Hands-free</SelectItem></SelectContent></Select></div>
            <div className="mb-3"><Label>Default pace</Label><Select value={policy.pace ?? "careful"} onValueChange={(v) => void savePolicy({ pace: v as Pace })}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="careful">Careful</SelectItem><SelectItem value="steady">Steady</SelectItem><SelectItem value="fast">Fast</SelectItem></SelectContent></Select></div>
            {(policy.pace ?? status?.pace) === "fast" && <p className="mb-3 rounded border border-hairline bg-surface p-2 text-[11px] text-soft">Boards may ask for emailed codes when many go out quickly.</p>}
            <Field label="Exact match threshold" value="0.85" />
            <Field label="Partial match threshold" value="0.55" />
            <div className="flex items-center justify-between gap-2 border-b border-hairline py-2 text-xs"><span className="text-muted">Direct outreach sending (Tier 3)</span><Switch checked={!!policy.outreachSendEnabled} onCheckedChange={(v) => void savePolicy({ outreachSendEnabled: v })} /></div>
            <div className="flex items-center justify-between gap-2 border-b border-hairline py-2 text-xs"><span className="text-muted">Automated cold email (outreachAutoSend)</span><Switch checked={!!policy.outreachAutoSend} onCheckedChange={(v) => void savePolicy({ outreachAutoSend: v })} /></div>
            <p className="mb-2 text-[10px] leading-relaxed text-muted">Off by default. Sending also needs mode Auto or Hands-free, a Gmail compose connection, MX + draft-eval passes, and a 4–8 minute gap. Gmail Testing-mode tokens expire after 7 days: run <code className="font-mono">npx jev gmail connect-compose</code> again when asked.</p>
            <div className="flex items-center justify-between gap-2 py-2 text-xs"><Label htmlFor="cap">Daily outreach cap</Label><Input id="cap" type="number" min={1} max={25} className="h-8 w-20" value={policy.outreachDailyCap ?? 12} onChange={(e) => void savePolicy({ outreachDailyCap: Math.max(1, Math.min(25, Number(e.target.value) || 1)) })} /></div>
            <div className="mt-3 rounded-md border border-hairline bg-surface p-3">
              <div className="mb-1 flex items-center gap-2"><MonitorSmartphone className="size-3.5" /><span className="section-label">Windows Task Scheduler</span></div>
              <div className="text-[11px] text-soft">Status: {automation?.schedule?.on ? `on at ${automation.schedule.at}` : "not installed"} · next {automation?.schedule?.next ? new Date(automation.schedule.next).toLocaleString() : "—"}</div>
              <div className="mt-2 flex items-center gap-2"><code className="flex-1 overflow-x-auto font-mono text-[10px]">{scheduleCommand}</code><Button size="icon" variant="ghost" onClick={() => copy(scheduleCommand)} aria-label="Copy schedule command"><Clipboard className="size-3.5" /></Button></div>
              <p className="mt-1 text-[10px] text-muted">Read-only here. Nothing is installed until you run that command yourself.</p>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Writer provider chain</CardTitle></CardHeader>
          <CardContent className="divide-y divide-hairline px-0 py-0">
            {(writers.length ? writers : ["codex", "antigravity", "opencode", "local", "human"].map((id) => ({
              id, installed: false, enabled: true, model: "", coolingDown: false,
            }))).map((w) => (
              <div key={w.id} className="flex flex-wrap items-center gap-2 px-4 py-2 text-xs">
                <StatusDot tone={w.installed ? "good" : "slate"} />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{w.id === "antigravity" ? "Antigravity (agy)" : w.id === "opencode" ? "OpenCode (cascade)" : w.id === "local" ? "Local Kev-4B" : w.id.charAt(0).toUpperCase() + w.id.slice(1)}</div>
                  <div className="text-[10px] text-muted">{w.installed === false ? "not found on PATH" : "installed"} · {(w as WriterProviderStatus).coolingDown ? "cooling down" : "ready"}</div>
                </div>
                <Input aria-label={`${w.id} model`} className="h-7 w-28 font-mono text-[10px]" defaultValue={(w as WriterProviderStatus).model ?? ""} placeholder="model" />
                <Switch checked={policy.writerProviders?.[w.id] ?? true} onCheckedChange={(v) => void savePolicy({ writerProviders: { ...policy.writerProviders, [w.id]: v } })} />
              </div>
            ))}
            <div className="px-4 py-3">
              <div className="text-xs font-medium">OpenCode model cascade</div>
              <div className="mt-1 text-[10px] text-muted">Tried in order with a per-model cooldown; OFF preserves that model's quota.</div>
              <div className="mt-2 divide-y divide-hairline">
                {(policy.opencodeModels ?? OPENCODE_MODELS_DEFAULT).map((m: string) => (
                  <div key={m} className="flex items-center gap-2 py-1.5">
                    <StatusDot tone={(policy.opencodeDisabled ?? []).includes(m) ? "slate" : "good"} />
                    <span className="flex-1 font-mono text-[10px]">{m}</span>
                    <Switch
                      checked={!(policy.opencodeDisabled ?? []).includes(m)}
                      onCheckedChange={(v) => void savePolicy({ opencodeDisabled: v ? (policy.opencodeDisabled ?? []).filter((x: string) => x !== m) : [...(policy.opencodeDisabled ?? []), m] })}
                    />
                  </div>
                ))}
              </div>
            </div>
            <p className="px-4 py-2 text-[10px] text-muted">Providers are tried in order; OFF preserves that tool's quota. Human always holds the lead instead of aborting.</p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader><CardTitle>Connections</CardTitle></CardHeader>
        <CardContent className="grid gap-x-8 sm:grid-cols-2">
          <div className="flex items-start gap-3 border-b border-hairline py-3">
            <Radar className="mt-0.5 size-4 text-muted" />
            <div className="flex-1">
              <div className="text-xs font-medium">Search provider</div>
              <div className="font-mono text-[10px] tabular text-muted">{(status?.search?.provider ?? "serper").toUpperCase()} · {status?.search?.configured ? "configured" : "key missing"} · {status?.search?.usedToday ?? 0}/{status?.search?.dailyCap ?? 30}</div>
            </div>
            <StatusDot tone={status?.search?.configured ? "good" : "warn"} />
          </div>
          <div className="flex items-start gap-3 border-b border-hairline py-3">
            <Check className="mt-0.5 size-4 text-muted" />
            <div className="flex-1">
              <div className="text-xs font-medium">Funded startup radar</div>
              <div className="text-[11px] text-muted">Bootstrapped startups {status?.funded?.includeBootstrapped ? "included" : "excluded"} · keys never shown</div>
            </div>
            <StatusDot tone="slate" />
          </div>
          <div className="flex items-start gap-3 border-b border-hairline py-3"><Mail className="mt-0.5 size-4 text-muted" /><div className="flex-1"><div className="text-xs font-medium">Gmail (read-only)</div><div className="text-[11px] text-muted">Verification and reply checks. <code className="font-mono">npx jev gmail connect</code></div></div><Check className="size-3.5 text-muted" /></div>
          <div className="flex items-start gap-3 border-b border-hairline py-3"><Mail className="mt-0.5 size-4 text-muted" /><div className="flex-1"><div className="text-xs font-medium">Gmail compose drafts</div><div className="text-[11px] text-muted">Separate token, never merged with read-only. <code className="font-mono">npx jev gmail connect-compose</code></div></div><Check className="size-3.5 text-muted" /></div>
          <div className="flex items-start gap-3 border-b border-hairline py-3"><Twitter className="mt-0.5 size-4 text-muted" /><div className="flex-1"><div className="text-xs font-medium">X Browse MCP</div><div className="text-[11px] text-muted">Manual scans through the x-discover skill in OpenCode.</div></div><Check className="size-3.5 text-muted" /></div>
          <div className="flex items-start gap-3 py-3"><ShieldCheck className="mt-0.5 size-4 text-muted" /><div className="flex-1"><div className="text-xs font-medium">Workday employer accounts</div><div className="text-[11px] text-muted">Only where you set one up. <code className="font-mono">npx jev accounts signin &lt;company&gt;</code></div></div><Check className="size-3.5 text-muted" /></div>
        </CardContent>
      </Card>
        </TabsContent>
        <TabsContent value="analytics">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card><CardHeader><CardTitle>Discovery funnel</CardTitle></CardHeader><CardContent>
              <Field label="Runs recorded" value={String(analytics?.runs.length ?? 0)} tone="slate" />
              <Field label="Last collected" value={String(analytics?.runs.at(-1)?.collected ?? 0)} tone="slate" />
              <Field label="Last geo-dropped" value={String(analytics?.runs.at(-1)?.geoDropped ?? 0)} tone="warn" />
              <Field label="Last queued" value={String(analytics?.runs.at(-1)?.queued ?? 0)} tone="good" />
              <Field label="Cache reuse" value={`${Math.round((analytics?.cacheHitRate ?? 0) * 100)}%`} tone="dark" />
            </CardContent></Card>
            <Card><CardHeader><CardTitle>Kev-4B &amp; X precision</CardTitle></CardHeader><CardContent>
              <Field label="JEV p50" value={`${Math.round(analytics?.latency.p50 ?? 0)} ms`} tone="slate" />
              <Field label="JEV p95" value={`${Math.round(analytics?.latency.p95 ?? 0)} ms`} tone="warn" />
              <Field label="Samples" value={String(analytics?.latency.samples ?? 0)} tone="slate" />
              <Field label="X human posts" value={`${analytics?.xPrecision.humans ?? 0}/${analytics?.xPrecision.total ?? 0}`} tone="good" />
              <Field label="GPU temp" value={`${analytics?.gpu.tempC ?? 0} °C`} tone={(analytics?.gpu.tempC ?? 0) >= 73 ? "warn" : "good"} />
              <Field label="VRAM used / total" value={`${analytics?.gpu.vramUsedMiB ?? 0} / ${analytics?.gpu.vramTotalMiB ?? 0} MiB`} tone={(analytics?.gpu.vramUsedMiB ?? 0) >= 5500 ? "warn" : "slate"} />
              <div className="mt-1 flex items-center gap-1.5 text-[10px] text-muted"><StatusDot tone={(analytics?.gpu.tempC ?? 0) >= 73 ? "warn" : "slate"} /> sampled {analytics?.gpu.sampledAt ? new Date(analytics.gpu.sampledAt).toLocaleTimeString() : "—"}</div>
              <div className="mt-3 font-mono text-[10px] text-muted">npx jev eval --json</div>
            </CardContent></Card>
          </div>
          <Card>
            <CardHeader><CardTitle>Outreach Quality &amp; Source Reply Rates</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-x-4 sm:grid-cols-2">
                <Field label="MX pass rate" value={`${Math.round((analytics?.outreach.mxPassRate ?? 0) * 100)}%`} tone="good" />
                <Field label="Draft-eval pass rate" value={`${Math.round((analytics?.outreach.evalPassRate ?? 0) * 100)}%`} tone="dark" />
              </div>
              <div className="mt-2 text-[10px] text-muted">Top holds: {analytics?.outreach.topRejections.length ? analytics.outreach.topRejections.map((r) => `${r.reason} (${r.count})`).join(" · ") : "none"}</div>
              <table className="mt-3 w-full text-left text-[11px]">
                <thead className="text-[10px] uppercase tracking-wide text-muted"><tr><th className="py-1">Source</th><th className="py-1 text-right">Leads</th><th className="py-1 text-right">Replies</th><th className="py-1 text-right">Bounces</th></tr></thead>
                <tbody>
                  {Object.entries(analytics?.outreach.bySource ?? {}).map(([source, row]) => (
                    <tr key={source} className="border-t border-hairline"><td className="py-1">{source.replace(/_/g, " ")}</td><td className="py-1 text-right font-mono tabular">{row.total}</td><td className="py-1 text-right font-mono tabular">{row.replies} · {Math.round(row.replyRate * 100)}%</td><td className="py-1 text-right font-mono tabular">{row.bounced} · {Math.round(row.bounceRate * 100)}%</td></tr>
                  ))}
                  {!Object.keys(analytics?.outreach.bySource ?? {}).length && <tr><td colSpan={4} className="py-3 text-center text-muted">No outreach recorded yet.</td></tr>}
                </tbody>
              </table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Email Discovery Eval</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-x-4 sm:grid-cols-3">
                <Field label="Email coverage" value={`${Math.round((analytics?.emailEval?.domainCoverage ?? 0) * 100)}%`} tone="good" />
                <Field label="Direct-person" value={`${Math.round((analytics?.emailEval?.directPersonRate ?? 0) * 100)}%`} tone="dark" />
                <Field label="Gold recall / precision" value={`${Math.round((analytics?.emailEval?.recall ?? 0) * 100)}% / ${Math.round((analytics?.emailEval?.precision ?? 0) * 100)}%`} tone="slate" />
              </div>
              <div className="mt-2 text-[10px] text-muted">Bad-inbox blocked {analytics?.emailEval?.badInboxRejections ?? 0} · sendable {Math.round((analytics?.emailEval?.sendableRate ?? 0) * 100)}% · auto-send eligible {Math.round((analytics?.emailEval?.autoSendEligibleRate ?? 0) * 100)}%</div>
              <div className="mt-2 text-[10px] text-muted">Layer breakdown: {Object.entries(analytics?.emailEval?.layerLift ?? {}).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ") || "no eval run yet"}</div>
              <div className="mt-2 font-mono text-[10px] text-muted">npx jev eval --emails</div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Playbook conversion</CardTitle></CardHeader>
            <CardContent>
              <div className="grid gap-x-4 sm:grid-cols-3">
                <Field label="Delivered" value={String(analytics?.outreach.playbook.delivered ?? 0)} tone="slate" />
                <Field label="Reply rate" value={`${Math.round((analytics?.outreach.playbook.byTemplate.initial?.replyRate ?? 0) * 100)}%`} tone="good" />
                <Field label="Positive / outcome" value={`${Math.round((analytics?.outreach.playbook.byTemplate.initial?.positiveReplyRate ?? 0) * 100)}% / ${Math.round((analytics?.outreach.playbook.byTemplate.initial?.outcomeRate ?? 0) * 100)}%`} tone="dark" />
              </div>
              <div className="mt-2 text-[10px] text-muted">Draft ready: {analytics?.draftEval ? `${analytics.draftEval.manualDraftReady}/${analytics.draftEval.evaluated} · ${Math.round(analytics.draftEval.overallReadyRate * 100)}% · auto-send ready ${analytics.draftEval.autoSendReady}` : "no eval run yet"}</div>
              <div className="mt-2 text-[10px] text-muted">Per template: {Object.entries(analytics?.outreach.playbook.byTemplate ?? {}).map(([k, v]) => `${k} ${v.delivered} · ${Math.round(v.replyRate * 100)}%`).join(" · ") || "no sends recorded yet"}</div>
              <div className="mt-2 border-t border-hairline pt-2">
                <div className="text-[10px] font-medium">Writer benchmark (npx jev eval --writers)</div>
                <div className="mt-1 grid grid-cols-[1.6fr_repeat(8,1fr)] gap-1 text-[10px] tabular text-muted">
                  <span className="font-medium">model</span>
                  <span>drafts</span><span>9-check</span><span>ready</span>
                  <span>person.</span><span>stack</span><span>spam</span><span>prof.</span><span>p50 ms</span>
                </div>
                {(analytics?.writerEval?.models ?? []).map((m) => (
                  <div key={m.provider + "/" + m.model} className="mt-0.5 grid grid-cols-[1.6fr_repeat(8,1fr)] gap-1 text-[10px] tabular">
                    <span className="truncate font-mono">{m.model.startsWith(`${m.provider}/`) ? m.model : `${m.provider}/${m.model || "(account default)"}`}</span>
                    <span>{m.drafts}/5</span>
                    <span>{Math.round(m.passRate * 100)}%</span>
                    <span>{m.autoSendReady}/5</span>
                    <span>{m.avgPersonalization.toFixed(2)}</span>
                    <span>{m.avgStack.toFixed(2)}</span>
                    <span>{m.avgSpam.toFixed(2)}</span>
                    <span>{m.avgProfessional.toFixed(2)}</span>
                    <span>{m.p50LatencyMs}</span>
                  </div>
                ))}
                {analytics?.writerEval?.models?.length ? null : <div className="mt-1 text-[10px] text-muted">no benchmark run yet</div>}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
