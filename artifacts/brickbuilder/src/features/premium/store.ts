import type { CustomerInfo, PurchasesPackage } from "@revenuecat/purchases-capacitor";
import config from "./revenuecat-config.json";
import { REMOTE_GEOMETRY_KEY } from "../privacy/geometry-consent-key";

export interface PremiumState {
  status: "idle" | "loading" | "ready" | "error";
  active: boolean;
  package: PurchasesPackage | null;
  appUserId: string | null;
}
let state: PremiumState = { status: "idle", active: false, package: null, appUserId: null };
const listeners = new Set<() => void>();
let initialization: Promise<void> | undefined;
let sdk: typeof import("@revenuecat/purchases-capacitor").Purchases;
let configured = false;
let listening = false;
let refreshing: Promise<void> | undefined;
let restoring: Promise<boolean | null> | undefined;
let customerInfoRevision = 0;
const android = () => import.meta.env.VITE_NATIVE_ANDROID === "true";

export function premiumActive(): boolean { return android() && state.active; }
export function getPremiumState(): PremiumState { return state; }
export function subscribePremium(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function update(patch: Partial<PremiumState>) {
  state = { ...state, ...patch };
  listeners.forEach(listener => listener());
}
function applyCustomerInfo(info: CustomerInfo, revision: number): boolean {
  // Only RevenueCat's verified, active entitlement grants access, never a local flag.
  const entitlement = info.entitlements.active[config.entitlement];
  const verification = info.entitlements.verification;
  const verified = verification === "VERIFIED" || verification === "VERIFIED_ON_DEVICE";
  // An unverified response cannot change an entitlement previously confirmed by RevenueCat.
  if (verified && revision === customerInfoRevision) {
    const active = Boolean(entitlement?.isActive);
    if (!active) withdrawOnlineLoading();
    update({ active });
  }
  return verified;
}
// Online loading is a Premium feature: losing Premium (e.g. a refund) also
// withdraws the opt-in, so a later purchase starts disabled again.
function withdrawOnlineLoading() {
  try {
    if (localStorage.getItem(REMOTE_GEOMETRY_KEY) === "enabled") localStorage.setItem(REMOTE_GEOMETRY_KEY, "disabled");
  } catch { /* Without storage there is no saved opt-in. */ }
}
async function loadAppUserId() {
  try {
    const { appUserID } = await sdk.getAppUserID();
    update({ appUserId: appUserID || null });
  } catch {
    update({ appUserId: null });
  }
}
async function loadOffering() {
  const offerings = await sdk.getOfferings();
  const lifetime = offerings.current?.availablePackages.find(pkg =>
    pkg.packageType === "LIFETIME" && pkg.product.identifier === config.product &&
    pkg.product.productCategory === "NON_SUBSCRIPTION");
  update({ package: lifetime ?? null });
}
export async function initializePremium(): Promise<void> {
  if (!android()) return;
  if (!initialization) {
    initialization = (async () => {
      update({ status: "loading" });
      try {
        if (!config.androidPublicApiKey.startsWith("goog_")) throw new Error("Missing Google Play SDK configuration");
        const module = await import("@revenuecat/purchases-capacitor");
        sdk = module.Purchases;
        if (!configured) {
          await sdk.configure({ apiKey: config.androidPublicApiKey,
            entitlementVerificationMode: module.ENTITLEMENT_VERIFICATION_MODE.INFORMATIONAL });
          configured = true;
        }
        if (!listening) {
          await sdk.addCustomerInfoUpdateListener(info => {
            const revision = ++customerInfoRevision;
            const verified = applyCustomerInfo(info, revision);
            update({ status: verified ? "ready" : "error" });
          });
          listening = true;
        }
        const revision = ++customerInfoRevision;
        const verified = applyCustomerInfo((await sdk.getCustomerInfo()).customerInfo, revision);
        await loadAppUserId();
        if (revision === customerInfoRevision) update({ status: verified ? "ready" : "error" });
        // Unavailable store products must not revoke an already owned entitlement.
        try { await loadOffering(); } catch { /* The purchase dialog provides a retry. */ }
        if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") void refreshPremium().catch(() => undefined);
        });
      } catch (error) {
        // A failed startup lookup must not erase a verified listener update already stored in active.
        update({ status: "error" });
        initialization = undefined;
        throw error;
      }
    })();
  }
  return initialization;
}
export async function refreshPremium(): Promise<void> {
  if (!android()) return;
  await initializePremium();
  if (!refreshing) {
    refreshing = (async () => {
      const revision = ++customerInfoRevision;
      update({ status: "loading" });
      let verified: boolean;
      try {
        verified = applyCustomerInfo((await sdk.getCustomerInfo()).customerInfo, revision);
        if (revision === customerInfoRevision) await loadAppUserId();
      } catch (error) {
        if (revision === customerInfoRevision) {
          update({ status: "error" });
          throw error;
        }
        return;
      }
      if (revision === customerInfoRevision) update({ status: verified ? "ready" : "error" });
      // Product availability is separate from whether RevenueCat verified an entitlement.
      try { await loadOffering(); } catch { /* The dialog reports unavailable purchase details. */ }
    })().finally(() => { refreshing = undefined; });
  }
  return refreshing;
}
export type PurchaseOutcome = "purchased" | "cancelled" | "pending";
export async function purchasePremium(): Promise<PurchaseOutcome> {
  if (!android()) throw new Error("Google Play purchases require the Android app");
  await initializePremium();
  if (premiumActive()) return "purchased";
  const pkg = state.package;
  if (!pkg) throw new Error("Premium product unavailable");
  const revision = ++customerInfoRevision;
  try {
    const { customerInfo } = await sdk.purchasePackage({ aPackage: pkg });
    const verified = applyCustomerInfo(customerInfo, revision);
    if (revision === customerInfoRevision) update({ status: verified ? "ready" : "error" });
    return premiumActive() ? "purchased" : "pending";
  } catch (error) {
    const failure = error as { userCancelled?: boolean; code?: string | number };
    if (failure.userCancelled || String(failure.code) === "1") return "cancelled";
    if (String(failure.code) === "20") return "pending";
    throw error;
  }
}
export async function restorePremium(): Promise<boolean | null> {
  if (!android()) throw new Error("Google Play purchases require the Android app");
  await initializePremium();
  if (restoring) return restoring;
  const operation = (async (): Promise<boolean | null> => {
    const revision = ++customerInfoRevision;
    try {
      const verified = applyCustomerInfo((await sdk.restorePurchases()).customerInfo, revision);
      if (revision !== customerInfoRevision) return premiumActive();
      update({ status: verified ? "ready" : "error" });
      if (!verified) return null;
      return premiumActive();
    } catch (error) {
      if (revision !== customerInfoRevision) return premiumActive();
      update({ status: "error" });
      throw error;
    }
  })();
  const inFlight = operation.finally(() => {
    if (restoring === inFlight) restoring = undefined;
  });
  restoring = inFlight;
  return inFlight;
}
