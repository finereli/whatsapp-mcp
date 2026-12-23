/**
 * The seams a deployment can plug its own code into, without forking this repository. This server is for one person
 * (OWNER_PASSWORD) and needs none of them. A deployment that does more imports this package from its own Worker
 * entry, calls setExtension() once at load, and re-exports the default handler and the Durable Object classes. It may
 * subclass WhatsAppStore and override its protected hooks (milestone, standing, beforeSession, afterBatch,
 * roomToGrow) to keep state of its own on each number.
 *
 * Everything here is optional; anything left out behaves as if there were no extension.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthEnv, Identity } from './auth.js';
import type { WhatsAppStore } from './whatsapp-do.js';

/** What an extension's MCP hooks get: the account, the number in use, and how answers are written. */
export interface ToolContext {
  env: AuthEnv;
  origin: string;
  userId: string;
  /** The account's main number, unlocked. */
  main: DurableObjectStub<WhatsAppStore>;
  /** A Unix time as the account's local date and time. */
  when: (ts: number) => string;
  text: (s: string) => { content: { type: 'text'; text: string }[] };
}

/**
 * A button on a deployment's dashboard card. It POSTs to `post` with the page's token and expects { url } back, then
 * goes there: in a new tab with `newTab` (a page on another site, say, so the dashboard stays open to come back to).
 */
export interface DashboardButton { label: string; post: string; primary?: boolean; newTab?: boolean }

/**
 * A card of a deployment's own on the dashboard, after the numbers and before the agents, in the same look as theirs:
 * an optional heading above it, a title with a status pill, a few lines, a big `button` in the body, and `actions`
 * along the bottom. `text` is a single line, for older extensions.
 */
export interface DashboardBox {
  heading?: string;
  title: string;
  pill?: { text: string; tone?: 'ok' | 'warn' | 'busy' };
  text?: string;
  lines?: string[];
  /** Draws the eye: an accent edge, for something the person may want to act on. */
  highlight?: boolean;
  button?: DashboardButton;
  actions?: DashboardButton[];
}

/** A product to suggest on the dashboard ("pairs well with"). */
export interface Pair { name: string; url: string; line: string; linked?: string }

export interface Extension {
  /**
   * This deployment signs people in itself: its `fetch` answers /login (and whatever its sign-in needs), and hands
   * a signed-in person to `proceed` (index.ts). Without this, the server signs in one person with OWNER_PASSWORD.
   */
  signsIn?: boolean;
  /** Routes of its own, tried before the core's. Return a Response to answer, or null to let the core carry on. */
  fetch?(request: Request, env: AuthEnv, ctx?: ExecutionContext): Promise<Response | null | undefined>;
  /**
   * How people sign in when an assistant asks, in the connect guides (/connect, /connect.txt, llms.txt): a sentence,
   * and a short form that ends a step ("…paste this and sign in with Google"). Use it with `signsIn`.
   */
  connectSignIn?: { signIn: string; signInShort: string };
  /** Scheduled events the core doesn't handle (it handles its own canary cron). */
  scheduled?(event: ScheduledController, env: AuthEnv): Promise<void>;

  /** Most WhatsApp numbers one account can link. Default 1. */
  maxNumbers?: number;
  /** An account is about to add a number. Return a reason to refuse (e.g. no room), or null. */
  addingNumber?(env: AuthEnv, userId: string): Promise<string | null>;
  /** A number was added (its object exists, not linked yet), e.g. to copy the account's plan onto it. */
  numberAdded?(env: AuthEnv, userId: string, slot: number): Promise<void>;
  /** A number was removed, or an add that `addingNumber` allowed didn't happen (`undo`). */
  numberRemoved?(env: AuthEnv, userId: string, undo: boolean): Promise<void>;
  /** Runs before an account is deleted. Throw to stop the deletion; the message is shown. */
  beforeErase?(env: AuthEnv, userId: string): Promise<void>;
  /** An account was deleted, with how many numbers it had. */
  afterErase?(env: AuthEnv, userId: string, numbers: number): Promise<void>;

  /** Count something for the operator: an agent app connecting, an account's first agent. Never in the way. */
  track?(env: AuthEnv, kind: string, key: string): Promise<void>;
  /** For the dashboard: the email on file ('' for none), products to suggest, and a box of its own. */
  dashboard?(env: AuthEnv, who: Identity): Promise<{ email?: string; pairs?: Pair[]; box?: DashboardBox | null }>;
  /** The box again, each time the dashboard refreshes (after the numbers are read), so it never shows a stale state. */
  dashboardBox?(env: AuthEnv, who: Identity): Promise<DashboardBox | null>;

  /** Extra MCP tools, registered on every connection. */
  tools?(server: McpServer, t: ToolContext): void;
  /** Its tools that are about the whole account rather than one number, so they don't take `number`. */
  accountTools?: string[];
  /** A sentence for the agent's instructions. */
  instructions?(env: AuthEnv): string;
  /** Runs before each tool call. Must not throw. */
  beforeToolCall?(env: AuthEnv, userId: string): Promise<void>;
  /** A line for the top of a read, about the number in use (e.g. it was trimmed). Empty for nothing. */
  notice?(t: ToolContext & { number: DurableObjectStub<WhatsAppStore> }): Promise<string>;
  /** Sentences added to link_status, from the number's linkInfo(). */
  statusLine?(info: Record<string, any>): string;
  /** A paragraph after search results, from what the number's search() returned. */
  searchNote?(result: Record<string, any>): string;
}

let current: Extension = {};

/** Plug in an extension. Call once, when the Worker loads, before any request. */
export function setExtension(e: Extension) { current = e; }

/** The extension in use (an empty one if none). */
export const ext = (): Extension => current;

/** Most numbers an account can link here. */
export const maxNumbers = () => Math.max(1, current.maxNumbers ?? 1);
