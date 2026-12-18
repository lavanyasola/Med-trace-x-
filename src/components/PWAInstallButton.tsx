import { useState } from 'react';
import { Download, ExternalLink, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  variant?: 'sidebar' | 'topbar';
}

export function PWAInstallButton({ variant = 'topbar' }: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, isEmbedded, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  const buttonClass =
    variant === 'sidebar'
      ? 'flex w-full items-center justify-center gap-2 rounded-xl border border-cyan-400/30 bg-cyan-500/15 px-3.5 py-2.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25'
      : 'inline-flex items-center gap-1.5 rounded-lg border border-cyan-200 bg-cyan-50 px-3 py-2 text-xs font-semibold text-cyan-900 transition-colors hover:bg-cyan-100 whitespace-nowrap shrink-0';

  return (
    <>
      <button type="button" onClick={handleClick} className={buttonClass}>
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span>{isInstallable ? 'Install MedTraceX' : 'Download App'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#0b162c] text-cyan-400">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-medium text-cyan-700">FIND. VERIFY. TRACK. TRUST.</div>
                  <h3 className="text-base font-bold text-slate-900">Install MedTraceX App</h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs text-slate-600">
              {isEmbedded && (
                <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-3.5 text-cyan-950">
                  <div className="font-semibold">Open Standalone Window to Install</div>
                  <p className="mt-1">
                    Browsers block app installation prompts inside embedded preview panes. Open
                    MedTraceX directly in its own browser tab, then click{' '}
                    <span className="font-semibold">Install MedTraceX</span> or the address-bar
                    install icon.
                  </p>
                  <a
                    href={window.location.origin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-lg bg-[#0b162c] px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Open App in Full Tab
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}

              {isIOS ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="font-semibold text-slate-900">iPhone / iPad (Safari)</div>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                    <li>
                      Tap the <span className="font-semibold">Share</span> icon in the Safari
                      toolbar.
                    </li>
                    <li>
                      Scroll down and tap <span className="font-semibold">Add to Home Screen</span>.
                    </li>
                    <li>
                      Launch <span className="font-semibold">MedTraceX</span> from your home screen
                      to open straight into the dashboard.
                    </li>
                  </ol>
                </div>
              ) : (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="font-semibold text-slate-900">
                    Android, Windows, Mac & Chromebook (Chrome / Edge)
                  </div>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                    <li>Open MedTraceX in its own browser tab (not inside a preview frame).</li>
                    <li>
                      Click <span className="font-semibold">Install MedTraceX</span> in the app
                      header or the install icon in the browser address bar.
                    </li>
                    <li>
                      Opening the downloaded app launches directly into the{' '}
                      <span className="font-semibold">MedTraceX</span> dashboard in standalone app
                      mode.
                    </li>
                  </ol>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-4 w-full rounded-lg border border-slate-200 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="h-3.5 w-3.5" />
      <span>Offline Mode — Showing cached MedTraceX data</span>
    </div>
  );
}
