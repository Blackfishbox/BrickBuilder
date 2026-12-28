// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  configure: vi.fn(), listen: vi.fn(), info: vi.fn(), offerings: vi.fn(), buy: vi.fn(), restore: vi.fn(), userId: vi.fn(),
}));
vi.mock("@revenuecat/purchases-capacitor", () => ({
  ENTITLEMENT_VERIFICATION_MODE: { INFORMATIONAL: "INFORMATIONAL" },
  Purchases: {
    configure: mocks.configure, addCustomerInfoUpdateListener: mocks.listen, getCustomerInfo: mocks.info,
    getOfferings: mocks.offerings, purchasePackage: mocks.buy, restorePurchases: mocks.restore,
    getAppUserID: mocks.userId,
  },
}));
const info = (owned = false, verification = "VERIFIED") => ({
  entitlements: { verification, active: owned ? { brickbuilder_premium: { isActive: true } } : {} },
});
const pkg = { packageType: "LIFETIME", product: {
  identifier: "brickbuilder_premium", productCategory: "NON_SUBSCRIPTION", priceString: "€4.99",
} };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); localStorage.clear();
  vi.stubEnv("VITE_NATIVE_ANDROID", "true");
  mocks.configure.mockResolvedValue(undefined); mocks.listen.mockResolvedValue("listener");
  mocks.info.mockResolvedValue({ customerInfo: info() });
  mocks.offerings.mockResolvedValue({ current: { availablePackages: [pkg] } });
  mocks.userId.mockResolvedValue({ appUserID: "rc-user-123" });
  mocks.buy.mockResolvedValue({ customerInfo: info(true) });
  mocks.restore.mockResolvedValue({ customerInfo: info(true) });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("Android lifetime Premium", () => {
  it("never initializes billing or unlocks paid features in a PWA", async () => {
    vi.stubEnv("VITE_NATIVE_ANDROID", "false");
    const store = await import("./store");
    await store.initializePremium();
    expect(mocks.configure).not.toHaveBeenCalled();
    expect(store.premiumActive()).toBe(false);
  });
  it("withdraws the online loading opt-in only once Premium is verifiably gone", async () => {
    const key = "brickbuilder.remote-geometry.v1";
    localStorage.setItem(key, "enabled");
    mocks.info.mockResolvedValue({ customerInfo: info(false, "FAILED") });
    const store = await import("./store");
    await store.initializePremium();
    expect(localStorage.getItem(key)).toBe("enabled");
    mocks.info.mockResolvedValue({ customerInfo: info(false) });
    await store.refreshPremium();
    expect(localStorage.getItem(key)).toBe("disabled");
  });
  it("initializes only once, requests verification, and ignores forged local ownership", async () => {
    localStorage.setItem("brickbuilder.premium", "true");
    const store = await import("./store");
    await Promise.all([store.initializePremium(), store.initializePremium()]);
    expect(mocks.configure).toHaveBeenCalledOnce();
    expect(mocks.configure).toHaveBeenCalledWith({
      apiKey: expect.stringMatching(/^goog_/), entitlementVerificationMode: "INFORMATIONAL",
    });
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().package).toEqual(pkg);
    expect(store.getPremiumState().appUserId).toBe("rc-user-123");
  });
  it.each([
    { updateOwned: true, initialOwned: false },
    { updateOwned: false, initialOwned: true },
  ])("keeps a verified customer update received during startup authoritative ($updateOwned)", async ({
    updateOwned, initialOwned,
  }) => {
    const delayedInitialInfo = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(delayedInitialInfo.promise);
    const store = await import("./store");

    const initialization = store.initializePremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledOnce());
    mocks.listen.mock.calls[0][0](info(updateOwned));
    expect(store.premiumActive()).toBe(updateOwned);

    delayedInitialInfo.resolve({ customerInfo: info(initialOwned) });
    await initialization;

    expect(store.premiumActive()).toBe(updateOwned);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("preserves a verified live entitlement when startup lookup fails, then applies the retry result", async () => {
    const delayedInitialInfo = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(delayedInitialInfo.promise);
    const store = await import("./store");

    const initialAttempt = store.initializePremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledOnce());
    mocks.listen.mock.calls[0][0](info(true));
    expect(store.premiumActive()).toBe(true);

    delayedInitialInfo.reject(new Error("offline"));
    await expect(initialAttempt).rejects.toThrow("offline");
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("error");

    mocks.info.mockResolvedValueOnce({ customerInfo: info(false) });
    await store.initializePremium();

    expect(mocks.info).toHaveBeenCalledTimes(2);
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
    expect(mocks.configure).toHaveBeenCalledOnce();
    expect(mocks.listen).toHaveBeenCalledOnce();
  });
  it("unlocks only after a successful purchase confirms the active entitlement", async () => {
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.purchasePremium()).toBe("purchased");
    expect(mocks.buy).toHaveBeenCalledWith({ aPackage: pkg });
    expect(store.premiumActive()).toBe(true);
  });
  it("allows another purchase after Google Play rejects the first attempt", async () => {
    mocks.buy.mockRejectedValueOnce(new Error("Google Play unavailable"));
    const store = await import("./store");
    await store.initializePremium();

    await expect(store.purchasePremium()).rejects.toThrow("Google Play unavailable");
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().package).toEqual(pkg);

    mocks.buy.mockResolvedValueOnce({ customerInfo: info(true) });
    await expect(store.purchasePremium()).resolves.toBe("purchased");
    expect(mocks.buy).toHaveBeenCalledTimes(2);
    expect(store.premiumActive()).toBe(true);
  });
  it.each([{ userCancelled: true }, { code: "1" }, { code: 1 }])("does not unlock a cancelled purchase", async failure => {
    mocks.buy.mockRejectedValueOnce(failure);
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.purchasePremium()).toBe("cancelled");
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
    expect(store.getPremiumState().package).toEqual(pkg);

    mocks.buy.mockResolvedValueOnce({ customerInfo: info(true) });
    await expect(store.purchasePremium()).resolves.toBe("purchased");
    expect(mocks.buy).toHaveBeenCalledTimes(2);
    expect(store.premiumActive()).toBe(true);
  });
  it("leaves pending payments locked and accepts the later verified update", async () => {
    mocks.buy.mockRejectedValue({ code: "20" });
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.purchasePremium()).toBe("pending");
    expect(store.premiumActive()).toBe(false);
    mocks.listen.mock.calls[0][0](info(true));
    expect(store.premiumActive()).toBe(true);
  });
  it("does not unlock a purchase result without its entitlement", async () => {
    mocks.buy.mockResolvedValue({ customerInfo: info() });
    const store = await import("./store");
    expect(await store.purchasePremium()).toBe("pending");
    expect(store.premiumActive()).toBe(false);
  });
  it("keeps a purchase locked until a later verified customer update", async () => {
    mocks.buy.mockResolvedValue({ customerInfo: info(true, "NOT_REQUESTED") });
    const store = await import("./store");
    await store.initializePremium();

    expect(await store.purchasePremium()).toBe("pending");
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("error");

    mocks.listen.mock.calls[0][0](info(true, "VERIFIED"));
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("restores a purchase and revokes access when RevenueCat reports a refund", async () => {
    const store = await import("./store");
    expect(await store.restorePremium()).toBe(true);
    expect(store.premiumActive()).toBe(true);
    mocks.listen.mock.calls[0][0](info());
    expect(store.premiumActive()).toBe(false);
  });
  it("returns an unverified result when a restored customer status cannot be verified", async () => {
    mocks.restore.mockResolvedValueOnce({ customerInfo: info(false, "FAILED") });
    const store = await import("./store");
    await store.initializePremium();

    expect(await store.restorePremium()).toBeNull();
    expect(store.getPremiumState().status).toBe("error");
    expect(store.premiumActive()).toBe(false);
  });
  it("shares one in-flight RevenueCat restore across concurrent callers", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const pendingRestore = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.restore.mockReturnValueOnce(pendingRestore.promise);

    const firstResult = store.restorePremium();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledOnce());
    const secondResult = store.restorePremium();

    expect(mocks.restore).toHaveBeenCalledOnce();
    pendingRestore.resolve({ customerInfo: info(true) });

    await expect(firstResult).resolves.toBe(true);
    await expect(secondResult).resolves.toBe(true);
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("keeps a newer refresh authoritative when an older restore finishes later", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const olderRestore = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.restore.mockReturnValueOnce(olderRestore.promise);
    const restoreResult = store.restorePremium();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledOnce());

    const newerRefresh = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(newerRefresh.promise);
    const refreshResult = store.refreshPremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(2));

    newerRefresh.resolve({ customerInfo: info(true) });
    await refreshResult;
    olderRestore.resolve({ customerInfo: info(false) });

    await expect(restoreResult).resolves.toBe(true);
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("keeps a newer restore authoritative when an older refresh finishes later", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const olderRefresh = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(olderRefresh.promise);
    const refreshResult = store.refreshPremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(2));

    const newerRestore = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.restore.mockReturnValueOnce(newerRestore.promise);
    const restoreResult = store.restorePremium();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledOnce());

    newerRestore.resolve({ customerInfo: info(false) });
    await expect(restoreResult).resolves.toBe(false);
    olderRefresh.resolve({ customerInfo: info(true) });
    await refreshResult;

    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not let an older refresh override a newer RevenueCat customer update", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const olderRefresh = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(olderRefresh.promise);
    const refreshResult = store.refreshPremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(2));

    mocks.listen.mock.calls[0][0](info(false));
    olderRefresh.resolve({ customerInfo: info(true) });
    await refreshResult;

    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("preserves confirmed access through a restore outage and applies the next verified result", async () => {
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.restorePremium()).toBe(true);
    expect(store.premiumActive()).toBe(true);

    mocks.restore.mockRejectedValueOnce(new Error("offline"));
    await expect(store.restorePremium()).rejects.toThrow("offline");
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("error");

    mocks.restore.mockResolvedValueOnce({ customerInfo: info() });
    await expect(store.restorePremium()).resolves.toBe(false);
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("allows another restore after RevenueCat rejects the first attempt", async () => {
    mocks.restore.mockRejectedValueOnce(new Error("offline"));
    const store = await import("./store");
    await store.initializePremium();

    await expect(store.restorePremium()).rejects.toThrow("offline");
    expect(store.getPremiumState().status).toBe("error");

    mocks.restore.mockResolvedValueOnce({ customerInfo: info(true) });
    await expect(store.restorePremium()).resolves.toBe(true);
    expect(mocks.restore).toHaveBeenCalledTimes(2);
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("keeps geometry permission separate and switches it off when Premium is revoked", async () => {
    const store = await import("./store");
    // The same module generation as this store, so both see one entitlement.
    const { remoteGeometryEnabled, setRemoteGeometryEnabled } = await import("../privacy/geometry-consent");
    await store.initializePremium();
    mocks.listen.mock.calls[0][0](info(true));
    expect(store.premiumActive()).toBe(true);
    setRemoteGeometryEnabled(true);
    expect(remoteGeometryEnabled()).toBe(true);
    mocks.listen.mock.calls[0][0](info());
    expect(store.premiumActive()).toBe(false);
    expect(remoteGeometryEnabled()).toBe(false);
    // Buying again starts with online loading switched off.
    mocks.listen.mock.calls[0][0](info(true));
    expect(remoteGeometryEnabled()).toBe(false);
  });
  it("retains SDK-cached access offline even if store offerings fail", async () => {
    mocks.info.mockResolvedValue({ customerInfo: info(true) });
    mocks.offerings.mockRejectedValue(new Error("offline"));
    const store = await import("./store");
    await store.initializePremium();
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("rejects entitlements whose signature verification failed", async () => {
    mocks.info.mockResolvedValue({ customerInfo: info(true, "FAILED") });
    const store = await import("./store");
    await store.initializePremium();
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("error");
  });
  it("marks a failed entitlement refresh as unverified and recovers after retry", async () => {
    const store = await import("./store");
    await store.initializePremium();
    mocks.info.mockRejectedValueOnce(new Error("offline"));
    await expect(store.refreshPremium()).rejects.toThrow("offline");
    expect(store.getPremiumState().status).toBe("error");
    mocks.info.mockResolvedValueOnce({ customerInfo: info() });
    await store.refreshPremium();
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("preserves confirmed access through an unverified refresh and applies the next verified result", async () => {
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.restorePremium()).toBe(true);
    expect(store.premiumActive()).toBe(true);

    mocks.info.mockResolvedValueOnce({ customerInfo: info(false, "FAILED") });
    await store.refreshPremium();
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("error");

    mocks.info.mockResolvedValueOnce({ customerInfo: info() });
    await store.refreshPremium();
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("preserves confirmed access through an unverified listener update and applies the next verified result", async () => {
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.restorePremium()).toBe(true);

    const onCustomerInfoUpdate = mocks.listen.mock.calls[0][0];
    onCustomerInfoUpdate(info(false, "FAILED"));
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("error");

    onCustomerInfoUpdate(info());
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("preserves confirmed access when customer-info refresh is unavailable", async () => {
    const store = await import("./store");
    await store.initializePremium();
    expect(await store.restorePremium()).toBe(true);

    mocks.info.mockRejectedValueOnce(new Error("offline"));
    await expect(store.refreshPremium()).rejects.toThrow("offline");
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("error");

    mocks.info.mockResolvedValueOnce({ customerInfo: info() });
    await store.refreshPremium();
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not let a delayed purchase override a newer RevenueCat customer update", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const delayedPurchase = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.buy.mockReturnValueOnce(delayedPurchase.promise);

    const purchaseResult = store.purchasePremium();
    await vi.waitFor(() => expect(mocks.buy).toHaveBeenCalledOnce());
    mocks.listen.mock.calls[0][0](info(true));
    delayedPurchase.resolve({ customerInfo: info(false) });

    await expect(purchaseResult).resolves.toBe("purchased");
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not let a delayed purchase override a newer restore result", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const delayedPurchase = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.buy.mockReturnValueOnce(delayedPurchase.promise);

    const purchaseResult = store.purchasePremium();
    await vi.waitFor(() => expect(mocks.buy).toHaveBeenCalledOnce());
    await expect(store.restorePremium()).resolves.toBe(true);
    delayedPurchase.resolve({ customerInfo: info(false) });

    await expect(purchaseResult).resolves.toBe("purchased");
    expect(store.premiumActive()).toBe(true);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not let a delayed purchase override a newer refresh result", async () => {
    const store = await import("./store");
    await store.initializePremium();
    const delayedPurchase = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.buy.mockReturnValueOnce(delayedPurchase.promise);

    const purchaseResult = store.purchasePremium();
    await vi.waitFor(() => expect(mocks.buy).toHaveBeenCalledOnce());

    const newerRefresh = deferred<{ customerInfo: ReturnType<typeof info> }>();
    mocks.info.mockReturnValueOnce(newerRefresh.promise);
    const refreshResult = store.refreshPremium();
    await vi.waitFor(() => expect(mocks.info).toHaveBeenCalledTimes(2));

    newerRefresh.resolve({ customerInfo: info() });
    await refreshResult;
    delayedPurchase.resolve({ customerInfo: info(true) });

    await expect(purchaseResult).resolves.toBe("pending");
    expect(store.premiumActive()).toBe(false);
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("keeps a verified entitlement status when only the product offering is unavailable", async () => {
    const store = await import("./store");
    await store.initializePremium();
    mocks.offerings.mockRejectedValueOnce(new Error("store unavailable"));
    await expect(store.refreshPremium()).resolves.toBeUndefined();
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not offer subscriptions or consumables as lifetime Premium", async () => {
    mocks.offerings.mockResolvedValue({ current: { availablePackages: [
      { ...pkg, packageType: "MONTHLY" },
      { ...pkg, product: { ...pkg.product, productCategory: "SUBSCRIPTION" } },
    ] } });
    const store = await import("./store");
    await store.initializePremium();
    expect(store.getPremiumState().package).toBeNull();
    await expect(store.purchasePremium()).rejects.toThrow("unavailable");
    expect(mocks.buy).not.toHaveBeenCalled();
  });
  it("allows retrying initialization after a temporary connection failure", async () => {
    mocks.configure.mockRejectedValueOnce(new Error("offline"));
    const store = await import("./store");
    await expect(store.initializePremium()).rejects.toThrow("offline");
    await store.initializePremium();
    expect(store.getPremiumState().status).toBe("ready");
  });
  it("does not configure or attach listeners twice when an initial entitlement request fails", async () => {
    mocks.info.mockRejectedValueOnce(new Error("offline"));
    const store = await import("./store");
    await expect(store.initializePremium()).rejects.toThrow("offline");
    await store.initializePremium();
    expect(mocks.configure).toHaveBeenCalledOnce();
    expect(mocks.listen).toHaveBeenCalledOnce();
    expect(store.getPremiumState().status).toBe("ready");
  });
});
