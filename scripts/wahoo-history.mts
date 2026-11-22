import { getWahooAccessToken } from "./wahoo-auth.mts";

type Workout = {
  id: number;
  starts: string;
  workout_type_id: number;
  workout_summary: Record<string, unknown> | null;
};

const cyclingTypes = new Set([0, 11, 12, 13, 14, 15, 16, 21, 49, 61, 64, 68, 70]);

function metric(summary: Record<string, unknown>, key: string): number | null {
  const value = summary[key];
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

function summarize(workout: Workout) {
  const summary = workout.workout_summary!;
  return {
    id: workout.id,
    starts: workout.starts,
    workoutTypeId: workout.workout_type_id,
    activeDurationSec: metric(summary, "duration_active_accum"),
    totalDurationSec: metric(summary, "duration_total_accum"),
    distanceMeters: metric(summary, "distance_accum"),
    ascentMeters: metric(summary, "ascent_accum"),
    averagePowerWatts: metric(summary, "power_avg"),
    normalizedPowerWatts: metric(summary, "power_bike_np_last"),
    tss: metric(summary, "power_bike_tss_last"),
    averageHeartRateBpm: metric(summary, "heart_rate_avg"),
    averageCadenceRpm: metric(summary, "cadence_avg"),
    workJoules: metric(summary, "work_accum"),
    manual: typeof summary.manual === "boolean" ? summary.manual : null,
    edited: typeof summary.edited === "boolean" ? summary.edited : null,
  };
}

async function main() {
  const [daysText = "28", ...extra] = process.argv.slice(2);
  const days = Number(daysText);
  if (extra.length || !Number.isInteger(days) || days < 1 || days > 90) {
    throw new Error("Usage: node scripts/wahoo-history.mts [days: 1-90; default 28]");
  }
  const token = await getWahooAccessToken();
  const now = Date.now();
  const since = now - days * 86_400_000;
  const rides: ReturnType<typeof summarize>[] = [];
  let coverageComplete = false;
  // Ten bounded pages stay below Wahoo's documented 25-request sandbox burst limit.
  for (let page = 1; page <= 10; page++) {
    const url = new URL("https://api.wahooligan.com/v1/workouts");
    url.search = new URLSearchParams({ page: String(page), per_page: "30" }).toString();
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`Wahoo history request failed (HTTP ${response.status}). Check connection, read scopes, and account/app access.`);
    const body = await response.json();
    if (!Array.isArray(body.workouts) || !Number.isFinite(body.total)) {
      throw new Error("Wahoo returned an unexpected workout list.");
    }
    let reachedOlderWorkout = false;
    for (const workout of body.workouts as Workout[]) {
      const start = Date.parse(workout.starts);
      if (!Number.isFinite(start)) throw new Error("Wahoo returned a workout without a valid start date.");
      if (start < since) reachedOlderWorkout = true;
      if (start < since || start > now || !cyclingTypes.has(workout.workout_type_id) || !workout.workout_summary) continue;
      const ride = summarize(workout);
      if ((ride.activeDurationSec ?? ride.totalDurationSec ?? 0) > 0) rides.push(ride);
    }
    if (reachedOlderWorkout || body.workouts.length === 0 || page * 30 >= body.total) {
      coverageComplete = true;
      break;
    }
  }
  process.stdout.write(`${JSON.stringify({
    source: "Wahoo Cloud API",
    retrievedAt: new Date(now).toISOString(),
    since: new Date(since).toISOString(),
    coverageComplete,
    limitations: [
      "Wahoo excludes completed workouts originating in third-party applications.",
      "Summary metrics are provider-reported; no interval-level sensor streams were retrieved.",
      ...(!coverageComplete ? ["Pagination limit reached: requested history may be incomplete."] : []),
    ],
    rides,
  }, null, 2)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Wahoo history retrieval failed."}\n`);
  process.exitCode = 1;
});
