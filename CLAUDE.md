# What belongs here

This repository is a WhatsApp MCP server for one person, who runs their own copy with `OWNER_PASSWORD`. It has no limits, plans, seats or sign-ups for strangers. Code that only makes sense for a hosted service with many people doesn't belong here: if such a deployment needs to plug in, add a hook to `src/extension.ts` (with a default that does nothing) and keep its code in the deployment's own repository.

# Setup steps for each assistant

`src/connect.ts` is pwa-kit's copy of the steps for adding the MCP endpoint in ChatGPT, Claude, Codex, Gemini, Grok and the rest. Change them in the kit, not here. `src/connect-page.ts` serves them as `/connect`, `/connect.txt`, the home page tabs and in `/llms.txt`. They go stale as the apps change. `docs/connecting-agents.md` says how to check them.
