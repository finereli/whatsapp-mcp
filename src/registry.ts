/**
 * Holds nothing. An earlier version kept a registry of accounts for running this as a service, in a Durable Object
 * of this class; deployments made then have it in their migrations (wrangler.jsonc, tag v2), so the class stays
 * exported to keep those migrations valid. A deployment with an extension (see extension.ts) may export its own.
 */
import { DurableObject } from 'cloudflare:workers';

export class Registry extends DurableObject {}
