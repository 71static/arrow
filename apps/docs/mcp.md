# MCP setup — let your agent read the system

Arrow ships an MCP server (`@arrow71/mcp`) that serves your design system to AI agents and validates their output. It speaks the Model Context Protocol over stdio, so it works in Cursor, Claude Code, Claude Desktop, and any MCP client.

It exposes three tools:

- **`get_design_context()`** — the compiled system. The agent calls this _before_ generating.
- **`resolve_color(value)`** — nearest intent for a raw color.
- **`validate(code)`** — structured violations. The agent calls this _after_ generating.

The server reads `arrow.config.json` from the project root (run `arrow init` first).

## Cursor

```bash
arrow mcp install cursor
```

This writes a project-scoped `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "arrow": { "command": "npx", "args": ["-y", "@arrow71/mcp"] }
  }
}
```

Restart Cursor. The `arrow` tools appear in the MCP tool list.

## Claude Desktop

```bash
arrow mcp install claude
```

Prints the snippet above and the config path to paste it into:

- macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`
- Windows: `%APPDATA%\Claude\claude_desktop_config.json`

Restart Claude Desktop.

## Any other client

```bash
arrow mcp
```

prints the generic config. Point your client at `npx -y @arrow71/mcp` (stdio). Set `ARROW_SYSTEM=path/to/design.arrow` if it isn't in the working directory.

## Why both MCP and CI?

The MCP loop keeps the agent on-system _while it writes_. But agents can ignore context — so the **same engine runs in CI** (`arrow check`) as a post-hoc gate. Enforcement never depends on the agent cooperating. That belt-and-suspenders design is the whole point: the system can't drift.
