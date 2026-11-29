/**
 * Pure-code filters that run before JEV so the model never sees a job we
 * would refuse anyway. Each returns a reason string or null. The reasons
 * end up in the CSV so a skipped job is explainable.
 */
import { DISCOVER } from "../config.js";
import { ageDays, type Job } from "./normalize.js";
import { isWalled } from "./walled.js";

const NON_SOFTWARE_TITLE =
  /\b(hardware|mechanical|electrical|civil|chemical|aerospace|manufacturing|industrial|process|structural|rf|asic|fpga|pcb|silicon|analog|mixed[- ]signal|product manager|program manager|project manager|technical program|product design|ux|ui designer|graphic|marketing|sales|recruit|finance intern|accounting|legal|hr |human resources|supply chain|operations analyst|business analyst|data scientist|data science|data analyst|quant|trading|research scientist|phd|postdoc|technician|physical|optics|photonics|materials|biomed|clinical|nurse|teacher)\b/i;

/** A title that matches NON_SOFTWARE_TITLE is rescued when it also says one of these. */
const SOFTWARE_TITLE = /software|developer|programm|full[- ]stack|backend|frontend|front[- ]end|back[- ]end|\bswe\b|web engineer|mobile engineer|platform engineer/i;

const FRENCH_TITLE = /\b(stagiaire|développeur|developpeur|ingénieur|ingenieur|stage\b|alternance|poste)\b/i;

const INDIAN_CITY = /\b(ahmedabad|gandhinagar|bengaluru|bangalore|mumbai|delhi ncr|new delhi|gurugram|gurgaon|noida|hyderabad|pune|chennai|kolkata|indore|jaipur|kochi|cochin|visakhapatnam|vadodara|chandigarh|nagpur|mysore|mysuru)\b/i;
const APAC_REMOTE = /(\b(apac|asia pacific|worldwide|global|india)\b[^,;]*\bremote\b|\bremote\b[^,;]*\b(apac|asia pacific|worldwide|global|india)\b)/i;
const REGION_RESTRICTED = /(\b(us|usa|united states|eu|europe|uk|united kingdom)\b[^,;]*\bonly\b|\bonly\b[^,;]*\b(us|usa|united states|eu|europe|uk|united kingdom)\b)/i;
const SENIOR_TITLE = /\b(senior|sr\.?|staff|principal|lead|manager|director|head of)\b|\b(?:[3-9]|1[0-9])\+?\s*(?:to\s*\d+\s*)?years?\b/i;
const FEE_TRAP = /training fee|pay after placement|placement fee|service agreement|\bbond\b|bonded|security deposit|fee reimbursement/i;
const NOISE_TITLE = /\b(hr|human resources|recruiter|talent acquisition|sales|business development|accountant|accounting|finance|marketing|operations analyst|apprentice|technician|electrician|mechanical|civil|structural)\b/i;

const US_STATE = /\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;
const US_CITY = /united states|\bUSA?\b|\bSF\b|\bNYC\b|\bLA\b|new york|san francisco|south san francisco|seattle|austin|boston|chicago|los angeles|bay area|palo alto|menlo park|mountain view|sunnyvale|san jose|redwood city|san mateo|santa clara|cupertino|oakland|berkeley|denver|atlanta|dallas|houston|miami|washington|arlington|bellevue|redmond|kirkland|portland|phoenix|philadelphia|pittsburgh|detroit|minneapolis|salt lake|las vegas|san diego|irvine|raleigh|durham|charlotte|nashville|columbus|cambridge, ma|jersey city|brooklyn|manhattan/i;
const CA_PROVINCE = /\b(AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)\b|\bCanada\b|Toronto|Vancouver|Montreal|Montréal|Calgary|Edmonton|Ottawa|Waterloo|Kitchener|Victoria|Winnipeg|Halifax|Québec|Quebec|Mississauga|Burnaby|Markham/i;

export type LocationTier = "vancouver" | "canada" | "india" | "apac_remote" | "remote" | "us" | "international" | "unclear";

/** The country a posting's locations name, when one of them does: "San Francisco, Remote" is the United States, "KOHO (CAN), Remote" is Canada. */
export function countryOfLocations(locations: string[]): "Canada" | "United States" | "India" | null {
  const all = locations.join(" | ");
  if (CA_PROVINCE.test(all) || /\bCAN\b/.test(all)) return "Canada";
  if (INDIAN_CITY.test(all)) return "India";
  if (US_STATE.test(all) || US_CITY.test(all)) return "United States";
  return null;
}

export function locationTier(locations: string[]): LocationTier {
  const all = locations.join(" | ");
  if (INDIAN_CITY.test(all)) return "india";
  if (APAC_REMOTE.test(all)) return "apac_remote";
  if (/vancouver|burnaby|richmond, bc|surrey, bc/i.test(all)) return "vancouver";
  if (CA_PROVINCE.test(all)) return "canada";
  if (/remote/i.test(all) && !/remote.*(us|united states|usa)\b/i.test(all)) return "remote";
  if (US_STATE.test(all) || US_CITY.test(all)) return "us";
  if (/remote/i.test(all)) return "remote";
  if (all.trim() === "") return "unclear";
  return "international";
}

