import { totalDurationSec, type Intensity, type Workout } from "./workout-model.ts";

const intensities: Record<Intensity, string> = {
  warmup: "wu", active: "active", recovery: "recover", cooldown: "cd",
};

export function toWahooPlan(workout: Workout, ftpWatts?: number) {
  if (ftpWatts !== undefined && (!Number.isFinite(ftpWatts) || ftpWatts <= 0)) {
    throw new Error("FTP must be a positive number of watts.");
  }
  return {
    header: {
      name: workout.name,
      description: `Structured cycling session: ${workout.name}.`,
      version: "1.0.0",
      duration_s: totalDurationSec(workout),
      workout_type_family: 0,
      workout_type_location: 1,
    },
    intervals: workout.steps.map((step) => {
      if (step.target.type === "hr_zone") {
        throw new Error("Wahoo plan JSON does not accept HR zone numbers. Use power or open targets for cloud scheduling.");
      }
      let targets: { type: string; low: number; high: number }[] = [];
      if (step.target.type === "power_watts") {
        targets = [{ type: "watts", low: step.target.low, high: step.target.high }];
      } else if (step.target.type === "power_pct_ftp") {
        if (ftpWatts === undefined) throw new Error("Percentage targets require --ftp with the rider's current FTP in watts.");
        targets = [{
          type: "watts",
          low: Math.max(1, Math.round(step.target.low * ftpWatts / 100)),
          high: Math.max(1, Math.round(step.target.high * ftpWatts / 100)),
        }];
      }
      return {
        name: step.name,
        exit_trigger_type: "time",
        exit_trigger_value: step.durationSec,
        intensity_type: intensities[step.intensity],
        targets,
      };
    }),
  };
}
