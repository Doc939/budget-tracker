'use client';

import { useEffect, useState } from 'react';
import { Download, Share2, X } from 'lucide-react';

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};
type NavigatorWithStandalone = Navigator & { standalone?: boolean };

export function InstallAppButton({ compact = false }: { compact?: boolean }) {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isIOS, setIsIOS] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showInstructions, setShowInstructions] = useState(false);

  useEffect(() => {
    const standalone = window.matchMedia('(display-mode: standalone)').matches
      || (navigator as NavigatorWithStandalone).standalone === true;
    const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent)
      || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    setIsInstalled(standalone);
    setIsIOS(ios);
    setIsMobile(ios || /Android/i.test(navigator.userAgent));

    const handleInstallPrompt = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleInstallPrompt);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleInstallPrompt);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  if (isInstalled || (!installPrompt && !isMobile)) return null;

  const label = isIOS ? 'Zum Home-Bildschirm' : 'App installieren';
  async function handleInstall() {
    if (!installPrompt) {
      setShowInstructions(current => !current);
      return;
    }
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    setInstallPrompt(null);
    if (choice.outcome === 'accepted') setIsInstalled(true);
  }

  return (
    <span className={'install-button-wrap' + (compact ? ' is-compact' : '')}>
      <button
        type="button"
        className={'btn secondary install-button' + (compact ? ' compact' : '')}
        aria-label={label}
        aria-expanded={showInstructions}
        aria-controls="install-instructions"
        onClick={() => void handleInstall()}
      >
        {isIOS ? <Share2 aria-hidden="true" /> : <Download aria-hidden="true" />}
        <span>{label}</span>
      </button>
      {showInstructions && (
        <div className="install-help" id="install-instructions" role="status">
          <div className="install-help-head">
            <strong>Sakinly Budget zum Startbildschirm</strong>
            <button
              type="button"
              className="install-help-close"
              aria-label="Hinweis schließen"
              onClick={() => setShowInstructions(false)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <p>
            {isIOS
              ? <>Öffne diese Seite in <strong>Safari</strong>, tippe auf <strong>Teilen</strong> und wähle <strong>Zum Home-Bildschirm</strong>.</>
              : <>Öffne das Browsermenü und wähle <strong>App installieren</strong> oder <strong>Zum Startbildschirm hinzufügen</strong>.</>}
          </p>
        </div>
      )}
    </span>
  );
}