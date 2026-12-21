/**
 * "Remove all scripts": erases every script stored on the remote (the remote
 * has no command for removing one). On the Scripts list and at the foot of the
 * script page, so it is in reach whichever of the two is showing.
 */
import { useState } from "react";

import { clearScriptsCommand } from "../api/commands";
import { useCommand } from "../hooks/useCommand";
import { useScripts } from "../hooks/useScripts";
import { ConfirmButton, Section, SectionBlock } from "./ui";

export function RemoveScriptsSection({ running }: { running: boolean }) {
  const { run } = useCommand();
  const { load } = useScripts();
  const [clearing, setClearing] = useState(false);

  // The bridge reads the list again by itself about 10 s later; reload then,
  // and once sooner in case it is quick.
  const clearAll = async () => {
    setClearing(true);
    try {
      const reply = await run("Remove all scripts", clearScriptsCommand());
      if (reply.ok) {
        setTimeout(() => void load(), 3000);
        setTimeout(() => void load(), 12000);
      }
    } finally {
      setClearing(false);
    }
  };

  return (
    <Section
      title="Remove from the remote"
      footer={
        running
          ? "Stop the running script first."
          : "Erases every script stored on the remote. The library is not touched, so a show can be sent again. Tap, then tap again within 4 s."
      }
    >
      <SectionBlock>
        <ConfirmButton
          label="Remove all scripts"
          confirmLabel="Tap again to remove all"
          icon="trash-outline"
          onConfirm={clearAll}
          loading={clearing}
          disabled={running}
          accessibilityHint="Erases every script stored on the remote. Tap twice."
        />
      </SectionBlock>
    </Section>
  );
}
