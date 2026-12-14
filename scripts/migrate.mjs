// Copies the pictures of the local Bildraum into Supabase (run once, on this laptop).
//   $env:SUPABASE_URL = "https://xxxx.supabase.co"
//   $env:SUPABASE_SERVICE_ROLE_KEY = "..."          (Supabase > Project Settings > API > service_role / secret key; never put it in a file or in git)
//   node bildraum-web\scripts\migrate.mjs tablet-test\interactive\collage\data [--with-canvas]
// --with-canvas also copies the pictures/texts that are on the Bildraum and Raum 3D right now and the colour.
import fs from "node:fs";
import path from "node:path";

const dataDir = process.argv[2];
const withCanvas = process.argv.includes("--with-canvas");
const url = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dataDir || !url || !key) {
  console.error("Usage: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, then: node migrate.mjs <data folder> [--with-canvas]");
  process.exit(1);
}
const state = JSON.parse(fs.readFileSync(path.join(dataDir, "state.json"), "utf8"));
const auth = { apikey: key, Authorization: "Bearer " + key };

async function upload(bucket, name, file) {
  const r = await fetch(`${url}/storage/v1/object/${bucket}/${name}`, {
    method: "POST", headers: { ...auth, "Content-Type": "image/webp", "x-upsert": "true" }, body: fs.readFileSync(file),
  });
  if (!r.ok) throw new Error(`upload ${bucket}/${name}: ${r.status} ${await r.text()}`);
}
async function rows(table, body, onConflict = "id") {
  if (!body.length) return;
  const r = await fetch(`${url}/rest/v1/${table}?on_conflict=${onConflict}`, {
    method: "POST", headers: { ...auth, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${table}: ${r.status} ${await r.text()}`);
}

for (const a of state.assets) {
  await upload("assets", a.id + ".webp", path.join(dataDir, "assets", a.id + ".webp"));
  await upload("thumbs", a.id + ".webp", path.join(dataDir, "thumbs", a.id + ".webp"));
  console.log("picture", a.id);
}
await rows("assets", state.assets.map((a) => ({ id: a.id, w: a.w, h: a.h, ext: "webp", created: new Date(a.created || Date.now()).toISOString() })));
console.log(state.assets.length + " pictures copied");

if (withCanvas) {
  const strip = ({ id, ...data }) => data;
  await rows("items", [
    ...state.items.map((it, i) => ({ id: it.id, board: "bild", z: i + 1, data: strip(it) })),
    ...state.room.items.map((it, i) => ({ id: it.id, board: "raum", z: i + 1, data: strip(it) })),
  ]);
  await rows("settings", [{ key: "bg", value: state.bg === "black" ? "black" : "white" }], "key");
  console.log(`canvas copied: ${state.items.length} on Bildraum, ${state.room.items.length} in Raum 3D`);
}
