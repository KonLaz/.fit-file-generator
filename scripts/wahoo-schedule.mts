import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { toWahooPlan } from "../src/lib/wahoo-plan.ts";
import { isWorkoutPayload, totalDurationSec, validateWorkout } from "../src/lib/workout-model.ts";
import { getWahooAccessToken } from "./wahoo-auth.mts";

async function wahooRequest(path: string, token: string, parameters?: Record<string, string>) {
  const response = await fetch(`https://api.wahooligan.com/v1/${path}`, {
    method: parameters ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    ...(parameters ? { body: new URLSearchParams(parameters) } : {}),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  if (!response.ok) {
    let validation = "";
    if (response.status === 422) {
      const body = await response.json().catch(() => null);
      if (typeof body?.error === "string") validation = ` ${body.error.replaceAll(token, "[redacted]").slice(0, 500)}`;
    }
    throw new Error(`Wahoo ${parameters ? "write" : "read"} failed (HTTP ${response.status}).${validation} Check app approval and read/write scopes; do not retry a write blindly.`);
  }
  return response.json();
}

function recordId(value: { id?: unknown }): number {
  if (!Number.isSafeInteger(value?.id) || Number(value.id) <= 0) throw new Error("Wahoo did not return a valid record ID.");
  return Number(value.id);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { at: { type: "string" }, ftp: { type: "string" }, publish: { type: "boolean", default: false } },
  });
  const at = values.at;
  if (positionals.length !== 1 || !at || !/(Z|[+-]\d{2}:\d{2})$/.test(at) || !Number.isFinite(Date.parse(at))) {
    throw new Error("Usage: node scripts/wahoo-schedule.mts workout.json --at 2026-11-14T08:00:00-06:00 [--ftp watts] [--publish]");
  }
  const raw = await readFile(positionals[0]);
  if (raw.byteLength > 64 * 1024) throw new Error("Workout JSON must be at most 64 KiB.");
  const workout: unknown = JSON.parse(raw.toString("utf8"));
  if (!isWorkoutPayload(workout)) throw new Error("Payload does not match Workout shape.");
  const issues = validateWorkout(workout);
  if (issues.length) throw new Error(issues.map(({ path, message }) => `${path}: ${message}`).join("\n"));
  const plan = toWahooPlan(workout, values.ftp === undefined ? undefined : Number(values.ftp));
  const starts = new Date(at).toISOString();
  const planHash = createHash("sha256").update(JSON.stringify(plan)).digest("hex").slice(0, 32);
  const externalId = `cycling-coach-${planHash}`;
  const workoutToken = createHash("sha256").update(`${externalId}:${starts}`).digest("hex").slice(0, 32);
  const schedule = { name: workout.name, starts, minutes: totalDurationSec(workout) / 60, workoutTypeId: 0 };
  if (!values.publish) {
    process.stdout.write(`${JSON.stringify({ mode: "preview", plan, schedule, message: "No API calls made. Add --publish only when the rider requested scheduling this session." }, null, 2)}\n`);
    return;
  }

  const token = await getWahooAccessToken();
  const plans = await wahooRequest(`plans?external_id=${encodeURIComponent(externalId)}`, token);
  if (!Array.isArray(plans) || plans.length > 1) throw new Error("Wahoo returned an unexpected plan lookup; no workout was scheduled.");
  const receipts = fileURLToPath(new URL("../cycling-data/scheduled/", import.meta.url));
  await mkdir(receipts, { recursive: true, mode: 0o700 });
  const receiptPath = `${receipts}${workoutToken}.json`;
  // Claim the attempt before mutating the account. An uncertain write is never
  // automatically repeated, even if the connection drops after Wahoo accepted it.
  const receipt = { status: "pending", ...schedule, externalId, planId: null as number | null, workoutId: null as number | null };
  try {
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`A scheduling attempt already exists. Inspect ${receiptPath} and the Wahoo calendar before retrying.`);
    throw error;
  }
  const saveReceipt = () => writeFile(receiptPath, JSON.stringify(receipt, null, 2), { mode: 0o600 });
  try {
    const existing = plans[0];
    if (existing && existing.external_id !== externalId) throw new Error("Wahoo plan lookup returned a different external ID.");
    const record = existing ?? await wahooRequest("plans", token, {
      "plan[file]": `data:application/json;base64,${Buffer.from(JSON.stringify(plan)).toString("base64")}`,
      "plan[filename]": "plan.json",
      "plan[external_id]": externalId,
      "plan[provider_updated_at]": new Date().toISOString(),
    });
    receipt.planId = recordId(record);
    receipt.status = "plan-ready";
    await saveReceipt();
    const scheduled = await wahooRequest("workouts", token, {
      "workout[name]": workout.name,
      "workout[workout_token]": workoutToken,
      "workout[workout_type_id]": "0",
      "workout[starts]": starts,
      "workout[minutes]": String(schedule.minutes),
      "workout[plan_id]": String(receipt.planId),
    });
    receipt.workoutId = recordId(scheduled);
    receipt.status = "created";
    await saveReceipt();
    const verified = await wahooRequest(`workouts/${receipt.workoutId}`, token);
    if (verified.id !== receipt.workoutId || verified.plan_id !== receipt.planId || verified.workout_token !== workoutToken || Date.parse(verified.starts) !== Date.parse(starts)) {
      throw new Error("Workout was created but the read-back did not match the intended schedule.");
    }
    receipt.status = "verified";
    await saveReceipt();
    process.stdout.write(`${JSON.stringify({ ...receipt, receiptPath, deviceSync: "Pending: sync Planned Workouts on the BOLT. Wahoo documents visibility for today through the next six days." }, null, 2)}\n`);
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : "Scheduling failed."} Inspect receipt ${receiptPath}; an account change may already have occurred. No automatic retry was made.`);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : "Wahoo scheduling failed."}\n`);
  process.exitCode = 1;
});
