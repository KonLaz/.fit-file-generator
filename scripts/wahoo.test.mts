import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { GET } from "../src/app/api/wahoo/callback/route.ts";
import { toWahooPlan } from "../src/lib/wahoo-plan.ts";
import type { Workout } from "../src/lib/workout-model.ts";

const repository = fileURLToPath(new URL("../", import.meta.url));
const redirectUri = "https://fit-file-generator-klazarov.vercel.app/api/wahoo/callback";
const workout: Workout = {
  name: "Test session", sport: "cycling", steps: [
    { name: "Warmup", durationSec: 600, intensity: "warmup", target: { type: "power_pct_ftp", low: 50, high: 60 } },
    { name: "Effort", durationSec: 600, intensity: "active", target: { type: "power_watts", low: 200, high: 220 } },
    { name: "Recovery", durationSec: 300, intensity: "recovery", target: { type: "none" } },
    { name: "Cooldown", durationSec: 300, intensity: "cooldown", target: { type: "none" } },
  ],
};

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "wahoo-test-"));
  for (const subdirectory of ["scripts", "src/lib", "cycling-data"]) mkdirSync(join(directory, subdirectory), { recursive: true });
  for (const file of ["scripts/wahoo-auth.mts", "scripts/wahoo-schedule.mts", "src/lib/wahoo-plan.ts", "src/lib/workout-model.ts"]) {
    copyFileSync(join(repository, file), join(directory, file));
  }
  writeFileSync(join(directory, "workout.json"), JSON.stringify(workout));
  writeFileSync(join(directory, "cycling-data/wahoo-auth.json"), JSON.stringify({
    clientId: "test-client", verifier: "test-verifier", accessToken: "test-access", refreshToken: "test-refresh", expiresAt: Date.now() + 7_200_000,
  }));
  return directory;
}

test("Wahoo plan preserves durations, watts and intensity, and rejects unsupported targets", () => {
  const plan = toWahooPlan(workout, 250);
  assert.equal(plan.header.duration_s, 1800);
  assert.deepEqual(plan.intervals[0].targets, [{ type: "watts", low: 125, high: 150 }]);
  assert.deepEqual(plan.intervals[1].targets, [{ type: "watts", low: 200, high: 220 }]);
  assert.deepEqual(plan.intervals.map((step) => step.intensity_type), ["wu", "active", "recover", "cd"]);
  assert.deepEqual(plan.intervals[2].targets, []);
  assert.throws(() => toWahooPlan(workout), /require --ftp/);
  assert.throws(() => toWahooPlan({ ...workout, steps: [{ ...workout.steps[0], target: { type: "hr_zone", zone: 2 } }] }), /HR zone/);
});

test("HTTPS callback only redirects to loopback and keeps authorization data out of referrers and caches", async () => {
  const response = await GET(new Request(`${redirectUri}?code=test-code&state=test-state&redirect_uri=https://untrusted.example`));
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location")!);
  assert.equal(location.origin, "http://127.0.0.1:43827");
  assert.equal(location.searchParams.get("code"), "test-code");
  assert.equal(location.searchParams.get("state"), "test-state");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.equal((await GET(new Request(`${redirectUri}?code=test-code`))).status, 400);
  const denied = await GET(new Request(`${redirectUri}?state=test-state&error=access_denied`));
  assert.equal(new URL(denied.headers.get("location")!).searchParams.get("error"), "access_denied");
});

