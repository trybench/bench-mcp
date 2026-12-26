import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { activateInstallationInput, listBranchesInput, noInput } from "../schemas.js";
import { registerTool, type ToolContext } from "./register.js";

/**
 * Group A — connect. None of these consume tokens; they exist so an agent
 * can resolve what the user said into the identifiers the pipeline needs,
 * and diagnose the two failures that block everything else (no plan, no
 * GitHub connection).
 */
export function registerConnectTools(server: McpServer, context: ToolContext): void {
  registerTool(server, context, {
    name: "bench_whoami",
    title: "Bench account status",
    description:
      "Show the signed-in Bench account: plan, subscription status and how many evaluations remain this month. Call this when a run fails on plan or balance, before retrying anything.",
    inputSchema: noInput,
    readOnly: true,
    handler: async (_args, ctx) => ctx.client.request("/api/auth/me"),
  });

  registerTool(server, context, {
    name: "bench_connection_status",
    title: "GitHub connection status",
    description:
      "Show every GitHub account and organization connected to Bench, with the page on GitHub (manage_url) where its repositories are chosen. Call this when a pull request or scan fails because no installation was found.",
    inputSchema: noInput,
    readOnly: true,
    handler: async (_args, ctx) => ctx.client.request("/api/github/status"),
  });

  registerTool(server, context, {
    name: "bench_connect_github",
    title: "Connect a GitHub account",
    description:
      "Get the link for connecting a GitHub account to Bench, and choosing which repositories it may read. Use this when bench_connection_status does not list the account that owns the repository, including to add another organization or GitHub account: connections add up, none replaces another. Give the user the returned URL, retain state, then call bench_finish_github_connection after approval. No Bench browser login is required.\n\nThe authorization itself happens on GitHub and cannot be done for them: granting read access to source code is deliberately a human action.",
    inputSchema: noInput,
    handler: async (_args, ctx) => ctx.client.request("/api/github/install-url", { query: { headless: "true" } }),
  });

  registerTool(server, context, {
    name: "bench_activate_installation",
    title: "Set the default GitHub account",
    description:
      "Mark one connected GitHub account as the default. Rarely needed: bench_list_repos and pull requests already use every connected account, picking the one that owns the repository. If a repository is missing from bench_list_repos, its account is not connected (bench_connect_github) or the repository is not selected on GitHub (manage_url in bench_connection_status).",
    inputSchema: activateInstallationInput,
    handler: async (args, ctx) =>
      ctx.client.request(`/api/github/installations/${args.installation_id as number}/activate`, {
        method: "POST",
      }),
  });

  registerTool(server, context, {
    name: "bench_list_repos",
    title: "List repositories",
    description:
      "List the repositories Bench can reach through every connected GitHub account. Use this to resolve a repository the user named in prose into an owner and name.",
    inputSchema: noInput,
    readOnly: true,
    handler: async (_args, ctx) => ctx.client.request("/api/github/repos"),
  });

  registerTool(server, context, {
    name: "bench_list_branches",
    title: "List branches",
    description:
      "List a repository's branches. Every scan and result is stored per branch, so pick one before scanning rather than assuming the default.",
    inputSchema: listBranchesInput,
    readOnly: true,
    handler: async (args, ctx) =>
      ctx.client.request(
        `/api/github/repos/${encodeURIComponent(args.owner as string)}/${encodeURIComponent(args.repo as string)}/branches`,
      ),
  });
}
