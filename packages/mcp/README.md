# @arrow71/mcp

The Arrow MCP server. Exposes three tools to AI agents:

- `get_design_context()` — the compiled agent context for the active system
- `resolve_color(value)` — nearest semantic intent for a raw color
- `validate(code)` — structured violations with fixes

The agent calls `get_design_context` **before** generating and `validate` **after**. The same engine runs in CI, so enforcement never depends on the agent cooperating.

> Scaffold: tool contracts and handlers are in place; Phase 1 wires them to the MCP stdio transport. Apache-2.0, by [71static](https://71static.com).
