import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { CandidateProfile } from "@/lib/api";

export function ResumeDialog({ open, onOpenChange, profile }: { open: boolean; onOpenChange: (v: boolean) => void; profile: CandidateProfile | null }) {
  const [variant, setVariant] = useState<"default" | "go">("default");
  const go = profile?.resumeVariants?.go;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[min(900px,calc(100vw-32px))]">
        <DialogHeader>
          <DialogTitle>Your resume</DialogTitle>
          <DialogDescription>Preview the PDF the tool attaches. The Go variant is only used when the posting asks for it.</DialogDescription>
        </DialogHeader>
        <Tabs value={variant} onValueChange={(v) => setVariant(v as "default" | "go")}>
          <TabsList className="mb-3">
            <TabsTrigger value="default">Default ({profile?.resume?.filename ?? "resume.pdf"})</TabsTrigger>
            <TabsTrigger value="go" disabled={!go?.enabled}>Go Variant{go?.enabled ? "" : " (not enabled)"}</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="h-[65vh] overflow-hidden rounded-md border border-hairline bg-surface">
          {variant === "go" && !go?.enabled ? (
            <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted">The Go resume is disabled until the code link is supplied and enabled in your profile.</div>
          ) : (
            <iframe title="Resume preview" src={`/api/resume/${variant}`} className="h-full w-full" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
