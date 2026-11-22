# Ride history connections

Checked 2026-11-13. No Strava, Wahoo, or ELEMNT plugin was returned by the plugin directory search in the authoring session. A local Wahoo OAuth/summary client is included in the generator repository, but no account has been connected or verified. Check actual available tools again when the skill runs; this note is not evidence of current availability.

## Strava

Use the official Strava MCP connector if it is supported by the host and connected to the rider's own account. Its documented endpoint is `https://mcp.strava.com/mcp`. Do not treat knowing the endpoint as an established connection. Strava's current setup guide lists Claude and Gemini; ChatGPT compatibility has not been established here. A Strava subscription and OAuth authorization are required.

Strava's API Policy section 5.3 bars using ordinary API data in AI context windows, including derived summaries, with an exception for official Strava MCP use under section 3.5. Do not build a REST/OAuth workaround or use a third-party scraper to feed the coach.

Sources:

- [Strava AI connection setup](https://support.strava.com/en-us/articles/15401531-how-do-i-connect-strava-to-an-ai-assistant)
- [Strava API Policy, sections 3.5 and 5.3](https://www.strava.com/legal/api_policy)

## Wahoo / ELEMNT

ELEMNT is Wahoo's device/app family, not a separate data provider. Wahoo Cloud API supports OAuth and workout access. Its detailed API reference says Sandbox applications can be tested immediately with lower throughput; Production applications require Wahoo review. Sandbox and Production are separate app registrations. An ordinary Wahoo account does not supply OAuth app credentials.

The included client uses PKCE. Read-only sign-in requests `user_read workouts_read`. Scheduling sign-in adds `plans_read plans_write workouts_write` with `--write`. `plans_read` allows reuse of an existing identical plan. Wahoo documents `user_read` as mandatory even for workout requests; the client does not retrieve the user profile. No client secret is needed for this public-app flow.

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

### Read ride history

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-history.mts 28
```

The argument is a lookback in days, default 28, range 1–90. It retrieves up to ten pages and outputs only completed cycling summaries, with provider-reported duration, distance, ascent, power, normalized power, TSS, heart rate, cadence, work, and manual/edited flags. It excludes GPS, names, email, profile data, raw streams, download URLs, and planned-only workouts. Unknown metrics remain null. E-bike rides are included with their type ID and must be interpreted accordingly.

Check `coverageComplete`: false means pagination was capped and the window may be incomplete. Wahoo omits activities originating in third-party apps, so this source may not represent all training even when pagination is complete. Summary data cannot substantiate interval execution. Do not repeatedly retry permission or rate-limit errors.

Credentials stay in the repository's ignored `cycling-data/wahoo-auth.json`, with owner-only file permissions. Refresh is automatic immediately before a history request when the token is expiring, and rotated tokens are saved. Do not run simultaneous history commands. Never read or display this credential file through the model. The history script consumes it directly and emits no credentials. To disconnect, revoke access through Wahoo's account/app settings and remove this local credential file; removing the file alone does not revoke remote access.

Before calling the live connection ready, complete OAuth and successfully retrieve history. Script checks with simulated API responses are not a live account test.

### Schedule a session for the BOLT

The cloud API uses a JSON plan library plus dated workout instances. A FIT activity upload is for completed rides and is not the planned-workout endpoint. The local command converts the existing Workout JSON to Wahoo plan JSON, resolving FTP percentages into the same whole-watt targets as the FIT export. HR zone numbers are rejected for cloud scheduling because they do not map directly to this plan format; use power or open targets.

Preview without API access:

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/wahoo-schedule.mts \
  /Users/konlaz/GitHub/demos/.fit-file-generator/cycling-data/workouts/session.json \
  --at 2026-11-14T08:00:00-06:00 --ftp 250
```

The date and FTP are examples. Use the rider's actual schedule and confirmed FTP; the timestamp must include a timezone offset or Z. Add `--publish` to execute an authorized scheduling request. This looks up an identical plan by a deterministic external ID, uploads it if absent, creates a workout referencing its plan ID, and verifies the date/plan through a read-back request. It requests no route, profile, email, or zone write permissions.

Each attempt creates a local receipt in `cycling-data/scheduled/`. Successful output has `status: verified`, `planId`, and `workoutId`. Existing, partial, and uncertain attempts are blocked from automatic repetition. A failure can still mean Wahoo accepted a write; inspect the receipt and account before retrying. Receipts are not credentials.

Wahoo documents that plans attached to workouts scheduled for today through the next six days appear in ELEMNT/the device. Later sessions can be scheduled but will not be visible immediately. On the BOLT, connect to Wi-Fi and sync Planned Workouts; menu wording varies by BOLT generation. Account scheduling and physical device sync are different verification steps. Existing read-only connections must be authorized again with `--write` to obtain scheduling scopes.

Sources:

- [Wahoo Cloud API and approval requirements](https://developers.wahooligan.com/cloud)
- [Wahoo Cloud API documentation](https://cloud-api.wahooligan.com/)
- [Wahoo plan JSON schema](https://cloud-api.wahooligan.com/docs/plan-json-format.pdf)
- [Planned workouts on ELEMNT/BOLT](https://support.wahoofitness.com/hc/en-us/articles/115001223770-Planned-Workouts-ELEMNT)

Konstantin chose connection-based analysis. File imports and manual exports are outside this version's analysis workflow.
