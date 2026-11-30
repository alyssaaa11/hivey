// Copies Excalidraw's fonts into public/ so drawings render offline (the CSP blocks font CDNs).
// Xiaolai (CJK, 12 MB) is skipped; Excalidraw falls back to system fonts for those glyphs.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
const src = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";
const dst = "public/excalidraw/fonts";
mkdirSync(dst, { recursive: true });
for (const f of readdirSync(src)) {
  if (f === "Xiaolai" || existsSync(`${dst}/${f}`)) continue;
  cpSync(`${src}/${f}`, `${dst}/${f}`, { recursive: true });
}
