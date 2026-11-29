import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { summarizeFitActivity } from "../src/lib/fit-activity.ts";
import { isWorkoutPayload, validateWorkout, type Workout } from "../src/lib/workout-model.ts";
import { getWahooAccessToken } from "./wahoo-auth.mts";

const maximumBytes = 16 * 1024 * 1024;

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { workout: { type: "string" }, ftp: { type: "string" } },
  });
  const id = Number(positionals[0]);
  if (positionals.length !== 1 || !Number.isSafeInteger(id) || id <= 0) {
    throw new Error("Usage: node scripts/wahoo-activity.mts WORKOUT_ID [--workout planned.json] [--ftp watts]");
  }
  const ftp = values.ftp === undefined ? undefined : Number(values.ftp);
  if (ftp !== undefined && (!Number.isFinite(ftp) || ftp <= 0)) throw new Error("FTP must be positive watts.");
  let workout: Workout | undefined;
  if (values.workout) {
    const raw = await readFile(values.workout);
    if (raw.byteLength > 64 * 1024) throw new Error("Workout JSON must be at most 64 KiB.");
    const payload: unknown = JSON.parse(raw.toString("utf8"));
    if (!isWorkoutPayload(payload)) throw new Error("Invalid planned workout JSON.");
    const issues = validateWorkout(payload);
    if (issues.length) throw new Error("Planned workout failed validation.");
    if (ftp === undefined && payload.steps.some((step) => step.target.type === "power_pct_ftp")) {
      throw new Error("Percentage targets require --ftp with the dated rider reference.");
    }
    workout = payload;
  }

  const token = await getWahooAccessToken();
  const response = await fetch(`https://api.wahooligan.com/v1/workouts/${id}/workout_summary`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    signal: AbortSignal.timeout(30_000), redirect: "error",
  });
  if (!response.ok) throw new Error(`Wahoo summary request failed (HTTP ${response.status}); no retry made.`);
  const summary = await response.json();
  if (typeof summary?.file?.url !== "string" || !summary.file.url) {
    throw new Error("Wahoo has no recorded activity file for this workout.");
  }
  let url: URL;
  try { url = new URL(summary.file.url); } catch { throw new Error("Wahoo returned an invalid activity-file URL."); }
  if (url.protocol !== "https:" || url.hostname !== "cdn.wahooligan.com" || url.port || url.username || url.password) {
    throw new Error("Activity download requires Wahoo's HTTPS CDN; unexpected URL rejected.");
  }
  // Never forward the OAuth bearer token to a file/CDN host or follow redirects.
  const file = await fetch(url, { signal: AbortSignal.timeout(30_000), redirect: "error" });
  if (!file.ok) throw new Error(`Wahoo activity download failed (HTTP ${file.status}).`);
  if (Number(file.headers.get("content-length")) > maximumBytes) {
    await file.body?.cancel();
    throw new Error("Activity FIT exceeds the 16 MiB limit.");
  }
  if (!file.body) throw new Error("Wahoo returned an empty activity download.");
  const reader = file.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel();
        throw new Error("Activity FIT exceeds the 16 MiB limit.");
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const activity = summarizeFitActivity(Buffer.concat(chunks, size), workout, ftp);
  process.stdout.write(`${JSON.stringify({
    workoutId: id, retrievedAt: new Date().toISOString(), ftpWatts: ftp ?? null, ...activity,
  }, null, 2)}\n`);
}

main().catch((error: unknown) => {
  // Network errors may embed private signed URLs; only expose the generic message.
  const message = error instanceof TypeError ? "Wahoo activity request or decoding failed." :
    error instanceof Error ? error.message : "Wahoo activity review failed.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
