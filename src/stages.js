// Job folders by stage, inside JOBS - AARONS BUILD:
//   QUOTES     <- Quoting, Quote sent
//   LIVE JOBS  <- Accepted - awaiting deposit, Live
//   COMPLETED  <- Completed
//   Archive    <- Lost / declined
// Enquiry and On hold jobs are left where they are. Management Only - Costings is never touched.
//
//   POST /hooks/job-stages        x-hook-key   {"dryRun":true}   -> moves job folders to match their status (max ~10 a call)
//   POST /admin/folder-cleanup    x-admin-key  {"dryRun":true, "offset":0, "limit":4}
//        -> deletes EMPTY sub-folders left over from the old template (anything not in the current layout that holds no files).
//           Deleted folders go to the SharePoint recycle bin (restorable for 93 days).
// The every-10-minutes schedule calls /hooks/job-stages through the SELF binding, so it has its own Cloudflare limits.
//
// Safety: only folders that sit directly in JOBS - AARONS BUILD or in one of the stage folders are ever moved.
// Links to anywhere else (e.g. the original old SharePoint folders) are never touched. Name clashes are skipped, not renamed.

import { graphToken, graphFn } from "./folders.js";
import { LAYOUT } from "./restructure.js";

const SITE_DOCS = "https://completecivils.sharepoint.com/sites/Utilities-Financial/Shared%20Documents";
const ROOT_ID = "01SZD7NWARJX4PCHC2QVALRDEFZTUD4Q5L"; // JOBS - AARONS BUILD
const TEMPLATE_ID = "01SZD7NWGIKX7WQCQGVJF2QDBSK4QA2HKG";
const T_JOBS = "tblpcbvem25wx3v8g";
const J = { status: "fldGS9bMpvlvZ5YZo", folder: "fldZ1OQTaZeQ1TVLb", ref: "fldbSPIRpxSsyDiMh" };

export const STAGES = ["QUOTES", "LIVE JOBS", "COMPLETED", "Archive"];
const STAGE_FOR = {
  "Quoting": "QUOTES", "Quote sent": "QUOTES",
  "Accepted - awaiting deposit": "LIVE JOBS", "Live": "LIVE JOBS",
  "Completed": "COMPLETED",
  "Lost / declined": "Archive",
};
const NOT_JOBS = new Set(["_job folder template (do not use)", "archive", "management only - costings", "quotes", "live jobs", "completed"]);

const next = (r) => (r["@odata.nextLink"] ? r["@odata.nextLink"].replace(/^https:\/\/graph\.microsoft\.com\/v1\.0\/drives\/[^/]+\//, "") : null);
async function children(graph, id, select = "id,name,folder,size,webUrl,parentReference") {
  const out = []; let url = `items/${id}/children?$select=${select}&$top=999`;
  while (url) { const r = await graph(url); out.push(...(r.value || [])); url = next(r); }
  return out;
}

// Finds (or, unless dryRun, creates) the four stage folders.
async function stageFolders(graph, dryRun) {
  const top = await children(graph, ROOT_ID);
  const map = {};
  for (const name of STAGES) {
    let f = top.find((x) => x.folder && x.name.trim().toLowerCase() === name.toLowerCase());
    if (!f && !dryRun) f = await graph(`items/${ROOT_ID}/children`, { method: "POST", body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) });
    map[name] = f || null;
  }
  return { top, map };
}

const lastSegment = (url) => { try { return decodeURIComponent(url.replace(/\/+$/, "").split("/").pop() || ""); } catch { return ""; } };

export async function runStageMoves(env, D, opts = {}) {
  const { at } = D;
  const dryRun = !!opts.dryRun, max = Math.max(1, Math.min(Number(opts.max) || 10, 15));
  const token = await graphToken(env);
  const graph = graphFn(token);
  const { top, map } = await stageFolders(graph, dryRun);

  // every folder that sits in JOBS - AARONS BUILD or a stage folder, by its link
  const where = new Map(); // webUrl (decoded, lower) -> item
  const add = (x) => { if (x.folder && x.webUrl) where.set(decodeURIComponent(x.webUrl).toLowerCase(), x); };
  top.forEach(add);
  for (const s of STAGES) if (map[s]) (await children(graph, map[s].id)).forEach(add);

  const jobs = []; let offset;
  do {
    const qs = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100" });
    [J.status, J.folder, J.ref].forEach((f) => qs.append("fields[]", f));
    if (offset) qs.set("offset", offset);
    const r = await at(env, `${T_JOBS}?${qs}`); jobs.push(...r.records.filter((x) => x.fields[J.folder])); offset = r.offset;
  } while (offset);

  const report = { dryRun, moved: [], wouldMove: [], skipped: [], remaining: 0, stageFolders: Object.fromEntries(STAGES.map((s) => [s, !!map[s]])) };
  for (const job of jobs) {
    const status = job.fields[J.status]?.name || job.fields[J.status] || "";
    const stage = STAGE_FOR[status];
    if (!stage) continue;
    const link = String(job.fields[J.folder] || "");
    if (!link.startsWith(SITE_DOCS + "/")) continue; // not in this library – leave alone
    const item = where.get(decodeURIComponent(link).toLowerCase());
    if (!item) continue; // not directly in JOBS - AARONS BUILD or a stage folder (e.g. old SharePoint) – leave alone
    const target = map[stage];
    if (target && item.parentReference?.id === target.id) continue; // already in the right place
    const ref = job.fields[J.ref] || job.id;
    if (NOT_JOBS.has(item.name.trim().toLowerCase()) || item.id === TEMPLATE_ID) { report.skipped.push({ job: ref, reason: "linked to a system folder" }); continue; }
    if (dryRun || !target) { report.wouldMove.push({ job: ref, folder: item.name, to: stage }); continue; }
    if (report.moved.length >= max) { report.remaining++; continue; }
    try {
      const moved = await graph(`items/${item.id}?@microsoft.graph.conflictBehavior=fail`, { method: "PATCH", body: JSON.stringify({ parentReference: { id: target.id } }) });
      const newUrl = moved.webUrl || `${SITE_DOCS}/${["JOBS - AARONS BUILD", stage, item.name].map(encodeURIComponent).join("/")}`;
      await at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.folder]: newUrl } }) });
      report.moved.push({ job: ref, folder: item.name, to: stage });
    } catch (e) {
      report.skipped.push({ job: ref, folder: item.name, to: stage, reason: e.status === 409 ? `a folder with this name is already in ${stage}` : String(e.message || e).slice(0, 200) });
    }
  }
  return report;
}

