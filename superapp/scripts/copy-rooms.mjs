// Decodes the hivey fleet page's room wallpapers (stored base64 in the agent-map skill) into
// public/rooms/<id>.jpg, so the chat backgrounds match the Tasks room and ship inside the app.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const src = "../skills/hivey-agent-map/scripts/fleet/rooms";
const dst = "public/rooms";
mkdirSync(dst, { recursive: true });
for (const f of readdirSync(src)) {
  if (!f.endsWith(".jpg.b64")) continue;
  const out = `${dst}/${f.slice(0, -4)}`;
  if (existsSync(out)) continue;
  writeFileSync(out, Buffer.from(readFileSync(`${src}/${f}`, "utf8"), "base64"));
}
