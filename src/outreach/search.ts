/** Search-only outreach pass: discovery + deep contacts + MX. No writer calls, no sends. */
import { loadProfile } from "../profile/schema.js";
import { JevClient } from "../jev/client.js";
import { loadOutreach, mutateOutreach, saveOutreachCsv } from "../sources/xDiscover.js";
import { runDorkPack } from "../sources/searchDorks.js";
import { runFundedRadar } from "../sources/fundedStartups.js";
import { runLocalPack } from "../sources/localCompanies.js";
import { findContacts, type ContactScan } from "./findContacts.js";
import { normalizeDomain } from "./findContacts.js";

export type SearchOnlyResult = { packs: string[]; leads: number; contacts: number; people: number; mxValid: number };
export type SearchDeps = {
  dork?: () => Promise<unknown>;
  funded?: () => Promise<unknown>;
  local?: () => Promise<unknown>;
  scan?: (domains: string[]) => Promise<ContactScan[]>;
};

export const SEARCH_PACKS = ["all", "email_hiring", "funded", "local"] as const;
export type SearchPack = (typeof SEARCH_PACKS)[number];

/** Runs only read-only discovery layers and stores evidence. Zero writer and zero delivery calls. */
export async function outreachSearch(pack: SearchPack = "all", deps: SearchDeps = {}): Promise<SearchOnlyResult> {
  const chosen = pack === "all" ? ["email_hiring", "funded", "local"] : [pack];
  for (const name of chosen) {
    try {
      if (name === "email_hiring") await (deps.dork ? deps.dork() : runDorkPack("email_hiring"));
      if (name === "funded") await (deps.funded ? deps.funded() : runFundedRadar({ profile: loadProfile(), jev: new JevClient(), limit: 10 }));
      if (name === "local") await (deps.local ? deps.local() : runLocalPack({ pack: "ahmedabad", now: new Date() }));
    } catch {
      /* one unavailable source never blocks the others */
    }
  }

  const domains = [...new Set(loadOutreach().entries.map((e) => e.domain ?? (e.email ? normalizeDomain(e.email.split("@")[1] ?? "") : "")).filter(Boolean))].slice(0, 12);
  const scans = deps.scan ? await deps.scan(domains) : await findContacts(domains);
  let contacts = 0;
  let people = 0;
  let mxValid = 0;
  mutateOutreach((list) => {
    for (const scan of scans) {
      const found = list.entries.find((e) => (e.domain ?? "") === scan.domain);
      if (found) {
        found.contacts = scan.contacts;
        found.people = scan.people;
        found.updatedAt = new Date().toISOString();
      }
    }
    return list.entries;
  });
  saveOutreachCsv(loadOutreach().entries);
  for (const scan of scans) {
    contacts += scan.contacts.length;
    people += scan.people.length;
    mxValid += scan.contacts.filter((c) => c.mxStatus === "valid").length;
  }
  return { packs: chosen, leads: loadOutreach().entries.length, contacts, people, mxValid };
}
