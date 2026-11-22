import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { decodeFitSummary, encodeWorkoutToFit } from "../src/lib/fit-export.ts";
import { isWorkoutPayload, totalDurationSec, validateWorkout } from "../src/lib/workout-model.ts";

async function main() {
  const [inputPath, outputPath, ...options] = process.argv.slice(2);
  if (
    !inputPath || !outputPath || !outputPath.endsWith(".fit") ||
    (options.length !== 0 && (options.length !== 2 || options[0] !== "--ftp"))
  ) {
    throw new Error("Usage: node scripts/export-workout.mts workout.json output.fit [--ftp watts]");
  }

  const ftpWatts = options.length ? Number(options[1]) : undefined;
  if (ftpWatts !== undefined && (!Number.isFinite(ftpWatts) || ftpWatts <= 0)) {
    throw new Error("FTP must be a positive number of watts.");
  }

  const raw = await readFile(inputPath);
  if (raw.byteLength > 64 * 1024) {
    throw new Error("Workout JSON must be at most 64 KiB.");
  }
  const payload: unknown = JSON.parse(raw.toString("utf8"));
  if (!isWorkoutPayload(payload)) {
    throw new Error("Payload does not match Workout shape.");
  }
  const issues = validateWorkout(payload);
  if (issues.length) {
    throw new Error(issues.map(({ path, message }) => `${path}: ${message}`).join("\n"));
  }

  // Match the builder UI: resolve percentage targets against the rider's FTP.
  const workout = {
    ...payload,
    steps: payload.steps.map((step) => {
      if (step.target.type !== "power_pct_ftp") return step;
      if (ftpWatts === undefined) {
        throw new Error("Percentage targets require --ftp with the rider's current FTP in watts.");
      }
      return {
        ...step,
        target: {
          type: "power_watts" as const,
          low: Math.max(1, Math.round(step.target.low * ftpWatts / 100)),
          high: Math.max(1, Math.round(step.target.high * ftpWatts / 100)),
        },
      };
    }),
  };

  const bytes = encodeWorkoutToFit(workout);
  const summary = decodeFitSummary(bytes);
  if (
    summary.errorCount !== 0 || summary.fileIdCount !== 1 || summary.workoutCount !== 1 ||
    summary.workoutStepCount !== workout.steps.length ||
    summary.workoutStepWithDurationValueCount !== workout.steps.length ||
    summary.workoutStepWithTargetCount !== workout.steps.length
  ) {
    throw new Error("Generated FIT file failed decode verification; no file was saved.");
  }

  await writeFile(outputPath, bytes, { flag: "wx" });
  process.stdout.write(`${JSON.stringify({
    path: resolve(outputPath),
    name: workout.name,
    durationSec: totalDurationSec(workout),
    stepCount: workout.steps.length,
    bytes: bytes.byteLength,
    verified: true,
  })}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Workout export failed."}\n`);
  process.exitCode = 1;
});
