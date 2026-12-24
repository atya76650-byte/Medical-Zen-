import React from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { RefreshCw, X } from 'lucide-react';
import { useI18n } from '../../i18n/index.tsx';

export const PWAUpdateBanner: React.FC = () => {
  const { t } = useI18n();
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed bottom-[calc(66px+env(safe-area-inset-bottom,0px))] md:bottom-5 right-3 left-3 md:left-auto md:w-96 z-50 bg-slate-900 text-white rounded-2xl shadow-xl border border-slate-700 px-4 py-3 flex items-center justify-between gap-3"
    >
      <p className="text-xs font-medium leading-snug">{t('pwa.updateTitle')}</p>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void updateServiceWorker(true)}
          className="px-3 py-1.5 bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 min-h-[36px]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>{t('pwa.updateBtn')}</span>
        </button>
        <button
          type="button"
          aria-label={t('shell.dismiss')}
          onClick={() => setNeedRefresh(false)}
          className="p-1.5 text-slate-400 hover:text-white rounded-lg min-h-[36px] min-w-[36px] flex items-center justify-center"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
