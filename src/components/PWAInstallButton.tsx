import React, {useState} from 'react';
import {Download} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="inline-flex items-center gap-1.5 border border-white bg-white px-3 py-2 text-xs font-semibold text-black hover:bg-neutral-200 whitespace-nowrap shrink-0 min-h-[40px]"
      >
        <Download className="h-3.5 w-3.5" />
        Install App
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className="inline-flex items-center gap-1.5 border border-neutral-600 bg-black px-3 py-2 text-xs font-medium text-white hover:border-white whitespace-nowrap shrink-0 min-h-[40px]"
      >
        <Download className="h-3.5 w-3.5" />
        Install App
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="w-full max-w-sm border border-white bg-black p-5 text-white">
            <h3 className="text-base font-bold">Install MonoCam on Phone</h3>
            <p className="mt-2 text-sm text-neutral-300 leading-relaxed">
              {isIOS
                ? '1. Tap Share in Safari.\n2. Tap "Add to Home Screen".'
                : 'Open browser menu (⋮) and tap "Install app" or "Add to Home screen" to run this phone as a dedicated CCTV camera.'}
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
