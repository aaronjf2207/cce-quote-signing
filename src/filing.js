// SharePoint filing: every file attached to a job in Airtable (or uploaded by the client through
// one of the online forms) is copied into the right subfolder of the job's SharePoint folder.
//
// Runs on a schedule (every 10 minutes, see wrangler.toml) and can be run by hand:
//   POST /admin/file-sync   header x-admin-key: <ADMIN_KEY>
//   body {"dryRun":true}            -> what would be filed, nothing copied
//   body {"max":10}                 -> files up to max files now
//   body {"jobId":"rec…", ...}      -> only that job
//
// Rules
//  - Each Airtable attachment is filed once (its attachment id is logged in the SharePoint Files table).
//  - Name: "<job no> - <what it is> - <original file name>" (left as it is when it already has the job no).
//  - Same file already in that folder (same content) -> logged as Duplicate, nothing copied.
//  - Different file with the same name -> the old one is moved to Superseded and the new one saved as "… rev B".
//  - Nothing in SharePoint is ever overwritten or deleted.
//  - Anything it can't do (no folder, too big, SharePoint error) -> logged as Exception and retried next run.
//  - Jobs still at Enquiry have no folder yet; their files are picked up once the folder exists.
//  - Lost / declined jobs with no folder (lost at enquiry) are skipped, not raised as Exceptions.

import { graphToken, graphFn, cleanPart } from "./folders.js";
import { classify } from "./restructure.js";

