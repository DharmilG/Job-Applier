import { useEffect, useRef, useState } from "react";
import { Radio } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { StatusDot } from "@/components/Status";
import { time } from "@/lib/format";

type Step = { step: string; at: string; label?: string; value?: string; verified?: boolean };
type Frame = { data: string; url: string; at: string };
const BLOCKED = /(^|\/)(login|signin|sign-in|auth|authenticate|verify|account)(\/|$|\?)/i;

/** The EventSource exists only while this sheet is open; closing it stops the stream and screencast. */
export function LiveSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setFrame(null);
    setSteps([]);
    const source = new EventSource("/api/live/stream");
    source.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data) as Record<string, unknown>;
        const str = (key: string) => String(event[key] ?? "");
        if (event.type === "frame") setFrame({ data: str("data"), url: str("url"), at: str("at") });
        else if (event.type === "step") setSteps((old) => [...old.slice(-150), { step: str("step"), at: str("at"), label: event.label === undefined ? undefined : str("label"), value: event.value === undefined ? undefined : str("value"), verified: event.verified === true }]);
      } catch {
        /* a malformed event is dropped, never rendered */
      }
    };
    return () => source.close();
  }, [open]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [steps]);

  const paused = !frame || BLOCKED.test(frame.url);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2"><Radio className="size-4" /> Watch live</SheetTitle>
          <SheetDescription>Read-only view of the tool's Chrome. Password and sign-in pages are never streamed.</SheetDescription>
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-4 overflow-hidden px-5 py-4">
          <div className="overflow-hidden rounded-md border border-hairline bg-surface">
            <div className="flex items-center gap-2 border-b border-hairline bg-pane px-3 py-2 text-[11px] text-muted">
              <StatusDot tone={paused ? "warn" : "good"} />
              <span className="truncate">{paused ? "No safe frame" : frame?.url}</span>
            </div>
            {paused ? (
              <div className="flex aspect-video items-center justify-center px-6 text-center text-xs text-muted">Paused on sensitive/sign-in page</div>
            ) : (
              <img src={`data:image/jpeg;base64,${frame?.data}`} alt="Live browser viewport" className="aspect-video w-full object-contain" />
            )}
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-2 text-xs font-medium">Steps</div>
            <div ref={logRef} className="flex-1 overflow-y-auto rounded-md border border-hairline bg-pane font-mono text-[11px]">
              {steps.length === 0 ? <div className="p-3 text-muted">Waiting for the next fill…</div> : steps.map((s, i) => (
                <div key={`${s.at}-${i}`} className="flex gap-2 border-b border-hairline px-3 py-1.5 last:border-0">
                  <span className="text-muted">{time(s.at)}</span>
                  <span className="font-semibold">{s.step}</span>
                  <span className="truncate text-muted">{s.label ?? s.value ?? ""}{s.verified ? " · verified" : ""}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
