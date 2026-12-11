// Job folders: creates a job's SharePoint folders from the two template folders.
// Called by the Airtable automation "Job moves to Quoting → create SharePoint folders":
//   POST /hooks/job-folders   header x-hook-key: <FOLDER_HOOK_KEY>   body {"recordId":"rec…"}
// Copies "_JOB FOLDER TEMPLATE (do not use)" into JOBS - AARONS BUILD and into Management Only,
// named "<Ref> - <Site> - <Client>", then writes the folder link onto the job (only if it's empty).
// Secrets needed in Cloudflare: FOLDER_HOOK_KEY, MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET (+ AIRTABLE_TOKEN).

const DRIVE = "b!5NwMrtJak0KMhdvLhZ2CUhtSLC8RYvRHixOcWRfgRX_qnc1aWUmnS5C0MP_kvRcQ";
const SITE_DOCS = "https://completecivils.sharepoint.com/sites/Utilities-Financial/Shared%20Documents";
const JOBS = { parent: "01SZD7NWARJX4PCHC2QVALRDEFZTUD4Q5L", template: "01SZD7NWGIKX7WQCQGVJF2QDBSK4QA2HKG", path: "JOBS - AARONS BUILD" };
const MGMT = { parent: "01SZD7NWGMEEEMI7PGY5EZERUU5RYUHR5E", template: "01SZD7NWAZIWFBBTOGFNBYPBIWBLIFQCBZ", path: "JOBS - AARONS BUILD/Management Only - Costings" };

import { makeRestructure } from "./restructure.js";
const T_JOBS = "tblpcbvem25wx3v8g";
const T_CLIENTS = "tbluVLYOklvqo4Kri";
const F = {
  jobNo: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", site: "fldtozBG6lJjNFfaY",
  clientName: "fldb47KffZTnOQWhZ", client: "fld9G8mJDnOSGICK9", folder: "fldZ1OQTaZeQ1TVLb",
};
const CLIENT_COMPANY = "fldcD1v4AYaZv3FVz";

