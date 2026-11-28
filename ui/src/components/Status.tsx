import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

export type Tone = "good" | "dark" | "warn" | "slate" | "gray";
const COLORS: Record<Tone, string> = { good: "#4B7F52", dark: "#171717", warn: "#9A5B3A", slate: "#737373", gray: "#D4D4D4" };

/** One quiet 6px dot carries the status; the badge itself stays monochrome. */
export function toneFor(status: string): Tone {
  const s = status.toLowerCase();
  if (/sent|applied|replied|interview|offer/.test(s)) return "good";
  if (/approved|exact|ready/.test(s)) return "dark";
  if (/held|needs you|needs_review|failed|waiting|unconfirmed/.test(s)) return "warn";
  if (/queued|match|drafted|draft/.test(s)) return "slate";
  return "gray";
}

export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span className={cn("inline-block size-1.5 shrink-0 rounded-full", className)} style={{ backgroundColor: COLORS[tone] }} aria-hidden />;
}

export function StatusBadge({ label, solid = false, className }: { label: string; solid?: boolean; className?: string }) {
  const tone = toneFor(label);
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap",
      solid ? "border-ink bg-ink text-white" : "border-neutral-200 bg-white text-neutral-900", className)}>
      <StatusDot tone={solid ? "dark" : tone} />
      {label}
    </span>
  );
}

/** Every link stays black and gets only an underline on hover, never a bright colour. */
export function ExternalLink({ href, children, className }: { href?: string; children: ReactNode; className?: string }) {
  if (!href) return <span className={cn("text-faint", className)}>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className={cn("inline-flex items-center gap-0.5 text-ink hover:underline", className)}>
      {children}<ArrowUpRight className="size-3" strokeWidth={1.75} />
    </a>
  );
}
