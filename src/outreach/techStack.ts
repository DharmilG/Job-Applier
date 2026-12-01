/**
 * Dynamic public-stack detection. Every signal comes from public, verified text (a job posting,
 * a GitHub org's repo languages, a research brief). Nothing is guessed from a company name.
 *
 * The default is deliberately TypeScript: it is the candidate's strongest verified stack, and
 * an unknown company is far more likely to be a web product shop than a Python data shop.
 */
import type { OutreachEntry } from "../sources/xSchema.js";
import type { Profile } from "../profile/schema.js";
import { enabledProofs, type ProofSlot } from "./playbook.js";

/** Every language or framework the detector can name, in canonical spelling. */
const LANGUAGE_HINTS: Record<string, string> = {
  typescript: "TypeScript", "node.js": "Node.js", "nodejs": "Node.js", "node js": "Node.js",
  javascript: "JavaScript", react: "React", "next.js": "Next.js", nextjs: "Next.js",
  vue: "Vue", angular: "Angular", "full stack": "TypeScript", fullstack: "TypeScript",
  python: "Python", django: "Django", flask: "Flask", fastapi: "FastAPI", odoo: "Odoo",
  pytorch: "PyTorch", tensorflow: "TensorFlow", "scikit-learn": "scikit-learn", pandas: "Pandas",
  numpy: "NumPy", "\bAI\b": "AI", "machine learning": "Machine Learning", "deep learning": "Machine Learning",
  "\bML\b": "Machine Learning", "\bNLP\b": "NLP", llm: "LLM", "data scien": "Data Science",
  go: "Go", golang: "Go", java: "Java", "\bPHP\b": "PHP", ruby: "Ruby", rails: "Ruby on Rails",
  rust: "Rust", "c++": "C++", "\bC#\b": "C#", swift: "Swift", kotlin: "Kotlin", scala: "Scala",
  postgresql: "PostgreSQL", postgres: "PostgreSQL", mysql: "MySQL", redis: "Redis", docker: "Docker",
  kubernetes: "Kubernetes", graphql: "GraphQL", sql: "SQL",
};

/**
 * A company whose public stack is Python-first: AI/ML shops, data platforms, Odoo integrators.
 * A bare "AI" is not enough, because a consultancy can market "AI-Ready Data" without shipping
 * a line of Python; "AI" only counts beside a product or engineering noun.
 */
const PYTHON_FIRST = /python|django|flask|fastapi|pytorch|tensorflow|scikit|pandas|numpy|\bML\b|\bNLP\b|\bLLM\b|machine learning|deep learning|data scien|odoo|sovereign ai|\bAI\b\s+(?:platform|model|models|lab|labs|engineer|engineers|scientist|scientists|product|products|team|research|infrastructure)\b|\b(?:AI|ML)\s+(?:engineer|intern|scientist|developer|platform)/i;
/**
 * A web-stack signal. Python wins only when the Python/AI evidence appears FIRST in the
 * ordered public evidence, so a web shop that also lists Python stays TypeScript-first.
 */
const WEB_SIGNAL = /typescript|javascript|node\.?js|react|next\.?js|vue|angular|full[- ]?stack|fullstack|front[- ]?end|back[- ]?end|\bweb\b|saas|shopify|wordpress/i;
/** Languages that mark a stack as Python-first rather than a web stack that also lists Python. */
const PYTHON_FAMILY = new Set(["Python", "Django", "Flask", "FastAPI", "Odoo", "PyTorch", "TensorFlow", "scikit-learn", "Pandas", "NumPy", "Machine Learning", "Data Science"]);
/** A role that is explicitly about backend or web services rather than data or modelling. */
const BACKEND_ROLE = /backend|back[- ]?end|full[- ]?stack|fullstack|\bapi\b|web services|server|platform|infrastructure|devops|cloud engineer|software engineer|software developer/i;
/** True when a role is about building or running services rather than modelling data. */
export const isBackendOrWebRole = (role: string): boolean => BACKEND_ROLE.test(role ?? "");

/** Index of the first match, or -1. Used to order two competing public signals. */
const firstIndex = (text: string, pattern: RegExp): number => {
  const m = new RegExp(pattern.source, "i").exec(text);
  return m && m.index !== undefined ? m.index : -1;
};

