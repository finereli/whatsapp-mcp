// Stand-ins for the Workers-only modules, so the MCP handler loads under node (see mcp-numbers.test.mts).
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === 'cloudflare:workers') return { url: 'data:text/javascript,' + encodeURIComponent('export class DurableObject { constructor(c, e) { this.ctx = c; this.env = e; } }'), shortCircuit: true };
  if (spec === 'cloudflare:email') return { url: 'data:text/javascript,' + encodeURIComponent('export class EmailMessage { constructor(from, to, raw) { this.from = from; this.to = to; this.raw = raw; } }'), shortCircuit: true };
  return next(spec, ctx);
}`));
