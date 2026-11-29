import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Encoder, Profile } from "@garmin/fitsdk";
import { summarizeFitActivity } from "../src/lib/fit-activity.ts";
import type { Workout } from "../src/lib/workout-model.ts";

const repository = fileURLToPath(new URL("../", import.meta.url));
const workout: Workout = {
  name: "Controlled intervals", sport: "cycling", steps: [
    { name: "Effort", durationSec: 5, intensity: "active", target: { type: "power_pct_ftp", low: 80, high: 88 } },
    { name: "Cooldown", durationSec: 5, intensity: "cooldown", target: { type: "power_watts", low: 100, high: 150 } },
  ],
};

function activity(options: { sport?: string; secondSession?: boolean; firstDuration?: number; lastDuration?: number } = {}) {
  const encoder = new Encoder();
  const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, seconds));
  encoder.onMesg(Profile.MesgNum.FILE_ID, { type: "activity", manufacturer: "development", product: 0, timeCreated: at(0) });
  for (const [second, power] of [[0, 200], [1, 0], [2, null], [3, 220], [4, null], [5, 140]]) {
    encoder.onMesg(Profile.MesgNum.RECORD, {
      timestamp: at(second!), positionLat: 123456789, positionLong: 234567890,
      ...(power === null ? {} : { power }), cadence: 90,
    });
  }
  encoder.onMesg(Profile.MesgNum.LAP, {
    startTime: at(0), timestamp: at(5), totalTimerTime: options.firstDuration ?? 5,
    totalElapsedTime: 5, avgPower: 210, avgCadence: 90, lapTrigger: "manual",
  });
  encoder.onMesg(Profile.MesgNum.LAP, {
    startTime: at(5), timestamp: at(10), totalTimerTime: options.lastDuration ?? 5, totalElapsedTime: 5,
  });
  const session = { sport: options.sport ?? "cycling", startTime: at(0), timestamp: at(10), totalTimerTime: 10, totalElapsedTime: 10 };
  encoder.onMesg(Profile.MesgNum.SESSION, session);
  if (options.secondSession) encoder.onMesg(Profile.MesgNum.SESSION, session);
  encoder.onMesg(Profile.MesgNum.ACTIVITY, { timestamp: at(10), totalTimerTime: 10, numSessions: options.secondSession ? 2 : 1 });
  return encoder.close();
}

test("FIT review preserves missing sensors and real zero watts, compares lap averages, and excludes GPS/raw records", () => {
  const result = summarizeFitActivity(activity(), workout, 250);
  assert.equal(result.laps.length, 2);
  assert.equal(result.laps[0].averagePowerWatts, 210);
  assert.equal(result.laps[0].powerSampleCount, 3);
  assert.equal(result.laps[0].recordCount, 5);
  assert.equal(result.laps[0].sampleAveragePowerWatts, 140); // Includes true zero, excludes two unknowns.
  assert.equal(result.laps[1].averagePowerWatts, null);
  assert.equal(result.averageHeartRateBpm, null);
  assert.equal(result.heartRateSampleCount, 0);
  assert.equal(result.comparison?.alignment, "lap-order-and-duration-match");
  assert.deepEqual(result.comparison?.steps[0].targetWatts, { low: 200, high: 220 });
  assert.equal(result.comparison?.steps[0].averagePowerInTarget, true);
  assert.equal(result.comparison?.steps[1].averagePowerInTarget, null);
  const serialized = JSON.stringify(result);
  for (const privateField of ["positionLat", "positionLong", "123456789", '"timestamp"', '"records"']) {
    assert.equal(serialized.includes(privateField), false);
  }
});

