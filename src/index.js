// Complete Civil Engineering – online quote acceptance (Cloudflare Worker)
// Routes:
//   GET  /q/<token>          signing page
//   GET  /q/<token>/pdf      the quote PDF (streamed from Airtable)
//   POST /q/<token>/accept   saves the acceptance to Airtable
//   GET  /q/<token>/signed   the signed copy (after acceptance)
//   POST /q/<token>/upload?field=pdf|word&filename=…   Claude attaches the finished quote files
//        (only while the quote is Draft and that field is still empty)
//   GET  /enquiry/<token>    short client enquiry form (see enquiry.js)
//   GET  /info/<token>       detailed electrical information form (see info.js)
//   GET  /rfi/<token>        design information (RFI) form (see rfi.js)
//   GET  /health             checks the Airtable connection
//   POST /hooks/job-folders  Airtable automation: creates the job's SharePoint folders (see folders.js)
// Secrets needed in Cloudflare: AIRTABLE_TOKEN (+ FOLDER_HOOK_KEY, MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET for job folders)

import { handleFileSync, runFileSync } from "./filing.js";
import { handleDigestAdmin, handleDigestHook, runDailyDigests, handleDigestUpdatesHook, handleDigestTestPage, G as DIGEST_G } from "./digest.js";
import { handleActionLink, runHandoverEmails, syncOwnerUsers } from "./actions.js";
import { handleChaserHook, handleChaserPreview, handleChaserApprove, handleChaserSendHook, chasersOn } from "./chaser.js";
import { handleTrainingSync, runTrainingSync } from "./training.js";
import { handleGleniganDocs } from "./glenigan.js";
import { handleStageMoves, handleFolderCleanup } from "./stages.js";
const STAGE_FOLDERS_LIVE = true; // set false to stop job folders moving between QUOTES / LIVE JOBS / COMPLETED / Archive
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { handleInfo, T_JOBS } from "./info.js";
import { handleJobFolders, handleRestructure } from "./folders.js";
import { handleEnquiry } from "./enquiry.js";
import { handleTimesheet, ensureTokens, handleTimesheetMailHook, offHireDue, runOffHireAlert } from "./timesheet.js";
import { runOverspendCheck, runSupplierWeekly, weeklyDue, handleSupplierWeeklyAdmin } from "./alerts.js";
import { handleRfi, handleRfiManual } from "./rfi.js";
import { handleDaciLoa } from "./loa.js";
import { handleExpenses } from "./expenses.js";
import { handlePo, handlePoApprove, handleDaciPo, setPoLogo, handleBulkCreate } from "./po.js";
import { INV_LOGO, HEADER_LOGO } from "./assets.js";

const BASE = "appHo9L8pJ43Eivy7";
const T_QUOTES = "tbl59vuW9KIjA9K4W";
const T_ACCEPT = "tblDvpUThWbsIR4JT";
const TC_VERSION = "1st February 2026 version";
const OFFICE_EMAIL = "utilities@completecivils.com";
const OFFICE_PHONE = "01923 604781";

const Q = {
  ref: "fldUkEzwwkqVqnBG3", revision: "fldzWjjXzTt5XKABt", status: "fldLSFCSf2uOTFED7",
  project: "fldBbZbJg94ninwmo", address: "fld411ZgGZFtZbsdb", company: "fldjITqhm60UrvLMv",
  contact: "fld9dNaHzw3RNBSaw", email: "fldB8BoMnbDCkXuDx", works: "fldM4KT8O4GTDJdy1",
  quoteDate: "fld6oHxiYTQnMmCSt", validUntil: "flddaiL9mFxcQyNsP", net: "fldUQpV2LzDv8B0oo",
  vat: "fldQg6rO4BaRsqYlP", gross: "fld80pKrLxoTsiR8B", pdf: "fldtcP8M0sq4ZiCmj",
  token: "fld7w9psHJ47tqID0", hash: "fldKHwvMUegXS8ptd", firstViewed: "fldGpdjMbhoqswtuH",
  views: "fldBzVqWPBq1GkupG", acceptances: "fldZ5a8OC9qDu9qqV", word: "fldHrwbpnEnVzvhZn",
  payTerms: "fldjMLEji77YYdFWE", rc: "fld7uRTsUwg3Wc2aG", vatT: "fldqG9WVO0MiZobGS", sageCode: "fldGSfqiJLSzI8iYn", invoices: "fldU1tZimYDWwr94B", jobs: "fldw6KWPZHcQ3recG", postcode: "fldEf9OlTWX9a6uxQ", client: "fldGdImsQiXaHKL16",
};
const A = {
  name: "fldVZsN6hU4GikjSy", quote: "fldHxoOLSdDGMDPn1", signedAt: "fldy33x7TFWK0PoEg",
  signer: "fldUyAGj7s5fj66uS", title: "fldmjDse675Ygi7Wq", company: "fldcyrx0GSXvtgywE",
  email: "fld54x4v2p0PD7SQy", phone: "fldS7UwieyaqtSQxE", po: "fldpph20D7DKgcd0i",
  authorised: "fldg2o8zHhAlzyRzY", terms: "fldsg3svXIGtO0r2b", wording: "fld8oRSWbH3fn76KC",
  tcVersion: "fldwOq0MoYvpbwlR5", signature: "fldvPML74GkfVM7lx", signedPdf: "fldSIr34amvcpYwTk",
  origHash: "fldaVphe9a2sxcvAR", signedHash: "fldoINFog1sG11awi", ip: "fldQikVFAxlKEqmSq",
  device: "fldVPDoFhrZ9jqGcC",
  invName: "fld8G6eM8fowbSKJV", invContact: "fldSSZ75diN6ePeHj", invAddress: "fldndz7PmGOKLMOv7",
  invPhone: "fldxai7XLvhT0GQjO", invEmail: "flduufrq55UpEPeGS",
  siteName: "fldeaQAlXtR9ayrpc", siteContact: "fldJNo1xcQ7IQtg0T", siteAddress: "fldOjZVYLHUvxw6jL",
  sitePhone: "fldDirTRsUr01CoN8", siteEmail: "fldgLQFj2V0RAHhfA",
};

const T_INV = "tblIcv0l6qErmOfrh";
const JB = { basisInUse: "fldtD9413jby3ucvB", quotes: "fldl8dXScpcgqQxaX" };
const ON_COMPLETION_TERMS = "100% On completion of works (payment within 30 days)";
// Payment basis of the job a quote belongs to: "On completion" (civils / drainage) or "Up front (deposit)"
async function jobBasis(env, jobId) {
  if (!jobId) return "";
  const j = await at(env, `${T_JOBS}/${jobId}?returnFieldsByFieldId=true`);
  const v = j.fields[JB.basisInUse];
  return String((v && v.name) || v || "");
}
const T_CLIENTS = "tbluVLYOklvqo4Kri";
const CL = { company: "fldcD1v4AYaZv3FVz", address: "fldNp3dsY4Dx9LNTi", sage: "fldFnRuyQqEH8qZNq", email: "fldqLqzHXdWEosA39", phone: "fldBGWDOROs5KTNTn", contact: "fldJZRYHNfZWbjzDn" };
const I = {
  no: "fldqBGO8SdoM8odMr", quote: "fldBxuOdmxsDJKR1Q", acceptance: "fldC7Tni1wGDFuMwt", stage: "fldwPDwScWtWJyeDg",
  pct: "fldjDaosVF8gWVO1f", date: "fldjOZEXHw9OHUXru", net: "fldWvUBihzKRrLyDJ", vat: "fldyjUE8eBjmcosAj",
  gross: "fldtjqCxEoaJLK6YP", to: "fldN8FJsqD8NJgMiN", contact: "fldjutFhDOSdA9JRo", address: "fldC0tmygazWF8IH0",
  email: "fldnM2IUlAUQ32RTH", phone: "fldIG21EgBdetZY11", po: "fldIk99OF5ubYd5CV", pdf: "fldgrhUPIO0NKYmfn",
  sage: "fldRT3xeImsdqXYuO", billedTo: "fld61BJtDuURwfA9Y", clientRef: "fldjHMbImxuWgP201", vatT: "fld9yHJctMYybpMpA", createdBy: "fldGv1QBkAtMR7bKd", notes: "fld4nJRwIPprZY4GU", schedule: "fld6JXpb7XvKycymZ", job: "fldSH3cRmbtv1EVu2",
};
// INV_LOGO lives in assets.js

const WORDING_TERMS = `I have read and accept this quotation and the Complete Civil Engineering Terms and Conditions (${TC_VERSION}).`;
const WORDING_AUTH = "I confirm I am authorised to accept this quotation on behalf of the company named above.";

