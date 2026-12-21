# Keeping the setup steps for each assistant current

The steps for adding the MCP endpoint in each assistant come from pwa-kit (`kit/mcp/functions/connect.ts`), copied here as `src/connect.ts`, and Pyramid and the other MCP apps use the same file. `src/connect-page.ts` fills in WhatsApp MCP's details and builds `/connect` (for people), `/connect.txt` (for an assistant walking someone through setup), the short lines in `/llms.txt` and the home page's install tabs. The README repeats the ChatGPT and Claude steps by hand.

The assistants move their menus around often. In December 2026, OpenAI replaced "Settings, Connectors, developer mode" with Plugins, and a user's assistant, following our old steps, ended up in the ChatGPT desktop app's Codex settings, where the server never signs in. So check the steps once a month, and whenever someone reports that they can't connect.

## The monthly check

1. Read each guide's `sources` in `src/connect.ts` as raw pages, not through a summarizing fetch, which can drop or reword the exact menu labels. `curl` with a browser user agent works for help.openai.com, developers.openai.com, support.claude.com and docs.grok.com. Strip the HTML and read the article text.
2. For each guide, compare the steps, menu labels, plan limits and warnings with the docs. Search the web for recent reports too (the OpenAI developer forum, Reddit, blog posts about the app's MCP support), since the docs often lag behind the product.
3. Fix whatever changed in pwa-kit's `kit/mcp/functions/connect.ts`, not in this repo's copy, set `checked` to today's date on every guide you checked (even when nothing changed), and bump the item with `scripts/kit.py bump mcp`. Then copy the file over `src/connect.ts` here and in the other apps that use it, and keep the README in step.
4. Run `node scripts/agent-funnel.mjs --days 30` and append the output to `docs/agent-funnel-log.md` under today's date. Compare it with last month. If one kind of app's sign-in share dropped by a lot, find out why: it usually means the app changed how it connects.
5. Run `npm run typecheck` and `npm test`, commit, and deploy (see CLAUDE.md for the deploy config).

## Writing the steps

Write them the way the writing skill describes: from the reader's side, short and exact, with the app's own labels. Every guide ends with the same check, calling `link_status`, because an app's "connected" badge doesn't mean the tools loaded. When the docs say something that matters but isn't certain (like OpenAI listing custom MCP servers only for Business, Enterprise and Edu), say what the docs say and what people actually see, without guessing at the reason.

## Logs worth knowing about

- Every MCP request from ChatGPT and Codex carries `user-agent: openai-mcp/1.0.0` (Codex adds ` (Codex)`) and an `x-openai-subject` header, so Workers Observability can show whether a ChatGPT user's session got past `initialize`.
- Since late 2026, ChatGPT and Codex open each session with `server/discover` at protocol version 2026-07-28. The MCP SDK this server uses (1.x) answers 400, and they fall back to 2025-11-25 `initialize`. It works, at the cost of extra round trips on every tool call.
