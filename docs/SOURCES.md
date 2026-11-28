# Sources

*What is read, how, and how fresh. Last verified 2026-10-02.*

Every source produces the same `Job` shape (`src/jobs/normalize.ts`) and
is deduplicated by canonical URL (tracking parameters stripped), so a
posting found by three lists is rated once.

| Source | Read how | Freshness | Notes |
|---|---|---|---|
| SimplifyJobs Summer2027-Internships | `listings.json` behind the README (`.github/scripts/listings.json`, dev branch). Fields: category, company, title, active, terms, date_posted, url, locations, sponsorship, degrees | Updated continuously; about 17,000 rows, 4,500 active, about 1,000 posted in the last two weeks | Only `Software` and `Software Engineering` categories. `sponsorship` and `degrees` flags feed the pre-filter. |
| SimplifyJobs New-Grad-Positions | Same format, no `terms` | About 19,600 rows | New-grad roles for a May 2027 start. |
| negarprh/Canadian-Tech-Internships-2027 | README markdown table, badge links, `MMM DD, YYYY` dates, `↳` for repeated companies, 🔒 closed | 450+ rows, most Workday | Canada only. |
| vanshb03/Summer2027-Internships | README table, `<a href>` links, `MMM DD` dates, 🛂 and 🇺🇸 flags | About 200 rows | US and Canada. |
| michelleokolie/canada-tech-internships-summer-2027 | README table, `<a href>` links | Small | Canada only. |
| JobsWithPay | Public search API `jobswithpay.com/api/v1/jobs/search` (no key), intern and entry-level tech jobs, 40 a page, up to 15 pages | Each job is read from the company's own board and checked every day | Keeps `apply_url`, the posting on the company board, so a job dedupes with the lists and the board polling. `visa_sponsor` feeds the sponsorship pre-filter. |
| Greenhouse boards | `boards-api.greenhouse.io/v1/boards/{slug}/jobs?content=true` | Live | Polled for every company the lists mention plus the seed list in `src/sources/companies.ts`. Full description included. |
| Lever boards | `api.lever.co/v0/postings/{slug}?mode=json` | Live | Same. |
| Ashby boards | `api.ashbyhq.com/posting-api/job-board/{slug}` | Live | Same. Includes `descriptionPlain`. |
| Your tracking sheet | CSV files in `data/imports/` with at least Company and Job Link columns | When you export it | Rows already marked applied are ignored. |
| India internships and fresher jobs | Two public GitHub markdown tables (`Paulie-Aditya/india-internships-and-fresher-jobs` and `itjayesh/fresher-jobs-india`), parsed by the shipped table reader | Daily | The primary table links straight to company ATS boards. |
| Remotive, Jobicy, Himalayas | Public no-auth JSON APIs, parsed with Zod | Six-hour HTTP cache keeps Remotive under its four-calls-a-day request | Attribution and the original job URL are kept in the source field. |
| YC company jobs | Public `ycombinator.com/companies/<slug>/jobs` pages; the embedded `jobPostings` JSON is read, never executed | Six-hour cache | Slugs come from `data/companies-target.json`. There is no public JSON API. |

Board polling matters because the lists lag by a day or two and the user
wants the freshest postings. On one run, boards contributed about 2,000
early-career postings on top of the lists, of which a few hundred were
new.

The three Canada/US README lists are off by default for an India/APAC search.
Set `JEV_ENABLE_NA_LISTS=1` in `.env` to read them again. Seed boards for
India and remote-first companies live in `data/companies-target.json` (a
sanitized `companies-target.example.json` is tracked); copy the example and
edit it locally to add your own slugs. Login-walled portals such as Naukri,
LinkedIn, Internshala, Wellfound and Instahyre are **not** scraped: export a
CSV into `data/imports/` and let the tool score it instead. Link shorteners
`go.vansh.nyc` and `t.co` are followed by redirect only.

## Founder outreach research

From a company domain or a pasted list, `npx jev outreach add sarvam.ai
composio.dev` reads only public pages (home, about, team, people, careers,
jobs, contact) through the cached HTTP helper. It saves public hiring/founder
emails, public team profile links and a short research brief in the git-ignored
`data/outreach.json`, never in git. `npx jev outreach draft <lead id>
[--followup]` writes a cold email from the profile and the brief, checks every
claim against the profile, and refuses machine-written phrases. The dashboard
lets you copy the email, open a Gmail compose link, create a Gmail draft with
your resume attached, or send directly only after an explicit opt-in.

## Assisted X discovery

`/x-discover` is manual only. The agent drives your own logged-in Chrome with
`@opencode/browse`, copies expanded URLs into `data/imports/x-<date>.json`,
and then `npx jev x-discover` routes ATS links to the queue and other hiring
posts to outreach. No scheduling, no sign-in, no CAPTCHA, no auto-follow.

If your harness supports a site allow-list for the browse MCP, the intent is
to permit only `x.com` and `twitter.com` during this skill. The exact field
name depends on your OpenCode version, so check its config schema before
you add anything. Illustrative only (this file does not edit your config):

```jsonc
// ~/.config/opencode/opencode.jsonc, added by you if you want an explicit guard
{
  "mcp": {
    "servers": {
      "browse": { "allowedSites": ["x.com", "twitter.com"] }
    }
  }
}
```

Keep the merge additive: preserve your existing browse server command and
environment. `jev` itself never opens X; its own CDP Chrome on port 9333 is
only for filling job forms.

## Descriptions

The rating needs the posting text. `src/jobs/describe.ts` gets it from the
ATS API when the URL is Greenhouse, Lever or Ashby (clean text, cached six
hours) and otherwise fetches the page and strips it to text. Pages that
render only in JavaScript (some Tesla, Rubrik, Epic careers pages) come
back empty and are rated from the title and company alone.

## Workday

Workday postings come from the public lists. Each posting's text is read
from Workday's own posting data (`src/sources/ats/workday.ts`), the same
data its careers page shows, with no sign-in. Applying needs an account
with that employer, so these jobs are kept only once the person has
allowed accounts ([ACCOUNTS.md](ACCOUNTS.md)). In one run 876 of the
postings found were on Workday, across 290 employers.

## Deliberately not read yet

| Source | Why not yet | How it would be added |
|---|---|---|
| LinkedIn Jobs, Indeed, Glassdoor | They need a sign-in or block automated reading. The tool does not sign in anywhere | Not planned |
| iCIMS, Taleo, Oracle, SuccessFactors, Amazon Jobs | Every one needs an account | An adapter in `src/accounts/`, like the one for Workday. Until then these jobs are skipped |
| SmartRecruiters | Its form is drawn inside components the page scripts cannot read yet | Reading through shadow roots in `dumpFields.js` and `fillFields.js` |
| German-language boards | English only for version one | A `lang` field on `Job` and a German `voice.md` |
| Company careers pages with no public API | No structured feed | Per-company HTML parsers; the board APIs cover most of the early-career market |

## Adding a source

1. Write `src/sources/<name>.ts` exporting `fetch<Name>(): Promise<Job[]>`.
   Use `getText`/`getJson` from `src/util/http.ts` so caching and timeouts
   apply.
2. Set `source` to a short stable name, `postedAt` to an ISO date when
   known, and run every URL through `canonicalUrl`.
3. Call it from `collectJobs` in `src/discover.ts`.
4. Add a fixture under `tests/fixtures/` and a parser test.
