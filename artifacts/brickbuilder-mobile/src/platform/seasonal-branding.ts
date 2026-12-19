const SEASONAL_START_DAY = 1;
const SEASONAL_END_DAY = 30;

let seasonal = isSeasonalLogoDate(new Date());
const subscribers = new Set<() => void>();

export function isSeasonalLogoDate(date: Date): boolean {
  return date.getMonth() === 11 &&
    date.getDate() >= SEASONAL_START_DAY &&
    date.getDate() <= SEASONAL_END_DAY;
}

export function getAppLogoUrl(date: Date = new Date()): string {
  const asset = isSeasonalLogoDate(date)
    ? "icons/brickbuilder-seasonal.svg"
    : "favicon.svg";
  return `${import.meta.env.BASE_URL}${asset}`;
}

export function getCurrentAppLogoUrl(): string {
  return seasonal
    ? `${import.meta.env.BASE_URL}icons/brickbuilder-seasonal.svg`
    : `${import.meta.env.BASE_URL}favicon.svg`;
}

export function subscribeSeasonalBranding(listener: () => void): () => void {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

export function startSeasonalBranding(): () => void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  let timer: number | undefined;
  const sync = () => {
    const nextSeasonal = isSeasonalLogoDate(new Date());
    if (nextSeasonal !== seasonal) {
      seasonal = nextSeasonal;
      for (const subscriber of subscribers) subscriber();
    }

    const logoUrl = getCurrentAppLogoUrl();
    document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/svg+xml"]')?.setAttribute("href", logoUrl);
    document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.setAttribute(
      "href",
      seasonal
        ? `${import.meta.env.BASE_URL}icons/brickbuilder-seasonal-192.png`
        : `${import.meta.env.BASE_URL}icons/brickbuilder-192.png`,
    );

    window.clearTimeout(timer);
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = window.setTimeout(sync, Math.max(1000, nextMidnight.getTime() - now.getTime() + 1000));
  };

  const refreshOnReturn = () => sync();
  sync();
  window.addEventListener("focus", refreshOnReturn);
  document.addEventListener("visibilitychange", refreshOnReturn);

  return () => {
    window.clearTimeout(timer);
    window.removeEventListener("focus", refreshOnReturn);
    document.removeEventListener("visibilitychange", refreshOnReturn);
  };
}