// ------------------------------------------------------------------ helpers
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const first = (v) => (Array.isArray(v) ? v[0] : v);
const money = (n) => (typeof n === "number" ? "£" + n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
const ukDate = (iso) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }) : "");
const ukNow = (d) => d.toLocaleString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const todayLondon = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" }); // YYYY-MM-DD
async function sha256(buf) {
  const h = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function b64(bytes) {
  let s = ""; const u = new Uint8Array(bytes);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

// The digest to-do tables live in their own base (CCE Digest) so staff can be kept to their own list.
const DIGEST_BASE = "appJqttfaGObbWdsM";
const DIGEST_TABLES = ["tblMlAgwvgSO8pX1w", "tblUPv7SW8KklKT76", "tblhWgfBq7hzokKxI"];
async function at(env, path, opts = {}) {
  const base = DIGEST_TABLES.some((t) => path.startsWith(t)) ? DIGEST_BASE : BASE;
  const r = await fetch(`https://api.airtable.com/v0/${base}/${path}`, {
    ...opts,
    headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, "content-type": "application/json", ...(opts.headers || {}) },
  });
  if (!r.ok) throw new Error(`Airtable ${r.status}: ${await r.text()}`);
  return r.json();
}
async function findQuote(env, token) {
  const f = encodeURIComponent(`{Link Token}='${token}'`);
  const d = await at(env, `${T_QUOTES}?filterByFormula=${f}&maxRecords=1&returnFieldsByFieldId=true`);
  return d.records[0] || null;
}
const patchQuote = (env, id, fields) =>
  at(env, `${T_QUOTES}/${id}`, { method: "PATCH", body: JSON.stringify({ fields }) });
async function upload(env, recId, fieldId, bytes, type, filename) {
  const r = await fetch(`https://content.airtable.com/v0/${BASE}/${recId}/${fieldId}/uploadAttachment`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ contentType: type, file: b64(bytes), filename }),
  });
  if (!r.ok) throw new Error(`Upload ${r.status}: ${await r.text()}`);
}

function quoteState(q) {
  const f = q.fields;
  if ((f[Q.acceptances] || []).length || f[Q.status] === "Accepted") return "accepted";
  if (["Lost", "Superseded"].includes(f[Q.status])) return "withdrawn";
  if (f[Q.status] === "Expired" || (f[Q.validUntil] && todayLondon() > f[Q.validUntil])) return "expired";
  if (!(f[Q.pdf] || []).length) return "notready";
  return "open";
}

// timesheet emails run as their own requests (own Cloudflare limits), in chunks
const tsMail = (env, kind) => env.SELF && env.FOLDER_HOOK_KEY ? env.SELF.fetch(new Request("https://internal/hooks/timesheet-mail", { method: "POST",
  headers: { "x-hook-key": env.FOLDER_HOOK_KEY, "content-type": "application/json" }, body: JSON.stringify({ kind, start: 0 }) }))
  .then(async (r) => console.log("timesheet mail", kind, r.status, await r.text())).catch((e) => console.error("timesheet mail failed", e)) : Promise.resolve();


// One-off (17 Dec 2026): copy the to-dos from the old Quoting Register tables into the CCE Digest base.
// Only runs on that day, and only while the new to-dos table is still empty.
const MIGRATE_MAP = {"fldsJ4sh3skdUJCAM": "fldZSPSnajG6IIdbg", "fldfnkmLMMUjjMpge": "fldUg0eru9xXmnZrF", "fldeJdli8spkFCP9k": "flda5yAK4eU6dclrs", "fldsDDpNFdCNzVUzv": "fldLLmyS5Cy28wzjc", "fld94FgelryTmqKra": "fldSrVW905UkcJbS6", "fldfvivvWiMGMprdD": "fld7mqg5CeFIZH5OK", "fldwjnbmr5ok0KMJ4": "flddzaPXL5zaAgGhG", "fld1aWUhQDTMj7sYZ": "fldObuePi9oR0Yr7T", "fldNEicShuZnjwiZu": "fld9ymEgzlWyrLOch", "fldqGO0VQRaQhO9UF": "fldlxz9vL6QYXVjJO", "fldZVR9uWB5EcVf1k": "fldVpHXfi4FL9FhgM", "fldWQG9Iv7fUTxAws": "fldCTnDJBkBE3PC7A", "fldNqcJc4q7IZXf6w": "fldmvoqzCoJ3TcSYd", "flduhQF2ec9FMtyQ7": "fldrDorQPxS4zdgZa", "fldhCZuI3owjvfZRt": "fldcdRSWHBb0Ec2wW", "fldk5m5RwxwKlbVLL": "fldzUhnBu55xX0Ji1", "fldJnW5SjlRLJWY0K": "fld7dGjmQs0pUViKW", "fldVOMbpwsn5nbHr0": "fldBlhH9P0enpi5Wv", "fldhJD9q9b3dJqhh6": "fldVgCUDU8dyL9nYv", "fldtAdtsJ8zP1BCnx": "fldm0fcb4qGTN6HpK", "fld8SMtlDovuZWrps": "fldaPjh9NhwJLWRLL", "fld3eWmMusajQvkAb": "fldd11GFBKaPe331x", "fldJpGimSAUv3Rk8j": "fldwgvjrd4X73eGXu", "fldsr19az9NfSb2uM": "fldNpNPQ1a4Ujau7N", "flddaQI008n4z2SiY": "fldMebCiOMx3tPpBW", "fldKYsfUoFBIGxjwE": "fldtZtRiqocsNnHss", "fldJ1pkKZfm2pWSyL": "fldTyAhQByhEYx2Dy", "fld8L8gAeicVKrTQr": "fldTFPKYUWForqEVs", "fldzRGehC9xFmszU3": "fldy9ve2NtiJWqOfl", "fldvK54OvfJqN7xlE": "fldgvzDEKMxl9pfZu", "fldtO213sJLt41Hi6": "fldRyJaXUolCAsvJM", "fldHJNSl9GLdR7e1a": "fldwlaYKFTbKodxdB"};
async function migrateDigestOnce(env) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  if (day !== "2026-12-17") return { skipped: "date" };
  const already = await at(env, `tblMlAgwvgSO8pX1w?maxRecords=1`);
  if (already.records.length) return { skipped: "already copied" };
  const copied = {};
  for (const [oldT, newT] of [["tblSQf02XVBIhPBus", "tblMlAgwvgSO8pX1w"], ["tbluZChIsMVTOJS8P", "tblhWgfBq7hzokKxI"], ["tblw4KXooMsswZdUZ", "tblUPv7SW8KklKT76"]]) {
    const recs = []; let offset = "";
    do { const d = await at(env, `${oldT}?pageSize=100&returnFieldsByFieldId=true${offset ? `&offset=${offset}` : ""}`); recs.push(...d.records); offset = d.offset || ""; } while (offset);
    const rows = recs.map((r) => { const f = {};
      for (const [k, v] of Object.entries(r.fields)) { const nk = MIGRATE_MAP[k]; if (!nk || v == null || v === "") continue;
        if (typeof v === "object" && !Array.isArray(v)) { if ("email" in v) continue; f[nk] = v.name ?? v; } else f[nk] = v; }
      return { fields: f }; });
    for (let i = 0; i < rows.length; i += 10) await at(env, newT, { method: "POST", body: JSON.stringify({ records: rows.slice(i, i + 10), typecast: true }) });
    copied[newT] = rows.length;
  }
  return { ok: true, copied };
}