test("OAuth rejects HTTP and accepts the HTTPS callback through the complete PKCE exchange", async () => {
  const directory = fixture();
  let child: ReturnType<typeof spawn> | undefined;
  try {
    const script = join(directory, "scripts/wahoo-auth.mts");
    const invalid = spawnSync(process.execPath, [script, "test-client", "--redirect-uri", "http://127.0.0.1:43827/callback"], { encoding: "utf8" });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /requires a registered HTTPS/);
    const mock = join(directory, "mock.mjs");
    writeFileSync(mock, `import assert from 'node:assert/strict';
globalThis.fetch = async (url, request) => {
 assert.equal(String(url), 'https://api.wahooligan.com/oauth/token');
 assert.equal(request.body.get('redirect_uri'), ${JSON.stringify(redirectUri)});
 assert.equal(request.body.get('code'), 'test-code');
 assert.equal(request.body.get('grant_type'), 'authorization_code');
 return Response.json({access_token:'connected-access',refresh_token:'connected-refresh',expires_in:7200});
};`);
    child = spawn(process.execPath, ["--import", mock, script, "test-client", "--write", "--redirect-uri", redirectUri], { stdio: ["ignore", "pipe", "pipe"] });
    const active = child;
    let stderr = "";
    active.stderr!.on("data", (chunk) => { stderr += chunk; });
    const exited = new Promise((resolve, reject) => { active.once("exit", resolve); active.once("error", reject); });
    const authorize = await new Promise<URL>((resolve, reject) => {
      let output = "";
      const timeout = setTimeout(() => reject(new Error(`No authorization URL: ${stderr}`)), 5_000);
      active.stdout!.on("data", (chunk) => {
        output += chunk;
        const match = output.match(/https:\/\/api\.wahooligan\.com\/oauth\/authorize\?\S+/);
        if (match) { clearTimeout(timeout); resolve(new URL(match[0])); }
      });
    });
    assert.equal(authorize.searchParams.get("redirect_uri"), redirectUri);
    assert.equal(authorize.searchParams.get("scope"), "user_read workouts_read plans_read plans_write workouts_write");
    const invalidState = await fetch("http://127.0.0.1:43827/callback?code=test-code&state=wrong");
    assert.equal(invalidState.status, 400);
    const relay = await GET(new Request(`${redirectUri}?${new URLSearchParams({ code: "test-code", state: authorize.searchParams.get("state")! })}`));
    assert.equal((await fetch(relay.headers.get("location")!)).status, 200);
    assert.equal(await exited, 0, stderr);
    const saved = JSON.parse(readFileSync(join(directory, "cycling-data/wahoo-auth.json"), "utf8"));
    assert.equal(createHash("sha256").update(saved.verifier).digest("base64url"), authorize.searchParams.get("code_challenge"));
    assert.equal(saved.accessToken, "connected-access");
    assert.equal(statSync(join(directory, "cycling-data/wahoo-auth.json")).mode & 0o777, 0o600);
  } finally {
    if (child && child.exitCode === null) child.kill();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("scheduling preview needs no connection and makes no API calls", () => {
  const directory = fixture();
  try {
    const mock = join(directory, "mock.mjs");
    writeFileSync(mock, "globalThis.fetch = async () => { throw new Error('Unexpected network access'); };");
    const result = spawnSync(process.execPath, ["--import", mock, join(directory, "scripts/wahoo-schedule.mts"), join(directory, "workout.json"), "--at", "2026-11-14T08:00:00-06:00", "--ftp", "250"], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const preview = JSON.parse(result.stdout);
    assert.equal(preview.mode, "preview");
    assert.equal(preview.schedule.starts, "2026-11-14T14:00:00.000Z");
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

for (const failWrite of [false, true]) {
  test(failWrite ? "uncertain writes leave a receipt and are not automatically retried" : "scheduling uploads a plan, attaches it to a workout, verifies it, and blocks duplicates", () => {
    const directory = fixture();
    try {
      const mock = join(directory, "mock.mjs");
      const calls = join(directory, "calls.jsonl");
      writeFileSync(mock, `import assert from 'node:assert/strict';import {appendFileSync} from 'node:fs';
globalThis.fetch = async (url, request) => {
 const path = new URL(url).pathname;
 appendFileSync(${JSON.stringify(calls)}, JSON.stringify({path,method:request.method})+'\\n');
 assert.equal(request.headers.Authorization,'Bearer test-access');
 if(request.method==='GET'&&path==='/v1/plans') return Response.json([]);
 if(request.method==='POST'&&path==='/v1/plans') {
  const data = request.body.get('plan[file]');assert.ok(data.startsWith('data:application/json;base64,'));
  const plan = JSON.parse(Buffer.from(data.split(',')[1],'base64'));assert.equal(plan.intervals[0].targets[0].low,125);
  assert.equal(typeof plan.header.description,'string','Wahoo requires a plan description');assert.ok(plan.header.description.trim());
  return Response.json({id:11});
 }
 if(request.method==='POST'&&path==='/v1/workouts') {
  assert.equal(request.body.get('workout[plan_id]'),'11');
  globalThis.scheduled = {id:22,plan_id:11,workout_token:request.body.get('workout[workout_token]'),starts:request.body.get('workout[starts]')};
  return ${failWrite ? "new Response('private error body',{status:503})" : "Response.json({id:22})"};
 }
 if(request.method==='GET'&&path==='/v1/workouts/22') return Response.json(globalThis.scheduled);
 throw Error('Unexpected API operation');
};`);
      const run = () => spawnSync(process.execPath, ["--import", mock, join(directory, "scripts/wahoo-schedule.mts"), join(directory, "workout.json"), "--at", "2026-11-14T08:00:00-06:00", "--ftp", "250", "--publish"], { encoding: "utf8" });
      const first = run();
      assert.equal(first.status, failWrite ? 1 : 0, first.stderr);
      assert.equal((first.stdout + first.stderr).includes("private error body"), false);
      const receiptDirectory = join(directory, "cycling-data/scheduled");
      const receipt = JSON.parse(readFileSync(join(receiptDirectory, readdirSync(receiptDirectory)[0]), "utf8"));
      assert.equal(receipt.status, failWrite ? "plan-ready" : "verified");
      const second = run();
      assert.equal(second.status, 1);
      assert.match(second.stderr, /attempt already exists/);
      const requests = readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      assert.equal(requests.filter((request) => request.method === "POST").length, 2);
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}
