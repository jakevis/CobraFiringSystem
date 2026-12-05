/**
 * Sends one command and reports the bridge's reply as a toast, with haptic
 * success / error feedback. Exactly one request per call: never retried or
 * resent, on any outcome (useBridge().send guarantees the same).
 */
import { useCallback } from "react";

import type { ControlCommand } from "../api/commands";
import type { ControlReply } from "../api/types";
import { useToast } from "../components/Toast";
import { haptics } from "../lib/haptics";
import { useBridge } from "./useBridge";

export interface RunOptions {
  /** Extra line on failure, e.g. "Not resent." for fire. */
  failNote?: string;
  /** Success title (default "<label>: <result>"). */
  okTitle?: string;
}

export function useCommand() {
  const { send, restartBridge } = useBridge();
  const toast = useToast();

  const report = useCallback(
    (label: string, reply: ControlReply, opts?: RunOptions) => {
      if (reply.ok) {
        haptics.success();
        toast.show({
          kind: "success",
          title: opts?.okTitle ?? `${label}: ${reply.result ?? "ok"}`,
          detail: reply.frame ? `Frame ${reply.frame}` : null,
        });
      } else {
        haptics.error();
        toast.show({
          kind: "error",
          title: `${label} failed: ${reply.error ?? "error"}`,
          detail: [reply.detail, opts?.failNote].filter(Boolean).join(" ") || null,
        });
      }
    },
    [toast],
  );

  const run = useCallback(
    async (label: string, cmd: ControlCommand, opts?: RunOptions): Promise<ControlReply> => {
      toast.show({ kind: "pending", title: `Sending: ${label}` });
      const reply = await send(cmd);
      report(label, reply, opts);
      return reply;
    },
    [send, report, toast],
  );

  const restart = useCallback(async (): Promise<ControlReply> => {
    toast.show({ kind: "pending", title: "Restarting the bridge" });
    const reply = await restartBridge();
    report("Restart bridge", reply);
    return reply;
  }, [restartBridge, report, toast]);

  return { run, restart };
}
