import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { I18nProvider } from '@/i18n/I18nProvider';
import { registerPwa } from '@/app/registerPwa';
import { applyColorTheme, readColorTheme } from '@/platform/color-theme';
import { installAndroidBackNavigation } from '@/platform/android-back';
import { startSeasonalBranding } from '@/platform/seasonal-branding';

import './index.css';
import './dark-theme.css';
import './brand-theme.css';
import './floating-menu-theme.css';

applyColorTheme(readColorTheme());
const removeSeasonalBranding = startSeasonalBranding();
if (import.meta.hot) import.meta.hot.dispose(removeSeasonalBranding);
const removeAndroidBackNavigation = installAndroidBackNavigation();
if (import.meta.hot) import.meta.hot.dispose(removeAndroidBackNavigation);
registerPwa();

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <I18nProvider>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </I18nProvider>,
);
