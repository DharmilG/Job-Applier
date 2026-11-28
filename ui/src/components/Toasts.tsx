import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Check, Info, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

type Toast = { id: number; text: string; kind: "ok" | "info" | "warn" };
type Ctx = { notify: (text: string, kind?: Toast["kind"]) => void };
const ToastContext = createContext<Ctx>({ notify: () => undefined });
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const notify = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = Date.now() + Math.random();
    setItems((old) => [...old.slice(-4), { id, text, kind }]);
    window.setTimeout(() => setItems((old) => old.filter((t) => t.id !== id)), 6000);
  }, []);
  const value = useMemo(() => ({ notify }), [notify]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[min(340px,calc(100vw-32px))] flex-col gap-2">
        {items.map((t) => (
          <div key={t.id} className={cn("pointer-events-auto flex items-start gap-2 rounded-md border border-hairline bg-pane px-3 py-2 text-xs shadow-md", t.kind === "warn" && "border-neutral-400")}>
            {t.kind === "ok" ? <Check className="mt-0.5 size-3.5 shrink-0" /> : t.kind === "warn" ? <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> : <Info className="mt-0.5 size-3.5 shrink-0" />}
            <span className="leading-relaxed">{t.text}</span>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
