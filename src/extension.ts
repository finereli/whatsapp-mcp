/**
 * The seams a deployment can plug its own code into, without forking this repository: a paid plan and how to buy
 * it, extra routes, extra MCP tools, and a say before an account is deleted. The open-source server runs with none.
 *
 * A deployment that wants one imports this package from its own Worker entry, calls setExtension() once at load,
 * and re-exports the default handler and the Durable Object classes (it may subclass WhatsAppStore to add methods).
 * Everything here is optional; anything left out behaves as if there were no extension.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthEnv } from './auth.js';
import type { WhatsAppStore } from './whatsapp-do.js';

/** A paid plan this deployment sells. The core only describes it; buying and managing it is the extension's job. */
export interface PaidPlan {
  /** What it costs, as pages and agents say it, e.g. "$12 a month". */
  price: string;
  /** One sentence an agent can act on to upgrade, e.g. "Call the `upgrade` tool for a payment link." */
  hint: string;
}

/** What an extension's MCP tools get: the account, its main number's object, and how answers are written. */
export interface ToolContext {
  env: AuthEnv;
  origin: string;
  userId: string;
  /** The account's main number, unlocked. Plans live on every number; this one is the account's own. */
  main: DurableObjectStub<WhatsAppStore>;
  /** A Unix time as the account's local date and time. */
  when: (ts: number) => string;
  text: (s: string) => { content: { type: 'text'; text: string }[] };
}

export interface Extension {
  /** The paid plan, if this deployment offers one right now (it may depend on settings). Null or missing: no plan. */
  paidPlan?(env: AuthEnv): PaidPlan | null;
  /**
   * Routes of its own, tried before the core's. Return a Response to answer, or null to let the core carry on.
   * The dashboard's billing button POSTs to /pair/billing (with the page's bearer token) and expects { url }.
   */
  fetch?(request: Request, env: AuthEnv, ctx?: ExecutionContext): Promise<Response | null | undefined>;
  /** Extra MCP tools, registered on every connection. */
  tools?(server: McpServer, t: ToolContext): void;
  /** Its tools that are about the whole account rather than one number, so they don't take `number`. */
  accountTools?: string[];
  /** Runs before each tool call, e.g. to catch up with a payment the webhook hasn't reported yet. Must not throw. */
  beforeToolCall?(env: AuthEnv, userId: string): Promise<void>;
  /** Runs before an account is deleted, e.g. to cancel what it pays for. Throw to stop the deletion; the message is shown. */
  beforeErase?(env: AuthEnv, userId: string): Promise<void>;
  /** Paragraphs (HTML) added to the hosted terms of service and privacy policy, about what the extension does. */
  terms?: string;
  privacy?: string;
}

let current: Extension = {};

/** Plug in an extension. Call once, when the Worker loads, before any request. */
export function setExtension(e: Extension) { current = e; }

/** The extension in use (an empty one if none). */
export const ext = (): Extension => current;

/** The paid plan on offer, if any, for this request's settings. Only a service for many people has plans. */
export function paidPlan(env: AuthEnv): PaidPlan | null {
  if (env.OWNER_PASSWORD || env.OPEN_SIGNUP !== 'true') return null;
  return current.paidPlan?.(env) ?? null;
}
