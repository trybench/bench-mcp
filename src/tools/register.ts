import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { BenchApiError, type BenchClient } from "../client/http.js";
import { GITHUB_SCAN_TOOLS } from "../githubScanning.js";
import type { ZodRawShape } from "../schemas.js";

/** Everything a tool handler needs. */
export interface ToolContext {
  client: BenchClient;
  /** Whether the tools that start a GitHub scan are offered. */
  githubScanning: boolean;
}

/**
 * Registers one tool, wrapping the handler so a bench-api failure becomes
 * a tool error the model can read rather than an unhandled rejection.
 *
 * Results are returned as JSON text, pretty-printed unless that alone would
 * make a large result too long (see resultText). The large reads ask
 * bench-api for its compact views (view=summary, section and path), which
 * keep the structure and say how to read the rest.
 */
export function registerTool(
  server: McpServer,
  context: ToolContext,
  definition: {
    name: string;
    title: string;
    description: string;
    inputSchema: ZodRawShape;
    /** Marks a tool that only reads, so clients can auto-approve it. */
    readOnly?: boolean;
    handler: (args: Record<string, unknown>, ctx: ToolContext) => Promise<unknown>;
  },
): void {
  // Hidden until Stage 1 is reliable (see githubScanning.ts).
  if (!context.githubScanning && GITHUB_SCAN_TOOLS.has(definition.name)) return;
  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: {
        readOnlyHint: definition.readOnly ?? false,
        // Writes can replace saved context, criteria or repository files.
        destructiveHint: !(definition.readOnly ?? false),
        openWorldHint: true,
      },
    },
    async (args: Record<string, unknown>): Promise<CallToolResult> => {
      try {
        const result = await definition.handler(args, context);
        return {
          content: [{ type: "text", text: resultText(result) }],
        };
      } catch (error) {
        return {
          isError: true,
          ...(error instanceof BenchApiError ? { structuredContent: { error: { ...error.details, code: error.code, message: error.message, retryable: !error.isTerminal } } } : {}),
          content: [{ type: "text", text: describeError(error) }],
        };
      }
    },
  );
}

/**
 * Turns an error into something worth showing a model. A terminal
 * bench-api error says so explicitly, because the useful next step is to
 * tell the user rather than call the tool again.
 */
function describeError(error: unknown): string {
  if (error instanceof BenchApiError) {
    return error.isTerminal
      ? `${error.message}\n\nThis will not succeed on retry — tell the user what needs to change.`
      : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pretty-printed JSON, unless indentation alone would push a large result
 * past what an agent reads in one tool call: bench-api's compact views stay
 * under about 36,000 characters, which indentation can stretch to 53,000.
 */
export const PRETTY_LIMIT = 30_000;

export function resultText(result: unknown): string {
  const pretty = JSON.stringify(result, null, 2);
  if (pretty === undefined || pretty.length <= PRETTY_LIMIT) return pretty ?? "null";
  return JSON.stringify(result);
}
