# Ride history connections

A local Wahoo OAuth, summary and scheduling client is included in the generator repository. Consult the private rider profile and dated verification notes for current account status; successful read access does not establish scheduling permission or BOLT sync. Discover any host-provided Strava tools when needed rather than assuming a plugin is installed.

## Strava

Use the official Strava MCP connector if it is supported by the host and connected to the rider's own account. Its documented endpoint is `https://mcp.strava.com/mcp`. Do not treat knowing the endpoint as an established connection. Strava's current setup guide lists Claude and Gemini; ChatGPT compatibility has not been established here. A Strava subscription and OAuth authorization are required.

Strava's API Policy section 5.3 bars using ordinary API data in AI context windows, including derived summaries, with an exception for official Strava MCP use under section 3.5. Do not build a REST/OAuth workaround or use a third-party scraper to feed the coach.

Sources:

- [Strava AI connection setup](https://support.strava.com/en-us/articles/15401531-how-do-i-connect-strava-to-an-ai-assistant)
- [Strava API Policy, sections 3.5 and 5.3](https://www.strava.com/legal/api_policy)

## Wahoo / ELEMNT

ELEMNT is Wahoo's device/app family, not a separate data provider. Wahoo Cloud API supports OAuth and workout access. Its detailed API reference says Sandbox applications can be tested immediately with lower throughput; Production applications require Wahoo review. Sandbox and Production are separate app registrations. An ordinary Wahoo account does not supply OAuth app credentials.

The included client uses PKCE. Read-only sign-in requests `user_read workouts_read`. Scheduling sign-in adds `plans_read plans_write workouts_write` with `--write`. `plans_read` allows reuse of an existing identical plan. Wahoo documents `user_read` as mandatory even for workout requests; the client does not retrieve the user profile. No client secret is needed for this public-app flow.

### Reuse an existing connection

Run the history command first when the private profile says the account is connected. A new chat does not require new OAuth. The helper reads and refreshes the local credential file without revealing it; do not inspect that file through the model or repeatedly request its tokens. Reauthorize only when access is missing, revoked, rejected or needs scopes that were not granted. The public Client ID and redirect URI are already available in the separate private `wahoo-app.json` when setup is needed.

Sandbox approval, successful token exchange, API read access, actual API writes and device sync are distinct states. The local Sandbox workflow has now been exercised through real writes; use the private profile for dated evidence and the rider's device confirmation. This does not establish Production approval or guarantee future access.

### One-time setup on this Mac

1. Open the [Wahoo developer applications page](https://developers.wahooligan.com/applications). Register an application for personal cycling coaching, initially Sandbox if appropriate. Describe the intended use accurately and follow Wahoo's approval requirements if the portal requires review.
2. Choose a unique app name (for example `konlaz-cycling-coach-2026`). Set **Confidential?** to **No** to enable PKCE. Wahoo's registration form requires HTTPS: set the redirect URI to exactly `https://fit-file-generator-klazarov.vercel.app/api/wahoo/callback`. The callback route must be deployed in that app before sign-in. Allow `user_read workouts_read` and, for scheduling, `plans_read plans_write workouts_write`.
3. Obtain the public Client ID. It is not a client secret. Run:

   If the ignored local `cycling-data/wahoo-app.json` exists, read its public app metadata to reuse the Client ID and registered redirect URI instead of asking again. This is separate from `wahoo-auth.json`, which contains secrets and must not be read into model context. Verify that the hosted callback is available before starting sign-in.

   ```bash
   node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-auth.mts YOUR_PUBLIC_APP_CLIENT_ID --write
   ```

4. Open the printed HTTPS authorization URL on this Mac. Let the rider sign in and authorize Wahoo directly; never ask for a password or token in chat. The hosted HTTPS route forwards the authorization result to the fixed local `http://127.0.0.1:43827/callback` listener. Register the HTTPS URL, not the local listener. PKCE verification and token exchange happen on the Mac. The hosted route has no token exchange or storage and sets no-store and no-referrer headers. The listener checks OAuth state and times out after five minutes. If running through an execution tool, keep the process/session alive and communicate while waiting. For another deployment, pass `--redirect-uri https://your-host/api/wahoo/callback`, matching the registered URL exactly. Never work around a certificate warning.
5. Verify access by running the history command below. Saved OAuth credentials alone do not prove ride access.

### Callback and login checks

- Vercel only hosts the HTTPS forwarding route. It needs no Wahoo Client ID, client secret, account token or PKCE verifier in its environment. App metadata and token exchange stay on the Mac.
- Opening the hosted `/api/wahoo/callback` without OAuth parameters should return HTTP 400 with `Invalid Wahoo authorization callback.` A 404 means the route is unavailable at that deployment; resolve that before starting sign-in. The local HTTP listener is not the URI registered with Wahoo.
- Keep the local sign-in process alive while the rider uses a normal browser on the same Mac. Its link is tied to that process's state/verifier and expires after five minutes. Start a fresh process/link after expiration; reusing an old link cannot complete the new session.
- `Authorization received` in the browser means the loopback listener received the result. Wait for successful token exchange in the command output, then test history access. The browser message alone does not prove credentials were saved.
- An `Unable to log in` message after credential entry occurred during initial setup. A fresh read-only flow succeeded, followed by full-scope reauthorization after the rider saved the scheduling scope settings. The root cause was not established. Use this as a diagnostic fallback, not a requirement to log in twice or proof that an unchecked default scope caused the failure. Check the actual error stage and requested scopes; never ask for passwords or the returned callback URL containing its code.
- Execution restrictions on DNS, network access or binding loopback ports are separate from Wahoo's Sandbox app mode. Use the execution tool's normal permission mechanism when needed; do not replace the registered HTTPS callback or bypass certificate warnings to work around runner restrictions.

### Read ride history

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-history.mts 28
```

The argument is a lookback in days, default 28, range 1–90. It retrieves up to ten pages and outputs only completed cycling summaries, with provider-reported duration, distance, ascent, power, normalized power, TSS, heart rate, cadence, work, and manual/edited flags. It excludes GPS, names, email, profile data, raw streams, download URLs, and planned-only workouts. Unknown metrics remain null. E-bike rides are included with their type ID and must be interpreted accordingly.

Check `coverageComplete`: false means pagination was capped and the window may be incomplete. Wahoo omits activities originating in third-party apps, so this source may not represent all training even when pagination is complete. Summary data cannot substantiate interval execution. Do not repeatedly retry permission or rate-limit errors.

### Read recorded laps and compare a session

The history command remains summary-only. For a selected completed ride, use:

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-activity.mts WORKOUT_ID \
  --workout /absolute/path/to/the/candidate-workout.json --ftp 250
```

The ID, input path and FTP above are placeholders; use the saved canonical plan and dated rider reference. Omit `--workout` and `--ftp` for recorded lap summaries alone. Select only rides needed for the review. The command uses the existing `workouts_read` connection to obtain an activity FIT link through `GET /v1/workouts/:id/workout_summary`, downloads only from Wahoo's HTTPS CDN without forwarding the bearer token, and decodes the bytes in memory. It does not upload anything, persist raw activity files, or output GPS, identifying fields, file URLs or raw samples. Downloads are bounded to 16 MiB and redirects are rejected. Never work around a rejected host by forwarding credentials elsewhere.

Output includes device-reported lap/session duration, power, HR and cadence where present, plus power/HR sample counts and per-lap unweighted sample-average power. Missing readings remain null; sample counts are not seconds or duration coverage. A caller-selected plan is compared only when lap/step counts agree and active durations match within five seconds, allowing an extended final lap whose duration is flagged. Treat this as supported candidate alignment, not proof of plan identity. Inspect all laps, duration flags and target comparisons before drawing conclusions. If alignment is unverified, inspect the actual lap summaries rather than inventing intervals. Manual/automatic laps need not match workout steps. Lap-average power in band does not establish time in target, absence of surges, cardiac drift or precise compliance. No time-in-zone, normalized power, TSS or readiness is derived from sample averages.

The official Wahoo documentation describes the FIT link under [Get a Workout Summary](https://cloud-api.wahooligan.com/#get-a-workout-summary). FIT lap/session and record messages are documented by [Garmin](https://developer.garmin.com/fit/file-types/activity). Recorded sensor availability must be checked on actual activities; a link alone does not prove intervals or HR were recorded.

Credentials stay in the repository's ignored `cycling-data/wahoo-auth.json`, with owner-only file permissions. Refresh is automatic immediately before a request when the token is expiring, and rotated tokens are saved. Avoid simultaneous history/scheduling commands that might race to refresh this shared file. Never read or display the credential file through the model. The scripts consume it directly and emit no credentials. To disconnect, revoke access through Wahoo's account/app settings and remove this local credential file; removing the file alone does not revoke remote access.

Before calling the live connection ready, complete OAuth and successfully retrieve history. Script checks with simulated API responses are not a live account test.

### Schedule a session for the BOLT

The cloud API uses a JSON plan library plus dated workout instances. A FIT activity upload is for completed rides and is not the planned-workout endpoint. The local command converts the existing Workout JSON to Wahoo plan JSON, resolving FTP percentages into the same whole-watt targets as the FIT export. HR zone numbers are rejected for cloud scheduling because they do not map directly to this plan format; use power or open targets.

The live plan validator requires a nonempty `header.description`, even though the published PDF labels it optional. The local mapper supplies it. Preserve this field when changing plan generation; field-level HTTP 422 messages are included in scheduling errors.

Preview without API access:

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-schedule.mts \
  /Users/konlaz/GitHub/demos/.fit-file-generator/cycling-data/workouts/session.json \
  --at 2026-11-24T18:30:00+01:00 --ftp 250
```

The date and FTP are examples. Use the rider's actual schedule and confirmed FTP; the timestamp must include a timezone offset or Z. Add `--publish` to execute an authorized scheduling request. This looks up an identical plan by a deterministic external ID, uploads it if absent, creates a workout referencing its plan ID, and verifies the date/plan through a read-back request. It requests no route, profile, email, or zone write permissions.

Each attempt creates a local receipt in `cycling-data/scheduled/`. Successful output has `status: verified`, `planId`, and `workoutId`. Existing, partial, and uncertain attempts are blocked from automatic repetition. A failure can still mean Wahoo accepted a write; inspect the receipt and account before retrying. Receipts are not credentials.

For a requested week, save the three kinds of evidence: local FIT/preview checks, API read-back receipts, and any later rider report of BOLT sync. Keep the plan IDs, workout IDs and receipt paths in the week's manifest. No additional account write is needed just to record a device confirmation.

### Rejections and duplicate protection

- A real first upload returned HTTP 422: `Plan validation error: field 'description' is missing`. The rejected receipt was kept, no matching remote plan was found, and adding `header.description` resolved the validation failure. The regression test exercises the outgoing plan contract; do not remove the field based on the PDF's optional label.
- On failure, stop the remaining batch. Inspect the receipt status and the matching remote plan/workout before retrying. `pending` does not prove nothing happened; `plan-ready` means a plan was saved; `created` means the workout was created before verification completed. Use known IDs when available.
- Correct the understood rejection and preserve its receipt. Only retry a known-safe step after remote state is established. Never remove a receipt simply to make `--publish` run again, blindly repeat an uncertain POST, or repeatedly submit an unchanged rejected payload.
- Plan identity is a hash of the plan content; scheduling receipts also depend on the scheduled timestamp. Editing targets, description or dates can produce a new identity, so the unchanged-input duplicate guard does not replace checking the existing manifest when revising a published session. Make the intended update deliberately rather than adding another calendar entry by accident.
- Authentication/permission failures, rate limits and plan validation failures are different problems. Use the response status and bounded field-validation message; do not respond to every HTTP 422 by asking the rider to reconnect or submit another developer application.

Wahoo documents that plans attached to workouts scheduled for today through the next six days appear in ELEMNT/the device. Later sessions can be scheduled but will not be visible immediately. On the BOLT, connect to Wi-Fi and sync Planned Workouts; menu wording varies by BOLT generation. Account scheduling and physical device sync are different verification steps. Existing read-only connections must be authorized again with `--write` to obtain scheduling scopes.

Sources:

- [Wahoo Cloud API and approval requirements](https://developers.wahooligan.com/cloud)
- [Wahoo Cloud API documentation](https://cloud-api.wahooligan.com/)
- [Wahoo plan JSON schema](https://cloud-api.wahooligan.com/docs/plan-json-format.pdf)
- [Planned workouts on ELEMNT/BOLT](https://support.wahoofitness.com/hc/en-us/articles/115001223770-Planned-Workouts-ELEMNT)

Konstantin chose connection-based analysis. File imports and manual exports are outside this version's analysis workflow.