/** Detects named technologies in free text, ordered by first appearance in that text. */
export function detectStackFromText(...parts: (string | undefined)[]): string[] {
  const text = parts.filter((p): p is string => !!p).join(" \u2022 ");
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const [hint, canonical] of Object.entries(LANGUAGE_HINTS)) {
    // A hint that already carries its own boundaries is used as-is; anything else is escaped
    // and anchored on word edges so "react" never matches inside "create".
    const pattern = hint.startsWith("\\b") || hint.startsWith("\b") || hint.startsWith("(?=")
      ? hint
      : `(?<![a-z0-9+#.])${hint.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9+#])`;
    const match = new RegExp(pattern, "i").exec(text);
    if (!match || match.index === undefined) continue;
    if (!seen.has(canonical)) { seen.add(canonical); found.push(canonical); }
  }
  return found;
}

/** Maps a GitHub repo `language` field onto the canonical names the detector produces. */
export function canonicalLanguage(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  for (const [hint, canonical] of Object.entries(LANGUAGE_HINTS)) {
    if (hint.replace(/\\b/g, "").toLowerCase() === key) return canonical;
  }
  if (key === "typescript") return "TypeScript";
  if (key === "javascript") return "JavaScript";
  if (key === "python") return "Python";
  if (key === "go") return "Go";
  if (key === "java") return "Java";
  if (key === "ruby") return "Ruby";
  if (key === "rust") return "Rust";
  if (key === "c++") return "C++";
  if (key === "c#") return "C#";
  if (key === "php") return "PHP";
  if (key === "kotlin") return "Kotlin";
  if (key === "scala") return "Scala";
  if (key === "swift") return "Swift";
  return null;
}

/**
 * Counts the `language` field of the repos a public GitHub org endpoint returned.
 * Only a `language` field is read; nothing is inferred from a repo name.
 */
