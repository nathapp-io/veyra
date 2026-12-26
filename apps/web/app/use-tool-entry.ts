import { useEffect, useEffectEvent } from "react";

/** Opening a section reads the saved inputs once. No job is queued. */
export function useToolEntry(autoOpen: boolean, open: () => Promise<void>) {
  const start = useEffectEvent(open);
  useEffect(() => {
    if (autoOpen) void start();
  }, [autoOpen]);
}