// SharePoint won't take " * : < > ? / \ | # % in names, or a trailing dot or space.
export function cleanPart(s) {
  return String(s ?? "").replace(/\s*:\s*/g, " ").replace(/["*:<>?\/\\|#%\u0000-\u001f]/g, "-").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
}
export function folderName(ref, site, client) {
  const parts = [cleanPart(ref), cleanPart(site) || "Site TBC", cleanPart(client) || "Client TBC"];
  let name = parts.join(" - ");
  if (name.length > 120) name = name.slice(0, 120).replace(/[. -]+$/, "");
  return name;
}
const folderUrl = (path, name) => `${SITE_DOCS}/${path.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(name)}`;

export async function graphToken(env) {
  const r = await fetch(`https://login.microsoftonline.com/${env.MS_TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.MS_CLIENT_ID, client_secret: env.MS_CLIENT_SECRET,
      scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials",
    }),
  });
  if (!r.ok) throw new Error(`Microsoft sign-in failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
  return (await r.json()).access_token;
}

async function makeFolder(token, where, name) {
  const g = (p, o = {}) => fetch(`https://graph.microsoft.com/v1.0/drives/${DRIVE}/${p}`, {
    ...o, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...(o.headers || {}) },
  });
  const existing = await g(`items/${where.parent}:/${encodeURIComponent(name)}`);
  if (existing.ok) return { name, url: folderUrl(where.path, name), created: false };
  if (existing.status !== 404) throw new Error(`SharePoint check failed (${existing.status}): ${(await existing.text()).slice(0, 300)}`);
  const r = await g(`items/${where.template}/copy?@microsoft.graph.conflictBehavior=fail`, {
    method: "POST", body: JSON.stringify({ parentReference: { driveId: DRIVE, id: where.parent }, name }),
  });
  if (r.status !== 202 && !r.ok) throw new Error(`SharePoint copy failed (${r.status}): ${(await r.text()).slice(0, 300)}`);
  return { name, url: folderUrl(where.path, name), created: true };
}

export async function handleJobFolders(request, env, D) {
  const { at, json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const missing = ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET"].filter((k) => !env[k]);
  if (missing.length) return json({ ok: false, error: `Missing Cloudflare secret(s): ${missing.join(", ")}` }, 500);
  const { recordId } = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(recordId || "")) return json({ ok: false, error: "recordId missing" }, 400);

  const job = await at(env, `${T_JOBS}/${recordId}?returnFieldsByFieldId=true`);
  const f = job.fields;
  const ref = f[F.legacy] || f[F.jobNo];
  if (!ref) return json({ ok: false, error: "Job has no number yet" }, 400);
  let client = f[F.clientName];
  const link = (f[F.client] || [])[0];
  if (link) {
    const c = await at(env, `${T_CLIENTS}/${link}?returnFieldsByFieldId=true`).catch(() => null);
    if (c?.fields?.[CLIENT_COMPANY]) client = c.fields[CLIENT_COMPANY];
  }
  const name = folderName(ref, f[F.site], client);

  const token = await graphToken(env);
  // Reuse an existing folder for this job number (older jobs added by hand often already have one) instead of making a duplicate.
  let jobs = null, reused = false;
  {
    const graph = graphFn(token);
    const want = String(ref).trim().toLowerCase();
    // look in JOBS - AARONS BUILD and in the stage folders (QUOTES / LIVE JOBS / COMPLETED / Archive)
    const places = [JOBS.parent];
    const STAGE_NAMES = new Set(["quotes", "live jobs", "completed", "archive"]);
    for (let i = 0; i < places.length && !jobs; i++) {
      let url = `items/${places[i]}/children?$select=id,name,folder,webUrl&$top=999`;
      while (url && !jobs) {
        const r = await graph(url);
        for (const x of r.value || []) if (i === 0 && x.folder && STAGE_NAMES.has(x.name.trim().toLowerCase())) places.push(x.id);
        const hit = (r.value || []).find((x) => x.folder && (x.name.trim().toLowerCase() === want || x.name.toLowerCase().startsWith(want + " ")));
        if (hit) { jobs = { id: hit.id, name: hit.name, url: hit.webUrl }; reused = true; }
        url = r["@odata.nextLink"] ? r["@odata.nextLink"].replace(/^https:\/\/graph\.microsoft\.com\/v1\.0\/drives\/[^/]+\//, "") : null;
      }
    }
  }
  if (!jobs) jobs = await makeFolder(token, JOBS, name);
  // Dec 2026: everything (incl. invoices & expenses) now lives in the one job folder – no Management Only copy.
  const mgmt = null;
  let linked = false;
  if (!f[F.folder]) {
    await at(env, `${T_JOBS}/${recordId}`, { method: "PATCH", body: JSON.stringify({ fields: { [F.folder]: jobs.url } }) });
    linked = true;
  }
  return json({ ok: true, name: jobs.name || name, reusedExisting: reused, jobFolder: jobs, managementFolder: mgmt, linkedOnJob: linked });
}

// ------------------------------------------------------------------ re-sort existing job folders (admin)
export function graphFn(token) {
  return async (p, o = {}) => {
    const r = await fetch(`https://graph.microsoft.com/v1.0/drives/${DRIVE}/${p}`, {
      ...o, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", ...(o.headers || {}) },
    });
    if (r.status === 204) return {};
    const t = await r.text();
    if (!r.ok) { const e = new Error(`SharePoint ${o.method || "GET"} failed (${r.status}): ${t.slice(0, 300)}`); e.status = r.status; throw e; }
    return t ? JSON.parse(t) : {};
  };
}
export async function handleRestructure(request, env, D) {
  const { json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  const graph = graphFn(await graphToken(env));
  if (b.action === "list") {
    const out = [];
    let url = `items/${JOBS.parent}/children?$select=id,name,folder&$top=999`;
    while (url) {
      const r = await graph(url);
      out.push(...(r.value || []).filter((x) => x.folder).map((x) => ({ id: x.id, name: x.name, items: x.folder.childCount })));
      url = r["@odata.nextLink"] ? r["@odata.nextLink"].replace(/^https:\/\/graph\.microsoft\.com\/v1\.0\/drives\/[^/]+\//, "") : null;
    }
    return json({ ok: true, folders: out });
  }
  if (!/^[A-Z0-9]{20,40}$/.test(b.folderId || "")) return json({ ok: false, error: "folderId missing" }, 400);
  const root = await graph(`items/${b.folderId}?$select=id,name,parentReference`);
  if (root.parentReference?.id !== JOBS.parent) return json({ ok: false, error: "Not a job folder under JOBS - AARONS BUILD" }, 400);
  let mgmt = null;
  const mgmtName = root.name === "_JOB FOLDER TEMPLATE (do not use)" ? null : root.name;
  if (b.mgmtId) mgmt = await graph(`items/${b.mgmtId}?$select=id,name`);
  else if (mgmtName) mgmt = await graph(`items/${MGMT.parent}:/${encodeURIComponent(mgmtName)}?$select=id,name`).catch((e) => { if (e.status === 404) return null; throw e; });
  if (!mgmt && root.name === "_JOB FOLDER TEMPLATE (do not use)") mgmt = await graph(`items/${MGMT.template}?$select=id,name`);
  const R = makeRestructure({ graph, dryRun: !!b.dryRun, maxWrites: Math.min(Number(b.maxWrites) || 20, 200) });
  const empties = await R.run(root.id, mgmt);
  const deleted = [];
  if (b.deleteEmpty && !b.dryRun && !R.stopped) {
    for (const e of empties) {
      const it = await graph(`items/${e.id}?$select=id,name,folder`);
      if (it.folder && it.folder.childCount === 0) { await graph(`items/${e.id}`, { method: "DELETE" }); deleted.push(e.name); }
    }
  }
  return json({ ok: true, folder: root.name, managementFolder: mgmt?.name || null, dryRun: !!b.dryRun, done: !R.stopped,
    writes: R.writes, actions: R.log, needsReview: R.review, emptyOldFolders: empties.map((e) => e.name), deleted });
}
