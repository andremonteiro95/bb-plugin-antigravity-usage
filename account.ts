import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { z } from "zod";

const exec = promisify(execFile);
const filename = "bb-account.json";

const statusLine = z.object({
  email: z.email().max(254).nullish().catch(null),
  plan_tier: z.string().trim().min(1).max(100).nullish().catch(null),
});

const googlePlanIds = new Map([
  ["Google AI Plus", "plus"],
  ["Google AI Pro", "pro"],
  ["Google AI Ultra", "ultra"],
] satisfies [string, "plus" | "pro" | "ultra"][]);

function parseStatusLine(text: string | null) {
  if (!text) return undefined;
  try {
    return statusLine.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

export async function readAccount(
  tempDir: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  if (process.platform !== "darwin" && process.platform !== "linux") return null;

  const cwd = await mkdtemp(join(tempDir, "account-"));
  const settings = JSON.stringify({
    statusLine: { type: "command", enabled: true, command: `cat > ${filename}` },
    title: { enabled: false },
  });
  const agyArgs = ["agy", "--settings", settings];
  const mac = process.platform === "darwin";
  // BSD script accepts a pipe for stdin, but Node's stdio socket fails its terminal check.
  const program = mac ? "/bin/bash" : "script";
  const args = mac
    ? ["-c", 'exec /usr/bin/script -q /dev/null "$@" < <(/bin/cat)', "bb-agy", ...agyArgs]
    : ["-q", "-c", agyArgs.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(" "), "/dev/null"];

  const stop = new AbortController();
  const deadline = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(8_000)]);
  const request = exec(program, args, {
    cwd,
    env: { ...env, BASH_ENV: "", SHELL: "/bin/sh", TERM: "xterm-256color" },
    maxBuffer: 1024 * 1024,
    signal: deadline,
    windowsHide: true,
  });
  let exited = false;
  const settled = request.catch(() => undefined).finally(() => { exited = true; });
  request.child.stdin?.on("error", () => {});

  let account: { accountEmail: string | null; planLabel: string | null } = {
    accountEmail: null, planLabel: null,
  };
  try {
    while (!deadline.aborted) {
      const status = parseStatusLine(await readFile(join(cwd, filename), "utf8").catch(() => null));
      if (status?.email || status?.plan_tier) {
        account = { accountEmail: status.email ?? null, planLabel: status.plan_tier ?? null };
        if (account.accountEmail && account.planLabel) break;
      }
      if (exited) break;
      await delay(150, undefined, { signal: deadline }).catch(() => undefined);
    }
    const planId = account.planLabel ? googlePlanIds.get(account.planLabel) : undefined;
    return {
      ...account,
      plan: planId ? { id: planId, multiplier: null } : null,
    };
  } finally {
    request.child.stdin?.end("\x04");
    const stopTimer = setTimeout(() => stop.abort(), 750);
    await settled;
    clearTimeout(stopTimer);
    await rm(cwd, { force: true, recursive: true });
  }
}