export async function handleStageMoves(request, env, D) {
  const { json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  try { return json({ ok: true, ...(await runStageMoves(env, D, b)) }); } catch (e) { return json({ ok: false, error: String(e.message || e) }, 500); }
}

// ------------------------------------------------------------------ empty old-template folders
async function hasFiles(graph, folder, depth = 0) {
  if (!folder.folder) return true;
  if (!folder.folder.childCount) return false;
  if ((folder.size || 0) > 0) return true;
  if (depth > 4) return true; // too deep to be sure – keep it
  for (const c of await children(graph, folder.id, "id,name,folder,size,file")) if (c.file || (await hasFiles(graph, c, depth + 1))) return true;
  return false;
}

export async function handleFolderCleanup(request, env, D) {
  const { json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  const dryRun = b.dryRun !== false, offset = Math.max(0, Number(b.offset) || 0), limit = Math.max(1, Math.min(Number(b.limit) || 4, 5)); // each job folder can take ~10 SharePoint calls
  const graph = graphFn(await graphToken(env));
  const { top, map } = await stageFolders(graph, true);
  const jobFolders = top.filter((x) => x.folder && !NOT_JOBS.has(x.name.trim().toLowerCase()));
  for (const s of STAGES) if (map[s] && s !== "Archive") jobFolders.push(...(await children(graph, map[s].id)).filter((x) => x.folder));
  if (b.includeTemplate) jobFolders.unshift({ id: TEMPLATE_ID, name: "_JOB FOLDER TEMPLATE (do not use)", folder: {} });
  const keep = new Set(LAYOUT.map((n) => n.toLowerCase()));
  const batch = jobFolders.slice(offset, offset + limit);
  const out = [];
  for (const jf of batch) {
    const kids = await children(graph, jf.id, "id,name,folder,size,file");
    const extra = kids.filter((k) => k.folder && !keep.has(k.name.trim().toLowerCase()));
    const empty = [], notEmpty = [];
    for (const k of extra) ((await hasFiles(graph, k)) ? notEmpty : empty).push(k);
    if (!dryRun) for (const k of empty) await graph(`items/${k.id}`, { method: "DELETE" });
    out.push({ folder: jf.name, [dryRun ? "wouldDelete" : "deleted"]: empty.map((k) => k.name), keptBecauseNotEmpty: notEmpty.map((k) => k.name) });
  }
  const nextOffset = offset + batch.length;
  return json({ ok: true, dryRun, total: jobFolders.length, offset, nextOffset, done: nextOffset >= jobFolders.length, folders: out });
}
