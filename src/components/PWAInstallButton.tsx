import React, {useState} from 'react';
import {Check, Download} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  label?: string;
  prominent?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  label = 'Download App',
  prominent = false,
}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return (
      <span className="inline-flex items-center gap-1 border border-neutral-700 px-2.5 py-1.5 text-[11px] font-mono text-neutral-300">
        <Check className="h-3.5 w-3.5" />
        Installed · Offline Ready
      </span>
    );
  }

  const handleClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (!ok) setShowGuide(true);
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          prominent
            ? 'inline-flex w-full items-center justify-center gap-2 border-2 border-white bg-white px-4 py-3 text-xs font-bold uppercase tracking-wider text-black hover:bg-neutral-200 min-h-[46px]'
            : 'inline-flex items-center gap-1.5 border border-white bg-white px-3 py-2 text-xs font-semibold text-black hover:bg-neutral-200 whitespace-nowrap shrink-0 min-h-[40px]'
        }
      >
        <Download className="h-3.5 w-3.5" />
        {label}
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-5 text-white text-left">
            <h3 className="text-base font-bold">{label}</h3>
            <p className="mt-2 text-xs text-neutral-300 leading-relaxed">
              {isIOS
                ? '1. Tap the Share button in Safari.\n2. Scroll down and tap "Add to Home Screen".\nOnce added, this mode works offline via Bluetooth or Hotspot.'
                : 'Tap your browser menu (⋮) and choose "Install app" or "Add to Home screen". It installs locally in under 1 MB with full offline support.'}
            </p>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full border border-white bg-white py-2.5 text-sm font-semibold text-black hover:bg-neutral-200 min-h-[44px]"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
};
