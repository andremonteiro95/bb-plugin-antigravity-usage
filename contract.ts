import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const listResources = "provider-usage.v1.listResources";
export const getResource = "provider-usage.v1.getResource";

const usageWindow = z.object({
  kind: z.enum(["five-hour", "daily", "weekly", "custom"]),
  id: z.string().min(1),
  label: z.string().min(1),
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.iso.datetime().nullable(),
  model: z.string().nullable(),
  cost: z.null(),
});

const account = {
  accountEmail: z.email().nullable(),
  planLabel: z.string().min(1).nullable(),
  plan: z.object({
    id: z.enum(["plus", "pro", "ultra"]),
    multiplier: z.null(),
  }).nullable(),
};

const usage = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), ...account, windows: z.array(usageWindow) }),
  z.object({ status: z.literal("not_installed"), ...account }),
  z.object({ status: z.literal("unauthenticated"), ...account }),
  z.object({ status: z.literal("expired"), ...account }),
  z.object({ status: z.literal("error"), ...account, message: z.string() }),
]);

export const emptyAccount = { accountEmail: null, planLabel: null, plan: null };

export function unavailable(status: "not_installed" | "unauthenticated" | "expired"): Usage {
  return { status, ...emptyAccount };
}

export function usageError(message: string): Usage {
  return { status: "error", ...emptyAccount, message };
}

export type UsageWindow = z.infer<typeof usageWindow>;
export type Usage = z.infer<typeof usage>;

const resource = z.object({
  id: z.string().min(1),
  accountKey: z.null(),
  providerId: z.string().min(1),
  label: z.string().min(1),
  scope: z.object({
    kind: z.literal("host"),
    hostId: z.string().min(1),
    hostName: z.string().min(1),
  }),
});
export type UsageResource = z.infer<typeof resource>;

export const usageSourceContract = defineRpcContract({
  [listResources]: {
    input: z.strictObject({}),
    output: z.object({ resources: z.array(resource) }),
    experimental_description: "Lists machine-scoped Antigravity usage resources.",
  },
  [getResource]: {
    input: z.strictObject({ resourceId: z.string().min(1), refresh: z.boolean() }),
    output: z.object({
      accountKey: z.null(),
      observedAt: z.number().int().nonnegative().nullable(),
      usage,
    }),
    experimental_description: "Reads Antigravity quotas for one machine.",
  },
});

export const hostContract = defineRpcContract({
  readUsage: {
    input: z.strictObject({}),
    output: usage,
  },
});