test("comparison refuses unsupported lap alignment, and flags an extended final lap without inventing cooldown compliance", () => {
  assert.equal(summarizeFitActivity(activity({ firstDuration: 20 }), workout, 250).comparison?.alignment, "unverified");
  assert.deepEqual(summarizeFitActivity(activity(), { ...workout, steps: [workout.steps[0]] }, 250).comparison?.steps, []);
  const extended = summarizeFitActivity(activity({ lastDuration: 25 }), workout, 250);
  assert.equal(extended.comparison?.alignment, "lap-order-and-duration-match");
  assert.equal(extended.comparison?.steps[1].durationWithinTolerance, false);
  assert.equal(extended.comparison?.steps[1].recordedDurationSec, 25);
  assert.throws(() => summarizeFitActivity(activity(), workout), /require --ftp/);
});

test("review rejects corrupt, non-cycling and multi-session FIT activities", () => {
  const corrupt = activity().slice();
  corrupt[corrupt.length - 1] ^= 0xff;
  assert.throws(() => summarizeFitActivity(corrupt), /intact FIT/);
  assert.throws(() => summarizeFitActivity(activity({ sport: "running" })), /single-session cycling/);
  assert.throws(() => summarizeFitActivity(activity({ secondSession: true })), /single-session cycling/);
});

for (const scenario of ["success", "untrusted-url", "oversized-stream", "missing-file", "forbidden"]) {
  test(`read-only activity CLI: ${scenario}`, () => {
    const directory = mkdtempSync(join(tmpdir(), "wahoo-activity-test-"));
    try {
      for (const subdir of ["scripts", "src/lib"]) mkdirSync(join(directory, subdir), { recursive: true });
      for (const file of ["scripts/wahoo-activity.mts", "src/lib/fit-activity.ts", "src/lib/workout-model.ts"]) {
        copyFileSync(join(repository, file), join(directory, file));
      }
      symlinkSync(join(repository, "node_modules"), join(directory, "node_modules"), "dir");
      writeFileSync(join(directory, "scripts/wahoo-auth.mts"), "export async function getWahooAccessToken() { return 'test-bearer'; }\n");
      writeFileSync(join(directory, "workout.json"), JSON.stringify(workout));
      const mock = join(directory, "mock.mjs");
      writeFileSync(mock, `import assert from 'node:assert/strict';
let calls = 0;
globalThis.fetch = async (url, options) => {
 calls++;
 assert.equal(options.redirect, 'error');
 if (calls === 1) {
  assert.equal(String(url), 'https://api.wahooligan.com/v1/workouts/123/workout_summary');
  assert.equal(options.headers.Authorization, 'Bearer test-bearer');
  if (${JSON.stringify(scenario)} === 'forbidden') return new Response('', {status:403});
  if (${JSON.stringify(scenario)} === 'missing-file') return Response.json({file:{url:null}});
  return Response.json({file:{url:${JSON.stringify(scenario === "untrusted-url" ? "https://untrusted.example/private.fit?secret=hidden" : "https://cdn.wahooligan.com/private.fit?secret=hidden")}}});
 }
 assert.equal(calls, 2, 'No retries or extra API calls');
 assert.equal(${JSON.stringify(scenario === "success" || scenario === "oversized-stream")}, true, 'Rejected files must not be fetched');
 assert.equal(options.headers, undefined, 'Never send OAuth credentials to CDN');
 if (${JSON.stringify(scenario)} === 'oversized-stream') return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(16*1024*1024+1));c.close();}}));
 return new Response(Buffer.from('${Buffer.from(activity()).toString("base64")}', 'base64'));
};`);
      const result = spawnSync(process.execPath, ["--import", mock, join(directory, "scripts/wahoo-activity.mts"), "123", "--workout", join(directory, "workout.json"), "--ftp", "250"], { encoding: "utf8" });
      assert.equal(result.status, scenario === "success" ? 0 : 1, result.stderr);
      assert.equal((result.stdout + result.stderr).includes("secret=hidden"), false);
      assert.equal((result.stdout + result.stderr).includes("test-bearer"), false);
      if (scenario === "success") {
        const summary = JSON.parse(result.stdout);
        assert.equal(summary.workoutId, 123);
        assert.equal(summary.comparison.steps[0].averagePowerInTarget, true);
      } else {
        assert.match(result.stderr, /unexpected URL|16 MiB|no recorded activity|HTTP 403/);
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
