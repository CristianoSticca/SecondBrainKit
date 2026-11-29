// Login degli utenti con GitHub (OAuth) per i client MCP.
// Il Worker è il server di autorizzazione OAuth 2.1 per i client MCP e delega
// l'identità a GitHub. Un solo account GitHub è ammesso (ALLOWED_GITHUB_LOGIN
// e ALLOWED_GITHUB_ID devono coincidere entrambi).
// Il token GitHub dell'utente serve solo per UNA chiamata a GET /user e poi
// viene scartato: non finisce nelle props della sessione né nei log.

import {
  AuthorizationError,
  CimdFetchError,
  authorizationErrorRedirect,
  type AuthRequest,
  type ConsentDescription,
  type OAuthHelpers,
} from "@cloudflare/workers-oauth-provider";
import type { Config, Env } from "./config";

/** Ciò che resta nella sessione MCP (cifrato dal provider): login e id numerico GitHub. */
export type SessionProps = { login: string; id: number };

export type AuthDeps = { fetch: typeof fetch };

// I login GitHub sono solo ASCII: lettere, cifre e trattini, al massimo 39 caratteri.
const GITHUB_LOGIN = /^[A-Za-z0-9-]{1,39}$/;

/**
 * Vero solo se `login` è esattamente il login configurato, a meno delle
 * maiuscole ASCII e degli spazi esterni. Qualsiasi carattere non ASCII
 * (sosia Unicode, segno Kelvin, spazi invisibili) è rifiutato prima del
 * confronto, così `toLowerCase` non può far coincidere caratteri diversi.
 */
export function isAllowedLogin(login: string, cfg: Config): boolean {
  if (typeof login !== "string" || typeof cfg?.allowedLogin !== "string") return false;
  const a = login.trim();
  const b = cfg.allowedLogin.trim();
  if (!GITHUB_LOGIN.test(a) || !GITHUB_LOGIN.test(b)) return false;
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Vero solo se login E id numerico coincidono con quelli configurati. Il login
 * da solo non basta: se l'account viene rinominato, il vecchio nome può essere
 * registrato da un'altra persona, che avrebbe però un id diverso.
 */
export function isAllowedUser(login: unknown, id: unknown, cfg: Config): boolean {
  if (typeof login !== "string" || !isAllowedLogin(login, cfg)) return false;
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 0) return false;
  return typeof cfg?.allowedId === "string" && String(id) === cfg.allowedId;
}

export const CALLBACK_PATH = "/callback";
export const AUTHORIZE_PATH = "/authorize";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";

type UpstreamData = { verifier: string };

