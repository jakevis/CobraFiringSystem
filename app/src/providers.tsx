import { PropsWithChildren } from "react";

import { ToastProvider } from "./components/Toast";
import { BridgeProvider } from "./hooks/useBridge";
import { KeepAwakeDuringRun } from "./hooks/useKeepAwake";
import { LibraryProvider } from "./hooks/useLibrary";

/**
 * App-wide context providers. Kept as one wrapper so App.tsx does not change
 * when providers are added.
 */
export default function AppProviders({ children }: PropsWithChildren) {
  return (
    <BridgeProvider>
      {/* The screen stays on while a script runs on the remote. */}
      <KeepAwakeDuringRun />
      <LibraryProvider>
        <ToastProvider>{children}</ToastProvider>
      </LibraryProvider>
    </BridgeProvider>
  );
}
