import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { readAccount } from "./account.js";
import { emptyAccount, hostContract, unavailable, usageError, type Usage, type UsageWindow } from "./contract.js";

const exec = promisify(execFile);

const quotaResponse = z.object({
  status: z.literal("SUCCESS"),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(z.object({
        name: z.string().trim().min(1),
        buckets: z.array(z.object({
          id: z.string().min(1).optional(),
          name: z.string().trim().min(1),
          window: z.string().min(1),
          remaining_fraction: z.number().min(0).max(1),
          reset_time: z.iso.datetime({ offset: true }).nullish(),
        })),
      })),
    }),
  }),
});

const commandFailure = z.object({
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  code: z.union([z.number(), z.string()]).nullish(),
  killed: z.boolean().optional(),
});

const cliError = z.object({
  status: z.literal("ERROR"),
  error: z.string().trim().min(1),
});

function readJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function reportFailure(output: unknown, stderr = ""): Usage {
  const message = cliError.safeParse(output).data?.error ?? "";
  if (/\bapi key\b/i.test(message)) {
    return usageError("Antigravity quota requires a Google account sign-in in the CLI.");
  }
  if (/\b(?:invalid_grant|token (?:has been )?expired or revoked|refresh token (?:is |has )?(?:expired|revoked)|session (?:has )?expired)\b/i.test(message)) {
    return unavailable("expired");
  }
  if (/^authentication |\b(?:not logged in|not signed in|authentication required)\b/i.test(message)
      || /^(?:error: )?you are not logged into antigravity\.?\s*$/im.test(stderr)) {
    return unavailable("unauthenticated");
  }
  if (/\b(?:unknown|unrecognized) (?:command|subcommand|option|flag)\b/i.test(message + "\n" + stderr)) {
    return usageError("Update the Antigravity CLI to 1.5.22 or later to read usage.");
  }
  return usageError("Antigravity CLI could not report quota. Try running agy usage on this machine.");
}

const windowKinds: ReadonlyMap<string, UsageWindow["kind"]> = new Map([
  ["5h", "five-hour"],
  ["daily", "daily"],
  ["weekly", "weekly"],
]);

function normalizeUsage(output: unknown): Usage {
  const parsed = quotaResponse.safeParse(output);
  if (!parsed.success) {
    return cliError.safeParse(output).success
      ? reportFailure(output)
      : usageError("Antigravity returned invalid quota data.");
  }

  const windows = parsed.data.command.data.groups.flatMap(({ name, buckets }) =>
    buckets.map((bucket): UsageWindow => {
      const reset = Date.parse(bucket.reset_time ?? "");
      return {
        kind: windowKinds.get(bucket.window) ?? "custom",
        id: JSON.stringify([name, bucket.id ?? [bucket.window, bucket.name]]),
        label: bucket.name.replace(/\s+remaining$/iu, ""),
        usedPercent: Math.round((1 - bucket.remaining_fraction) * 10_000) / 100,
        resetsAt: reset > 0 ? new Date(reset).toISOString() : null,
        model: name,
        cost: null,
      };
    }),
  );

  return { status: "ok", ...emptyAccount, windows };
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    async readUsage(_input, context) {
      const path = [
        ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute),
        join(homedir(), ".local", "bin"),
        "/opt/homebrew/bin",
        "/usr/local/bin",
        "/usr/bin",
      ].filter(isAbsolute).join(delimiter);

      const env = { ...process.env, PATH: path };
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      const tempDir = context.experimental_paths.tempDir;
      try {
        const request = exec("agy", ["usage", "--json"], {
          cwd: tempDir,
          env,
          maxBuffer: 1024 * 1024,
          signal,
          timeout: 20_000,
          windowsHide: true,
        });
        request.child.stdin?.end();
        const { stdout } = await request;
        const usage = normalizeUsage(readJson(stdout));
        if (usage.status !== "ok") return usage;
        const account = await readAccount(tempDir, env, signal).catch(() => null);
        return { ...usage, ...account };
      } catch (error) {
        const failure = commandFailure.safeParse(error).data;
        if (failure?.code === "ENOENT") return unavailable("not_installed");
        if (failure?.killed && failure.code === null && !context.signal.aborted && !context.lifecycle.signal.aborted) {
          return usageError("Antigravity CLI timed out while reading quota.");
        }
        return reportFailure(readJson(failure?.stdout ?? ""), failure?.stderr);
      }
    },
  },
});
