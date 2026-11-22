// OAuth codes are exchanged on the Mac; this HTTPS route only returns them to
// the fixed loopback listener. It never receives a token or the PKCE verifier.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const state = query.get("state");
  const code = query.get("code");
  const error = query.get("error");
  const headers = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  };
  if (!state || state.length > 256 || (!code && !error) || (code && code.length > 4096)) {
    return new Response("Invalid Wahoo authorization callback.", { status: 400, headers });
  }
  const callback = new URL("http://127.0.0.1:43827/callback");
  callback.searchParams.set("state", state);
  if (error) callback.searchParams.set("error", "access_denied");
  else callback.searchParams.set("code", code!);
  return new Response(null, { status: 303, headers: { ...headers, Location: callback.toString() } });
}
