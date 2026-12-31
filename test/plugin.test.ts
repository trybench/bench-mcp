import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));

// Directories read these files straight from the repository, so a release that
// forgets one would publish a listing for an older version.
describe("directory listings", () => {
  const { version } = read("package.json");

  it.each([
    "server.json",
    "plugin/plugin.json",
    "plugin/.claude-plugin/plugin.json",
    "plugin/.cursor-plugin/plugin.json",
  ])("%s has the package version", (path) => {
    expect(read(path).version).toBe(version);
  });

  it("all point at the hosted production server", () => {
    const url = "https://mcp.usebench.ai/mcp";
    expect(read("server.json").remotes[0].url).toBe(url);
    expect(read("plugin/mcp.json").mcpServers.bench.url).toBe(url);
    expect(read("plugin/.mcp.json").mcpServers.bench.url).toBe(url);
  });

  it("keeps the registry description within its limit", () => {
    expect(read("server.json").description.length).toBeLessThanOrEqual(100);
  });
});
