/** The dashboard serves the built React app when present and falls back to the inline page. */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startReportServer } from "../src/report/server.js";

const dirs: string[] = [];
const servers: Server[] = [];
const base = 42000 + (process.pid % 8000);
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function listen(port: number, dist: string): Promise<string> {
  return startReportServer(port, dist, (server) => servers.push(server));
}

describe("the dashboard's built UI and read endpoints", () => {
  it("injects the runtime token into ui/dist/index.html and serves static assets", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-ui-dist-"));
    dirs.push(dir);
    mkdirSync(path.join(dir, "assets"));
    writeFileSync(path.join(dir, "index.html"), '<!doctype html><html><head><meta name="jev-token" content="__JEV_TOKEN__"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>');
    writeFileSync(path.join(dir, "assets", "app.js"), "console.log('ui');");
    const url = await listen(base, dir);
    const res = await fetch(url);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("__JEV_TOKEN__");
    expect(html).toContain('<div id="root"></div>');
    const token = /name="jev-token" content="([0-9a-f]{48})"/.exec(html)?.[1];
    expect(token).toBeTruthy();
    const asset = await fetch(`${url}/assets/app.js`);
    expect(await asset.text()).toBe("console.log('ui');");
  });

  it("falls back to the inline page and answers the extra read endpoints", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "jev-ui-missing-"));
    dirs.push(dir);
    const url = await listen(base + 1, path.join(dir, "no-dist"));
    const html = await (await fetch(url)).text();
    expect(html).toContain("const TOKEN =");
    expect(html).not.toContain('id="root"');
    const companies = await (await fetch(`${url}/api/companies`)).json() as { boards: unknown[]; ycSlugs: unknown[] };
    expect(Array.isArray(companies.boards)).toBe(true);
    expect(Array.isArray(companies.ycSlugs)).toBe(true);
    const watch = await (await fetch(`${url}/api/watchlist`)).json() as { accounts: unknown[] };
    expect(Array.isArray(watch.accounts)).toBe(true);
    const report = await (await fetch(`${url}/api/report`)).json() as { rows: unknown[]; totals: { considered: number } };
    expect(Array.isArray(report.rows)).toBe(true);
    expect(typeof report.totals.considered).toBe("number");
    const queue = await (await fetch(`${url}/api/queue`)).json() as unknown[];
    expect(Array.isArray(queue)).toBe(true);
  });
});
