import { useEffect, useState } from "react";

/** Like the styles: a phone held sideways, where the tool rail stands beside the model. */
export const isCompactLandscape = () => typeof window !== "undefined" &&
  window.innerWidth > window.innerHeight && window.innerHeight <= 560;

export function useCompactLandscape(): boolean {
  const [compact, setCompact] = useState(isCompactLandscape);
  useEffect(() => {
    const update = () => setCompact(isCompactLandscape());
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return compact;
}
