#!/usr/bin/env node
/**
 * @arrow71/mcp — Arrow MCP server (stdio).
 *
 * Speaks the Model Context Protocol over stdio as newline-delimited JSON-RPC 2.0
 * — dependency-free, backed by @arrow71/core. Exposes three tools:
 *   get_design_context()  · resolve_color(value) · validate(code)
 *
 * The agent calls get_design_context BEFORE generating and validate AFTER; the
 * same engine runs in CI, so enforcement never depends on the agent cooperating.
 *
 * The active system is loaded from --system, $ARROW_SYSTEM, or arrow.config.json
 * in the working directory (reloaded per call, so edits are picked up live).
 */
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import process from "node:process";
import {
  parse,
  validate,
  compileContext,
  resolveColor,
  flattenTokens,
  systemStamp,
  VERSION,
  type ArrowSystem,
  type Tokens,
} from "@arrow71/core";

const SERVER_INFO = { name: "arrow", version: VERSION };
const PROTOCOL = "2025-06-18";

const TOOLS = [
  {
    name: "get_design_context",
    description:
      "Return the compiled design-system context (color intents, scales, radius, components, rules). Call this BEFORE generating any UI. Pass `focus` with the component names you are working on to get a smaller, scoped context.",
    inputSchema: {
      type: "object",
      properties: {
        focus: {
          type: "array",
          items: { type: "string" },
          description:
            "component names to include in full; the rest collapse to a one-line index",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "resolve_color",
    description: "Map a raw color (hex) to the nearest semantic color intent.",
    inputSchema: {
      type: "object",
      properties: {
        value: { type: "string", description: "a hex color, e.g. #2b6cff" },
      },
      required: ["value"],
    },
  },
  {
    name: "validate",
    description:
      "Validate a snippet of UI code against the design system. Returns structured violations with fixes. Call this AFTER generating UI.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "the code to validate" },
      },
      required: ["code"],
    },
  },
];

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface Loaded {
  system?: ArrowSystem;
  tokens?: Tokens;
  stamp?: string;
  error?: string;
}

/**
 * The stamp last served via get_design_context. The system reloads per call
 * (edits are picked up live) — which is exactly how an agent ends up holding a
 * stale contract mid-session. Remembering what was served lets validate turn
 * that silent skew into an explicit instruction to re-read.
 */
let servedStamp: string | null = null;

function loadSystem(): Loaded {
  let path: string | undefined = process.env.ARROW_SYSTEM;
  const idx = process.argv.indexOf("--system");
  if (idx !== -1 && process.argv[idx + 1]) path = process.argv[idx + 1];
  if (!path && existsSync("arrow.config.json")) {
    try {
      path = (
        JSON.parse(readFileSync("arrow.config.json", "utf8")) as {
          system?: string;
        }
      ).system;
    } catch {
      /* ignore */
    }
  }
  if (!path)
    return {
      error: "no Arrow system found — run `arrow init` or set ARROW_SYSTEM.",
    };
  if (!existsSync(path)) return { error: `system file not found: ${path}` };

  const source = readFileSync(path, "utf8");
  const system = parse(source);
  let tokens: Tokens | undefined;
  if (system.tokensPath) {
    const tp = join(dirname(path), system.tokensPath);
    if (existsSync(tp)) {
      try {
        tokens = flattenTokens(JSON.parse(readFileSync(tp, "utf8")));
      } catch {
        /* ignore */
      }
    }
  }
  return { system, tokens, stamp: systemStamp(source, tokens) };
}

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}
function ok(id: RpcMessage["id"], result: unknown): void {
  send({ jsonrpc: "2.0", id, result });
}
function rpcError(id: RpcMessage["id"], code: number, message: string): void {
  send({ jsonrpc: "2.0", id, error: { code, message } });
}
function textResult(text: string, isError = false): Record<string, unknown> {
  return { content: [{ type: "text", text }], isError };
}

function callTool(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const { system, tokens, stamp, error } = loadSystem();
  if (!system) return textResult(error ?? "no system loaded", true);
  switch (name) {
    case "get_design_context": {
      const focus = Array.isArray(args.focus)
        ? args.focus.map(String)
        : undefined;
      servedStamp = stamp ?? null;
      return textResult(
        compileContext(system, tokens, {
          ...(focus ? { focus } : {}),
          ...(stamp ? { stamp } : {}),
        }),
      );
    }
    case "resolve_color":
      return textResult(
        resolveColor(String(args.value ?? ""), system, tokens) ??
          "no matching intent",
      );
    case "validate": {
      const v = validate(String(args.code ?? ""), system, { tokens });
      const body =
        v.length > 0 ? JSON.stringify(v, null, 2) : "0 violations — on-system.";
      // Freshness contract: the system changed since this session read it —
      // say so before the agent trusts either its context or this verdict.
      if (servedStamp && stamp && servedStamp !== stamp) {
        return textResult(
          `⚠ STALE CONTEXT: the design system changed since you read it (stamp ${servedStamp} → ${stamp}). Call get_design_context again before generating more UI; re-validate anything produced meanwhile.\n\n${body}`,
        );
      }
      return textResult(body);
    }
    default:
      return textResult(`unknown tool: ${name}`, true);
  }
}

function handle(msg: RpcMessage): void {
  const { id, method, params } = msg;
  switch (method) {
    case "initialize":
      ok(id, {
        protocolVersion: (params?.protocolVersion as string) ?? PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
      });
      return;
    case "notifications/initialized":
    case "initialized":
      return; // notification — no response
    case "ping":
      ok(id, {});
      return;
    case "tools/list":
      ok(id, { tools: TOOLS });
      return;
    case "tools/call": {
      const name = String(params?.name ?? "");
      const args = (params?.arguments as Record<string, unknown>) ?? {};
      ok(id, callTool(name, args));
      return;
    }
    default:
      if (id !== undefined && id !== null)
        rpcError(id, -32601, `method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (trimmed === "") return;
  let msg: RpcMessage | RpcMessage[];
  try {
    msg = JSON.parse(trimmed) as RpcMessage | RpcMessage[];
  } catch {
    return; // ignore non-JSON lines
  }
  if (Array.isArray(msg)) for (const m of msg) handle(m);
  else handle(msg);
});

process.stderr.write(
  `arrow-mcp ${VERSION}: ready (stdio). tools: ${TOOLS.map((t) => t.name).join(", ")}\n`,
);
