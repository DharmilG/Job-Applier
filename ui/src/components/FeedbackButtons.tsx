import { Button } from "@/components/ui/button";
import { api, errorText, type FeedbackVerdict } from "@/lib/api";
import { useToast } from "@/components/Toasts";

const VERDICTS: { key: FeedbackVerdict; label: string }[] = [
  { key: "correct", label: "Correct" },
  { key: "wrong_geo", label: "Wrong geo" },
  { key: "too_senior", label: "Too senior" },
  { key: "wrong_stack", label: "Wrong stack" },
  { key: "wrong_field", label: "Wrong field" },
];

/** Inline feedback for one rated lead; recorded locally for `npx jev eval`. */
export function FeedbackButtons({ id }: { id: string }) {
  const { notify } = useToast();
  if (!id) return null;
  return (
    <div className="flex flex-wrap gap-1">
      {VERDICTS.map((v) => (
        <Button key={v.key} size="sm" variant="ghost" className="h-6 px-1.5 text-[10px]" onClick={() => {
          void api.post("/api/feedback", { id, verdict: v.key }).then(() => notify(`Feedback saved: ${v.label}`, "ok")).catch((e) => notify(errorText(e), "warn"));
        }}>{v.label}</Button>
      ))}
    </div>
  );
}