// ------------------------------------------------------------------ routes
export default {
  // every 10 minutes: file new attachments into the jobs' SharePoint folders (see filing.js)
  async scheduled(event, env, ctx) {
    if (event.cron === "0 5,6 * * *") {
      if (env.TRAINING_EXPORT_KEY && env.TRAINING_SYNC_OFF !== "1") ctx.waitUntil(runTrainingSync(env, { at, json }).then((r) => console.log("training-sync", JSON.stringify(r))).catch((e) => console.error("training-sync failed", e)));
      ctx.waitUntil(runDailyDigests(env, { at, json }).catch((e) => console.error("digest run failed", e)));
      return;
    }
    // money alerts (internal): PO overspend every 10 min; supplier statement Monday 7am London
    ctx.waitUntil(runOverspendCheck(env, { at, json }).then((r) => r.alerted && console.log("overspend", JSON.stringify(r))).catch((e) => console.error("overspend check failed", e)));
    if (weeklyDue()) ctx.waitUntil(runSupplierWeekly(env, { at, json }).then((r) => console.log("supplier-weekly", JSON.stringify(r))).catch((e) => console.error("supplier weekly failed", e)));
    // timesheets: links for new staff; Sunday 3pm the week's link to everyone; Monday 12pm chase last week
    ctx.waitUntil(ensureTokens(env, { at, json }).catch((e) => console.error("timesheet tokens failed", e)));
    if (offHireDue()) ctx.waitUntil(runOffHireAlert(env, { at, json }).then((r) => console.log("off-hire alert", JSON.stringify(r))).catch((e) => console.error("off-hire alert failed", e)));
    { const n = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
      if (env.TIMESHEET_MAIL_OFF !== "1" && /^Sun 15:0/.test(n)) ctx.waitUntil(tsMail(env, "sunday"));
      if (env.TIMESHEET_MAIL_OFF !== "1" && /^Mon 12:0/.test(n)) ctx.waitUntil(tsMail(env, "monday")); }
    if (STAGE_FOLDERS_LIVE && env.STAGE_FOLDERS_OFF !== "1" && env.SELF && env.FOLDER_HOOK_KEY) ctx.waitUntil(env.SELF.fetch(new Request("https://internal/hooks/job-stages", { method: "POST", headers: { "x-hook-key": env.FOLDER_HOOK_KEY, "content-type": "application/json" }, body: "{}" })).then(async (r) => console.log("job-stages", r.status, (await r.text()).slice(0, 500))).catch((e) => console.error("job-stages failed", e)));
    // to-dos: keep each one's Owner User (sign-in) in step with its Owner, so people only see their own
    ctx.waitUntil(syncOwnerUsers(env, { at, json }, DIGEST_G).then((r) => r.fixed && console.log("owner users fixed", r.fixed)).catch((e) => console.error("owner user sync failed", e)));
    // to-dos handed over on the My to-dos page: email the new owner
    ctx.waitUntil(runHandoverEmails(env, { at, json }, DIGEST_G).then((r) => r.sent && console.log("handover emails", r.sent)).catch((e) => console.error("handover emails failed", e)));
    // info-form chasers: 08:00-08:09 London, Mon-Fri, email the approval list (only when CHASERS_ON = 1; nothing goes to clients until approved)
    { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date()).map((x) => [x.type, x.value]));
      if (chasersOn(env) && p.hour === "08" && Number(p.minute) < 10 && !["Sat", "Sun"].includes(p.weekday) && env.SELF && env.FOLDER_HOOK_KEY)
        ctx.waitUntil(env.SELF.fetch(new Request("https://internal/hooks/chasers", { method: "POST", headers: { "x-hook-key": env.FOLDER_HOOK_KEY } }))
          .then(async (r) => console.log("chasers", r.status, (await r.text()).slice(0, 500))).catch((e) => console.error("chasers failed", e))); }
    if (env.FILE_SYNC_OFF === "1") return;
    ctx.waitUntil(runFileSync(env, { at, json }, { max: 4 }).then((r) => console.log("file-sync", JSON.stringify({ filed: r.filed.length, dup: r.duplicates.length, exc: r.exceptions.length, remaining: r.remaining }))).catch((e) => console.error("file-sync failed", e)));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/health") return health(env);
      if (url.pathname === "/version") return json({ ok: true, deployedFrom: "github", build: "2026-12-17-digest-own-base" });
      if (url.pathname === "/digest-migrate") return json(await migrateDigestOnce(env)); // one-off, removed after the move
      if (url.pathname === "/hooks/job-folders") return await handleJobFolders(request, env, { at, json });
      if (url.pathname === "/hooks/job-stages") return await handleStageMoves(request, env, { at, json });
      if (url.pathname === "/admin/folder-cleanup") return await handleFolderCleanup(request, env, { at, json });
      if (url.pathname === "/hooks/works-complete") return await handleWorksComplete(request, env);
      if (url.pathname === "/hooks/daci-loa") return await handleDaciLoa(request, env, { at, upload, json });
      if (url.pathname === "/hooks/po-approve") { setPoLogo(INV_LOGO); return await handlePoApprove(request, env, { at, upload, json }); }
      if (url.pathname === "/hooks/bulk-create") return await handleBulkCreate(request, env, { at, json });
      if (url.pathname === "/hooks/daci-po") { setPoLogo(INV_LOGO); return await handleDaciPo(request, env, { at, upload, json }); }
      if (url.pathname === "/expenses" || url.pathname.startsWith("/expenses/")) return await handleExpenses(request, env, url, { at, upload, json, page });
      if (url.pathname === "/po" || url.pathname.startsWith("/po/")) return await handlePo(request, env, ctx, url, { at, upload, json, page });
      if (url.pathname === "/admin/file-sync") return await handleFileSync(request, env, { at, json });
      if (url.pathname === "/admin/supplier-weekly") return await handleSupplierWeeklyAdmin(request, env, { at, json });
      if (url.pathname === "/admin/digest") return await handleDigestAdmin(request, env, { at, json });
      if (url.pathname === "/admin/training-sync") return await handleTrainingSync(request, env, { at, json });
      if (url.pathname === "/hooks/glenigan-docs") return await handleGleniganDocs(request, env, ctx, { at, upload, json, esc, first, clean, ukNow, OFFICE_EMAIL, OFFICE_PHONE, LOGO: INV_LOGO });
      if (url.pathname === "/hooks/digest") return await handleDigestHook(request, env, { at, json });
      if (url.pathname === "/admin/digest-test") return await handleDigestTestPage(request, env, { at, json });
      if (url.pathname === "/hooks/chasers") return await handleChaserHook(request, env, { at, json });
      if (url.pathname === "/hooks/chasers-send") return await handleChaserSendHook(request, env, { at, json });
      if (url.pathname === "/chasers/approve") return await handleChaserApprove(request, env, { at, json }, url);
      if (url.pathname === "/admin/chaser-preview") return await handleChaserPreview(request, env, { at, json });
      if (url.pathname === "/hooks/digest-updates") return await handleDigestUpdatesHook(request, env, { at, json });
      if (url.pathname.startsWith("/d/")) return await handleActionLink(request, env, ctx, url, { at, json, page }, DIGEST_G);
      if (url.pathname === "/admin/job-folders") return await handleRestructure(request, env, { at, json });
      if (url.pathname === "/hooks/timesheet-mail") return await handleTimesheetMailHook(request, env, ctx, { at, json });
      if (url.pathname.startsWith("/t/")) return await handleTimesheet(request, env, ctx, url, { at, upload, json, page });
      if (url.pathname.startsWith("/enquiry/")) return await handleEnquiry(request, env, ctx, url, { at, upload, page, notice, json, esc, first, clean, ukNow, OFFICE_EMAIL, OFFICE_PHONE, LOGO: INV_LOGO });
      if (url.pathname === "/admin/attach") {
        // Admin: attach a file to any record's attachment field. POST raw bytes,
        // ?record=rec…&field=fld…&filename=… (max 5 MB, Airtable's limit for direct uploads)
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
        const rec = url.searchParams.get("record") || "", fld = url.searchParams.get("field") || "";
        const name = clean(url.searchParams.get("filename") || "file").slice(0, 150);
        if (!/^rec[A-Za-z0-9]{14}$/.test(rec) || !/^fld[A-Za-z0-9]{14}$/.test(fld)) return json({ ok: false, error: "record / field missing" }, 400);
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (!bytes.length || bytes.length > 5 * 1024 * 1024) return json({ ok: false, error: "File must be between 1 byte and 5 MB" }, 400);
        const type = request.headers.get("content-type") || "application/octet-stream";
        await upload(env, rec, fld, bytes, type, name);
        return json({ ok: true, record: rec, field: fld, filename: name, bytes: bytes.length });
      }
      if (url.pathname === "/admin/rfi-manual") return await handleRfiManual(request, env, url, { at, upload, page, notice, json, esc, first, clean, ukNow, OFFICE_EMAIL, OFFICE_PHONE, LOGO: INV_LOGO });
      if (url.pathname.startsWith("/rfi/")) return await handleRfi(request, env, ctx, url, { at, upload, page, notice, json, esc, first, clean, ukNow, OFFICE_EMAIL, OFFICE_PHONE, LOGO: INV_LOGO });
      if (url.pathname.startsWith("/info/")) return await handleInfo(request, env, ctx, url, { at, upload, page, notice, json, esc, first, clean, ukNow, OFFICE_EMAIL, OFFICE_PHONE, LOGO: INV_LOGO });
      const m = url.pathname.match(/^\/q\/([A-Za-z0-9_-]{20,64})(\/(pdf|accept|signed|upload|invoice))?\/?$/);
      if (!m) return page("Complete Civil Engineering", notice("Quotation link not recognised",
        "Please use the link in your quotation, or contact us and we’ll send it again."), 404);
      const token = m[1], action = m[3];
      const q = await findQuote(env, token);
      if (!q) return page("Quotation not found", notice("Quotation link not recognised",
        "This link doesn’t match a current quotation. Please check the link or contact us."), 404);

      if (action === "pdf") return streamAttachment(first(q.fields[Q.pdf]), `Quotation ${q.fields[Q.ref]}.pdf`);
      if (action === "signed") return signedCopy(env, q);
      if (action === "invoice") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return json({ error: "Not authorised" }, 403);
        const opts = await request.json().catch(() => ({}));
        return json(await createInvoice(env, q, null, { ...opts, createdBy: opts.createdBy || "Claude (on request)" }));
      }
      if (action === "upload") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return uploadQuoteFile(request, env, q, url);
      }
      if (action === "accept") {
        if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
        return accept(request, env, q, token);
      }
      if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
      ctx.waitUntil(recordView(env, q).catch(() => {}));
      return signingPage(q, token);
    } catch (e) {
      console.error(e);
      if (url.pathname.startsWith("/enquiry/") && request.method === "POST") return json({ error: "Sorry – something went wrong. Please try again in a minute, or contact us." }, 500);
      if (url.pathname.startsWith("/rfi/") && request.method === "POST") return json({ error: "Sorry – something went wrong. Please try again in a minute, or contact us." }, 500);
      if (url.pathname.startsWith("/info/") && request.method === "POST") return json({ error: "Sorry – something went wrong. Please try again in a minute, or contact us." }, 500);
      if (url.pathname === "/hooks/job-folders") return json({ ok: false, error: String(e.message || e).slice(0, 500) }, 500);
      if (url.pathname === "/hooks/daci-loa") return json({ ok: false, error: String(e.message || e).slice(0, 500) }, 500);
      if (url.pathname === "/hooks/po-approve" || url.pathname === "/hooks/daci-po") return json({ ok: false, error: String(e.message || e).slice(0, 500) }, 500);
      if (url.pathname === "/expenses/submit") return json({ error: "Sorry – something went wrong sending it. Please try again, or call the office." }, 500);
      if (url.pathname === "/po/submit") return json({ error: "Sorry – something went wrong sending the request. Please try again, or call the office." }, 500);
      if (url.pathname === "/admin/job-folders") return json({ ok: false, error: String(e.message || e).slice(0, 500) }, 500);
      if (url.pathname.endsWith("/accept")) return json({ error: "Sorry – something went wrong saving your acceptance. Please try again, or contact us." }, 500);
      return page("Error", notice("Something went wrong", `Please try again in a minute, or contact us on ${OFFICE_PHONE}.`), 500);
    }
  },
};