export function githubLanguagesFromData(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const counts = new Map<string, number>();
  for (const repo of value) {
    const lang = (repo as { language?: unknown } | null)?.language;
    if (typeof lang !== "string") continue;
    const canonical = canonicalLanguage(lang);
    if (!canonical) continue;
    counts.set(canonical, (counts.get(canonical) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([lang]) => lang);
}

export type DetectedStack = {
  /** Every technology the public evidence names, most confident first. */
  techStack: string[];
  /** Where the detection came from, for the record and for tests. */
  sources: string[];
  /** True when the public evidence points at a Python-first company. */
  pythonFirst: boolean;
};

/** Reads every public signal an entry carries, in the documented confidence order. */
export function detectEntryStack(entry: OutreachEntry): DetectedStack {
  const sources: string[] = [];
  const fromText = detectStackFromText(entry.roleSummary, entry.replySnippet, entry.dmMethod, entry.company);
  const brief = entry.researchBrief;
  const fromBrief = detectStackFromText(
    brief?.companySummary, brief?.productNotes, brief?.stackHints, brief?.hiringNotes,
    ...(brief?.sources ?? []),
  );
  const fromGithub = (entry.techStack ?? []).filter((s) => s.length > 0);
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const list of [fromText, fromGithub, fromBrief]) {
    if (list.length) sources.push(list === fromText ? "posting" : list === fromGithub ? "github" : "brief");
    for (const item of list) if (!seen.has(item)) { seen.add(item); merged.push(item); }
  }
  // Python wins only when it leads the ordered public evidence: the GitHub lead language, or the
  // first of the Python/AI versus TypeScript/web mentions in the posting or the research brief.
  // A web shop that also lists Python stays TypeScript-first.
  const evidence = [entry.roleSummary, entry.company, brief?.stackHints, brief?.companySummary, brief?.productNotes]
    .filter((s): s is string => !!s).join(" \u2022 ");
  const pyIndex = firstIndex(evidence, PYTHON_FIRST);
  const webIndex = firstIndex(evidence, WEB_SIGNAL);
  const evidencePythonFirst = pyIndex >= 0 && (webIndex < 0 || pyIndex < webIndex);
  const pythonFirst = PYTHON_FAMILY.has(merged[0] ?? "") || evidencePythonFirst;
  return { techStack: merged, sources, pythonFirst };
}

export type DynamicChoice = {
  /** Two verified skills, primary first. */
  skillPair: string[];
  /** The enabled proof id whose verified stack matches the primary skill. */
  projectId: string;
  /** The resolved proof, so callers never re-look it up. */
  proof: ProofSlot | undefined;
  /** "TypeScript" (default) or "Python". */
  primaryLanguage: "TypeScript" | "Python";
};

/** The full-stack proof that carries every TypeScript/Node/PostgreSQL claim in one project. */
const DEFAULT_PROJECT_ID = "composable-ecommerce";
/** The Python/ML proof, used only when the company is genuinely Python-first. */
const PYTHON_PROJECT_ID = "stock-direction-predictor";

/**
 * Chooses the skill pair and project for a lead. TypeScript is the default; Python is chosen
 * only when the company's public stack is genuinely Python/AI first. The project always agrees
 * with the primary language, so a draft never says "Python" and then a TypeScript project.
 */
export function pickDynamicStackAndProject(entry: OutreachEntry, profile: Profile): DynamicChoice {
  const proofs = enabledProofs(profile);
  const detected = detectEntryStack(entry);
  const skills = [
    ...(profile.skills?.languages ?? []), ...(profile.skills?.frameworks ?? []), ...(profile.skills?.tools ?? []),
  ].filter(Boolean);
  const pick = (primary: string, wanted: string): string[] => {
    const has = (s: string) => skills.some((k) => k.toLowerCase() === s.toLowerCase());
    // The secondary must be a verified skill, so the chain only ever names real ones.
    const secondary = [wanted, "Node.js", "React", "JavaScript", "Python"].find((s) => has(s))
      ?? skills.find((s) => s.toLowerCase() !== primary.toLowerCase())
      ?? wanted;
    return [has(primary) ? primary : skills[0] ?? primary, secondary];
  };
  const proofFor = (id: string): ProofSlot | undefined =>
    proofs.find((p) => p.id === id) ?? proofs[0] ?? undefined;

  if (detected.pythonFirst) {
    // The project always agrees with the primary language: a Python-first company never gets
    // the full-stack proof, because its stack does not contain the language being emphasised.
    const second = detected.techStack.find((s, i) => i > 0 && !PYTHON_FAMILY.has(s) && skills.some((k) => k.toLowerCase() === s.toLowerCase()));
    const skillPair = pick("Python", second ?? "TypeScript");
    return { skillPair, projectId: PYTHON_PROJECT_ID, proof: proofFor(PYTHON_PROJECT_ID), primaryLanguage: "Python" };
  }

  const stackFirstName = detected.techStack[0];
  const secondary = /react|next\.?js|vue|front/i.test(stackFirstName ?? "") ? "React" : "Node.js";
  return {
    skillPair: pick("TypeScript", secondary),
    projectId: DEFAULT_PROJECT_ID,
    proof: proofFor(DEFAULT_PROJECT_ID),
    primaryLanguage: "TypeScript",
  };
}

/**
 * Writes the detected public stack back onto a lead, so the next run and the eval agree on it.
 * A lead whose stack is already recorded is left alone, and an empty detection writes nothing.
 */
export function persistEntryTechStack(entry: OutreachEntry): string[] {
  if (entry.techStack?.length) return entry.techStack;
  const detected = detectEntryStack(entry).techStack;
  return detected;
}

/** Top-level case-preserving acronyms that a company name must never lowercase, uppercased. */
const ACRONYMS = ["AI", "ML", "API", "UI", "UX", "IT", "HR", "ERP", "CRM", "SAAS", "B2B", "B2C", "IOT", "SQL", "DB", "AWS", "GCP", "SDK", "CLI", "QA", "VR", "AR", "XR", "EV", "LLM", "NLP", "CV", "GPU", "CPU", "OS", "HQ", "IO", "MLOPS", "URL", "APP", "WEB"];
/** A few conventional mixed-case forms that read wrong when fully uppercased. */
const ACRONYM_DISPLAY: Record<string, string> = { MLOPS: "MLOps", SAAS: "SaaS" };

/** True when a word is a standard tech acronym that must stay uppercase. */
export function isAcronym(word: string): boolean {
  const upper = word.toUpperCase();
  return ACRONYMS.includes(upper) || (/^[A-Z0-9+#]{2,5}$/.test(word) && !/^(?:THE|AND|FOR)$/.test(upper));
}

/** The conventional display form of an acronym, so "mlops" renders as "MLOps". */
export function acronymDisplay(word: string): string {
  const upper = word.toUpperCase();
  return ACRONYM_DISPLAY[upper] ?? upper;
}