const GLOBAL_REMOTE = /\b(worldwide|global|anywhere|apac|asia pacific|india)\b/i;
const REGION_ONLY = /(\b(us|usa|united states|eu|europe|uk|united kingdom|canada)\b[^,;.!?]{0,40}\bonly\b|\bonly\b[^,;.!?]{0,40}\b(us|usa|united states|eu|europe|uk|united kingdom|canada)\b)/i;
const US_REMOTE = /(\bremote\b[^,;.!?]{0,40}\b(?:in|to|for)?\s*(?:the\s*)?(?:us|usa|united states)\b|\b(?:us|usa|united states)\b[^,;.!?]{0,40}\bremote\b)/i;
const ONSITE_PHRASE = /\b(hybrid|on-?site|in[- ]office|office[- ]based|in[- ]person|in the office)\b/i;
const NON_INDIA_OFFICE = /\b(united states|\busa?\b|new york|san francisco|seattle|austin|boston|chicago|los angeles|london|paris|berlin|toronto|vancouver|montreal|sydney|singapore|dublin|amsterdam)\b|\b(AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/i;
const US_EMPLOYMENT = /\b401\(k\)|w-2\b|u\.?s\.? payroll|us payroll/i;
const NON_INDIA_TIMEZONE = /\b(us|eastern|central|pacific|mountain|uk|europe|eu|gmt[- ]?[0-9])\b[^,;.!?]{0,30}\btime ?zone\b|\btime ?zone\b[^,;.!?]{0,30}\b(us|eastern|central|pacific|mountain|uk|europe|eu)\b/i;

/** True when an office, a location string or the body offers India as a real option. */
function offersIndia(job: Job, description: string): boolean {
  const places = [...job.locations, ...(job.offices ?? [])].join(" | ");
  return INDIAN_CITY.test(places) || /\bindia\b/i.test(places) || INDIAN_CITY.test(description) || /\bin india\b|\bfrom india\b|\bindia-based\b/i.test(description);
}

/**
 * Deterministic geo gate that runs after the description is fetched. The model never gets the last
 * word on geography: a "Remote" label is refused when the body asks for a hybrid office outside
 * India. India hybrid and India on-site roles are kept; a multi-office role with India as one of
 * the options is kept too.
 */
export function postDescribeFilter(job: Job, description: string): string | null {
  const places = [...job.locations, ...(job.offices ?? [])].join(" | ");
  const body = description || "";
  const text = `${places} ${body}`;
  if (offersIndia(job, body) && !/\b(?:not|outside|excluded from)\s+(?:in\s+)?india\b/i.test(body)) return null;
  // An explicit location that limits remote work to another region wins over generic "global" prose.
  if (REGION_ONLY.test(places) || US_REMOTE.test(places)) return "remote is limited to another region";
  if (/\bremote\b/i.test(text) && GLOBAL_REMOTE.test(text) && !REGION_ONLY.test(text)) return null;
  if (ONSITE_PHRASE.test(body) && NON_INDIA_OFFICE.test(`${places} ${body.slice(0, 2500)}`)) return "hybrid or on-site outside India";
  if (REGION_ONLY.test(text) || US_REMOTE.test(text)) return "remote is limited to another region";
  if (/\bhybrid\b/i.test([...job.locations, job.workplaceType ?? "", ...(job.offices ?? [])].join(" ")) && !GLOBAL_REMOTE.test(text)) return "hybrid outside India";
  if (US_EMPLOYMENT.test(body) && !GLOBAL_REMOTE.test(body)) return "US employment requirements";
  if (NON_INDIA_TIMEZONE.test(body) && !GLOBAL_REMOTE.test(body)) return "non-India timezone requirement";
  return null;
}

/** us: the candidate's standing in the United States. A candidate who may work there without sponsorship, now and later, is not ruled out by "no sponsorship". */
export function preFilter(
  job: Job,
  now = new Date(),
  walled: (url: string) => boolean = isWalled,
  us: { authorized: boolean; citizen: boolean } = { authorized: false, citizen: false },
  maxAgeDays: number = DISCOVER.maxAgeDays,
  /** True for a job on an account board where the person has an account, or let the tool make one. */
  mayApplyWithAccount: (url: string) => boolean = () => false,
): string | null {
  if (job.ats === "workday" && !mayApplyWithAccount(job.url)) return "workday (needs an account per company)";
  if (job.ats === "taleo" || job.ats === "oracle" || job.ats === "successfactors" || job.ats === "icims" || job.ats === "amazon") {
    return `${job.ats} (needs an account)`;
  }
  if (walled(job.url)) return "careers site needs an account";
  if ((DISCOVER.unreadableAts as readonly string[]).includes(job.ats)) return `${job.ats} (its form cannot be read yet)`;
  const age = ageDays(job, now);
  if (age !== null && age > maxAgeDays) return `posted ${age} days ago`;
  // Deterministic skips for broad India trackers and region-restricted remote roles: no model call.
  if (NON_SOFTWARE_TITLE.test(job.title) && !SOFTWARE_TITLE.test(job.title)) return "title is not a software role";
  if (NOISE_TITLE.test(job.title) && !SOFTWARE_TITLE.test(job.title)) return "title is not a software role";
  if (REGION_RESTRICTED.test(job.locations.join(" | "))) return "remote is limited to another region";
  if (SENIOR_TITLE.test(job.title)) return "senior role or 3+ years of experience";
  if (FEE_TRAP.test(`${job.title} ${job.description ?? ""}`)) return "training fee, bond or service agreement";
  if (FRENCH_TITLE.test(job.title)) return "non-English posting";
  if (job.degrees.length && !job.degrees.some((d) => /bachelor|associate|bootcamp|certificate/i.test(d))) {
    return "advanced degree required";
  }
  const tier = locationTier(job.locations);
  if (tier === "us" && job.sponsorship === "none" && !us.authorized) return "US role, no sponsorship";
  if (tier === "us" && job.sponsorship === "citizenship" && !us.citizen) return "US citizenship required";
  if (/\bunpaid\b|volunteer/i.test(`${job.title} ${job.description ?? ""}`)) return "unpaid";
  return null;
}