async function health(env) {
  if (!env.AIRTABLE_TOKEN) return json({ ok: false, problem: "AIRTABLE_TOKEN secret is not set" }, 500);
  const r = await fetch(`https://api.airtable.com/v0/meta/bases/${BASE}/tables`, { headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}` } });
  if (!r.ok) return json({ ok: false, problem: `Airtable said ${r.status}`, detail: await r.text() }, 500);
  const d = await r.json();
  const ids = d.tables.map((t) => t.id);
  const missing = [T_QUOTES, T_ACCEPT, T_JOBS].filter((t) => !ids.includes(t));
  return json({ ok: missing.length === 0, tables: d.tables.map((t) => t.name), missing });
}

async function recordView(env, q) {
  const f = q.fields, upd = { [Q.views]: (f[Q.views] || 0) + 1 };
  if (!f[Q.firstViewed]) upd[Q.firstViewed] = new Date().toISOString();
  if (f[Q.status] === "Sent") upd[Q.status] = "Viewed";
  await patchQuote(env, q.id, upd);
}

async function streamAttachment(att, filename) {
  if (!att) return page("Not available", notice("Document not available", "Please contact us for a copy."), 404);
  const r = await fetch(att.url);
  return new Response(r.body, {
    headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${filename.replace(/"/g, "")}"`, "cache-control": "private, no-store" },
  });
}

async function signedCopy(env, q) {
  const accId = first(q.fields[Q.acceptances]);
  if (!accId) return page("Not signed", notice("Not yet accepted", "This quotation hasn’t been accepted yet."), 404);
  const a = await at(env, `${T_ACCEPT}/${accId}?returnFieldsByFieldId=true`);
  return streamAttachment(first(a.fields[A.signedPdf]), `Quotation ${q.fields[Q.ref]} - signed.pdf`);
}

// ------------------------------------------------------------------ upload (Claude attaches files)
async function uploadQuoteFile(request, env, q, url) {
  const kind = url.searchParams.get("field");
  const field = kind === "pdf" ? Q.pdf : kind === "word" ? Q.word : null;
  if (!field) return json({ error: "field must be pdf or word" }, 400);
  if (q.fields[Q.status] !== "Draft") return json({ error: "Files can only be added while the quote is Draft." }, 409);
  if ((q.fields[field] || []).length) return json({ error: "That field already has a file. Replace it by hand in Airtable." }, 409);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length || bytes.length > 5_000_000) return json({ error: "File must be under 5 MB." }, 413);
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (kind === "pdf" && magic !== "%PDF") return json({ error: "Not a PDF." }, 400);
  if (kind === "word" && magic.slice(0, 2) !== "PK") return json({ error: "Not a Word file." }, 400);
  const name = (url.searchParams.get("filename") || `Quotation ${q.fields[Q.ref]}.${kind === "pdf" ? "pdf" : "docx"}`).replace(/[^\w .()&,-]/g, "_").slice(0, 120);
  const type = kind === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  await upload(env, q.id, field, bytes, type, name);
  return json({ ok: true, field: kind, filename: name, sha256: await sha256(bytes) });
}

// ------------------------------------------------------------------ invoices
// VAT treatments – add new ones here (name must match the Airtable dropdown option)
const VAT_TREATMENTS = {
  "Standard 20%": { rate: 20 },
  "Reduced rate 5%": { rate: 5, heading: "REDUCED RATE VAT",
    text: (v) => `VAT is charged at the reduced rate of 5% on these works (£${num2(v.vat)}).` },
  "Zero-rated 0% (new build)": { rate: 0, heading: "ZERO-RATED SUPPLY",
    text: () => "These works are zero-rated for VAT as services supplied in the course of the construction of a new dwelling (VAT Act 1994, Schedule 8, Group 5)." },
  "Reverse charge": { rate: 20, rc: true, heading: "REVERSE CHARGE: CUSTOMER TO PAY THE VAT TO HMRC",
    text: (v) => `The domestic reverse charge for building and construction services applies. VAT at ${num2(v.vatRate)}% (£${num2(v.vatInfo)}) is to be accounted for by the customer to HMRC and is not payable to Complete Civil Engineer Ltd. (VAT Act 1994, Section 55A)` },
};

function parseTerms(text) {
  const rows = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((l) => l.match(/^(\d+(?:\.\d+)?)\s*%\s*[-–—:]?\s*(.*)$/)).filter(Boolean)
    .map((m) => ({ pct: Number(m[1]), stage: m[2] || "" }));
  return rows.length ? rows : [
    { pct: 50, stage: "Upon acceptance" }, { pct: 25, stage: "On commencement of works" },
    { pct: 25, stage: "48 hours prior to energisation" }];
}
const num2 = (n) => Number(n || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// POST /hooks/works-complete  header x-hook-key: <FOLDER_HOOK_KEY>  body {"jobId":"rec…"}
// Airtable automation: a job's "35 Works complete" stage was set to Done.
// On-completion jobs get one invoice for the full value of their accepted quote.
async function handleWorksComplete(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const { jobId } = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(String(jobId || ""))) return json({ error: "jobId needed" }, 400);
  const job = await at(env, `${T_JOBS}/${jobId}?returnFieldsByFieldId=true`);
  const bv = job.fields[JB.basisInUse]; const basis = String((bv && bv.name) || bv || "");
  if (!/completion/i.test(basis)) return json({ ok: true, skipped: `Payment basis is '${basis || "up front"}' – invoiced on acceptance` });
  const qIds = job.fields[JB.quotes] || [];
  const quotes = [];
  for (const id of qIds) quotes.push(await at(env, `${T_QUOTES}/${id}?returnFieldsByFieldId=true`));
  const acc = quotes.filter((q) => q.fields[Q.status] === "Accepted" || (q.fields[Q.acceptances] || []).length);
  if (!acc.length) return json({ ok: false, skipped: "No accepted quote on this job – raise the invoice by hand" });
  const q = acc.sort((a, b) => String(b.fields[Q.quoteDate] || "").localeCompare(String(a.fields[Q.quoteDate] || "")))[0];
  for (const invId of q.fields[Q.invoices] || []) {
    const inv = await at(env, `${T_INV}/${invId}?returnFieldsByFieldId=true`);
    const st = inv.fields[I.sage]; const sn = String((st && st.name) || st || "");
    if (!/cancel/i.test(sn)) return json({ ok: true, skipped: `Already invoiced (${inv.fields[I.no]})` });
  }
  const r = await createInvoice(env, q, null, {
    paymentTerms: ON_COMPLETION_TERMS, stage: "Full value – on completion",
    notes: "Raised automatically when Works complete was ticked (on-completion job). Payment due within 30 days.",
    createdBy: "Automatic (works complete)",
  });
  return json({ ok: true, quote: q.fields[Q.ref], invoice: r });
}

