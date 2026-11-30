/** The full Commander program must import and register without duplicate-command crashes. */
import { describe, expect, it } from "vitest";
import { program } from "../src/cli.js";

describe("CLI registration smoke", () => {
  it("imports the whole program and registers each command exactly once", () => {
    const names = program.commands.map((c) => c.name());
    const duplicates = names.filter((n, i) => names.indexOf(n) !== i);
    expect(duplicates).toEqual([]);
    expect(names.filter((n) => n === "outreach")).toHaveLength(1);
  });

  it("registers the unified outreach actions and their options", () => {
    const outreach = program.commands.find((c) => c.name() === "outreach");
    expect(outreach).toBeDefined();
    const flags = (outreach?.options ?? []).map((o) => o.long);
    expect(flags).toEqual(expect.arrayContaining(["--dry", "--count", "--json", "--followup", "--pack"]));
    expect(outreach?.description()).toMatch(/run|clean|add|draft|list/);
  });

  it("registers gmail --no-open and --email", () => {
    const gmail = program.commands.find((c) => c.name() === "gmail");
    const flags = (gmail?.options ?? []).map((o) => o.long);
    expect(flags).toEqual(expect.arrayContaining(["--no-open", "--email", "--client"]));
  });

  it("prints --help without throwing", async () => {
    let out = "";
    program.configureOutput({ writeOut: (s) => { out += s; }, writeErr: () => undefined });
    program.exitOverride();
    try {
      await program.parseAsync(["node", "jev", "--help"]);
    } catch (err) {
      // Commander reports help by throwing after writing it once exitOverride is set.
      expect((err as Error & { code?: string }).code).toBe("commander.helpDisplayed");
    }
    expect(out).toContain("outreach");
  });
});
