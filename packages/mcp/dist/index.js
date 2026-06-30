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
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import process from 'node:process';
import { parse, validate, compileContext, resolveColor, flattenTokens, VERSION, } from '@arrow71/core';
const SERVER_INFO = { name: 'arrow', version: VERSION };
const PROTOCOL = '2025-06-18';
const TOOLS = [
    {
        name: 'get_design_context',
        description: 'Return the compiled design-system context (color intents, scales, radius, components, rules). Call this BEFORE generating any UI.',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    },
    {
        name: 'resolve_color',
        description: 'Map a raw color (hex) to the nearest semantic color intent.',
        inputSchema: {
            type: 'object',
            properties: { value: { type: 'string', description: 'a hex color, e.g. #2b6cff' } },
            required: ['value'],
        },
    },
    {
        name: 'validate',
        description: 'Validate a snippet of UI code against the design system. Returns structured violations with fixes. Call this AFTER generating UI.',
        inputSchema: {
            type: 'object',
            properties: { code: { type: 'string', description: 'the code to validate' } },
            required: ['code'],
        },
    },
];
function loadSystem() {
    let path = process.env.ARROW_SYSTEM;
    const idx = process.argv.indexOf('--system');
    if (idx !== -1 && process.argv[idx + 1])
        path = process.argv[idx + 1];
    if (!path && existsSync('arrow.config.json')) {
        try {
            path = JSON.parse(readFileSync('arrow.config.json', 'utf8')).system;
        }
        catch {
            /* ignore */
        }
    }
    if (!path)
        return { error: 'no Arrow system found — run `arrow init` or set ARROW_SYSTEM.' };
    if (!existsSync(path))
        return { error: `system file not found: ${path}` };
    const system = parse(readFileSync(path, 'utf8'));
    let tokens;
    if (system.tokensPath) {
        const tp = join(dirname(path), system.tokensPath);
        if (existsSync(tp)) {
            try {
                tokens = flattenTokens(JSON.parse(readFileSync(tp, 'utf8')));
            }
            catch {
                /* ignore */
            }
        }
    }
    return { system, tokens };
}
function send(message) {
    process.stdout.write(`${JSON.stringify(message)}\n`);
}
function ok(id, result) {
    send({ jsonrpc: '2.0', id, result });
}
function rpcError(id, code, message) {
    send({ jsonrpc: '2.0', id, error: { code, message } });
}
function textResult(text, isError = false) {
    return { content: [{ type: 'text', text }], isError };
}
function callTool(name, args) {
    const { system, tokens, error } = loadSystem();
    if (!system)
        return textResult(error ?? 'no system loaded', true);
    switch (name) {
        case 'get_design_context':
            return textResult(compileContext(system, tokens));
        case 'resolve_color':
            return textResult(resolveColor(String(args.value ?? ''), system, tokens) ?? 'no matching intent');
        case 'validate': {
            const v = validate(String(args.code ?? ''), system, { tokens });
            return textResult(v.length > 0 ? JSON.stringify(v, null, 2) : '0 violations — on-system.');
        }
        default:
            return textResult(`unknown tool: ${name}`, true);
    }
}
function handle(msg) {
    const { id, method, params } = msg;
    switch (method) {
        case 'initialize':
            ok(id, {
                protocolVersion: params?.protocolVersion ?? PROTOCOL,
                capabilities: { tools: {} },
                serverInfo: SERVER_INFO,
            });
            return;
        case 'notifications/initialized':
        case 'initialized':
            return; // notification — no response
        case 'ping':
            ok(id, {});
            return;
        case 'tools/list':
            ok(id, { tools: TOOLS });
            return;
        case 'tools/call': {
            const name = String(params?.name ?? '');
            const args = params?.arguments ?? {};
            ok(id, callTool(name, args));
            return;
        }
        default:
            if (id !== undefined && id !== null)
                rpcError(id, -32601, `method not found: ${method}`);
    }
}
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
    const trimmed = line.trim();
    if (trimmed === '')
        return;
    let msg;
    try {
        msg = JSON.parse(trimmed);
    }
    catch {
        return; // ignore non-JSON lines
    }
    if (Array.isArray(msg))
        for (const m of msg)
            handle(m);
    else
        handle(msg);
});
process.stderr.write(`arrow-mcp ${VERSION}: ready (stdio). tools: ${TOOLS.map((t) => t.name).join(', ')}\n`);
//# sourceMappingURL=index.js.map