async function createInvoice(env, q, acc, opts = {}) {
  const f = q.fields;
  // fresh copy of quote for invoice count
  const fresh = await at(env, `${T_QUOTES}/${q.id}?returnFieldsByFieldId=true`);
  const ff = fresh.fields;
  const existing = (ff[Q.invoices] || []).length;
  const base = String(ff[Q.ref] || f[Q.ref]).replace(/Q(?=\d)/i, "");
  const invNo = `${base}-${existing + 1}`;

  let a = acc?.d;
  let accId = acc?.id;
  if (!a) {
    accId = first(ff[Q.acceptances]);
    if (accId) {
      const r = await at(env, `${T_ACCEPT}/${accId}?returnFieldsByFieldId=true`);
      const x = r.fields;
      a = { company: x[A.company], name: x[A.signer], email: x[A.email], phone: x[A.phone], po: x[A.po],
        invName: x[A.invName], invContact: x[A.invContact], invAddress: x[A.invAddress], invPhone: x[A.invPhone], invEmail: x[A.invEmail] };
    } else a = {};
  }
  // billed-to client: given (e.g. energy asset client) or the quote's own client
  const isAV = /asset/i.test(String(opts.invoiceType || ""));
  const billedId = opts.billedToClientId || first(ff[Q.client]);
  let bc = {};
  if (opts.billedToClientId) {
    const c = (await at(env, `${T_CLIENTS}/${opts.billedToClientId}?returnFieldsByFieldId=true`)).fields;
    bc = { name: c[CL.company], address: c[CL.address], sage: c[CL.sage], email: c[CL.email], phone: c[CL.phone], contact: c[CL.contact] };
    a = {}; // acceptance details belong to the job's client, not this one
  }
  if (isAV && !opts.lines) {
    const total = (opts.schedule || []).reduce((s, x) => s + Number(x.net || 0), 0);
    opts.lines = [{ qty: 1, unit: total, details: `Asset value payment – ${opts.site || ff[Q.project] || ""}${opts.clientRef ? ` (your ref ${opts.clientRef})` : ""}` }];
  }
  const lines = Array.isArray(opts.lines) && opts.lines.length ? opts.lines.map((l) => ({
    qty: Number(l.qty ?? 1), details: String(l.details || ""), unit: Number(l.unit || 0) }))
    : [{ qty: 1, details: `${ff[Q.works] || "Works"} at ${ff[Q.project] || ""}, as per Quotation ${ff[Q.ref]}`, unit: Number(ff[Q.net] || 0) }];
  const net = Math.round(lines.reduce((s, l) => s + l.qty * l.unit, 0) * 100) / 100;
  let tName = opts.vatTreatment || (opts.reverseCharge ? "Reverse charge" : null) || ff[Q.vatT] || (ff[Q.rc] ? "Reverse charge" : null) || "Standard 20%";
  if (typeof tName === "object") tName = tName.name;
  const t = VAT_TREATMENTS[tName] || VAT_TREATMENTS["Standard 20%"];
  if (!VAT_TREATMENTS[tName]) tName = "Standard 20%";
  const rc = !!t.rc;
  const vatRate = opts.vatRate != null ? Number(opts.vatRate) : t.rate;
  const vatInfo = Math.round(net * vatRate) / 100;      // VAT due (for information when reverse charged)
  const vat = rc ? 0 : vatInfo;
  const gross = Math.round((net + vat) * 100) / 100;
  let sched;
  if (Array.isArray(opts.schedule) && opts.schedule.length) {
    // amount-based payments (ex VAT) e.g. asset value: current claim + remaining AV
    let left = gross;
    sched = opts.schedule.map((x, i, arr) => {
      const n = Number(x.net || 0);
      const amt = i === arr.length - 1 ? Math.round(left * 100) / 100 : Math.round((n + (rc ? 0 : n * vatRate / 100)) * 100) / 100;
      left -= amt;
      return { stage: isAV ? `${x.stage || ""} – £${num2(n)}${rc ? "" : " + VAT"}` : String(x.stage || ""), pct: Math.round((n / (net || 1)) * 1000) / 10, amt };
    });
  } else {
    const terms = parseTerms(opts.paymentTerms ?? ff[Q.payTerms]);
    let left = gross;
    sched = terms.map((t, i) => {
      const amt = i === terms.length - 1 ? Math.round(left * 100) / 100 : Math.round(gross * t.pct) / 100;
      left -= amt; return { ...t, amt };
    });
  }
  const inv = {
    no: invNo, date: opts.invoiceDate || todayLondon(),
    account: opts.accountCode ?? (opts.billedToClientId ? bc.sage || "" : first(ff[Q.sageCode]) ?? ""),
    to: opts.invoiceTo || bc.name || a.invName || a.company || first(ff[Q.company]) || ff[Q.contact] || "",
    contact: opts.invoiceContact || bc.contact || a.invContact || a.name || (opts.billedToClientId ? "" : ff[Q.contact]) || "",
    address: opts.invoiceAddress || bc.address || a.invAddress || "",
    clientRef: opts.clientRef || "", isAV, siteName: opts.site || "",
    po: opts.poNumber ?? a.po ?? "", quoteRef: ff[Q.ref], project: ff[Q.project] || "",
    site: ff[Q.address] || "", postcode: ff[Q.postcode] || "",
    lines, net, vat, gross, vatRate, sched, rc, vatInfo, treatment: t, custom: Array.isArray(opts.lines) && opts.lines.length > 0,
  };
  const pdf = await buildInvoicePdf(inv);
  const schedText = sched.map((s) => `${isAV ? "" : s.pct + "% "}${s.stage} – £${num2(s.amt)}${rc ? " (VAT reverse charged)" : " inc. VAT"}`).join("\n");
  const rec = await at(env, T_INV, { method: "POST", body: JSON.stringify({ typecast: true, fields: {
    [I.no]: invNo, [I.quote]: [q.id], ...((ff[Q.jobs] || []).length ? { [I.job]: ff[Q.jobs] } : {}), ...(accId ? { [I.acceptance]: [accId] } : {}),
    [I.stage]: opts.stage || (isAV ? "Asset value payment" : "Full value – staged payments"), [I.pct]: 1,
    ...(billedId ? { [I.billedTo]: [billedId] } : {}), ...(opts.clientRef ? { [I.clientRef]: opts.clientRef } : {}), [I.date]: inv.date,
    [I.net]: net, [I.vat]: vat, [I.gross]: gross, [I.to]: inv.to, [I.contact]: inv.contact, [I.address]: inv.address,
    [I.email]: opts.invoiceEmail || bc.email || a.invEmail || a.email || undefined, [I.phone]: opts.invoicePhone || bc.phone || a.invPhone || a.phone || undefined,
    [I.po]: inv.po, [I.sage]: "To add to Sage", [I.createdBy]: opts.createdBy || "", [I.notes]: opts.notes || "",
    [I.schedule]: schedText, [I.vatT]: tName,
  } }) });
  await upload(env, rec.id, I.pdf, pdf, "application/pdf", `Invoice ${invNo}.pdf`);
  return { ok: true, invoiceNo: invNo, recordId: rec.id, net, vat, gross };
}

async function buildInvoicePdf(inv) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await doc.embedPng(Uint8Array.from(atob(INV_LOGO), (c) => c.charCodeAt(0)));
  const H = 841.89, black = rgb(0, 0, 0), grey = rgb(0.35, 0.35, 0.35);
  const T = (t, x, top, size = 9, f = font, color = black) => page.drawText(clean(t), { x, y: H - top - size, size, font: f, color });
  const R = (t, right, top, size = 9, f = font) => { t = clean(t); page.drawText(t, { x: right - f.widthOfTextAtSize(t, size), y: H - top - size, size, font: f, color: black }); };
  const wrap = (text, f, size, maxW) => {
    const out = []; let line = "";
    for (const w of clean(text).split(" ")) { const t = line ? line + " " + w : w; if (f.widthOfTextAtSize(t, size) > maxW && line) { out.push(line); line = w; } else line = t; }
    if (line) out.push(line);
    return out.length ? out : [""];
  };
  const addrLines = (s) => String(s || "").split(/\r?\n|,\s*/).map((x) => x.trim()).filter(Boolean);

  // supplier block
  ["Complete Civil Engineer Ltd", "71 Wenta Business Centre", "Colne Way", "Watford", "Hertfordshire", "WD24 7ND",
    "VAT Reg No:  115375330"].forEach((l, i) => T(l, 43, 34 + i * 13.5));
  const lw = 175, lh = (logo.height / logo.width) * lw;
  page.drawImage(logo, { x: 552 - lw, y: H - 30 - lh, width: lw, height: lh });
  R("Invoice", 552, 30 + lh + 10, 12, bold);

  // customer block
  let y = 178;
  [inv.to, ...addrLines(inv.address)].filter(Boolean).slice(0, 7).forEach((l) => { T(l, 43, y); y += 12.5; });
  y += 10; T("VAT Reg No:", 43, Math.max(y, 252));

  // right-hand details
  const rows = [["ACCOUNT:", [inv.account || ""]], ["INVOICE NUMBER:", [inv.no]], ["INVOICE DATE:", [inv.date.split("-").reverse().join("/")]],
    [inv.isAV ? "OUR JOB REF:" : "QUOTATION:", [inv.quoteRef]], ...(inv.clientRef ? [["CLIENT REFERENCE:", [inv.clientRef]]] : []),
    ...(inv.po ? [["PO NUMBER:", [inv.po]]] : []),
    ["SITE REFERENCE:", [inv.siteName || inv.project, inv.postcode || addrLines(inv.site).slice(-1)[0] || ""].filter(Boolean)]];
  let ry = 163;
  for (const [k, raw] of rows) {
    const vals = raw.flatMap((v) => wrap(v, font, 9, 105));
    R(k, 450, ry, 9, bold); vals.forEach((v, i) => T(v, 466, ry + i * 11.5)); ry += 22 + (vals.length - 1) * 11.5;
  }

  // line items
  let ty = Math.max(ry + 18, 304);
  T("Quantity", 40, ty, 9, bold); T("Details", 90, ty, 9, bold); R("Unit Price", 387, ty, 9, bold); R("Net Amt", 455, ty, 9, bold); R("VAT %", 507, ty, 9, bold);
  ty += 17;
  for (const l of inv.lines) {
    const dl = wrap(l.details, font, 9, 240);
    R(num2(l.qty), 85, ty); dl.forEach((t, i) => T(t, 90, ty + i * 12));
    R(num2(l.unit), 387, ty + (dl.length - 1) * 12); R(num2(l.qty * l.unit), 455, ty + (dl.length - 1) * 12); R(inv.rc ? "RC" : num2(inv.vatRate), 507, ty + (dl.length - 1) * 12);
    ty += dl.length * 12 + 8;
  }

  // payment schedule
  let sy = Math.max(ty + 30, 520);
  T(inv.isAV ? "ASSET VALUE BREAKDOWN" : "PAYMENT SCHEDULE", 43, sy, 8, bold); sy += 13;
  T(inv.isAV ? `This invoice covers the asset value payment for ${inv.siteName || inv.project}${inv.clientRef ? ` (your ref ${inv.clientRef})` : ""}, made up as follows:`
    : inv.custom ? "This invoice is payable as follows:" : `This invoice covers the full value of Quotation ${inv.quoteRef} and is payable in stages as follows:`, 43, sy, 8, font, grey); sy += 15;
  T(inv.isAV ? "Payment" : "Stage", 43, sy, 8, bold); R("%", 330, sy, 8, bold); R(inv.rc ? "Amount" : "Amount (inc. VAT)", 450, sy, 8, bold); sy += 4;
  page.drawLine({ start: { x: 43, y: H - sy - 8 }, end: { x: 452, y: H - sy - 8 }, thickness: 0.5, color: grey }); sy += 10;
  for (const s of inv.sched) {
    const sl = wrap(s.stage, font, 8, 250);
    sl.forEach((t, i) => T(t, 43, sy + i * 10, 8)); R(`${Number.isInteger(s.pct) ? s.pct : s.pct.toFixed(1)}%`, 330, sy, 8); R(`£${num2(s.amt)}`, 450, sy, 8);
    sy += sl.length * 10 + 4;
  }
  sy += 4; T(inv.isAV ? "Please pay quoting the invoice number as your reference." : "Please pay each stage when it falls due, quoting the invoice number as your reference.", 43, sy, 8, font, grey);

  // totals + bank
  R("Total Net Amount", 443, 703, 9, bold); R(num2(inv.net), 553, 703);
  R(inv.rc ? "VAT (reverse charge)" : "Total VAT Amount", 443, 732, 9, bold); R(num2(inv.vat), 553, 732);
  if (inv.treatment.heading) {
    const tl = wrap(inv.treatment.text(inv), font, 7.5, 490);
    const bx = 43, bw = 510, by = Math.max(636, sy + 12), bh = 22 + tl.length * 11;
    page.drawRectangle({ x: bx, y: H - by - bh, width: bw, height: bh, borderColor: black, borderWidth: 0.8 });
    T(inv.treatment.heading, bx + 8, by + 7, 8.5, bold);
    tl.forEach((l, i) => T(l, bx + 8, by + 20 + i * 11, 7.5));
  }
  R("Invoice Total", 443, 757, 9, bold); R(num2(inv.gross), 553, 757);
  T("PAYMENT DETAILS:", 43, 716, 7, bold);
  ["BANK - BARCLAYS", "SORT CODE – 20-53-97", "ACCOUNT NUMBER – 83206173", "ACCOUNT NAME – COMPLETE CIVIL ENGINEER LTD"]
    .forEach((l, i) => T(l, 43, 735 + i * 9.5, 7, bold));
  T("Please provide remittance to accounts@completecivils.com when payment has been made.", 43, 781, 7.5);

  doc.setTitle(`Invoice ${inv.no}`);
  return doc.save();
}

