import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App, { MenuWindowApp } from "./App";
import { FavBarApp } from "./FavBar";
import "./styles.css";
import { api } from "./lib/api";
import { applyPromptColor, PROMPT_COLOR_KEY } from "./lib/promptColor";

// hivey: your prompts in the colour picked in Settings, in every window
applyPromptColor();
window.addEventListener("storage", (e) => { if (e.key === PROMPT_COLOR_KEY) applyPromptColor(); });

// Blocked loads (CSP) end up in ~/Library/Logs/superapp/ui.log.
document.addEventListener("securitypolicyviolation", (e) => {
  // Excalidraw always lists a CDN copy of its fonts as a backup; blocking it is expected (the bundled fonts load).
  if (e.blockedURI.startsWith("https://esm.sh/@excalidraw/")) return;
  api.uiLog(`csp blocked ${e.violatedDirective}: ${e.blockedURI.slice(0, 120)}`);
});

// Excalidraw loads its fonts from here (copied into public/ by scripts/copy-fonts.mjs), not a CDN.
(window as unknown as { EXCALIDRAW_ASSET_PATH: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";

const root = document.getElementById("root");
// index.html?menu=1 is the menu popped out into its own window.
const menuWindow = new URLSearchParams(location.search).get("menu") === "1";
// hivey: index.html?favs=1 is the ⭐ Favorites bar in its own window; ?favs=tasks the 📋 Tasks bar.
const favsParam = new URLSearchParams(location.search).get("favs");
const favsWindow = favsParam === "1" || favsParam === "tasks";
if (root) createRoot(root).render(<StrictMode>{favsWindow ? <FavBarApp tasks={favsParam === "tasks"} /> : menuWindow ? <MenuWindowApp /> : <App />}</StrictMode>);
