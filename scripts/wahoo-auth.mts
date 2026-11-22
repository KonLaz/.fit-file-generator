import { createHash, randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const authDirectory = fileURLToPath(new URL("../cycling-data/", import.meta.url));
const authPath = fileURLToPath(new URL("../cycling-data/wahoo-auth.json", import.meta.url));
const localCallbackUri = "http://127.0.0.1:43827/callback";
const defaultRedirectUri = "https://fit-file-generator-klazarov.vercel.app/api/wahoo/callback";

type Auth = {
  clientId: string;
  verifier: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
};

async function saveAuth(auth: Auth) {
  await mkdir(authDirectory, { recursive: true, mode: 0o700 });
  const temporaryPath = `${authPath}.${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(auth), { mode: 0o600, flag: "wx" });
  await rename(temporaryPath, authPath);
}

async function exchangeToken(parameters: Record<string, string>, previous: Pick<Auth, "clientId" | "verifier">): Promise<Auth> {
  const response = await fetch("https://api.wahooligan.com/oauth/token", {
    method: "POST",
    body: new URLSearchParams({ client_id: previous.clientId, ...parameters }),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Wahoo token request failed (HTTP ${response.status}). Check app configuration and reconnect.`);
  const token = await response.json();
  const expiresIn = Number(token.expires_in);
  if (typeof token.access_token !== "string" || typeof token.refresh_token !== "string" || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error("Wahoo returned an unexpected token response.");
  }
  return {
    ...previous,
    accessToken: token.access_token,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + expiresIn * 1000,
  };
}

export async function getWahooAccessToken(): Promise<string> {
  let auth: Auth;
  try {
    auth = JSON.parse(await readFile(authPath, "utf8"));
  } catch {
    throw new Error("Wahoo is not connected. Run: node scripts/wahoo-auth.mts YOUR_PUBLIC_APP_CLIENT_ID");
  }
  if (!auth.clientId || !auth.verifier || !auth.accessToken || !auth.refreshToken || !Number.isFinite(auth.expiresAt)) {
    throw new Error("Wahoo credentials are incomplete. Reconnect using wahoo-auth.mts.");
  }
  if (auth.expiresAt <= Date.now() + 60_000) {
    auth = await exchangeToken({
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
      code_verifier: auth.verifier,
    }, auth);
    await saveAuth(auth);
  }
  return auth.accessToken;
}

async function connect(clientId: string, redirectUri: string, writeAccess: boolean) {
  const redirect = new URL(redirectUri);
  if (redirect.protocol !== "https:" || redirect.username || redirect.password || redirect.search || redirect.hash) {
    throw new Error("Wahoo requires a registered HTTPS redirect URI without credentials, query, or fragment.");
  }
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const authorizationUrl = new URL("https://api.wahooligan.com/oauth/authorize");
  authorizationUrl.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: writeAccess ? "user_read workouts_read plans_read plans_write workouts_write" : "user_read workouts_read",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();

  const code = await new Promise<string>((resolve, reject) => {
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", localCallbackUri);
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Content-Type", "text/plain; charset=utf-8");
      response.setHeader("Referrer-Policy", "no-referrer");
      if (url.pathname !== "/callback" || url.searchParams.get("state") !== state) {
        response.writeHead(400).end("Invalid authorization callback.");
        return;
      }
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.has("error")) {
        response.writeHead(400).end("Wahoo authorization was not completed.");
        finish(new Error("Wahoo authorization was declined or did not return a code."));
        return;
      }
      response.end("Authorization received. Return to your coach to finish connecting.");
      finish(undefined, code);
    });
    const timer = setTimeout(() => finish(new Error("Wahoo sign-in timed out after five minutes. Run the command again to retry.")), 300_000);
    function finish(error?: Error, code?: string) {
      clearTimeout(timer);
      server.close();
      if (error) reject(error);
      else resolve(code!);
    }
    server.once("error", (error) => finish(error));
    server.listen(43827, "127.0.0.1", () => {
      process.stdout.write(`Open this URL on this Mac to authorize ${writeAccess ? "ride analysis and workout scheduling" : "ride analysis"}:\n${authorizationUrl}\n`);
    });
  });
  const auth = await exchangeToken({
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  }, { clientId, verifier });
  await saveAuth(auth);
  process.stdout.write("Wahoo credentials saved locally. Run wahoo-history.mts to verify ride access.\n");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  async function main() {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: { "redirect-uri": { type: "string", default: defaultRedirectUri }, write: { type: "boolean", default: false } },
    });
    if (positionals.length !== 1) throw new Error("Usage: node scripts/wahoo-auth.mts CLIENT_ID [--write] [--redirect-uri https://your-host/api/wahoo/callback]");
    await connect(positionals[0], values["redirect-uri"], values.write);
  }
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : "Wahoo connection failed."}\n`);
    process.exitCode = 1;
  });
}
