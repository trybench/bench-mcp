# Bench

Test the AI calls in your app from your coding agent. Bench checks each call for quality and security and prepares fixes that you review.

The plugin contains one skill and a connection to the Bench MCP server at `https://mcp.usebench.ai/mcp`. You sign in to your Bench account in the browser when you first use it. The plugin runs no code on your machine.

## Install in Claude Code

```
/plugin install usebench --marketplace trybench/bench-mcp
```

## Try it

- "Set up Bench for this project."
- "What did Bench find in my last check?"
- "Apply Bench change 2."

## What is sent to Bench

The prompts, tool definitions and model settings of the calls you choose, the context your agent writes about them, and test results. The rest of your code stays on your machine. Bench reads a repository only if you connect GitHub. Your agent asks before it starts a check or opens a pull request.

[Documentation](https://www.usebench.ai/docs/mcp/overview) · [Privacy policy](https://www.usebench.ai/privacy) · [Terms](https://www.usebench.ai/terms) · [Report a problem](https://github.com/trybench/bench-mcp/issues)
