import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { api } from "./lib/api";

// Blocked loads (CSP) end up in ~/Library/Logs/superapp/ui.log.
document.addEventListener("securitypolicyviolation", (e) => {
  // Excalidraw always lists a CDN copy of its fonts as a backup; blocking it is expected (the bundled fonts load).
  if (e.blockedURI.startsWith("https://esm.sh/@excalidraw/")) return;
  api.uiLog(`csp blocked ${e.violatedDirective}: ${e.blockedURI.slice(0, 120)}`);
});

// Excalidraw loads its fonts from here (copied into public/ by scripts/copy-fonts.mjs), not a CDN.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";

const root = document.getElementById("root");
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
