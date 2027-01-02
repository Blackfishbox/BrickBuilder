import type { EditorPanels } from './use-editor-panels';
import type { PartSelection } from './use-part-selection';
import type { PremiumAccess } from './use-premium-access';
import type { SubmodelVisibility } from './use-submodel-visibility';
import type { ThemePreference } from './use-theme-preference';
import JointControls from '@/features/editor/JointControls';

interface JointMenuProps {
  appearance: ThemePreference;
  premiumAccess: PremiumAccess;
  submodels: SubmodelVisibility;
  selection: PartSelection;
  panels: EditorPanels;
  portalOnMobile: boolean;
  label?: string;
}

/** Joint controls, or the purchase dialog. */
export default function JointMenu({ appearance, premiumAccess, submodels, selection, panels, portalOnMobile, label }: JointMenuProps) {
  const { theme } = appearance;
  const { jointAccess, requestPremium } = premiumAccess;
  const { setSubmodelsOpen } = submodels;
  const { setGroupSelectionOpen } = selection;
  const { jointOpen, setJointOpen, joints, setFlexOpen, setFinePositionOpen, setTiltControlsOpen } = panels;
  return <JointControls
    joints={joints} open={jointOpen} darkMode={theme === 'dark'} portalOnMobile={portalOnMobile} label={label}
    onOpenChange={next => {
      if (next) { setTiltControlsOpen(false); setFinePositionOpen(false); setGroupSelectionOpen(false); setFlexOpen(false); setSubmodelsOpen(false); }
      setJointOpen(next);
    }}
    locked={!jointAccess}
    onLocked={() => requestPremium("joints")} />;
}
