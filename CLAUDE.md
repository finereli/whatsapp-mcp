# Deploying the hosted instance

The hosted instance deploys with `wrangler.local.jsonc`, which git ignores. The copy in git is `secrets/wrangler.local.jsonc`, encrypted with git-crypt.

- Before deploying, from any machine or cloud session, unlock the repo and copy the config out: `cp secrets/wrangler.local.jsonc .`. A deploy with a stale config once dropped the signup limit and the alert bindings.
- Without the git-crypt key (most cloud sessions), `secrets/wrangler.local.jsonc` is still encrypted, and copying it out overwrites a working config with ciphertext. Check first: `head -c 9 secrets/wrangler.local.jsonc` prints `\0GITCRYPT` when it's locked. Then rebuild the config from the live Worker instead: `node scripts/pull-config.mjs whatsapp-mcp --force` (needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`), add `"ai": { "binding": "AI" }` if the script says to check it, and dry-run before deploying.
- Whenever you change the deploy config, copy it back into `secrets/` and commit. Otherwise the encrypted copy goes stale.

# Setup steps for each assistant

`src/connect.ts` is pwa-kit's copy of the steps for adding the MCP endpoint in ChatGPT, Claude, Codex, Gemini, Grok and the rest. Change them in the kit, not here. `src/connect-page.ts` serves them as `/connect`, `/connect.txt`, the home page tabs and in `/llms.txt`. They go stale as the apps change. `docs/connecting-agents.md` says how to check them, and `scripts/agent-funnel.mjs` shows which kinds of app register but never sign in.