function log(event: string, status?: number) {
  console.log(JSON.stringify(status === undefined ? { event } : { event, status }));
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function textResponse(status: number, text: string, headers?: Headers): Response {
  const h = new Headers(headers);
  h.set("Content-Type", "text/plain; charset=utf-8");
  h.set("Cache-Control", "no-store");
  return new Response(text, { status, headers: h });
}

function consentPage(d: ConsentDescription, handle: string): string {
  const name = escape(d.clientName);
  const origin = d.clientDomain
    ? `Published by <strong>${escape(d.clientDomain)}</strong>.`
    : "This app registered itself: its name is not verified.";
  const loopback = d.redirectIsLoopback
    ? "<p><strong>Access will be sent to an app on this computer.</strong> Continue only if you just started the sign-in from there.</p>"
    : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Authorize ${name}</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem;line-height:1.5}button{font-size:1rem;padding:.6rem 1.2rem;margin-right:.5rem}</style>
</head><body>
<h1>Allow ${name} to access your vault?</h1>
<p>${origin} Access will be sent to <strong>${escape(d.redirectHost)}</strong>.</p>
${loopback}
<p>Next you will sign in with GitHub. Only the authorized account can continue.</p>
<form method="post">
<input type="hidden" name="handle" value="${escape(handle)}">
<p><button name="decision" value="approve">Allow</button><button name="decision" value="deny">Deny</button></p>
</form>
</body></html>`;
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function randomVerifier(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Dopo il consenso: salva la richiesta (lato server) e manda il browser su GitHub. */
async function redirectToGitHub(
  oauth: OAuthHelpers,
  request: AuthRequest,
  env: Env,
  headers?: Headers,
): Promise<Response> {
  const verifier = randomVerifier();
  const upstream = await oauth.beginUpstream(request, { data: { verifier } satisfies UpstreamData, headers });
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set("client_id", env.GITHUB_OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", `${baseUrl(env)}${CALLBACK_PATH}`);
  url.searchParams.set("state", upstream.state);
  url.searchParams.set("code_challenge", await s256(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("allow_signup", "false");
  // Nessuno scope: basta l'identità pubblica (GET /user).
  upstream.headers.set("Location", url.toString());
  return new Response(null, { status: 302, headers: upstream.headers });
}

export function baseUrl(env: Env): string {
  return env.PUBLIC_BASE_URL.trim().replace(/\/+$/, "");
}

function rememberOptions(env: Env) {
  return { secret: env.COOKIE_ENCRYPTION_KEY };
}

/** GET/POST /authorize: consenso per client (protezione confused deputy), poi GitHub. */
export async function handleAuthorize(req: Request, env: Env, oauth: OAuthHelpers): Promise<Response> {
  try {
    if (req.method === "GET") {
      const request = await oauth.parseAuthRequest(req);
      if (await oauth.isConsentRemembered(req, request, rememberOptions(env))) {
        return await redirectToGitHub(oauth, request, env);
      }
      const details = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      consent.headers.set("Content-Type", "text/html; charset=utf-8");
      consent.headers.set("Cache-Control", "no-store");
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }
    if (req.method === "POST") {
      const form = await req.formData();
      const handle = String(form.get("handle") ?? "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(req, handle);
        log("consent_denied", 302);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(req, handle, { scope: [], remember: rememberOptions(env) });
      return await redirectToGitHub(oauth, approved.request, env, approved.headers);
    }
    return textResponse(405, "Method not allowed");
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      log("authorize_rejected", 400);
      return textResponse(400, "Richiesta di autorizzazione non valida o scaduta. Riprova dal client.");
    }
    throw error;
  }
}

/** Scambia il codice GitHub e legge il login. Il token utente resta in questa funzione. */
async function fetchGitHubLogin(code: string, verifier: string, env: Env, deps: AuthDeps): Promise<{ login: string; id: number } | null> {
  const tokenRes = await deps.fetch(GITHUB_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "second-brain-remote",
    },
    body: new URLSearchParams({
      client_id: env.GITHUB_OAUTH_CLIENT_ID,
      client_secret: env.GITHUB_OAUTH_CLIENT_SECRET,
      code,
      redirect_uri: `${baseUrl(env)}${CALLBACK_PATH}`,
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) return null;
  const tokenBody = (await tokenRes.json().catch(() => null)) as { access_token?: unknown } | null;
  const userToken = tokenBody?.access_token;
  if (typeof userToken !== "string" || userToken === "") return null;

  const userRes = await deps.fetch(GITHUB_USER_URL, {
    headers: {
      Authorization: `Bearer ${userToken}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "second-brain-remote",
    },
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json().catch(() => null)) as { login?: unknown; id?: unknown } | null;
  if (typeof user?.login !== "string" || typeof user.id !== "number" || !Number.isSafeInteger(user.id)) return null;
  return { login: user.login, id: user.id };
}

/** GET /callback: GitHub rimanda qui; solo l'account ammesso (login e id) completa l'autorizzazione. */
export async function handleCallback(
  req: Request,
  env: Env,
  cfg: Config,
  oauth: OAuthHelpers,
  deps: AuthDeps,
): Promise<Response> {
  if (req.method !== "GET") return textResponse(405, "Method not allowed");
  let resumed;
  try {
    // Lo state deve corrispondere al cookie legato al browser, una volta sola.
    resumed = await oauth.finishUpstream<UpstreamData>(req);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      log("callback_rejected", 400);
      return textResponse(400, "Accesso scaduto o non valido. Riprova dal client.");
    }
    throw error;
  }
  const { request, data, headers } = resumed;
  const params = new URL(req.url).searchParams;
  const code = params.get("code");
  if (params.get("error") || !code) {
    headers.set("Location", authorizationErrorRedirect(request, "access_denied"));
    log("github_denied", 302);
    return new Response(null, { status: 302, headers });
  }

  let user: { login: string; id: number } | null = null;
  try {
    user = await fetchGitHubLogin(code, data.verifier, env, deps);
  } catch {
    user = null;
  }
  if (!user) {
    log("github_login_failed", 502);
    return textResponse(502, "Accesso con GitHub non riuscito. Riprova.", headers);
  }
  if (!isAllowedUser(user.login, user.id, cfg)) {
    // Nessuna autorizzazione completata; il login non viene ripetuto nella risposta.
    log("login_not_allowed", 403);
    return textResponse(403, "Access denied: this GitHub account is not authorized.", headers);
  }

  const props: SessionProps = { login: user.login, id: user.id };
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: `github-${user.id}`,
    metadata: {},
    scope: [],
    props,
  });
  headers.set("Location", redirectTo);
  log("login_ok", 302);
  return new Response(null, { status: 302, headers });
}
