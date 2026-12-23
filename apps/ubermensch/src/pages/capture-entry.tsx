import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { t, uiLocale } from '@/lib/i18n';
import { followSystemTheme } from '@/lib/theme';
import { CapturePage } from '@/pages/capture';

import '@/styles/index.css';

followSystemTheme();
document.documentElement.lang = uiLocale();
document.title = t('previewHeading');

const id = decodeURIComponent(location.hash.slice(1));
const root = document.getElementById('app');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <CapturePage id={id} />
    </StrictMode>,
  );
}
