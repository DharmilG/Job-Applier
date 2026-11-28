import { useState, type ReactNode } from "react";
import { ClipboardList, FileText, Mail, Menu, Search, Settings2, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDashboard } from "@/lib/dashboard";
import { DashboardProvider } from "@/lib/dashboard";
import { ToastProvider } from "@/components/Toasts";
import { StatusDot } from "@/components/Status";
import { initials } from "@/lib/format";
import Review from "@/pages/Review";
import Discover from "@/pages/Discover";
import Applications from "@/pages/Applications";
import ColdOutreach from "@/pages/ColdOutreach";
import Profile from "@/pages/Profile";
import SettingsPage from "@/pages/Settings";

const NAV = [
  { key: "review", label: "Review", icon: ClipboardList },
  { key: "discover", label: "Discover", icon: Search },
  { key: "applications", label: "Applications", icon: FileText },
  { key: "outreach", label: "Cold Outreach", icon: Mail },
  { key: "profile", label: "Profile", icon: UserRound },
  { key: "settings", label: "Settings", icon: Settings2 },
] as const;
type Screen = (typeof NAV)[number]["key"];

function EngineCard() {
  const { status } = useDashboard();
  const writer = status?.writer ?? "unknown";
  const decision = status?.decisionServer?.reachable ? "Local Kev-4B :9931" : "OpenRouter backup";
  const gpu = status?.gpu?.bothLocal ? "Shared" : "Idle";
  const rows = [
    ["Decision", decision, status?.decisionServer?.reachable ? "good" : "warn"],
    ["Writer", writer === "human" ? "Human" : writer === "opencode" ? "OpenCode" : writer, "slate"],
    ["GPU Slot", gpu, status?.gpu?.bothLocal ? "warn" : "dark"],
    ["Today", `${status?.today?.sent ?? 0} / ${status?.today?.limit ?? 0}`, "slate"],
  ] as const;
  return (
    <div className="rounded-md border border-hairline bg-pane p-3">
      <div className="mb-2 text-[10px] font-semibold uppercase tracking-wider text-muted">Engine Status</div>
      <div className="space-y-1.5">
        {rows.map(([label, value, tone]) => (
          <div key={label} className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-muted">{label}</span>
            <span className="flex items-center gap-1.5 font-medium tabular"><StatusDot tone={tone} />{value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Sidebar({ screen, onSelect, onClose }: { screen: Screen; onSelect: (s: Screen) => void; onClose?: () => void }) {
  const { queue, needs, outreach, profile } = useDashboard();
  const approved = queue.filter((q) => q.approved).length;
  const reviewCount = (needs?.questions?.length ?? 0) + approved;
  const outreachCount = outreach.filter((o) => o.status === "new" || o.replyKind).length;
  const person = profile?.profile;
  const fullName = person ? `${person.name.first} ${person.name.last}`.trim() : "Your profile";
  return (
    <div className="flex h-full w-[232px] shrink-0 flex-col border-r border-hairline bg-pane">
      <div className="flex items-center gap-2 border-b border-hairline px-4 py-4">
        <div className="flex size-7 items-center justify-center rounded-md border border-ink bg-ink text-[11px] font-bold text-white">j</div>
        <div className="text-[13px] font-semibold tracking-tight">jev-job-search</div>
        {onClose && <button onClick={onClose} className="ml-auto text-xs text-muted" aria-label="Close menu">✕</button>}
      </div>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-3">
        {NAV.map(({ key, label, icon: Icon }) => {
          const count = key === "review" ? reviewCount : key === "outreach" ? outreachCount : 0;
          return (
            <button key={key} onClick={() => { onSelect(key); onClose?.(); }}
              className={cn("flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] transition-colors",
                screen === key ? "bg-ink text-white" : "text-soft hover:bg-surface hover:text-ink")}>
              <Icon className="size-4 shrink-0" strokeWidth={1.8} />
              <span className="flex-1">{label}</span>
              {count > 0 && <span className={cn("min-w-5 rounded-full px-1.5 text-center text-[10px] tabular", screen === key ? "bg-white/20 text-white" : "bg-surface text-muted")}>{count}</span>}
            </button>
          );
        })}
      </nav>
      <div className="space-y-3 border-t border-hairline p-3">
        <EngineCard />
        <div className="flex items-center gap-2.5 rounded-md border border-hairline px-2.5 py-2">
          <div className="flex size-7 shrink-0 items-center justify-center rounded-full border border-hairline bg-surface text-[10px] font-semibold">{initials(fullName)}</div>
          <div className="min-w-0">
            <div className="truncate text-[11px] font-medium">{fullName}</div>
            <div className="truncate text-[10px] text-muted">{person?.email ?? "not loaded"}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Shell() {
  const [screen, setScreen] = useState<Screen>("review");
  const [mobileOpen, setMobileOpen] = useState(false);
  const pages: Record<Screen, ReactNode> = {
    review: <Review />, discover: <Discover onGoOutreach={() => setScreen("outreach")} />, applications: <Applications />,
    outreach: <ColdOutreach />,
    profile: <Profile />, settings: <SettingsPage />,
  };
  return (
    <div className="flex min-h-screen bg-canvas text-ink">
      <div className="hidden md:block"><Sidebar screen={screen} onSelect={setScreen} /></div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-black/25 md:hidden" onClick={() => setMobileOpen(false)}>
          <div onClick={(e) => e.stopPropagation()} className="h-full"><Sidebar screen={screen} onSelect={setScreen} onClose={() => setMobileOpen(false)} /></div>
        </div>
      )}
      <div className="min-w-0 flex-1">
        <header className="flex items-center gap-3 border-b border-hairline bg-pane px-4 py-3 md:hidden">
          <button onClick={() => setMobileOpen(true)} aria-label="Open menu"><Menu className="size-4" /></button>
          <span className="text-sm font-semibold">jev-job-search</span>
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-6 lg:px-8">{pages[screen]}</main>
      </div>
    </div>
  );
}

export default function App() {
  return (
    <DashboardProvider>
      <ToastProvider>
        <Shell />
      </ToastProvider>
    </DashboardProvider>
  );
}
