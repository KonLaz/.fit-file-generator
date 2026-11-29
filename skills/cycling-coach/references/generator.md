# Local FIT generator

Repository on Konstantin's Mac:
`/Users/konlaz/GitHub/demos/.fit-file-generator`

Requires Node.js 24 or later (native TypeScript support) and the repository's installed npm dependencies. If the repository moves, update this reference. The skill depends on this local checkout and does not bundle a second encoder. No Next.js server or public deployment is required.

Create the ignored `cycling-data/workouts/` directory when needed. Write the workout as JSON there, then run:

```bash
node /Users/konlaz/GitHub/demos/.fit-file-generator/scripts/export-workout.mts \
  /Users/konlaz/GitHub/demos/.fit-file-generator/cycling-data/workouts/session.json \
  /Users/konlaz/GitHub/demos/.fit-file-generator/cycling-data/workouts/session.fit \
  --ftp 250
```

The number 250 is an example, not Konstantin's FTP. Use his confirmed current FTP. The command resolves percentage targets into watts with the same rounding as the builder UI. It refuses percentage targets without `--ftp`. Absolute watt, heart-rate zone, and open targets do not require FTP. The device's HR-zone configuration determines zone boundaries.

Use the dated working FTP in the private profile; if it is provisional, say so. FTP is the scaling reference, not a demand to ride at FTP throughout the session. Both the FIT command and Wahoo mapper resolve percentage targets to rounded whole watts, so prescriptions remain absolute watt bands rather than depending on the device's current FTP setting. Neither command changes the Wahoo account's FTP.

The command validates the existing Workout model, encodes with `src/lib/fit-export.ts`, decodes for a structural verification, and saves only on success. It refuses to overwrite existing output; choose a new filename when revising a session. Success prints JSON containing `path`, `durationSec`, `stepCount`, `bytes`, and `verified: true`. Link `path` in the response. Structural verification does not prove compatibility with every device/firmware.

For paired FIT/Wahoo delivery, keep one canonical Workout JSON per session and check both outputs against it: step count, each duration, total duration and resolved watt bounds. Include every warmup, recovery and cooldown in the total. An expected total alone can hide a wrong individual step. Retain the Wahoo preview and the FTP basis with the weekly files; do not independently rewrite the two workout formats.

## JSON contract

```json
{
  "name": "Example endurance session",
  "sport": "cycling",
  "steps": [
    {"name": "Warmup", "durationSec": 600, "intensity": "warmup", "target": {"type": "power_pct_ftp", "low": 50, "high": 60}},
    {"name": "Steady", "durationSec": 1800, "intensity": "active", "target": {"type": "power_pct_ftp", "low": 60, "high": 70}},
    {"name": "Cooldown", "durationSec": 300, "intensity": "cooldown", "target": {"type": "power_pct_ftp", "low": 45, "high": 50}}
  ]
}
```

Targets are one of:

- `{"type":"power_pct_ftp","low":60,"high":70}`
- `{"type":"power_watts","low":150,"high":175}` — use whole watts.
- `{"type":"hr_zone","zone":2}` — integer zone 1–5.
- `{"type":"none"}`

Intensities: `warmup`, `active`, `recovery`, `cooldown`.
Durations: whole seconds, 1–21,600 per step; at most 43,200 total.
Names: nonblank and at most 120 characters each.
Steps: 1–250; expand interval repeats into individual steps.
Power bounds: positive, finite, low no greater than high. JSON input: at most 64 KiB.
There are no cadence, distance-duration, nested-repeat, or ramp fields. Use multiple time-based steps for a ramp and recheck total duration.

The browser export endpoint remains `POST /api/export-fit`; the local skill should use the command above.

For device transfer, consult the repository README and the rider's actual model. File generation alone does not sync to an ELEMNT or Garmin.
