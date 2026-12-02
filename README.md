# Wahoo Workout Builder

A structured cycling workout builder that exports `.fit` files for Wahoo and Garmin devices.

## What this project does

- Set FTP once and build interval workouts quickly.
- Start from prefilled workouts (threshold, sprint, endurance, recovery).
- Add/edit/reorder steps with targets and intensity.
- Preview workout profile and estimated TSS.
- Export a validated `.fit` workout file from a server-side route.

## Tech stack

- Next.js 16 + React 19 + TypeScript
- Tailwind CSS 4
- `@garmin/fitsdk` for FIT encoding/decoding

## Project layout

- `src/app/page.tsx` - thin app entrypoint
- `src/features/workout-builder/` - feature module (UI, hook, constants, logic, types)
- `src/lib/workout-model.ts` - shared domain model + validation
- `src/lib/fit-export.ts` - FIT message mapping/encoding
- `src/app/api/export-fit/route.ts` - export endpoint (`POST /api/export-fit`)

## Run locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

## How to use

1. Enter your FTP.
2. Choose a prefilled workout or build one step-by-step.
3. Validate/edit intervals and targets.
4. Click **Export .FIT** to download the file.

## Import `.fit` into your bike computer

### Wahoo

- Export from the app.
- Connect your Wahoo via USB.
- Copy the `.fit` file to the device `plans` folder.

#### macOS

- If the device is not visible in Finder, use an MTP tool like Android File Transfer (or OpenMTP).
- Open device storage and copy to `plans`.

#### Windows

- Open File Explorer.
- Open the device storage, then `plans`.
- Paste the `.fit` file and safely eject.

### Garmin

- Export from the app.
- Connect your Garmin via USB.
- Copy the `.fit` file to `Garmin/NewFiles` (common on Edge devices).
- Safely disconnect; the device imports it on restart/sync.

#### macOS

- If storage is not visible in Finder, use Android File Transfer (or OpenMTP).
- Copy into `Garmin/NewFiles`.

#### Windows

- In File Explorer, open device storage.
- Go to `Garmin/NewFiles` and paste the file.

Note: exact folder behavior can vary by device model and firmware.

## Scripts

- `npm run dev` - start local development server
- `npm run lint` - run lint checks
- `npm run build` - production build verification
- `npm run export:fit -- workout.json output.fit --ftp 250` - generate and decode-check a FIT workout without starting the website (Node.js 24+)
- `npm run test:wahoo` - test OAuth, callback forwarding, plan mapping and scheduling with simulated provider responses
- `node scripts/wahoo-activity.mts WORKOUT_ID --workout planned.json --ftp 250` - review recorded cycling laps against an explicitly selected plan (example FTP only)

## Local cycling coach skill

The skill source lives in `skills/cycling-coach/`. It coaches from confirmed rider context, uses a supported connection for completed-ride analysis, and generates files with the same workout model and Garmin encoder as the website. It depends on this checkout and its installed npm dependencies. It locates the checkout from the skill's real directory, following installation symlinks, and runs commands from the repository root.

For discovery outside this project, install or symlink that skill directory into your local skill directory. In ChatGPT Work select `@cycling-coach`; in Codex use `$cycling-coach`. If it does not appear, restart the app. Use a local task with access to this checkout.

Example: "Use the cycling coach to review my last four weeks and create my next workout as a FIT file." The coach will ask for missing FTP, goals, availability, and recovery context. It will explain when ride history is not yet connected.

Wahoo/ELEMNT access uses the local PKCE OAuth scripts. Wahoo requires an HTTPS redirect URI: deploy this app's `/api/wahoo/callback` route, then register `https://fit-file-generator-klazarov.vercel.app/api/wahoo/callback` in the Wahoo developer app. The hosted route forwards the authorization result to the fixed local listener; token exchange remains on the Mac. Keep **Confidential?** set to **No** for PKCE and choose a unique app name.

For ride analysis allow `user_read workouts_read`. To schedule workouts also allow `plans_read plans_write workouts_write`, then sign in using `--write`:

```bash
node scripts/wahoo-auth.mts YOUR_PUBLIC_APP_CLIENT_ID --write
node scripts/wahoo-history.mts 28
```

Omit `--write` for read-only access. Override the deployment with `--redirect-uri https://your-host/api/wahoo/callback` when needed. The URI must match the registered URL exactly.

For interval reviews, use an ID from the history command with `scripts/wahoo-activity.mts`. It retrieves that ride's activity FIT through the official Wahoo API, decodes it in memory with the existing Garmin SDK, and outputs selected lap/session metrics and power-sample availability. Add `--workout path/to/planned.json --ftp WATTS` to compare lap-average power with a candidate plan. The same read scopes suffice; no website deployment or new sign-in is normally needed. Download URLs, GPS, identity fields and raw samples are excluded from the output, and activity files are not saved.

Comparison requires the same number of laps and planned steps, with active durations within five seconds (an extended final lap is reported separately). This supports reviewing structured rides but does not prove plan identity: manual/automatic laps may not correspond to intervals. Unmatched rides retain their recorded lap summaries without invented step alignment. Target checks concern lap-average power, not time in zone or sample-by-sample compliance. Missing sensors remain unknown.

To preview a scheduled session, then publish it when requested:

```bash
node scripts/wahoo-schedule.mts workout.json --at 2026-11-14T08:00:00-06:00 --ftp 250
node scripts/wahoo-schedule.mts workout.json --at 2026-11-14T08:00:00-06:00 --ftp 250 --publish
```

Cloud scheduling uses Wahoo plan JSON derived from the same workout model as the FIT export. It creates/reuses a plan, schedules a workout referencing it, and verifies the write. A local receipt blocks duplicate or uncertain retries. Power/open targets are supported; HR-zone targets must be changed before cloud scheduling. Wahoo documents visibility on the BOLT for today through the next six days; sync Planned Workouts on the device after scheduling. Live device sync is not verified by an API success.

See `skills/cycling-coach/references/connections.md` for setup requirements and data coverage limitations. Live account access must be verified after sign-in; no credentials ship with the project. Strava analysis requires its official supported MCP connection, which is not configured here.

Private profiles, reviews, credentials, and generated files belong under the ignored `cycling-data/` directory. The history command outputs selected ride summaries without GPS or identity fields. FIT generation alone does not upload or sync a workout; Wahoo publishing is a separate requested action.

## Local docs

Detailed planning/security docs are in `docs/` locally.

Important: `/docs` is intentionally listed in `.gitignore`, so files in that folder are local-only by default.
