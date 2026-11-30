import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Token for the commits the backend makes (editor saves, media uploads). Two modes:
// - GitHub App (prod): GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + GITHUB_APP_PRIVATE_KEY_FILE. The app is in the
//   bypass list of main's "Divieto di Push" ruleset; installation tokens last 1 hour and are renewed here.
// - Personal access token (preview): GITHUB_PERSONAL_ACCESS_TOKEN, used as is.
// Hand-rolled instead of @octokit/auth-app: one RS256 JWT and one POST.
const appId = process.env.GITHUB_APP_ID;
const installationId = process.env.GITHUB_APP_INSTALLATION_ID;
const keyFile = process.env.GITHUB_APP_PRIVATE_KEY_FILE;
export const usesGithubApp = Boolean(appId && installationId && keyFile);

let cached: { token: string; expiresAt: number } | undefined;

function appJwt(): string {
	const key = readFileSync(keyFile!, 'utf8'); // read per call: a rotated key file needs no restart
	const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
	const now = Math.floor(Date.now() / 1000);
	// iat 60 s in the past absorbs clock drift, as GitHub recommends; max lifetime is 10 minutes.
	const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: appId })}`;
	return `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`;
}

export async function githubToken(): Promise<string> {
	if (!usesGithubApp) return process.env.GITHUB_PERSONAL_ACCESS_TOKEN || '';
	// Renew 5 minutes before expiry so a long request never starts with an almost-dead token.
	if (cached && cached.expiresAt - Date.now() > 5 * 60_000) return cached.token;
	const res = await fetch(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${appJwt()}`,
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			'User-Agent': 'rotaract2050-cms',
		},
	});
	const body = (await res.json()) as { token?: string; expires_at?: string; message?: string };
	if (!res.ok || !body.token || !body.expires_at) throw new Error(`GitHub App token: ${res.status} ${body.message ?? ''}`);
	cached = { token: body.token, expiresAt: Date.parse(body.expires_at) };
	return cached.token;
}
