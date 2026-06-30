# @arrow71/core

The Arrow engine: pure functions over a `.arrow` design system.

```ts
import { parse, compileContext, validate, resolveColor } from '@arrow71/core';

const system = parse(source); // .arrow text → model
const context = compileContext(system); // model → agent context (markdown)
const violations = validate(code, system); // code → structured violations
```

No I/O — the CLI (`arrow71`) and MCP server (`@arrow71/mcp`) wrap this. Apache-2.0, by [71static](https://71static.com).