// ------------------------------------------------------------------ accept
async function accept(request, env, q, token) {
  const state = quoteState(q);
  if (state === "accepted") return json({ error: "This quotation has already been accepted." }, 409);
  if (state !== "open") return json({ error: "This quotation can no longer be accepted online. Please contact us." }, 409);

  const len = Number(request.headers.get("content-length") || 0);
  if (len > 2_000_000) return json({ error: "Submission too large." }, 413);
  const b = await request.json();
  const s = (k, max = 200) => String(b[k] ?? "").trim().slice(0, max);
  const d = {
    name: s("name"), title: s("title"), company: s("company"), email: s("email"), phone: s("phone", 40), po: s("po", 80),
    invName: s("invName"), invContact: s("invContact"), invAddress: s("invAddress", 500), invPhone: s("invPhone", 40), invEmail: s("invEmail"),
    siteName: s("siteName"), siteContact: s("siteContact"), siteAddress: s("siteAddress", 500), sitePhone: s("sitePhone", 40), siteEmail: s("siteEmail"),
  };
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  if (!d.name || !d.title || !d.company || !emailOk(d.email)) return json({ error: "Please complete your name, job title, company and a valid email." }, 400);
  if (b.terms !== true || b.authorised !== true) return json({ error: "Please tick both boxes to accept." }, 400);
  if (!d.invName || !d.invContact || !d.invAddress || !d.invPhone || !emailOk(d.invEmail))
    return json({ error: "Please complete all the invoice details: name / company, contact name, address, telephone and a valid email." }, 400);
  if (d.siteEmail && !emailOk(d.siteEmail)) d.siteEmail = "";
  const sig = String(b.signature || "");
  if (!sig.startsWith("data:image/png;base64,") || sig.length < 2000) return json({ error: "Please add your signature." }, 400);
  const sigBytes = Uint8Array.from(atob(sig.split(",")[1]), (c) => c.charCodeAt(0));

  // fingerprint the exact quote PDF
  const att = first(q.fields[Q.pdf]);
  const pdfBytes = new Uint8Array(await (await fetch(att.url)).arrayBuffer());
  const origHash = await sha256(pdfBytes);
  if (q.fields[Q.hash] && q.fields[Q.hash].toLowerCase() !== origHash)
    return json({ error: "This quotation has been updated since it was sent. Please contact us for the latest version." }, 409);

  const now = new Date();
  const meta = {
    when: ukNow(now) + " (UK time)", ip: request.headers.get("cf-connecting-ip") || "unknown",
    ua: (request.headers.get("user-agent") || "unknown").slice(0, 400),
    country: request.cf?.country || "", origHash,
  };
  const signed = await buildSignedPdf(pdfBytes, sigBytes, q, d, meta);
  const signedHash = await sha256(signed);

  const ref = q.fields[Q.ref];
  const created = await at(env, T_ACCEPT, {
    method: "POST",
    body: JSON.stringify({
      fields: {
        [A.name]: `${ref} – accepted ${ukNow(now).slice(0, 17).replace(",", "")}`, [A.quote]: [q.id], [A.signedAt]: now.toISOString(),
        [A.signer]: d.name, [A.title]: d.title, [A.company]: d.company, [A.email]: d.email, [A.phone]: d.phone, [A.po]: d.po,
        [A.authorised]: true, [A.terms]: true, [A.wording]: `${WORDING_TERMS}\n${WORDING_AUTH}`, [A.tcVersion]: TC_VERSION,
        [A.origHash]: origHash, [A.signedHash]: signedHash, [A.ip]: meta.ip,
        [A.device]: meta.ua + (meta.country ? `\nCountry: ${meta.country}` : ""),
        [A.invName]: d.invName, [A.invContact]: d.invContact, [A.invAddress]: d.invAddress, [A.invPhone]: d.invPhone, [A.invEmail]: d.invEmail,
        [A.siteName]: d.siteName, [A.siteContact]: d.siteContact, [A.siteAddress]: d.siteAddress, [A.sitePhone]: d.sitePhone, [A.siteEmail]: d.siteEmail,
      },
    }),
  });
  await upload(env, created.id, A.signature, sigBytes, "image/png", `${ref} signature.png`);
  await upload(env, created.id, A.signedPdf, signed, "application/pdf", `${ref} - signed.pdf`);
  const upd = { [Q.status]: "Accepted" };
  if (!q.fields[Q.hash]) upd[Q.hash] = origHash;
  await patchQuote(env, q.id, upd);
  try {
    // On-completion jobs (civils / drainage) are invoiced when Works complete is ticked, not on acceptance
    const basis = await jobBasis(env, first(q.fields[Q.jobs]));
    if (!/completion/i.test(basis)) await createInvoice(env, q, { id: created.id, d }, { createdBy: "Automatic (on acceptance)" });
  } catch (e) { console.error("Invoice creation failed", e); }
  return json({ ok: true, signedUrl: `/q/${token}/signed`, when: meta.when });
}

// ------------------------------------------------------------------ signed PDF
const WIN = /[^\x20-\x7E -ÿ–—‘’“”•…€]/g;
const clean = (s) => String(s ?? "").replace(/\r?\n/g, ", ").replace(WIN, "?");

