"use client";

import { useEffect, useState } from "react";

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** Register once at the app root, even on the receipt or kiosk pages. */
export function PwaRegistration() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_KANTON_DESKTOP === "1") return;
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
        .catch(() => { /* Browser installation may still be available through its menu. */ });
    }
  }, []);
  return null;
}

/** Show a native installation prompt where supported, or browser-specific instructions. */
export function InstallAppButton({ dark = false }: { dark?: boolean }) {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);
  const [platform, setPlatform] = useState<"ios" | "android" | "desktop">("desktop");
  useEffect(() => {
    const display = window.matchMedia("(display-mode: standalone)");
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    setPlatform(ios ? "ios" : /Android/.test(navigator.userAgent) ? "android" : "desktop");
    const sync = () => setInstalled(display.matches ||
      !!(navigator as Navigator & { standalone?: boolean }).standalone);
    sync();
    const capture = (event: Event) => {
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    };
    const onInstalled = () => { setInstalled(true); setPrompt(null); setHelp(false); };
    window.addEventListener("beforeinstallprompt", capture);
    window.addEventListener("appinstalled", onInstalled);
    display.addEventListener("change", sync);
    return () => {
      window.removeEventListener("beforeinstallprompt", capture);
      window.removeEventListener("appinstalled", onInstalled);
      display.removeEventListener("change", sync);
    };
  }, []);

  async function install() {
    if (!prompt) { setHelp((open) => !open); return; }
    try {
      await prompt.prompt();
      const result = await prompt.userChoice;
      if (result.outcome === "accepted") { setInstalled(true); setHelp(false); }
    } catch { setHelp(true); }
    finally { setPrompt(null); }
  }

  if (installed || process.env.NEXT_PUBLIC_KANTON_DESKTOP === "1") return null;
  return <>
    <button type="button" className="btn ghost sm pwa-install-button" onClick={install}
      style={dark ? { color: "var(--on-ink)", borderColor: "var(--on-ink-dim)" } : undefined}
      aria-expanded={help}>Install app</button>
    {help && <section className="pwa-install-help" role="region" aria-label="Install Kanton Hotel">
      <div className="spread" style={{ alignItems: "center" }}>
        <h3>Install Kanton Hotel</h3>
        <button type="button" className="btn ghost sm" onClick={() => setHelp(false)}>Close</button>
      </div>
      {platform === "ios" ? <p>Open this site in Safari, tap Share, select <b>Add to Home Screen</b>, then Add.</p> :
        platform === "android" ? <p>Open this site in Chrome, tap the three-dot menu and select <b>Install app</b> or <b>Add to Home screen</b>.</p> :
        <p>In Chrome or Edge, use the installation icon in the address bar or the browser menu for <b>Install app</b>. On supported macOS versions, Safari offers File → Add to Dock.</p>}
      <p className="small muted">If you are inside another app’s browser, open this website in your regular browser first.</p>
    </section>}
  </>;
}
