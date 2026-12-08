import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import host from "../dist/host.js";
import plugin from "../dist/server.js";

test("the quota collector distinguishes usable data from CLI failures", {
  skip: process.platform === "win32" && "The fake agy uses a POSIX shell",
}, async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "bb-agy-test-"));
  const worker = experimental_createHostEntryHarness(host, {
    experimental_paths: { dataDir: tempDir, tempDir },
  });
  const path = process.env.PATH;
  process.env.PATH = [tempDir, path].filter(Boolean).join(delimiter);
  t.after(async () => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await worker.experimental_dispose();
    await rm(tempDir, { recursive: true, force: true });
  });

  async function collect(output, exitCode = 0) {
    await writeFile(join(tempDir, "quota.json"), JSON.stringify(output));
    await writeFile(join(tempDir, "agy"), `#!/bin/sh
test "$#" -eq 2 && test "$1" = usage && test "$2" = --json || exit 99
cat quota.json
exit ${exitCode}
`, { mode: 0o700 });
    return worker.experimental_call("readUsage", {});
  }

  const report = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: { groups: [{
        name: "Gemini Models",
        buckets: [{
          name: "Five Hour Limit Remaining",
          window: "5h",
          remaining_fraction: 0.75,
          reset_time: "2026-12-09T12:15:00+01:00",
        }, {
          name: "Weekly Limit Remaining",
          window: "weekly",
          remaining_fraction: 1,
          reset_time: "1970-01-01T00:00:00Z",
        }],
      }] },
    },
  };
  const usage = await collect(report);
  assert.equal(usage.status, "ok");
  assert.deepEqual(usage.windows.map(({ kind, model, usedPercent, resetsAt }) =>
    ({ kind, model, usedPercent, resetsAt })), [
    { kind: "five-hour", model: "Gemini Models", usedPercent: 25, resetsAt: "2026-12-09T11:15:00.000Z" },
    { kind: "weekly", model: "Gemini Models", usedPercent: 0, resetsAt: null },
  ]);

  const empty = { status: "SUCCESS", command: { name: "usage", data: { groups: [] } } };
  const unmetered = await collect(empty);
  assert.equal(unmetered.status, "ok");
  assert.deepEqual(unmetered.windows, []);
  assert.equal((await collect({ ...empty, command: { name: "usage" } })).status, "error");
  assert.equal((await collect(report, 1)).status, "error");
  assert.equal((await collect({ status: "ERROR", error: "authentication failed or timed out" }, 1)).status, "unauthenticated");
  assert.equal((await collect({
    status: "ERROR", error: "Authentication failed. Refresh token revoked.",
  }, 1)).status, "expired");
  const failed = await collect({ status: "ERROR", error: "Could not resolve internal-host.test" }, 1);
  assert.equal(failed.status, "error");
  assert.doesNotMatch(failed.message, /internal-host\.test/);
});

test("the quota reading includes the signed-in email and subscription from the status line", {
  skip: !["darwin", "linux"].includes(process.platform),
}, async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), "bb-agy-account-test-"));
  const worker = experimental_createHostEntryHarness(host, {
    experimental_paths: { dataDir: tempDir, tempDir },
  });
  const path = process.env.PATH;
  process.env.PATH = [tempDir, path].filter(Boolean).join(delimiter);
  t.after(async () => {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
    await worker.experimental_dispose();
    await rm(tempDir, { recursive: true, force: true });
  });

  await writeFile(join(tempDir, "agy"), `#!/bin/sh
case "$1" in
  usage) printf '%s\n' '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"name":"Weekly","window":"weekly","remaining_fraction":0.5}]}]}}}' ;;
  --settings) printf '%s\n' "$BB_AGY_TEST_ACCOUNT" > bb-account.json ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  t.after(() => { delete process.env.BB_AGY_TEST_ACCOUNT; });
  process.env.BB_AGY_TEST_ACCOUNT = JSON.stringify({
    email: "person@example.com",
    plan_tier: "Google AI Ultra",
  });
  const result = await worker.experimental_call("readUsage", {});
  assert.equal(result.status, "ok");
  assert.equal(result.accountEmail, "person@example.com");
  assert.equal(result.planLabel, "Google AI Ultra");
  assert.deepEqual(result.plan, { id: "ultra", multiplier: null });
  assert.equal(result.windows[0].usedPercent, 50);

  process.env.BB_AGY_TEST_ACCOUNT = JSON.stringify({
    email: "person@example.com",
    plan_tier: "Gemini Enterprise",
  });
  const unfamiliar = await worker.experimental_call("readUsage", {});
  assert.equal(unfamiliar.planLabel, "Gemini Enterprise");
  assert.equal(unfamiliar.plan, null);
});

test("a native collector only replaces the plugin on its own machine", async () => {
  const native = { id: "host_native", name: "Native", type: "local", status: "connected" };
  const fallback = { id: "host_fallback", name: "Fallback", type: "local", status: "connected" };
  const hosts = [native, fallback];
  const handlers = {};
  plugin({
    sdk: {
      hosts: {
        list: async () => hosts,
        get: async ({ hostId }) => hosts.find(({ id }) => id === hostId),
      },
      providers: {
        list: async ({ hostId }) => hostId === native.id ? [{ id: "acp-antigravity" }] : [],
      },
    },
    hosts: {
      experimental_client: () => ({
        call: async () => assert.fail("Native usage should bypass the plugin's host worker"),
      }),
    },
    rpc: { register: (_contract, methods) => Object.assign(handlers, methods) },
  });
  const { resources } = await handlers["provider-usage.v1.listResources"]({});
  assert.deepEqual(resources.map(({ id }) => id), [fallback.id]);
  await assert.rejects(handlers["provider-usage.v1.getResource"]({
    resourceId: native.id,
    refresh: true,
  }), /resource no longer exists/);
});

test("an explicit refresh waits for a background read and fetches fresh quota", async () => {
  const machine = { id: "host_test", type: "local", status: "connected" };
  const handlers = {};
  const background = Promise.withResolvers();
  const started = Promise.withResolvers();
  const reading = (usedPercent) => ({
    status: "ok",
    accountEmail: null,
    planLabel: null,
    plan: null,
    windows: [{
      kind: "weekly",
      id: "gemini-weekly",
      label: "Weekly limit",
      usedPercent,
      model: "Gemini Models",
      resetsAt: null,
      cost: null,
    }],
  });
  let calls = 0;
  plugin({
    sdk: {
      hosts: { get: async () => machine },
      providers: { list: async () => [] },
    },
    hosts: {
      experimental_client: () => ({
        call: async () => {
          calls += 1;
          if (calls > 1) return reading(50);
          started.resolve();
          return background.promise;
        },
      }),
    },
    rpc: { register: (_contract, methods) => Object.assign(handlers, methods) },
  });
  const getUsage = (refresh) => handlers["provider-usage.v1.getResource"]({
    resourceId: machine.id, refresh,
  });
  const original = getUsage(false);
  await started.promise;
  const refreshed = getUsage(true);
  background.resolve(reading(25));
  assert.equal((await original).usage.windows[0].usedPercent, 25);
  assert.equal((await refreshed).usage.windows[0].usedPercent, 50);
  assert.equal((await getUsage(false)).usage.windows[0].usedPercent, 50);
  assert.equal(calls, 2);
});
