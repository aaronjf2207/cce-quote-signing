// Training register -> Airtable "Company Dates"
// Nightly copy of expiry dates (cards, tickets, medicals, vehicle MOT/tax/insurance/service) from the CCE Training Register
// (https://cce-training-register-bdf1.vercel.app/api/expiries, key in the TRAINING_EXPORT_KEY secret).
// Read-only on the register side. Rows whose id stops appearing (worker left, vehicle sold) are deleted here.
//
//   POST /admin/training-sync  x-admin-key  {}                 -> runs a sync now, returns counts
//   POST /admin/training-sync  x-admin-key  {"dryRun":true}    -> shows what would change, writes nothing
// Runs on the 05:00 / 06:00 schedule (London 5am and 6am; the second run finishes anything the first couldn't fit).
// Set TRAINING_SYNC_OFF=1 to pause.

const T_DATES = "tbla07KSzVDOfVYNx";
const F = {
  title: "fldHjoadp9Ht2GMfq", ext: "fldrEw82jGaUD0mMw", stype: "fldywqCI0SHi2jBW6", subject: "fldNASyuGYQJ6j2bs", item: "fldPluiv0zQVGUQno",
  category: "fldznXn1yiaE8trRD", expiry: "fldfvopajXqW3Dao2", status: "fldzSFKWXzRFxcmVF", link: "fldT6hCEwBiwl5nlP", synced: "fldVnzrmMjm0OA18b",
};
const DEFAULT_URL = "https://cce-training-register-bdf1.vercel.app/api/expiries";
const MAX_WRITES = 28; // Cloudflare free plan allows ~50 outbound requests per run; leave room for reads
const STYPES = ["person", "vehicle", "equipment", "company"];
const STATUSES = ["valid", "expiring", "expired"];

const s = (v) => (v == null ? "" : String(v)).trim();
const sel = (v) => (v && typeof v === "object" ? v.name : v) || "";

export async function runTrainingSync(env, D, opts = {}) {
  if (!env.TRAINING_EXPORT_KEY) throw new Error("TRAINING_EXPORT_KEY secret is missing in Cloudflare");
  const r = await fetch(env.TRAINING_EXPORT_URL || DEFAULT_URL, { headers: { "x-api-key": env.TRAINING_EXPORT_KEY, accept: "application/json" } });
  if (!r.ok) throw new Error(`Training register said ${r.status}`);
  const body = await r.json();
  const items = Array.isArray(body.items) ? body.items : null;
  if (!items) throw new Error("Training register reply had no items list");

  // what Airtable should hold
  const want = new Map();
  for (const it of items) {
    const id = s(it.id); const d = s(it.expiry_date).slice(0, 10);
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    const subject = s(it.subject), item = s(it.item);
    want.set(id, {
      [F.ext]: id, [F.title]: `${subject} – ${item}`.slice(0, 250), [F.stype]: STYPES.includes(it.subject_type) ? it.subject_type : null,
      [F.subject]: subject, [F.item]: item, [F.category]: s(it.category), [F.expiry]: d,
      [F.status]: STATUSES.includes(it.status) ? it.status : null, [F.link]: /^https:\/\//.test(s(it.link)) ? s(it.link) : null,
    });
  }

  // what Airtable holds now
  const have = new Map(); let offset; let reads = 0;
  do {
    const qs = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100" });
    Object.values(F).forEach((f) => qs.append("fields[]", f));
    if (offset) qs.set("offset", offset);
    const d = await D.at(env, `${T_DATES}?${qs}`); reads++;
    for (const rec of d.records) { const id = s(rec.fields[F.ext]); if (id) { if (have.has(id)) have.get(id).dupes.push(rec.id); else have.set(id, { rec, dupes: [] }); } }
    offset = d.offset;
  } while (offset && reads < 15);

  const same = (rec, f) => [F.title, F.stype, F.subject, F.item, F.category, F.expiry, F.status, F.link].every((k) => s(sel(rec.fields[k])) === s(f[k]));
  const upserts = [];
  for (const [id, f] of want) { const h = have.get(id); if (!h || !same(h.rec, f)) upserts.push(f); }
  const deletes = [];
  for (const [id, h] of have) { if (!want.has(id)) deletes.push(h.rec.id); deletes.push(...h.dupes); }

  // Don't wipe the calendar if the register sends back a suspiciously short list (outage, bad deploy)
  const deleteBlocked = have.size > 20 && want.size < have.size * 0.5;
  const out = { received: items.length, valid: want.size, inAirtable: have.size, toWrite: upserts.length, toDelete: deleteBlocked ? 0 : deletes.length, deleteBlocked, written: 0, deleted: 0, remaining: 0, dryRun: !!opts.dryRun };
  if (opts.dryRun) return out;

  let writes = 0;
  const now = new Date().toISOString();
  for (let i = 0; i < upserts.length && writes < MAX_WRITES; i += 10, writes++) {
    const chunk = upserts.slice(i, i + 10).map((fields) => ({ fields: { ...fields, [F.synced]: now } }));
    await D.at(env, T_DATES, { method: "PATCH", body: JSON.stringify({ performUpsert: { fieldsToMergeOn: [F.ext] }, records: chunk, typecast: true, returnFieldsByFieldId: true }) });
    out.written += chunk.length;
  }
  if (!deleteBlocked) for (let i = 0; i < deletes.length && writes < MAX_WRITES; i += 10, writes++) {
    const qs = deletes.slice(i, i + 10).map((id) => `records[]=${id}`).join("&");
    await D.at(env, `${T_DATES}?${qs}`, { method: "DELETE" });
    out.deleted += Math.min(10, deletes.length - i);
  }
  out.remaining = (upserts.length - out.written) + (deleteBlocked ? 0 : deletes.length - out.deleted);
  return out;
}

export async function handleTrainingSync(request, env, D) {
  const { json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  try { return json({ ok: true, ...(await runTrainingSync(env, D, { dryRun: !!b.dryRun })) }); }
  catch (e) { return json({ ok: false, error: String(e.message || e) }, 500); }
}
