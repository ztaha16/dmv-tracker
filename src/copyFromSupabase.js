// One-time copy of your data into Firebase. Delete this file once you've moved.
import { saveDoc } from "./db.js";

const URL = "https://hdnenizzfrzhwmpcvtei.supabase.co";
const KEY = "sb_publishable_8_3d7wff0sau_GGUf5qTNQ_BsXpMIiC";

async function read(table) {
  const res = await fetch(`${URL}/rest/v1/${table}?select=*`, { headers: { apikey: KEY } });
  if (!res.ok) throw new Error(`Supabase returned ${res.status}. Is the project paused?`);
  return res.json();
}

export async function copyFromSupabase() {
  const [places, config, plans] = await Promise.all([read("places"), read("config"), read("plans")]);
  for (const { key, value } of config) await saveDoc("config", key, { value });
  for (const { id, ...rest } of plans) await saveDoc("plans", id, rest);
  // places go last, so the button stays available if something fails earlier
  for (const { id, ...rest } of places) await saveDoc("places", id, rest);
  return places.length;
}
