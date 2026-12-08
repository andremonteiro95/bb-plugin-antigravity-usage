import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { getResource, hostContract, listResources, usageError, usageSourceContract, type Usage, type UsageResource } from "./contract.js";

const cacheLifetimeMs = 60_000;
const providerId = "acp-antigravity";

export default function antigravityUsage(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const lastSuccess = new Map<string, { observedAt: number; usage: Usage }>();
  const pending = new Map<string, { refresh: boolean; promise: Promise<Usage> }>();

  async function hasNativeUsage(hostId: string): Promise<boolean> {
    const providers = await bb.sdk.providers.list({ hostId, capability: "usage" }).catch(() => []);
    return providers.some((provider) => provider.id === providerId);
  }

  async function collect(resourceId: string, refresh: boolean): Promise<Usage> {
    const running = pending.get(resourceId);
    if (running) {
      if (!refresh || running.refresh) return running.promise;
      await running.promise;
      return collect(resourceId, refresh);
    }

    const promise = host.call("readUsage", {}, {
      hostId: resourceId,
      signal: AbortSignal.timeout(30_000),
    }).then((usage) => {
      if (usage.status === "ok") {
        lastSuccess.set(resourceId, { observedAt: Date.now(), usage });
      } else if (usage.status !== "error") {
        lastSuccess.delete(resourceId);
      }
      return usage;
    }).catch(() => usageError("Usage could not be collected from this machine."))
      .finally(() => pending.delete(resourceId));
    pending.set(resourceId, { refresh, promise });
    return promise;
  }

  bb.rpc.register(usageSourceContract, {
    async [listResources]() {
      const hosts = (await bb.sdk.hosts.list()).filter((machine) => machine.type !== "ephemeral");
      const fallbackHosts = await Promise.all(hosts.map(async (machine) =>
        await hasNativeUsage(machine.id) ? null : machine,
      ));
      const machines = fallbackHosts.filter((machine) => machine !== null);
      const hostIds = new Set(machines.map((machine) => machine.id));
      for (const id of lastSuccess.keys()) {
        if (!hostIds.has(id)) lastSuccess.delete(id);
      }

      return {
        resources: machines.map(({ id, name }): UsageResource => ({
          id,
          providerId,
          accountKey: null,
          label: "Antigravity",
          scope: { kind: "host", hostId: id, hostName: name },
        })),
      };
    },

    async [getResource]({ resourceId, refresh }) {
      const machine = await bb.sdk.hosts.get({ hostId: resourceId });
      if (machine.type === "ephemeral" || await hasNativeUsage(resourceId)) {
        throw new Error("Usage resource no longer exists.");
      }

      const cached = lastSuccess.get(resourceId);
      if (machine.status !== "connected") {
        return {
          accountKey: null,
          observedAt: cached?.observedAt ?? null,
          usage: usageError("Machine is disconnected."),
        };
      }
      if (!refresh && cached && Date.now() - cached.observedAt < cacheLifetimeMs) {
        return { accountKey: null, ...cached };
      }

      const usage = await collect(resourceId, refresh);
      return {
        accountKey: null,
        observedAt: lastSuccess.get(resourceId)?.observedAt ?? null,
        usage,
      };
    },
  }, { experimental_discoverable: true });
}