async function buildSignedPdf(pdfBytes, sigBytes, q, d, meta) {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0x49 / 255, 0x8b / 255, 0x71 / 255), orange = rgb(0xe8 / 255, 0x76 / 255, 0), dark = rgb(0.17, 0.17, 0.17), grey = rgb(0.42, 0.42, 0.42);
  const W = 595.28, H = 841.89, L = 40;

  // small stamp on every original page
  const n = doc.getPageCount();
  for (const p of doc.getPages()) {
    const { width, height } = p.getSize();
    const t = clean(`Accepted electronically by ${d.name} on ${meta.when} – see acceptance certificate (page ${n + 1})`);
    p.drawText(t, { x: width - L - font.widthOfTextAtSize(t, 6), y: height - 9, size: 6, font, color: grey });
  }

  const page = doc.addPage([W, H]);
  page.drawRectangle({ x: 0, y: H - 80, width: W, height: 80, color: green });
  page.drawRectangle({ x: 0, y: H - 84, width: W, height: 4, color: orange });
  page.drawText("ACCEPTANCE CERTIFICATE", { x: L, y: H - 38, size: 9, font: bold, color: rgb(1, 0.76, 0.48) });
  page.drawText(clean(`Quotation ${q.fields[Q.ref]} – ${q.fields[Q.project] || ""}`), { x: L, y: H - 62, size: 18, font: bold, color: rgb(1, 1, 1) });

  let y = H - 120;
  const wrap = (text, f, size, maxW) => {
    const words = clean(text).split(" "), lines = []; let line = "";
    for (const w of words) { const t = line ? line + " " + w : w; if (f.widthOfTextAtSize(t, size) > maxW && line) { lines.push(line); line = w; } else line = t; }
    if (line) lines.push(line); return lines;
  };
  const para = (text, size = 9, f = font, color = dark) => { for (const l of wrap(text, f, size, W - 2 * L)) { page.drawText(l, { x: L, y, size, font: f, color }); y -= size + 4; } y -= 4; };
  const heading = (t) => { y -= 6; page.drawRectangle({ x: L, y: y - 4, width: W - 2 * L, height: 18, color: green }); page.drawText(t, { x: L + 8, y: y + 1, size: 9.5, font: bold, color: rgb(1, 1, 1) }); y -= 26; };
  const row = (k, v) => {
    const lines = wrap(v || "–", font, 9, W - 2 * L - 150);
    page.drawText(clean(k), { x: L, y, size: 9, font: bold, color: dark });
    lines.forEach((l, i) => page.drawText(l, { x: L + 150, y: y - i * 12, size: 9, font, color: dark }));
    y -= Math.max(1, lines.length) * 12 + 4;
    page.drawLine({ start: { x: L, y: y + 6 }, end: { x: W - L, y: y + 6 }, thickness: 0.4, color: rgb(0.88, 0.88, 0.88) });
    y -= 4;
  };

  para("This certificate records the electronic acceptance of the quotation on the preceding pages, which are unchanged from the document issued.", 9, font, grey);
  heading("Quotation");
  row("Quotation", `${q.fields[Q.ref]}${q.fields[Q.revision] ? " (revision " + q.fields[Q.revision] + ")" : ""}`);
  row("Project", q.fields[Q.project]); row("Project address", q.fields[Q.address]);
  row("Total", `${money(q.fields[Q.net])} + VAT${q.fields[Q.gross] ? " (" + money(q.fields[Q.gross]) + " inc. VAT)" : ""}`);
  heading("Accepted by");
  row("Name", d.name); row("Job title", d.title); row("Company", d.company); row("Email", d.email);
  if (d.phone) row("Telephone", d.phone);
  if (d.po) row("Purchase order no.", d.po);
  row("Date and time", meta.when);

  // signature
  const img = await doc.embedPng(sigBytes);
  const sw = 220, sh = Math.min(90, (img.height / img.width) * sw);
  page.drawText("Signature", { x: L, y, size: 9, font: bold, color: dark });
  page.drawRectangle({ x: L + 150, y: y - sh - 2, width: sw + 10, height: sh + 10, borderColor: rgb(0.62, 0.72, 0.68), borderWidth: 0.6 });
  page.drawImage(img, { x: L + 155, y: y - sh + 2, width: sw, height: sh });
  y -= sh + 20;

  heading("Declarations confirmed");
  para("[x]  " + WORDING_TERMS); para("[x]  " + WORDING_AUTH);
  heading("Audit trail");
  row("IP address", meta.ip + (meta.country ? ` (${meta.country})` : ""));
  row("Device / browser", meta.ua);
  row("Original quotation SHA-256", meta.origHash);
  para("The SHA-256 fingerprint above identifies the exact quotation document accepted. Any change to that document would produce a different fingerprint.", 7.5, font, grey);

  page.drawRectangle({ x: 0, y: 0, width: W, height: 28, color: green });
  page.drawText("Complete Civil Engineering Ltd  •  www.completecivils.com", { x: L, y: 11, size: 7, font, color: rgb(1, 1, 1) });
  const pt = clean(`Acceptance certificate – Quotation ${q.fields[Q.ref]}  |  Page ${n + 1}`);
  page.drawText(pt, { x: W - L - font.widthOfTextAtSize(pt, 7), y: 11, size: 7, font, color: rgb(1, 1, 1) });

  doc.setTitle(clean(`Quotation ${q.fields[Q.ref]} - signed`));
  doc.setModificationDate(new Date());
  return doc.save();
}

// ------------------------------------------------------------------ HTML
const CSS = `
:root{--g:#498B71;--dg:#3D7A60;--o:#E87600;--t:#2B2B2B;--m:#6B6B6B;--l:#E3E8E5}
*{box-sizing:border-box}body{margin:0;font-family:Arial,Helvetica,sans-serif;color:var(--t);background:#F4F6F5;font-size:16px;line-height:1.5}
header{background:#fff;border-bottom:4px solid var(--o)}header .in{max-width:880px;margin:0 auto;padding:14px 18px;display:flex;align-items:center;gap:12px}
.logo{font-weight:700;color:var(--o);font-size:20px;letter-spacing:.5px}.logo small{display:block;color:var(--t);font-size:11px;letter-spacing:1.5px}
.hero{background:var(--g);color:#fff}.hero .in{max-width:880px;margin:0 auto;padding:22px 18px}
.kick{color:#FFC27A;font-weight:700;font-size:12px;letter-spacing:1px;text-transform:uppercase}h1{margin:4px 0 0;font-size:26px}
main{max-width:880px;margin:0 auto;padding:18px}
.card{background:#fff;border-radius:10px;padding:18px;margin-bottom:16px;border:1px solid var(--l)}
.card h2{margin:0 0 12px;font-size:17px;color:var(--g)}
dl{display:grid;grid-template-columns:150px 1fr;gap:6px 12px;margin:0}dt{font-weight:700;color:var(--m);font-size:14px}dd{margin:0}
.total{font-size:20px;font-weight:700;color:var(--o)}
.btn{display:inline-block;background:var(--o);color:#fff;border:0;border-radius:8px;padding:13px 20px;font-size:16px;font-weight:700;text-decoration:none;cursor:pointer}
.btn.sec{background:#fff;color:var(--g);border:2px solid var(--g)}.btn:disabled{opacity:.6;cursor:wait}
iframe{width:100%;height:640px;border:1px solid var(--l);border-radius:8px;margin-top:12px;display:none}
@media(min-width:900px){iframe{display:block}}
label{display:block;font-weight:700;font-size:14px;margin:12px 0 4px}label span{font-weight:400;color:var(--m)}
input[type=text],input[type=email],input[type=tel],textarea{width:100%;padding:11px;border:1px solid #B9C7C0;border-radius:6px;font-size:16px;font-family:inherit}
.two{display:grid;grid-template-columns:1fr;gap:0 14px}@media(min-width:640px){.two{grid-template-columns:1fr 1fr}}
details{margin-top:10px;border:1px solid var(--l);border-radius:8px;padding:10px 12px}summary{font-weight:700;color:var(--g);cursor:pointer}
.padwrap{border:2px dashed #B9C7C0;border-radius:8px;background:#fff;position:relative}
canvas{width:100%;height:200px;display:block;touch-action:none}
.padhint{position:absolute;left:0;right:0;top:45%;text-align:center;color:#B0B0B0;pointer-events:none}
.padbtns{display:flex;gap:8px;margin-top:8px}.padbtns button{background:#fff;border:1px solid #B9C7C0;border-radius:6px;padding:8px 14px;font-size:14px;cursor:pointer}
.tick{display:flex;gap:10px;align-items:flex-start;background:#FFF5E8;border:1px solid var(--o);border-radius:8px;padding:12px;margin-top:12px;font-weight:400}
.tick input{width:22px;height:22px;flex:none;margin-top:1px;accent-color:var(--o)}
.err{color:#B3261E;font-weight:700;margin-top:12px;display:none}
.small{font-size:13px;color:var(--m)}
.notice{text-align:center;padding:30px 18px}.notice h2{color:var(--g);font-size:22px}
footer{text-align:center;color:var(--m);font-size:13px;padding:24px 18px}
`;

function page(title, body, status = 200, extraCss = "") {
  return new Response(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${CSS}${extraCss}</style></head><body>
<header><div class="in"><img src="data:image/png;base64,${HEADER_LOGO}" alt="Complete Civil Engineering Ltd" style="height:56px;width:auto"></div></header>${body}
<footer>Complete Civil Engineering Ltd · <a href="https://www.completecivils.com">www.completecivils.com</a> · ${OFFICE_EMAIL}</footer></body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "referrer-policy": "no-referrer" } });
}
const notice = (h, p) => `<main><div class="card notice"><h2>${esc(h)}</h2><p>${esc(p)}</p>
<p class="small">Email <a href="mailto:${OFFICE_EMAIL}">${OFFICE_EMAIL}</a> or call ${OFFICE_PHONE}.</p></div></main>`;

function summary(q, token) {
  const f = q.fields;
  return `<div class="card"><h2>Your quotation</h2><dl>
<dt>Quotation no.</dt><dd>${esc(f[Q.ref])}</dd>
<dt>Project</dt><dd>${esc(f[Q.project])}</dd>
${f[Q.address] ? `<dt>Address</dt><dd>${esc(f[Q.address]).replace(/\n/g, "<br>")}</dd>` : ""}
${f[Q.quoteDate] ? `<dt>Date</dt><dd>${esc(ukDate(f[Q.quoteDate]))}</dd>` : ""}
${f[Q.validUntil] ? `<dt>Valid until</dt><dd>${esc(ukDate(f[Q.validUntil]))}</dd>` : ""}
<dt>Total</dt><dd><span class="total">${esc(money(f[Q.net]))}</span> + VAT${f[Q.gross] ? ` <span class="small">(${esc(money(f[Q.gross]))} inc. VAT)</span>` : ""}</dd>
</dl><p style="margin:16px 0 0"><a class="btn sec" href="/q/${token}/pdf" target="_blank" rel="noopener">View the full quotation (PDF)</a></p>
<iframe src="/q/${token}/pdf#view=FitH" title="Quotation PDF"></iframe></div>`;
}

