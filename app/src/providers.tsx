import { PropsWithChildren } from "react";

import { ToastProvider } from "./components/Toast";
import { BridgeProvider } from "./hooks/useBridge";

/**
 * App-wide context providers. Kept as one wrapper so App.tsx does not change
 * when providers are added.
 */
export default function AppProviders({ children }: PropsWithChildren) {
  return (
    <BridgeProvider>
      <ToastProvider>{children}</ToastProvider>
    </BridgeProvider>
  );
}