const SITE_DOCS = "https://completecivils.sharepoint.com/sites/Utilities-Financial/Shared%20Documents";
const INV = "Client Invoices, variation & PO's";
const T_FILES = "tblWTs4p37WSlViPp";
const L = {
  name: "fldHAbO5egbBdFCgR", job: "fld7ZQ995lkWCWVN0", status: "fldIUmO8qNxZVjCq9", link: "fldOALpWwXj3UnUz4",
  folder: "fldSuLhV6uZVDXCYD", source: "fldi9HA588SRhCCGw", orig: "fldz6t3PIJA7DNFxw", att: "fldAFGbUcLEO1sNv1",
  rec: "fldrVTugovvm2NuVf", size: "fldRgrW2lrwKtAajC", at: "fldlgQUo2Cmi5kY85", note: "fldq9Yy5eGxxzEY9W",
};
const T_JOBS = "tblpcbvem25wx3v8g";
const J = { jobNo: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", folder: "fldZ1OQTaZeQ1TVLb", status: "fldGS9bMpvlvZ5YZo" };

// field id -> [subfolder (null = work it out from the file name), label]
const JOB_FILES = {
  fldgZ2V1zBm6jSi79: ["Client Docs", "LOA (DNO)"],
  fldCswIXvZS5Bvyvk: ["Daci Folder", "LOA (Daci)"],
  fldL5Y9sYvN3bwPo9: ["UKPN-SSE-DNO Docs", "POC Offer"],
  fldv6A4ZkxXBE5bPi: ["Site Drawings", "Site Plan"],
  fldkGvZ5FNpuVFUpP: ["Site Drawings", "Termination Point Plan"],
  fldFtxjlMD1cW5tQP: ["Site Drawings", "Floor Plans"],
  fldK98tfXo44z7xFr: ["Client Docs", "Accommodation Schedule"],
  fldobhTEPScnyUd7R: ["Client Docs", "Client Info Form"],
  fldpCzX65bRofDzqz: [null, "Document"],
  flddmy2PHKai46Cgs: ["Daci Folder", "Daci"],
  flddXUntucBg5FQqv: ["Client Docs", "Enquiry Form"],
  fldfXEGRHcpLdd9rg: ["Correspondence", "Outreach"],
  fldR7L8dvJtQdaE8D: ["Client Docs", "Electrical Form"],
  fld7URSgQanbW3Q5G: ["UKPN-SSE-DNO Docs", "DNO Acceptance Form"],
  fldis8gK3wFMfM0lw: ["UKPN-SSE-DNO Docs", "DNO Proof of Payment"],
  fldr6PoJ8mp50n2Dh: ["Site Drawings", "Site Layout"],
  fld1Br85atXhaDInE: ["Wayleaves and legals", "Title Deeds"],
  fldP29vuMt1Ag4ILV: ["Approved designs", "Red Line Drawings"],
  fldo1Gy6U8lu8yhNb: ["Section 50", "Street Works Cards"],
  fldY6AVTTkHSnuF7v: ["UKPN-SSE-DNO Docs", "Connection Agreement"],
  fldsOO74G6f09ZXUZ: ["Completion Folder", "HV Commissioning Pack"],
  fldTtCW6ZuJrleNbx: ["Photos", "Post-Energisation Photo"],
  fldP5JnQHoZksIcvV: ["Completion Folder", "Jointing Certificate"],
  flduPWo2YkW1xpLdd: ["Photos", "Jointing Photo"],
  fldb3xoMFrv81M7N3: ["As Laids", "As-Laid"],
  fldjq34XoAQRXay3X: ["UKPN-SSE-DNO Docs", "SORN Part 2"],
  fldYfUACGMX4PkR87: ["UKPN-SSE-DNO Docs", "Network Alteration"],
  fldPGz8loMjytIkuP: ["Client Docs", "RFI Checklist"],
};
const SOURCES = [
  { key: "Jobs", table: T_JOBS, files: JOB_FILES, names: null },
  { key: "Quotes", table: "tbl59vuW9KIjA9K4W", link: "fldw6KWPZHcQ3recG",
    files: { fldtcP8M0sq4ZiCmj: ["Client Quotations", "Quote"], fldHrwbpnEnVzvhZn: ["Client Quotations", "Quote (Word)"], fldsSmXB2hVixELuo: ["Client Quotations", "Signed Quote"] } },
  { key: "Acceptances", table: "tblDvpUThWbsIR4JT", viaQuote: "fldHxoOLSdDGMDPn1",
    files: { fldSIr34amvcpYwTk: ["Client Quotations", "Signed Quote"] } },
  { key: "Invoices", table: "tblIcv0l6qErmOfrh", viaQuote: "fldBxuOdmxsDJKR1Q",
    files: { fldgrhUPIO0NKYmfn: [INV, "Invoice"] } },
  { key: "RFIs", table: "tblH0hxssNy7jcOc5", link: "fldEWxp41MHxCYRuf", itemName: "fldUjVGqb6KHdH4Wm",
    files: { fldYpsLwMw1zaa1pL: [null, null] } },
];
const FIELD_NAMES = {
  fldgZ2V1zBm6jSi79: "Signed LOA (DNO)", fldCswIXvZS5Bvyvk: "Signed LOA (Daci)", fldL5Y9sYvN3bwPo9: "Existing Offer & POC Plans",
  fldv6A4ZkxXBE5bPi: "Site Plan (boundary)", fldkGvZ5FNpuVFUpP: "Termination Point Plan", fldFtxjlMD1cW5tQP: "Floor / Basement Plans",
  fldK98tfXo44z7xFr: "Accommodation Schedule", fldobhTEPScnyUd7R: "Client Information Form", fldpCzX65bRofDzqz: "Other Documents",
  flddmy2PHKai46Cgs: "Daci Documents", flddXUntucBg5FQqv: "Enquiry Form PDF", fldR7L8dvJtQdaE8D: "Electrical Form PDF",
  fld7URSgQanbW3Q5G: "DNO Acceptance Form", fldis8gK3wFMfM0lw: "DNO Proof of Payment", fldr6PoJ8mp50n2Dh: "Site Layout (DWG)",
  fld1Br85atXhaDInE: "Title Deeds & Plan", fldP29vuMt1Ag4ILV: "Red Line Drawings", fldo1Gy6U8lu8yhNb: "Street Works Cards & Insurance",
  fldY6AVTTkHSnuF7v: "DNO Connection Agreement", fldsOO74G6f09ZXUZ: "HV Commissioning Pack", fldTtCW6ZuJrleNbx: "Post-Energisation Photos",
  fldP5JnQHoZksIcvV: "Jointing Certificates", flduPWo2YkW1xpLdd: "Jointing Photos", fldb3xoMFrv81M7N3: "As-Laid Drawings",
  fldjq34XoAQRXay3X: "SORN Part 2", fldYfUACGMX4PkR87: "Network Alteration / BTS / SAN", fldPGz8loMjytIkuP: "RFI Form PDF",
  fldtcP8M0sq4ZiCmj: "Quote PDF", fldHrwbpnEnVzvhZn: "Quote Word", fldsSmXB2hVixELuo: "Paper Signed Copy",
  fldSIr34amvcpYwTk: "Signed PDF", fldgrhUPIO0NKYmfn: "Invoice PDF", fldYpsLwMw1zaa1pL: "Files",
};
const MAX_BYTES = 200 * 1024 * 1024;
// checked before the general folder rules
const PRE_RULES = [[/official copy|title (plan|register)|land registry|\bdeeds?\b/i, "Wayleaves and legals"]];
const pick = (text) => { for (const [re, t] of PRE_RULES) if (re.test(text)) return t; return classify(text); };

// ---------------------------------------------------------------- QuickXorHash (what SharePoint reports)
export function quickXorHash(bytes) {
  const out = new Uint8Array(20);
  let bit = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i], idx = bit >> 3, sh = bit & 7;
    out[idx] ^= (b << sh) & 0xff;
    if (sh) out[(idx + 1) % 20] ^= b >> (8 - sh);
    bit = (bit + 11) % 160;
  }
  let len = bytes.length;
  for (let i = 0; i < 8; i++) { out[12 + i] ^= len & 0xff; len = Math.floor(len / 256); }
  let s = ""; for (const x of out) s += String.fromCharCode(x);
  return btoa(s);
}

