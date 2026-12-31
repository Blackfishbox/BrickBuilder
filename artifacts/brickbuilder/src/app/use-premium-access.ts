import { useState } from 'react';
import { usePremium } from '@/features/premium/usePremium';
import { isAndroidBuild } from '@/features/privacy/geometry-consent';

export type PremiumTool = "export" | "submodels" | "flex" | "joints";

/** Premium tools and the dialog that unlocks them. Android only; the web app includes everything. */
export function usePremiumAccess() {
  const premium = usePremium();
  const submodelAccess = !isAndroidBuild() || premium.active;
  const flexAccess = !isAndroidBuild() || premium.active;
  const jointAccess = !isAndroidBuild() || premium.active;
  const [premiumReturnToJoints, setPremiumReturnToJoints] = useState(false);
  const [premiumOpen, setPremiumOpen] = useState(false);
  const [premiumPreviewMode, setPremiumPreviewMode] = useState(false);
  const [premiumReturnToExport, setPremiumReturnToExport] = useState(false);
  const [premiumReturnToSubmodels, setPremiumReturnToSubmodels] = useState(false);
  const [premiumReturnToFlex, setPremiumReturnToFlex] = useState(false);
  /** Opens the purchase dialog; the requested tool opens afterwards if it was unlocked. */
  const requestPremium = (tool: PremiumTool) => {
    if (tool === "export") setPremiumReturnToExport(true);
    if (tool === "submodels") setPremiumReturnToSubmodels(true);
    if (tool === "flex") setPremiumReturnToFlex(true);
    if (tool === "joints") setPremiumReturnToJoints(true);
    setPremiumPreviewMode(false);
    setPremiumOpen(true);
  };
  const previewPremium = () => {
      setPremiumReturnToSubmodels(false);
      setPremiumReturnToFlex(false);
      setPremiumReturnToJoints(false);
      setPremiumReturnToExport(false);
      setPremiumPreviewMode(true);
      setPremiumOpen(true);
  };
  /** Closes the dialog and returns the tools that were waiting for it. */
  const closePremium = (): PremiumTool[] => {
    setPremiumOpen(false);
    setPremiumPreviewMode(false);
    setPremiumReturnToSubmodels(false);
    setPremiumReturnToFlex(false);
    setPremiumReturnToJoints(false);
    setPremiumReturnToExport(false);
    return [
      ...(premiumReturnToSubmodels ? ["submodels" as const] : []),
      ...(premiumReturnToFlex ? ["flex" as const] : []),
      ...(premiumReturnToJoints ? ["joints" as const] : []),
      ...(premiumReturnToExport ? ["export" as const] : []),
    ];
  };
  return {
    premium, submodelAccess, flexAccess, jointAccess, premiumOpen, setPremiumOpen, premiumPreviewMode,
    setPremiumPreviewMode, requestPremium, previewPremium, closePremium,
  };
}

export type PremiumAccess = ReturnType<typeof usePremiumAccess>;
