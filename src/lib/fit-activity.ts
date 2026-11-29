import { Decoder, Stream } from "@garmin/fitsdk";

import { totalDurationSec, type Workout } from "./workout-model.ts";

type Message = Record<string, unknown>;

function metric(message: Message, key: string): number | null {
  const value = message[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function time(value: unknown): number | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value.getTime() : null;
}

function average(values: number[]): number | null {
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : null;
}

/** Decode in memory and return only coaching metrics, never GPS or raw records. */
export function summarizeFitActivity(bytes: Uint8Array, workout?: Workout, ftpWatts?: number) {
  if (ftpWatts !== undefined && (!Number.isFinite(ftpWatts) || ftpWatts <= 0)) {
    throw new Error("FTP must be a positive number of watts.");
  }
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  if (!decoder.isFIT() || !decoder.checkIntegrity()) throw new Error("Activity is not an intact FIT file.");
  const { messages, errors } = decoder.read();
  if (errors.length) throw new Error("Activity FIT could not be decoded without errors.");
  if (messages.fileIdMesgs?.[0]?.type !== "activity") throw new Error("Expected a recorded FIT activity, not a planned workout.");
  const sessions = messages.sessionMesgs ?? [];
  if (sessions.length !== 1 || sessions[0].sport !== "cycling") {
    throw new Error("Interval review requires a single-session cycling activity.");
  }
  const session = sessions[0];
  const start = time(session.startTime);
  const records = messages.recordMesgs ?? [];
  const sourceLaps = messages.lapMesgs ?? [];
  const laps = sourceLaps.map((lap, index) => {
    const from = time(lap.startTime);
    const until = time(lap.timestamp);
    const windowKnown = from !== null && until !== null && until > from;
    const samples = windowKnown ? records.filter((record) => {
      const at = time(record.timestamp);
      return at !== null && at >= from && at < until;
    }) : [];
    const powers = samples.map((record) => metric(record, "power")).filter((value) => value !== null);
    return {
      index,
      startOffsetSec: start !== null && from !== null ? (from - start) / 1000 : null,
      activeDurationSec: metric(lap, "totalTimerTime"),
      elapsedDurationSec: metric(lap, "totalElapsedTime"),
      averagePowerWatts: metric(lap, "avgPower"),
      maximumPowerWatts: metric(lap, "maxPower"),
      averageHeartRateBpm: metric(lap, "avgHeartRate"),
      averageCadenceRpm: metric(lap, "avgCadence"),
      trigger: typeof lap.lapTrigger === "string" ? lap.lapTrigger : null,
      workoutStepIndex: metric(lap, "wktStepIndex"),
      recordWindowKnown: windowKnown,
      recordCount: samples.length,
      powerSampleCount: powers.length,
      sampleAveragePowerWatts: average(powers),
    };
  });

  // Only compare an explicitly selected plan when lap order/durations support it.
  // The final lap may contain extra riding; report its actual duration separately.
  const aligned = workout !== undefined && laps.length === workout.steps.length && laps.every((lap, index) => {
    const expected = workout.steps[index].durationSec;
    return lap.activeDurationSec !== null && (Math.abs(lap.activeDurationSec - expected) <= 5 ||
      (index === laps.length - 1 && lap.activeDurationSec >= expected));
  });
  const comparison = workout === undefined ? null : {
    workoutName: workout.name,
    plannedDurationSec: totalDurationSec(workout),
    alignment: aligned ? "lap-order-and-duration-match" : "unverified",
    alignmentNote: "Caller-selected workout; requires equal lap/step counts and durations within 5 seconds, allowing an extended final lap. This does not prove plan identity.",
    steps: aligned ? workout.steps.map((step, index) => {
      const lap = laps[index];
      let target: { low: number; high: number } | null = null;
      if (step.target.type === "power_watts") target = { low: step.target.low, high: step.target.high };
      if (step.target.type === "power_pct_ftp") {
        if (ftpWatts === undefined) throw new Error("Percentage targets require --ftp with the dated rider reference.");
        target = {
          low: Math.max(1, Math.round(step.target.low * ftpWatts / 100)),
          high: Math.max(1, Math.round(step.target.high * ftpWatts / 100)),
        };
      }
      return {
        index,
        name: step.name,
        intensity: step.intensity,
        plannedDurationSec: step.durationSec,
        recordedDurationSec: lap.activeDurationSec,
        durationWithinTolerance: lap.activeDurationSec !== null && Math.abs(lap.activeDurationSec - step.durationSec) <= 5,
        targetWatts: target,
        recordedAveragePowerWatts: lap.averagePowerWatts,
        averagePowerInTarget: target !== null && lap.averagePowerWatts !== null
          ? lap.averagePowerWatts >= target.low && lap.averagePowerWatts <= target.high : null,
      };
    }) : [],
  };

  return {
    source: "Wahoo-recorded FIT activity; lap/session metrics are device-reported",
    activeDurationSec: metric(session, "totalTimerTime"),
    elapsedDurationSec: metric(session, "totalElapsedTime"),
    averagePowerWatts: metric(session, "avgPower"),
    averageHeartRateBpm: metric(session, "avgHeartRate"),
    recordCount: records.length,
    powerSampleCount: records.filter((record) => metric(record, "power") !== null).length,
    heartRateSampleCount: records.filter((record) => metric(record, "heartRate") !== null).length,
    laps,
    comparison,
    limitations: [
      "Recorded laps can be manual or automatic and do not necessarily identify workout intervals.",
      "Target comparisons use lap-average power, not time in target or second-by-second compliance.",
      "Sample averages are unweighted record averages, not normalized power or time-weighted averages; irregular sampling and pauses can affect them.",
      "Missing metrics remain null; no missing samples are filled with zero.",
      "GPS, identity fields, raw records and file URLs are excluded; activity bytes are not saved.",
    ],
  };
}
