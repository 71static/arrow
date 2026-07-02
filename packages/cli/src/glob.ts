// Minimal glob support for the CLI — dependency-free and deterministic.
// Supports `*`, `?`, `**`, and brace sets (`{tsx,jsx,css}`), so the documented
// `arrow check "src/**/*.{tsx,jsx,css}"` command matches exactly what it says.

/** Expand every `{a,b,c}` group into concrete patterns (nesting supported). */
export function expandBraces(pattern: string): string[] {
  const start = pattern.indexOf('{');
  if (start === -1) return [pattern];

  // Find the close of THIS group, respecting nesting.
  let depth = 0;
  let end = -1;
  for (let i = start; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return [pattern]; // unbalanced → treat literally

  // Split the body on top-level commas only.
  const body = pattern.slice(start + 1, end);
  const options: string[] = [];
  let current = '';
  let d = 0;
  for (const c of body) {
    if (c === '{') d += 1;
    else if (c === '}') d -= 1;
    if (c === ',' && d === 0) {
      options.push(current);
      current = '';
    } else {
      current += c;
    }
  }
  options.push(current);

  const head = pattern.slice(0, start);
  const tail = pattern.slice(end + 1);
  return options.flatMap((option) => expandBraces(head + option + tail));
}

/** Convert one brace-free glob into a path-segment-aware RegExp. */
export function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/^\//, '').replace(/\/$/, '');
  const body = g
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, 'GLOBSTARSLASH')
    .replace(/\*\*/g, 'GLOBSTARALL')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/GLOBSTARSLASH/g, '(?:[^/]+/)*')
    .replace(/GLOBSTARALL/g, '.*');
  return new RegExp(`(^|/)${body}(/|$)`);
}