function signingPage(q, token) {
  const f = q.fields, state = quoteState(q), ref = esc(f[Q.ref]);
  const hero = `<div class="hero"><div class="in"><div class="kick">Quotation ${ref}</div><h1>${esc(f[Q.project] || "Your quotation")}</h1></div></div>`;
  if (state === "accepted") return page(`Quotation ${f[Q.ref]} – accepted`, hero + `<main><div class="card notice"><h2>This quotation has been accepted</h2>
<p>Thank you – we have received your acceptance and our team will be in touch to arrange the next steps.</p>
<p><a class="btn" href="/q/${token}/signed" target="_blank" rel="noopener">Download your signed copy</a></p></div></main>`);
  if (state === "expired") return page(`Quotation ${f[Q.ref]} – expired`, hero + notice("This quotation has expired",
    "The validity period for this quotation has passed. Please contact us and we’ll check the price and send you an updated quotation."));
  if (state === "withdrawn") return page(`Quotation ${f[Q.ref]}`, hero + notice("This quotation is no longer available",
    "It has been replaced or withdrawn. Please contact us for the latest version."));
  if (state === "notready") return page(`Quotation ${f[Q.ref]}`, hero + notice("This quotation isn’t ready yet",
    "We’re still finalising this quotation. Please contact us if you were expecting it."));

  const companyGuess = esc(first(f[Q.company]) || "");
  return page(`Accept quotation ${f[Q.ref]}`, hero + `<main>${summary(q, token)}
<form id="f" class="card" novalidate><h2>Accept this quotation</h2>
<p class="small">Fill in your details, sign in the box and press <b>I accept</b>. It takes about a minute.</p>
<div class="two"><div><label for="name">Full name</label><input id="name" type="text" autocomplete="name" required value="${esc(f[Q.contact] || "")}"></div>
<div><label for="title">Job title</label><input id="title" type="text" autocomplete="organization-title" required></div>
<div><label for="company">Company</label><input id="company" type="text" autocomplete="organization" required value="${companyGuess}"></div>
<div><label for="email">Email</label><input id="email" type="email" autocomplete="email" required value="${esc(f[Q.email] || "")}"></div>
<div><label for="phone">Telephone <span>(optional)</span></label><input id="phone" type="tel" autocomplete="tel"></div>
<div><label for="po">Purchase order no. <span>(if applicable)</span></label><input id="po" type="text"></div></div>
<h2 style="margin:22px 0 4px">Invoice details</h2>
<p class="small" style="margin:0">Where should we send invoices for this work? All invoice fields are required.</p>
<label class="tick" style="background:#F4F8F6;border-color:#B9C7C0"><input type="checkbox" id="same"><span>Same as my details above (you'll still need to add the invoice address)</span></label>
<div class="two">
<div><label for="invName">Name / company name</label><input id="invName" type="text" required></div><div><label for="invContact">Contact name</label><input id="invContact" type="text" required></div>
<div><label for="invPhone">Telephone</label><input id="invPhone" type="tel" required></div><div><label for="invEmail">Email</label><input id="invEmail" type="email" required></div></div>
<label for="invAddress">Invoice address</label><textarea id="invAddress" rows="3" required placeholder="Address including postcode"></textarea>
<details><summary>Your site contact <span class="small">(optional)</span></summary><div class="two">
<div><label for="siteName">Name / company name</label><input id="siteName" type="text"></div><div><label for="siteContact">Contact name</label><input id="siteContact" type="text"></div>
<div><label for="sitePhone">Telephone</label><input id="sitePhone" type="tel"></div><div><label for="siteEmail">Email</label><input id="siteEmail" type="email"></div></div>
<label for="siteAddress">Address</label><textarea id="siteAddress" rows="3"></textarea></details>
<label>Your signature <span>(draw with your finger or mouse)</span></label>
<div class="padwrap"><canvas id="pad"></canvas><div class="padhint" id="hint">Sign here</div></div>
<div class="padbtns"><button type="button" id="undo">Undo</button><button type="button" id="clear">Clear</button></div>
<label class="tick"><input type="checkbox" id="terms"><span>${esc(WORDING_TERMS)} <a href="/q/${token}/pdf" target="_blank" rel="noopener">Read the quotation and terms</a></span></label>
<label class="tick"><input type="checkbox" id="authorised"><span>${esc(WORDING_AUTH)}</span></label>
<p class="err" id="err"></p>
<p style="margin-top:18px"><button class="btn" id="go" type="submit">I accept</button></p>
<p class="small">When you press I accept we record your details, signature, the date and time, your IP address and device, and a fingerprint of the quotation, to evidence your acceptance. A signed copy is then available to download.</p>
</form></main>
<script>
(()=>{const c=document.getElementById('pad'),x=c.getContext('2d'),hint=document.getElementById('hint');let strokes=[],cur=null;
function size(){const r=c.getBoundingClientRect(),d=window.devicePixelRatio||1;c.width=r.width*d;c.height=r.height*d;x.setTransform(d,0,0,d,0,0);draw()}
function draw(){const r=c.getBoundingClientRect();x.clearRect(0,0,r.width,r.height);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#1d2b4f';
for(const s of strokes){x.beginPath();s.forEach((p,i)=>i?x.lineTo(p[0],p[1]):x.moveTo(p[0],p[1]));if(s.length==1)x.lineTo(s[0][0]+.1,s[0][1]);x.stroke()}hint.style.display=strokes.length?'none':''}
function pt(e){const r=c.getBoundingClientRect();return[e.clientX-r.left,e.clientY-r.top]}
c.addEventListener('pointerdown',e=>{c.setPointerCapture(e.pointerId);cur=[pt(e)];strokes.push(cur);draw()});
c.addEventListener('pointermove',e=>{if(!cur)return;cur.push(pt(e));draw()});
['pointerup','pointercancel','pointerleave'].forEach(t=>c.addEventListener(t,()=>cur=null));
document.getElementById('undo').onclick=()=>{strokes.pop();draw()};document.getElementById('clear').onclick=()=>{strokes=[];draw()};
window.addEventListener('resize',size);size();
function sigData(){const r=c.getBoundingClientRect(),o=document.createElement('canvas');o.width=r.width*2;o.height=r.height*2;const y=o.getContext('2d');y.scale(2,2);y.lineWidth=2.4;y.lineCap='round';y.lineJoin='round';y.strokeStyle='#1d2b4f';
for(const s of strokes){y.beginPath();s.forEach((p,i)=>i?y.lineTo(p[0],p[1]):y.moveTo(p[0],p[1]));if(s.length==1)y.lineTo(s[0][0]+.1,s[0][1]);y.stroke()}return o.toDataURL('image/png')}
const v=id=>document.getElementById(id).value.trim(),err=document.getElementById('err');
document.getElementById('same').addEventListener('change',e=>{if(!e.target.checked)return;const set=(a,b)=>{const el=document.getElementById(a);if(!el.value.trim())el.value=v(b)};set('invName','company');set('invContact','name');set('invEmail','email');set('invPhone','phone');document.getElementById('invAddress').focus()});
document.getElementById('f').addEventListener('submit',async ev=>{ev.preventDefault();err.style.display='none';
const show=m=>{err.textContent=m;err.style.display='block';err.scrollIntoView({block:'center',behavior:'smooth'})};
if(!v('name')||!v('title')||!v('company'))return show('Please fill in your name, job title and company.');
if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v('email')))return show('Please enter a valid email address.');
if(!v('invName')||!v('invContact')||!v('invAddress')||!v('invPhone'))return show('Please complete all the invoice details, including the invoice address and telephone.');
if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v('invEmail')))return show('Please enter a valid invoice email address.');
const pts=strokes.reduce((a,s)=>a+s.length,0);if(pts<12)return show('Please sign in the box.');
if(!document.getElementById('terms').checked||!document.getElementById('authorised').checked)return show('Please tick both boxes to accept.');
const btn=document.getElementById('go');btn.disabled=true;btn.textContent='Saving your acceptance…';
const body={signature:sigData(),terms:true,authorised:true};['name','title','company','email','phone','po','invName','invContact','invAddress','invPhone','invEmail','siteName','siteContact','siteAddress','sitePhone','siteEmail'].forEach(k=>body[k]=v(k));
try{const r=await fetch(location.pathname.replace(/\\/$/,'')+'/accept',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const d=await r.json();
if(!r.ok)throw new Error(d.error||'Something went wrong.');
document.querySelector('main').innerHTML='<div class="card notice"><h2>Thank you – your acceptance has been received</h2><p>Accepted on '+d.when+'. Our team will be in touch to arrange the next steps.</p><p><a class="btn" target="_blank" rel="noopener" href="'+d.signedUrl+'">Download your signed copy</a></p></div>';window.scrollTo(0,0)}
catch(e){btn.disabled=false;btn.textContent='I accept';show(e.message)}})})();
</script>`);
}
