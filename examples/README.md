# Examples

Client configuration for the Apidly MCP server. Install the package as described in the [main README](../README.md);
`apidly-mcp` must be on the `PATH`, or give the full path as `command`.

| File | Mode |
| --- | --- |
| [`read-only.json`](./read-only.json) | The assistant can look (plans, servers, logs, balance) and nothing else |
| [`with-writes-capped.json`](./with-writes-capped.json) | Can also launch and stop servers, never above 1.50 USD per running hour |

Both use the standard `mcpServers` layout shared by Claude Desktop, Claude Code (`.mcp.json`), Cursor and other MCP clients.
Prefer an environment variable or your client's secret store over pasting a key into a file you commit.
Docs: https://apidly.com/docs.
