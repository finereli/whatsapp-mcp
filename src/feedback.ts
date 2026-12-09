/**
 * Agents can report a bug or suggest something through the send_feedback tool. Each report becomes a public GitHub
 * issue, so the tool tells the agent to leave out anything personal. What ties an issue to an account (its id, the
 * email on file) never goes in the issue: the registry keeps it, the operator gets it by email, and /debug lists it.
 */
export interface FeedbackEnv {
  /** A token that can open issues in FEEDBACK_REPO and nothing else. Without it the tool isn't offered. */
  GITHUB_TOKEN?: string;
  /** owner/name, default finereli/whatsapp-mcp */
  FEEDBACK_REPO?: string;
}

export const DAILY_REPORTS = 5;
export const feedbackRepo = (env: FeedbackEnv) => env.FEEDBACK_REPO ?? 'finereli/whatsapp-mcp';

export async function fileIssue(env: FeedbackEnv, r: { kind: 'bug' | 'idea'; title: string; details: string; origin: string }) {
  const res = await fetch(`https://api.github.com/repos/${feedbackRepo(env)}/issues`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/json',
      'user-agent': 'whatsapp-mcp',
      'x-github-api-version': '2022-11-28',
    },
    body: JSON.stringify({
      title: `${r.kind === 'bug' ? 'Bug' : 'Idea'}: ${r.title}`.slice(0, 200),
      body: `${r.details}\n\n---\n_Sent by an agent through the send_feedback tool on ${new URL(r.origin).host}, ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC._`,
      labels: ['from-agent', r.kind === 'bug' ? 'bug' : 'enhancement'],
    }),
  });
  if (!res.ok) throw new Error(`GitHub said ${res.status}`);
  const j = (await res.json()) as { number: number; html_url: string };
  return { number: j.number, url: j.html_url };
}
