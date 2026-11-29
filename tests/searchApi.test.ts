/** Dashboard glue for dorks, funded radar and people finder. No live provider or model calls. */
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startReportServer } from "../src/report/server.js";

const servers: Server[] = [];
const dirs: string[] = [];
const port = 43200 + (process.pid % 500);
let nextPort = port;
afterEach(() => {
  for (const server of servers.splice(0)) { server.closeAllConnections(); server.close(); }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  delete process.env.SERPER_API_KEY;
});

async function start() {
  const dir = mkdtempSync(path.join(tmpdir(), "jev-search-api-"));
  dirs.push(dir);
  const url = await startReportServer(nextPort++, path.join(dir, "missing"), (server) => servers.push(server));
  const html = await (await fetch(url)).text();
  const token = /name="jev-token" content="([0-9a-f]{48})"/.exec(html)?.[1]
    ?? /const TOKEN = "([0-9a-f]{48})"/.exec(html)?.[1]
    ?? "";
  return { url, token };
}

describe("search and funded dashboard contracts", () => {
  it("exposes provider readiness without leaking the key", async () => {
    process.env.SERPER_API_KEY = "secret-should-never-appear";
    const { url } = await start();
    const body = await (await fetch(`${url}/api/engine/status`)).json() as {
      search: { provider: string; configured: boolean; usedToday: number; dailyCap: number };
      funded: { includeBootstrapped: boolean; feeds: string[] };
    };
    expect(body.search.provider).toBe("serper");
    expect(body.search.configured).toBe(true);
    expect(body.search.dailyCap).toBeGreaterThan(0);
    expect(typeof body.funded.includeBootstrapped).toBe("boolean");
    expect(body.funded.feeds).toContain("entrackr");
    expect(JSON.stringify(body)).not.toContain("secret-should-never-appear");
  });

  it("refuses writes without the page token", async () => {
    const { url } = await start();
    for (const route of ["/api/outreach/find-people", "/api/outreach/set-domain", "/api/discover/dorks", "/api/outreach/funded"]) {
      const res = await fetch(`${url}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      expect(res.status).toBe(403);
    }
  });

  it("validates new endpoint bodies before doing any work", async () => {
    const { url, token } = await start();
    const headers = { "content-type": "application/json", "x-jev-token": token };
    const cases: [string, unknown][] = [
      ["/api/outreach/find-people", {}],
      ["/api/outreach/set-domain", { id: "abc", domain: "x" }],
      ["/api/discover/dorks", { pack: "not-a-pack" }],
      ["/api/outreach/funded", { limit: 999 }],
    ];
    for (const [route, body] of cases) {
      const res = await fetch(`${url}${route}`, { method: "POST", headers, body: JSON.stringify(body) });
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("secret");
    }
  });
});
