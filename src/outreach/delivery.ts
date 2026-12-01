/**
 * Deletes ONLY the specific Gmail draft a lead is recorded as holding. The id comes from
 * `entry.draftId`, written by this tool when it created that draft, so an unrelated user
 * draft is never listed, read or touched. A 404 means Gmail already dropped it: success.
 * Returns true when the cloud draft is gone (deleted or absent).
 */
export async function discardRecordedDraft(
  draftId: string,
  deps: { compose?: ComposeClient | null; store?: SecretStore } = {},
): Promise<boolean> {
  const id = (draftId ?? "").trim();
  if (!id || !/^[A-Za-z0-9]{2,64}$/.test(id)) return false;
  const compose = deps.compose !== undefined ? deps.compose : gmailComposeClient(deps.store ?? defaultStore());
  if (!compose?.deleteDraft) return false;
  try {
    await compose.deleteDraft(id);
    return true;
  } catch {
    return false;
  }
}

/** Three delivery tiers for founder outreach. Nothing is sent without the person's action. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { OUTREACH } from "../config.js";
import { localDay } from "../run/daily.js";
import { loadPolicy } from "../run/policy.js";
import { loadProfile, type Profile } from "../profile/schema.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "../sources/xDiscover.js";
import { buildMime, messageIdFor } from "./mime.js";
import { gmailComposeClient, type ComposeClient } from "../mail/gmail.js";
import { defaultStore, type SecretStore } from "../accounts/secrets.js";
import { hasPlaceholderUrl, playbookProblems } from "./playbookEval.js";
import { hasEvalTag } from "./playbook.js";
import { isHardBlocked, isTrainingInstitute } from "./recipientGuard.js";

export type DeliveryTier = "tier1_manual" | "tier2_draft" | "tier3_send";
export type DeliveryInput = { id: string; tier: DeliveryTier; to: string; subject: string; body: string; markSent?: boolean | undefined; inReplyTo?: string | undefined; references?: string | undefined; rfcMessageId?: string | undefined; force?: boolean | undefined };
export type DeliveryResult = { tier: DeliveryTier; composeUrl?: string; messageId?: string; threadId?: string; attachments: string[] };

type DeliveryDeps = { store?: SecretStore; compose?: ComposeClient | null; now?: () => Date; profile?: Profile };

function attachmentPath(variant: "default" | "go"): { path: string; filename: string } {
  const profile = loadProfile();
  if (variant === "go" && profile.resumeVariants?.go?.enabled) return { path: profile.resumeVariants.go.path, filename: profile.resumeVariants.go.filename };
  return { path: profile.resume.path, filename: profile.resume.filename };
}

function record(id: string, apply: (entry: NonNullable<ReturnType<typeof loadOutreach>["entries"][number]>) => void, files: { outreach?: string; csv?: string } = {}): void {
  const entries = mutateOutreach((list) => {
    const entry = list.entries.find((e) => e.id === id);
    if (entry) apply(entry);
    return list.entries;
  }, files.outreach);
  saveOutreachCsv(entries, files.csv);
}

/** Tier 1 builds a Gmail compose link. The message is sent by the person in their own browser. */
export function composeLink(to: string, subject: string, body: string): string {
  const q = new URLSearchParams({ view: "cm", to, su: subject, body });
  return `${OUTREACH.composeLink}&${q.toString()}`;
}

