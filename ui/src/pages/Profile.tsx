import { useState } from "react";
import { phone as formatPhone } from "@/lib/format";
import { FileText, Pencil, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { ResumeDialog } from "@/components/ResumeDialog";
import { useDashboard } from "@/lib/dashboard";
import { useToast } from "@/components/Toasts";
import { api, errorText, type CandidateProfile } from "@/lib/api";

type EditTarget = { title: string; hint: string; section: "profile" | "bank" | "voice"; path?: string; value: string; json: boolean };

export default function Profile() {
  const { profile, refresh } = useDashboard();
  const { notify } = useToast();
  const [edit, setEdit] = useState<EditTarget | null>(null);
  const [text, setText] = useState("");
  const [preview, setPreview] = useState(false);
  const person = profile?.profile;

  const openEdit = (target: Omit<EditTarget, "value"> & { value: unknown }) => {
    const value = typeof target.value === "string" ? target.value : JSON.stringify(target.value ?? {}, null, 2);
    setText(value);
    setEdit({ ...target, value });
  };
  const save = async () => {
    if (!edit || !person) return;
    try {
      if (edit.section === "voice") await api.post("/api/profile", { section: "voice", value: text });
      else if (edit.section === "bank") await api.post("/api/profile", { section: "bank", value: JSON.parse(text) });
      else {
        const parsed = JSON.parse(text) as Record<string, unknown>;
        const next = edit.path === "contact"
          ? { ...person, email: parsed.email, phone: parsed.phone }
          : { ...person, [edit.path ?? ""]: parsed };
        await api.post("/api/profile", { section: "profile", value: next });
      }
      notify("Saved", "ok"); setEdit(null); await refresh();
    } catch (e) { notify(errorText(e), "warn"); }
  };
  const toggleGo = async (enabled: boolean) => {
    if (!person) return;
    const go = person.resumeVariants?.go;
    if (!go) return notify("Add the Go resume to your profile first", "warn");
    try {
      await api.post("/api/profile", { section: "profile", value: { ...person, resumeVariants: { go: { ...go, enabled } } } as CandidateProfile });
      notify(enabled ? "Go variant enabled" : "Go variant disabled", "ok"); await refresh();
    } catch (e) { notify(errorText(e), "warn"); }
  };

  const name = person ? `${person.name.first} ${person.name.last}`.trim() : "—";
  const rows: { label: string; display: string; target: Omit<EditTarget, "value"> & { value: unknown } }[] = person ? [
    { label: "Name", display: name, target: { title: "Name", hint: "Given and family name, as a JSON object.", section: "profile", path: "name", value: person.name, json: true } },
    { label: "Contact", display: `${person.email} · ${formatPhone(person.phone?.countryCode, person.phone?.national)}`, target: { title: "Contact", hint: "Email and phone, as used in forms.", section: "profile", path: "contact", value: { email: person.email, phone: person.phone }, json: true } },
    { label: "Address", display: [person.address?.line1, person.address?.city, person.address?.region, person.address?.postalCode].filter(Boolean).join(", "), target: { title: "Address", hint: "The address given to forms.", section: "profile", path: "address", value: person.address, json: true } },
    { label: "Links", display: [person.links?.portfolio, person.links?.linkedin, person.links?.github, person.links?.twitter].filter(Boolean).join(" · "), target: { title: "Links", hint: "Portfolio, LinkedIn, GitHub, X.", section: "profile", path: "links", value: person.links, json: true } },
    { label: "Education", display: person.education?.map((e) => `${e.school} · ${e.degree}`).join(" · ") ?? "—", target: { title: "Education", hint: "Every school, with the dates and degree.", section: "profile", path: "education", value: person.education, json: true } },
    { label: "Can work in", display: person.workAuthorization?.authorizedCountries?.join(", ") ?? "—", target: { title: "Can work in", hint: "Countries where no sponsorship is needed.", section: "profile", path: "workAuthorization", value: person.workAuthorization, json: true } },
    { label: "Status statement", display: person.workAuthorization?.statement ?? "—", target: { title: "Status statement", hint: "Used verbatim when a form asks about work status.", section: "profile", path: "workAuthorization", value: person.workAuthorization, json: true } },
    { label: "Looking for", display: `${person.preferences?.preferredLocations?.join(", ") ?? ""} · ${person.preferences?.roleTypes?.join(", ") ?? ""} · ${person.preferences?.remote ?? ""}`, target: { title: "Looking for", hint: "Cities, extra hubs, remote style and role kinds.", section: "profile", path: "preferences", value: person.preferences, json: true } },
    { label: "Experience", display: person.experience?.map((e) => `${e.company} · ${e.title}`).join(" · ") ?? "—", target: { title: "Experience", hint: "Every role, with dates and bullets.", section: "profile", path: "experience", value: person.experience, json: true } },
    { label: "Skills", display: [...(person.skills?.languages ?? []), ...(person.skills?.frameworks ?? [])].slice(0, 10).join(", "), target: { title: "Skills", hint: "Languages, frameworks and tools.", section: "profile", path: "skills", value: person.skills, json: true } },
    { label: "Standing answers", display: `${person.answers?.length ?? 0} answers`, target: { title: "Standing answers", hint: "Answers reused across forms.", section: "profile", path: "answers", value: person.answers, json: true } },
    { label: "Demographics", display: "Voluntary self-identification", target: { title: "Demographics", hint: "Only what you chose to provide.", section: "profile", path: "demographics", value: person.demographics, json: true } },
  ] : [];

  const career = person?.career;
  const careerRows: { label: string; display: string }[] = career ? [
    { label: "Currently employed", display: career.currentlyEmployed ? "Yes" : "No" },
    { label: "Current company", display: career.currentCompany ?? "N/A" },
    { label: "Current CTC", display: career.currentCtc ?? "N/A" },
    { label: "Expected CTC", display: career.expectedCtc ?? "—" },
    { label: "Expected CTC range", display: career.expectedCtcRange ?? "—" },
    { label: "Expected stipend", display: career.expectedStipend ?? "—" },
    { label: "Notice period", display: career.noticePeriod ?? "—" },
    { label: "Willing to relocate", display: "Yes" },
    { label: "Experience (internship / full-time)", display: `${career.yearsOfExperience ?? "1"} / ${career.fullTimeYearsOfExperience ?? "0"}` },
    { label: "Headline", display: career.headline ?? "—" },
    { label: "Go-commerce project link", display: person.projects?.find((p) => p.name === "Go-Commerce")?.link ?? "—" },
  ] : [];

  const go = person?.resumeVariants?.go;
  return (
    <div className="space-y-5">
      <div><h1 className="page-title">Profile</h1><p className="mt-0.5 text-xs text-muted">Facts the tool may use. Every form answer is checked against this file.</p></div>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between"><CardTitle>Your details</CardTitle><span className="text-[11px] text-muted">data/profile.json</span></CardHeader>
        <CardContent className="divide-y divide-hairline px-0 py-0">
          {rows.length === 0 && <div className="px-4 py-8 text-center text-xs text-muted">Profile not loaded yet.</div>}
          {rows.map((row) => (
            <div key={row.label} className="flex items-start gap-4 px-4 py-2.5 text-xs">
              <div className="w-36 shrink-0 text-muted">{row.label}</div>
              <div className="min-w-0 flex-1 break-words">{row.display || "—"}</div>
              <Button size="sm" variant="ghost" onClick={() => openEdit(row.target)}><Pencil className="size-3.5" /> Edit</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between"><CardTitle>Career &amp; compensation</CardTitle><span className="text-[11px] text-muted">used by recurring form fields</span></CardHeader>
        <CardContent className="divide-y divide-hairline px-0 py-0">
          {careerRows.length === 0 && <div className="px-4 py-6 text-center text-xs text-muted">No career facts loaded yet.</div>}
          {careerRows.map((row) => (
            <div key={row.label} className="flex items-start gap-4 px-4 py-2 text-xs">
              <div className="w-52 shrink-0 text-muted">{row.label}</div>
              <div className="min-w-0 flex-1 break-words">{row.display || "—"}</div>
              <Button size="sm" variant="ghost" onClick={() => openEdit(row.label === "Go-commerce project link"
                ? { title: row.label, hint: "Project links, as a JSON array.", section: "profile", path: "projects", value: person?.projects ?? [], json: true }
                : { title: row.label, hint: "Career facts, as a JSON object.", section: "profile", path: "career", value: career ?? {}, json: true })}><Pencil className="size-3.5" /> Edit</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>Resume variants</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline p-3 text-xs">
            <div><div className="font-medium">Default · {person?.resume?.filename ?? "resume.pdf"}</div><div className="text-[11px] text-muted">Attached unless a posting clearly asks for Go.</div></div>
            <Button size="sm" onClick={() => setPreview(true)}><FileText className="size-3.5" /> Preview PDF</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-hairline p-3 text-xs">
            <div><div className="font-medium">Go variant · {go?.filename ?? "resume-with-go.pdf"}</div><div className="text-[11px] text-muted">{go?.enabled ? "Enabled for postings that need Go." : "Disabled until the code link is supplied."}</div></div>
            <div className="flex items-center gap-3"><Switch checked={!!go?.enabled} onCheckedChange={(v) => void toggleGo(v)} disabled={!go} /><Button size="sm" onClick={() => setPreview(true)}><FileText className="size-3.5" /> Preview PDF</Button></div>
          </div>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <details className="group rounded-lg border border-hairline bg-pane">
          <summary className="cursor-pointer px-4 py-3 text-xs font-medium">Answer bank <span className="ml-2 text-[10px] font-normal text-muted">data/bank.json</span></summary>
          <div className="border-t border-hairline p-4">
            <Textarea className="min-h-48 font-mono text-[11px]" defaultValue={JSON.stringify(profile?.bank ?? {}, null, 2)} id="bank-editor" />
            <Button size="sm" variant="default" className="mt-2" onClick={() => {
              const el = document.getElementById("bank-editor") as HTMLTextAreaElement | null;
              if (!el) return;
              void api.post("/api/profile", { section: "bank", value: JSON.parse(el.value) }).then(() => { notify("Bank saved", "ok"); return refresh(); }).catch((e) => notify(errorText(e), "warn"));
            }}><Save className="size-3.5" /> Save</Button>
          </div>
        </details>
        <details className="group rounded-lg border border-hairline bg-pane">
          <summary className="cursor-pointer px-4 py-3 text-xs font-medium">Voice guide <span className="ml-2 text-[10px] font-normal text-muted">data/voice.local.md</span></summary>
          <div className="border-t border-hairline p-4">
            <Textarea className="min-h-48 text-[11px]" defaultValue={profile?.voice ?? ""} id="voice-editor" />
            <Button size="sm" variant="default" className="mt-2" onClick={() => {
              const el = document.getElementById("voice-editor") as HTMLTextAreaElement | null;
              if (!el) return;
              void api.post("/api/profile", { section: "voice", value: el.value }).then(() => { notify("Voice guide saved", "ok"); return refresh(); }).catch((e) => notify(errorText(e), "warn"));
            }}><Save className="size-3.5" /> Save</Button>
          </div>
        </details>
      </div>

      <Dialog open={!!edit} onOpenChange={(v) => { if (!v) setEdit(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>{edit?.title}</DialogTitle><DialogDescription>{edit?.hint}</DialogDescription></DialogHeader>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-72 font-mono text-[11px]" />
          <DialogFooter><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="default" onClick={() => void save()}>Save</Button></DialogFooter>
        </DialogContent>
      </Dialog>
      <ResumeDialog open={preview} onOpenChange={setPreview} profile={person ?? null} />
    </div>
  );
}