// ---------------------------------------------------------------- helpers
async function listAll(at, env, table, fields, formula) {
  const out = [];
  let offset;
  do {
    const qs = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100" });
    for (const f of fields) qs.append("fields[]", f);
    if (formula) qs.set("filterByFormula", formula);
    if (offset) qs.set("offset", offset);
    const d = await at(env, `${table}?${qs}`);
    out.push(...d.records);
    offset = d.offset;
  } while (offset);
  return out;
}
const stem = (n) => { const i = n.lastIndexOf("."); return i > 0 ? [n.slice(0, i), n.slice(i)] : [n, ""]; };
function targetName(ref, label, original) {
  let name = cleanPart(original) || "file";
  if (!new RegExp(`(^|\\D)${ref}(\\D|$)`).test(name)) name = `${ref} - ${cleanPart(label)} - ${name}`;
  if (name.length > 180) { const [s, e] = stem(name); name = s.slice(0, 180 - e.length).replace(/[. -]+$/, "") + e; }
  return name;
}
function b64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-"); }

// ---------------------------------------------------------------- the run
export async function runFileSync(env, D, opts = {}) {
  const { at } = D;
  const dryRun = !!opts.dryRun;
  const max = Math.max(1, Math.min(Number(opts.max) || 4, 6)); // Cloudflare allows ~50 calls per run; each file takes ~7
  const started = Date.now();
  const report = { dryRun, filed: [], duplicates: [], exceptions: [], wouldFile: [], waitingForFolder: 0, lostNoFolder: 0, remaining: 0 };

  // what's already been done
  const logs = await listAll(at, env, T_FILES, [L.att, L.status]);
  const logged = new Map(logs.map((r) => [r.fields[L.att], { id: r.id, status: r.fields[L.status]?.name || r.fields[L.status] }]));

  // jobs (also the folder + ref lookup)
  const jobs = await listAll(at, env, T_JOBS, [J.jobNo, J.legacy, J.folder, J.status, ...Object.keys(JOB_FILES)]);
  const jobById = new Map(jobs.map((r) => [r.id, r]));
  const quotes = await listAll(at, env, SOURCES[1].table, [SOURCES[1].link, ...Object.keys(SOURCES[1].files)]);
  const quoteJobs = new Map(quotes.map((r) => [r.id, r.fields[SOURCES[1].link] || []]));

  // candidates
  const todo = [];
  for (const src of SOURCES) {
    let recs;
    if (src.key === "Jobs") recs = jobs;
    else if (src.key === "Quotes") recs = quotes;
    else {
      const fields = [...Object.keys(src.files), src.link || src.viaQuote, ...(src.itemName ? [src.itemName] : [])];
      const any = Object.keys(src.files).map((f) => `{${f}}`).join(",");
      recs = await listAll(at, env, src.table, fields, `OR(${any})`);
    }
    for (const r of recs) {
      let jobIds = src.key === "Jobs" ? [r.id] : src.link ? r.fields[src.link] || [] : (r.fields[src.viaQuote] || []).flatMap((q) => quoteJobs.get(q) || []);
      if (opts.jobId && !jobIds.includes(opts.jobId)) continue;
      for (const [fid, [folder, label]] of Object.entries(src.files)) {
        for (const a of r.fields[fid] || []) {
          const prev = logged.get(a.id);
          if (prev && prev.status !== "Exception") continue;
          let sub = folder, lab = label;
          if (src.key === "RFIs") {
            const item = String(r.fields[src.itemName] || "RFI");
            sub = pick(`${item} ${a.filename}`) || "Client Docs";
            lab = item.length > 40 ? item.slice(0, 40).replace(/[ ,.-]+$/, "") : item;
          } else if (!sub) sub = pick(a.filename) || "Client Docs";
          todo.push({ a, src, fid, rec: r.id, jobIds, sub, label: lab, logId: prev?.id });
        }
      }
    }
  }

  const token = dryRun ? null : await graphToken(env);
  const graph = token ? graphFn(token) : null;
  const folderCache = new Map(); // jobId -> folder item | null
  const subCache = new Map();    // folderId/sub -> {id, children:[]}
  const now = new Date().toISOString();

  const writeLog = async (t, fields) => {
    const base = {
      [L.att]: t.a.id, [L.source]: `${t.src.key} › ${FIELD_NAMES[t.fid] || t.fid}`, [L.rec]: t.rec, [L.orig]: t.a.filename,
      [L.size]: t.a.size || null, [L.at]: now, ...(t.jobIds[0] ? { [L.job]: [t.jobIds[0]] } : {}), ...fields,
    };
    if (t.logId) await at(env, `${T_FILES}/${t.logId}`, { method: "PATCH", body: JSON.stringify({ typecast: true, fields: base }) });
    else await at(env, T_FILES, { method: "POST", body: JSON.stringify({ typecast: true, fields: base }) });
  };
  const jobFolder = async (jobId) => {
    if (folderCache.has(jobId)) return folderCache.get(jobId);
    const job = jobById.get(jobId);
    const url = job?.fields[J.folder];
    let item = null;
    if (url) {
      if (url.startsWith(SITE_DOCS + "/")) {
        const path = decodeURIComponent(url.slice(SITE_DOCS.length + 1)).split("/").map(encodeURIComponent).join("/");
        item = await graph(`root:/${path}?$select=id,name,webUrl`).catch((e) => { if (e.status === 404) return null; throw e; });
      } else {
        const r = await fetch(`https://graph.microsoft.com/v1.0/shares/u!${b64url(url)}/driveItem?$select=id,name,webUrl`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.ok) item = await r.json();
      }
    }
    folderCache.set(jobId, item);
    return item;
  };
  const subFolder = async (root, name) => {
    const k = `${root.id}/${name}`;
    if (subCache.has(k)) return subCache.get(k);
    let it = await graph(`items/${root.id}:/${encodeURIComponent(name)}?$select=id,name,webUrl`).catch((e) => { if (e.status === 404) return null; throw e; });
    if (!it) it = await graph(`items/${root.id}/children`, { method: "POST", body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) });
    const kids = [];
    let url = `items/${it.id}/children?$select=id,name,size,file,webUrl&$top=999`;
    while (url) {
      const r = await graph(url);
      kids.push(...(r.value || []).filter((x) => x.file));
      url = r["@odata.nextLink"] ? r["@odata.nextLink"].replace(/^https:\/\/graph\.microsoft\.com\/v1\.0\/drives\/[^/]+\//, "") : null;
    }
    const v = { id: it.id, children: kids };
    subCache.set(k, v);
    return v;
  };

  let done = 0;
  for (const t of todo) {
    const jobId = t.jobIds[0];
    const job = jobId ? jobById.get(jobId) : null;
    const ref = job ? String(job.fields[J.legacy] || job.fields[J.jobNo] || "").trim() : "";
    const status = job?.fields[J.status]?.name || job?.fields[J.status] || "";
    if (!job || !ref) {
      if (!dryRun && !t.logId) await writeLog(t, { [L.status]: "Exception", [L.name]: t.a.filename, [L.note]: "Not linked to a job with a number, so there's no folder to file it in." });
      report.exceptions.push({ file: t.a.filename, source: t.src.key, reason: "no job" });
      continue;
    }
    if (!job.fields[J.folder]) {
      if (status === "Enquiry" || !status) { report.waitingForFolder++; continue; }
      // Lost enquiries never get a folder (the folder automation skips them), so there is nothing to file into.
      // Skip quietly instead of raising an Exception. Lost jobs that already had a folder still file (it sits in Archive).
      if (status === "Lost / declined") { report.lostNoFolder++; continue; }
      if (!dryRun && !t.logId) await writeLog(t, { [L.status]: "Exception", [L.name]: t.a.filename, [L.note]: "The job has no SharePoint Folder link." });
      report.exceptions.push({ job: ref, file: t.a.filename, reason: "job has no SharePoint folder" });
      continue;
    }
    const name = targetName(ref, t.label, t.a.filename);
    if (dryRun) { report.wouldFile.push({ job: ref, folder: t.sub, name, from: `${t.src.key} › ${FIELD_NAMES[t.fid] || t.fid}` }); continue; }
    if (done >= max || Date.now() - started > 22000) { report.remaining++; continue; }
    done++;
    try {
      if ((t.a.size || 0) > MAX_BYTES) throw new Error("File is over 200 MB – put it in SharePoint by hand.");
      const root = await jobFolder(jobId);
      if (!root) throw new Error("Couldn't find the job's SharePoint folder from its link – check the SharePoint Folder field.");
      const sub = await subFolder(root, t.sub);
      const res = await fetch(t.a.url);
      if (!res.ok) throw new Error(`Couldn't download the file from Airtable (${res.status}).`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const hash = quickXorHash(bytes);
      const same = sub.children.find((c) => c.file?.hashes?.quickXorHash === hash || (c.size === bytes.length && c.name.toLowerCase() === name.toLowerCase()));
      if (same) {
        await writeLog(t, { [L.status]: "Duplicate", [L.name]: same.name, [L.folder]: t.sub, [L.link]: same.webUrl, [L.note]: "Already in this folder – nothing copied." });
        report.duplicates.push({ job: ref, name: same.name });
        continue;
      }
      let finalName = name;
      const clash = sub.children.find((c) => c.name.toLowerCase() === name.toLowerCase());
      let note = "";
      if (clash) {
        // new version: old one to Superseded, new one saved as "rev B", "rev C"…
        const sup = await subFolder(root, "Superseded");
        const [s, e] = stem(name);
        const all = [...sub.children, ...sup.children].map((c) => c.name.toLowerCase());
        let letter = "B";
        while (all.includes(`${s} rev ${letter}${e}`.toLowerCase())) letter = String.fromCharCode(letter.charCodeAt(0) + 1);
        finalName = `${s} rev ${letter}${e}`;
        let oldName = clash.name, n = 2;
        while (sup.children.some((c) => c.name.toLowerCase() === oldName.toLowerCase())) { const [os, oe] = stem(clash.name); oldName = `${os} (${n++})${oe}`; }
        await graph(`items/${clash.id}`, { method: "PATCH", body: JSON.stringify({ parentReference: { id: sup.id }, name: oldName }) });
        sub.children = sub.children.filter((c) => c.id !== clash.id);
        sup.children.push({ ...clash, name: oldName });
        note = `New version: the old "${clash.name}" was moved to Superseded${oldName !== clash.name ? ` as "${oldName}"` : ""}.`;
      }
      const up = await fetch(`https://graph.microsoft.com/v1.0/drives/${root.parentReference?.driveId || "b!5NwMrtJak0KMhdvLhZ2CUhtSLC8RYvRHixOcWRfgRX_qnc1aWUmnS5C0MP_kvRcQ"}/items/${sub.id}:/${encodeURIComponent(finalName)}:/content?@microsoft.graph.conflictBehavior=rename`, {
        method: "PUT", headers: { Authorization: `Bearer ${token}`, "content-type": t.a.type || "application/octet-stream" }, body: bytes,
      });
      if (!up.ok) throw new Error(`SharePoint upload failed (${up.status}): ${(await up.text()).slice(0, 200)}`);
      const item = await up.json();
      sub.children.push({ id: item.id, name: item.name, size: item.size, file: item.file, webUrl: item.webUrl });
      await writeLog(t, { [L.status]: "Filed", [L.name]: item.name, [L.folder]: t.sub, [L.link]: item.webUrl, [L.note]: note });
      report.filed.push({ job: ref, folder: t.sub, name: item.name });
    } catch (e) {
      const msg = String(e.message || e).slice(0, 500);
      try { await writeLog(t, { [L.status]: "Exception", [L.name]: name, [L.folder]: t.sub, [L.note]: msg }); } catch {}
      report.exceptions.push({ job: ref, file: t.a.filename, reason: msg });
    }
  }
  if (dryRun) report.total = report.wouldFile.length;
  return report;
}

export async function handleFileSync(request, env, D) {
  const { json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  return json({ ok: true, ...(await runFileSync(env, D, b)) });
}