export async function deliver(input: DeliveryInput, files: { outreach?: string; csv?: string; policy?: string } = {}, deps: DeliveryDeps = {}): Promise<DeliveryResult> {
  const now = deps.now ?? (() => new Date());
  const list = loadOutreach(files.outreach);
  const lead = list.entries.find((e) => e.id === input.id);
  if (!lead) throw new Error(`No outreach lead ${input.id}`);
  const recipient = input.to || lead.email || lead.contacts.find((c) => c.roleKind !== "general")?.email || "";
  if (!recipient) throw new Error("no public email for this lead; add one first");
  if (hasPlaceholderUrl(`${input.subject} ${input.body}`)) throw new Error("draft contains a placeholder or invalid URL; nothing was created");
  // An eval footer tag is a testing artefact and is never allowed to reach Gmail.
  if (hasEvalTag(`${input.subject} ${input.body}`)) throw new Error("draft carries an eval footer tag; nothing was created");
  const isFollowUp = !!input.inReplyTo || lead.followUps.some((f) => f.deliveryTier === "tier3_send");
  // An automated Gmail draft must pass the auto-send readiness gates before it is created.
  // Text the person hand-typed for a manual compose is theirs and is not second-guessed.
  const rendered = input.tier === "tier2_draft" || !!lead.draft?.templateUsed;
  const problems = rendered
    ? playbookProblems(
      { subject: input.subject, body: input.body, kind: isFollowUp ? "followup" : "initial", selectedProject: lead.draft?.selectedProject ?? "" },
      deps.profile ?? loadProfile(),
      lead,
    )
    : [];
  if (problems.length) throw new Error(`draft is not send-ready (${problems[0]}); nothing was created`);
  if (isTrainingInstitute(lead.company, lead.roleSummary, lead.domain, lead.replySnippet, lead.founderHandle, lead.email)) {
    throw new Error("training institute or coaching academy lead; nothing was created");
  }
  if (isHardBlocked(recipient, lead.domain)) throw new Error("recipient is a blocked inbox; nothing was created");
  const rfcMessageId = input.rfcMessageId ?? messageIdFor(`${input.id}|${recipient}|${lead.followUps.length}|${input.tier}`);
  const attach = attachmentPath(lead.resumeVariant);
  if (!existsSync(attach.path) || statSync(attach.path).size === 0) throw new Error("resume.pdf is missing or empty; nothing was created");
  const data = readFileSync(attach.path);
  const attachments = [attach.filename];
  // A forced replace with a recorded draft drops the cloud draft it owns before the new one
  // is created, so Gmail never keeps a stale copy beside the fresh one.
  if (input.force && input.tier !== "tier1_manual" && lead.draftId && !isFollowUp && !input.inReplyTo) {
    await discardRecordedDraft(lead.draftId, deps);
  }
  if (!input.force && input.tier !== "tier1_manual" && lead.sendStatus === "drafted" && lead.draftId && !isFollowUp && !input.inReplyTo) {
    throw new Error("a draft already exists for this lead; pass --force to replace it");
  }

  if (input.tier === "tier1_manual") {
    if (input.markSent) {
      const at = now().toISOString();
      record(input.id, (e) => {
        e.status = "emailed";
        e.sendStatus = "sent";
        e.lastContactedAt = at;
        e.updatedAt = at;
        e.rfcMessageId ??= rfcMessageId;
        e.followUpCount += 1;
        e.followUps.push({ sentAt: at, subject: input.subject, deliveryTier: "tier1_manual", rfcMessageId });
      }, files);
    }
    return { tier: input.tier, composeUrl: composeLink(recipient, input.subject, input.body), attachments };
  }

  const policy = loadPolicy(files.policy);
  if (input.tier === "tier3_send") {
    if (!policy?.outreachSendEnabled && !policy?.outreachAutoSend) throw new Error("direct outreach sending is off. Set outreachSendEnabled or outreachAutoSend in data/policy.json to opt in.");
    if (!lead.draft?.approved) throw new Error("approve this email before sending it");
    const today = localDay(now());
    const sentToday = lead.followUps.filter((f) => f.sentAt.slice(0, 10) === today && f.deliveryTier === "tier3_send").length;
    if (sentToday >= (policy.outreachDailyCap ?? OUTREACH.dailyCap)) throw new Error("today's outreach send cap is reached");
  }

  const client = deps.compose !== undefined ? deps.compose : gmailComposeClient(deps.store ?? defaultStore());
  if (!client) throw new Error("Gmail compose is not connected. Connect it: npx jev gmail connect-compose");
  const mime = buildMime({
    to: recipient, subject: input.subject, body: input.body, messageId: rfcMessageId,
    ...(data ? { attachment: { filename: attach.filename, data, contentType: "application/pdf" } } : {}),
    ...(input.inReplyTo ? { inReplyTo: input.inReplyTo, references: input.references ?? input.inReplyTo } : {}),
  });
  const at = now().toISOString();
  if (input.tier === "tier2_draft") {
    const draft = await client.createDraft(mime.rawBase64Url, isFollowUp ? lead.threadId : undefined);
    record(input.id, (e) => {
      e.draftId = draft.id;
      e.threadId = draft.messageId || e.threadId;
      e.rfcMessageId = mime.messageId;
      e.sendStatus = "drafted";
      e.updatedAt = at;
    }, files);
    return { tier: input.tier, messageId: draft.messageId, threadId: draft.messageId, attachments };
  }
  const sent = await client.sendMessage(mime.rawBase64Url, isFollowUp ? lead.threadId : undefined);
  record(input.id, (e) => {
    e.status = "emailed";
    e.sendStatus = "sent";
    e.lastContactedAt = at;
    e.updatedAt = at;
    e.threadId = sent.threadId || e.threadId;
    e.rfcMessageId = mime.messageId;
    e.followUpCount += 1;
    e.followUps.push({ sentAt: at, subject: input.subject, deliveryTier: "tier3_send", messageId: sent.id, threadId: sent.threadId, rfcMessageId: mime.messageId });
  }, files);
  return { tier: input.tier, messageId: sent.id, threadId: sent.threadId, attachments };
}
