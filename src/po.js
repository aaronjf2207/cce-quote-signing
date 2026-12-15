// Purchase orders.
//
//   GET  /po                 PO request page (phone or computer). Team code from Settings → "PO request code".
//   POST /po/submit          the request (multipart: data JSON + optional files) → Purchase Orders, Status Requested
//   POST /hooks/po-approve   {poId}   Airtable automation when Status = Approved (or Remake PDF ticked):
//                            gives the next number for the job (1051/001, 0-8801/014, OVERH/003…), builds the
//                            PO PDF (same style as our invoices), Status → Issued. A Daci PO also fills the job's
//                            Daci PO Number, which makes the Daci LOA.
//   POST /hooks/daci-po      {jobId}  Airtable automation when an electrical job's quote is accepted:
//                            raises the Daci design PO (value from the job's Daci Design rates) and issues it.

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const T_PO = "tblHAoDkbbmQEKhBI", T_SUP = "tblZWlMa1b8eA6rRI", T_JOBS = "tblpcbvem25wx3v8g", T_SET = "tblGVuqzFF78VD1OJ", T_DACI = "tbltPeMdTL1E25zbl";
const P = {
  no: "fldnRazlP72FUZVTo", status: "fldoJQi5oECwgVCC5", centre: "fldofRzUpWK0Efr9Y", ohType: "fldTbxEmYKc7nyh1A", category: "fldm5oWkJKxa2IG6v",
  what: "fldhjIXBbKT93fhFB", lines: "fldnWGo8SesnN3d5a", value: "fldO8udUJcH2TnOUX", neededBy: "fldGD1S0NFxBHAw5M", delivery: "fldlSblN00uc7pct7",
  deliveryNotes: "fldCh8HVePUt0IqKG", requestedBy: "fldBifOBF40kcvj26", reqEmail: "fldYomh1SEq43WV52", orderDate: "fldgPNSILT6dRyTiH",
  approvedBy: "fld9952yJyMUlFfTf", pdf: "fldfQcyvl2TyA8HuA", seq: "fld1ZwA3A6LluERHA", daci: "fldmqN041l8BJT1cn", remake: "fld4vXzZGg2VaMyPa",
  check: "fldqsssKJR9uengJV", fix: "fldcPX3mNTN9XNZWj", source: "fldX4aWcBgo1KEWHa", notes: "fldlkmFHZnklYMxEv", job: "fldKVkWaLh8j5pUl3",
  supplier: "fldAf5GfpFOyRDWvv", newSupplier: "fldGw29nGTvvdX2ug", quoteFiles: "flduHIedo3JtzbT1O",
};
const S = { name: "fldf9YT1W1Phl7tvU", type: "fldsFHjLzkqnHhWzw", contact: "fldFt51s0dSepItrR", email: "fldx1uJJOVG9MT6BZ", phone: "fldljtSeMU97AJcEt",
  address: "fldngzdPzdKcS3Jhm", active: "fldb7imyZdjgiXthI", aka: "fldaOiOaS2k89EAyL" };
const J = { no: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", ref: "fldbSPIRpxSsyDiMh", site: "fldtozBG6lJjNFfaY", address: "fldlN0SKtPTpabHWG",
  postcode: "fldwm9nHyMOKOQVMw", status: "fldGS9bMpvlvZ5YZo", services: "fldLHjEq7DYE0M69f", daciPo: "fldSNjPsqvLjU73zA",
  daciDesign: "fld3wxWKi4eoT8zKQ", notes: "fldORtqo0k2OWFdBb", client: "fldb47KffZTnOQWhZ", pos: "fldDzwvTLR3XJgzRk" };
const D = { label: "fldrSLMERpdQ9wjgR", category: "fldbgD4FpoBPoUN8c", rate: "fldvIWpYxsiGGPaF4" };
const SET_CODE_ROW = "recGgs7QEHHlfl1I7", SET_EMAILS = "fldgHqhlSYjGcS02h";

export const CATEGORIES = ["Materials", "Plant hire", "Subcontract labour", "Traffic management", "Design (Daci)", "Permits & licences", "Jointing", "Muck away / grab", "Fuel", "Tools & equipment", "Other"];
export const OH_TYPES = ["Office", "Yard", "Stores / stock", "Vehicles", "Plant & assets", "Tools & equipment", "General"];
const DELIVERY = ["Deliver to site", "Deliver to yard", "Collect", "Not applicable"];
// POs are only raised for jobs being quoted or won – never enquiries, lost or finished jobs
export const PO_JOB_STATUSES = new Set(["Quoting", "Quote sent", "Accepted - awaiting deposit", "Live"]);

const name = (v) => (v && typeof v === "object" ? v.name : v) || "";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });

export async function listAll(at, env, table, params = "") {
  const out = []; let offset = "";
  do {
    const d = await at(env, `${table}?returnFieldsByFieldId=true&pageSize=100${params}${offset ? `&offset=${offset}` : ""}`);
    out.push(...d.records); offset = d.offset || "";
  } while (offset);
  return out;
}

export async function teamCode(at, env) {
  const r = await at(env, `${T_SET}/${SET_CODE_ROW}?returnFieldsByFieldId=true`);
  return String(r.fields[SET_EMAILS] || "").trim().toLowerCase();
}
export async function codeHash(code) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("cce-po:" + code));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
export const cookieOf = (request) => (request.headers.get("cookie") || "").match(/(?:^|;\s*)cce_po=([a-f0-9]{32})/)?.[1] || "";

// ---------------------------------------------------------------- request page
export async function handlePo(request, env, ctx, url, H) {
  const { at, json, page } = H;
  const code = await teamCode(at, env);
  const okCookie = code && cookieOf(request) === (await codeHash(code));

  if (url.pathname === "/po/login" && request.method === "POST") {
    const form = await request.formData();
    const given = String(form.get("code") || "").trim().toLowerCase();
    if (!code || given !== code) return page("Request a PO", loginBody(true), 403, PO_CSS);
    return new Response(null, { status: 303, headers: { location: "/po", "set-cookie": `cce_po=${await codeHash(code)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (!okCookie) {
    if (request.method === "POST") return json({ error: "Please enter the team code again (reload the page)." }, 403);
    return page("Request a PO", loginBody(false), 200, PO_CSS);
  }
  if (url.pathname === "/po/submit" && request.method === "POST") return submit(request, env, H);
  if (url.pathname === "/po" || url.pathname === "/po/") {
    const [jobs, sups] = await Promise.all([
      listAll(at, env, T_JOBS, `&fields[]=${J.no}&fields[]=${J.legacy}&fields[]=${J.ref}&fields[]=${J.site}&fields[]=${J.status}&fields[]=${J.client}`),
      listAll(at, env, T_SUP, `&fields[]=${S.name}&fields[]=${S.active}`),
    ]);
    const jobOpts = jobs.filter((j) => PO_JOB_STATUSES.has(name(j.fields[J.status])) && (j.fields[J.no] || j.fields[J.legacy]))
      .map((j) => ({ id: j.id, label: `${j.fields[J.ref] || j.fields[J.legacy] || j.fields[J.no]} – ${j.fields[J.site] || j.fields[J.client] || "(no site name)"}` }))
      .sort((a, b) => b.label.localeCompare(a.label, "en", { numeric: true }));
    const supOpts = sups.filter((s) => s.fields[S.active] && s.fields[S.name]).map((s) => ({ id: s.id, label: s.fields[S.name] }))
      .sort((a, b) => a.label.localeCompare(b.label));
    return page("Request a PO", formBody(jobOpts, supOpts), 200, PO_CSS);
  }
  return page("Request a PO", `<main><div class="card notice"><h2>Page not found</h2><p><a href="/po">Go to the PO request page</a></p></div></main>`, 404, PO_CSS);
}

async function submit(request, env, H) {
  const { at, json, upload } = H;
  const form = await request.formData();
  let d; try { d = JSON.parse(String(form.get("data") || "{}")); } catch { return json({ error: "Form data not readable" }, 400); }
  const s = (v, n = 500) => String(v ?? "").trim().slice(0, n);
  const centre = d.centre === "Overheads" ? "Overheads" : "Job";
  const lines = (Array.isArray(d.lines) ? d.lines : []).slice(0, 30)
    .map((l) => ({ qty: Number(l.qty) || 1, details: s(l.details, 300), unit: l.unit === "" || l.unit == null ? null : Math.round(Number(l.unit) * 100) / 100 }))
    .filter((l) => l.details);
  const errs = [];
  if (!s(d.name)) errs.push("your name");
  if (centre === "Job" && !/^rec[A-Za-z0-9]{14}$/.test(s(d.job))) errs.push("the job");
  if (centre === "Overheads" && !OH_TYPES.includes(d.ohType)) errs.push("what the overhead is for");
  if (!/^rec[A-Za-z0-9]{14}$/.test(s(d.supplier)) && !s(d.newSupplier)) errs.push("the supplier");
  if (!lines.length) errs.push("at least one item");
  if (errs.length) return json({ error: "Please add " + errs.join(", ") + "." }, 400);
  const priced = lines.filter((l) => l.unit != null);
  const linesTotal = Math.round(priced.reduce((t, l) => t + l.qty * l.unit, 0) * 100) / 100;
  const value = priced.length === lines.length ? linesTotal : (Number(d.value) > 0 ? Math.round(Number(d.value) * 100) / 100 : (linesTotal || null));

  const fields = {
    [P.status]: "Requested", [P.source]: "Request page", [P.centre]: centre,
    [P.category]: CATEGORIES.includes(d.category) ? d.category : "Other",
    [P.what]: lines.map((l) => `${l.qty} x ${l.details}${l.unit != null ? ` @ £${l.unit.toFixed(2)}` : ""}`).join("\n"),
    [P.lines]: JSON.stringify(lines),
    [P.requestedBy]: s(d.name, 100),
    [P.delivery]: DELIVERY.includes(d.delivery) ? d.delivery : "Not applicable",
  };
  if (value != null) fields[P.value] = value;
  if (centre === "Job") fields[P.job] = [s(d.job)]; else fields[P.ohType] = d.ohType;
  if (/^rec[A-Za-z0-9]{14}$/.test(s(d.supplier))) fields[P.supplier] = [s(d.supplier)]; else fields[P.newSupplier] = s(d.newSupplier, 150);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s(d.neededBy))) fields[P.neededBy] = s(d.neededBy);
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s(d.email))) fields[P.reqEmail] = s(d.email, 150);
  if (s(d.deliveryNotes)) fields[P.deliveryNotes] = s(d.deliveryNotes, 1000);
  if (s(d.notes)) fields[P.notes] = s(d.notes, 2000);

  const rec = await at(env, T_PO, { method: "POST", body: JSON.stringify({ fields, typecast: true }) });
  let filesSaved = 0;
  for (const f of form.getAll("files").slice(0, 5)) {
    if (!f || typeof f === "string" || !f.size || f.size > 5 * 1024 * 1024) continue;
    await upload(env, rec.id, P.quoteFiles, new Uint8Array(await f.arrayBuffer()), f.type || "application/octet-stream", String(f.name || "attachment").replace(/[^\w .()-]/g, "_").slice(0, 120));
    filesSaved++;
  }
  return json({ ok: true, id: rec.id, filesSaved });
}

// ---------------------------------------------------------------- approval: number + PDF
export async function handlePoApprove(request, env, H) {
  const { at, json } = H;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const { poId, approvedBy } = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(String(poId || ""))) return json({ error: "poId needed" }, 400);
  try { return json(await issuePo(env, H, poId, { approvedBy })); }
  catch (e) {
    const msg = String(e.message || e).slice(0, 400);
    await at(env, `${T_PO}/${poId}`, { method: "PATCH", body: JSON.stringify({ fields: { [P.check]: "Needs fixing", [P.fix]: "PO NOT ISSUED: " + msg } }) }).catch(() => {});
    return json({ ok: false, error: msg }, 422);
  }
}

async function issuePo(env, H, poId, { approvedBy } = {}) {
  const { at, upload } = H;
  const po = await at(env, `${T_PO}/${poId}?returnFieldsByFieldId=true`);
  const f = po.fields;
  const status = name(f[P.status]);
  const remake = !!f[P.remake];
  if (!remake && status !== "Approved") return { ok: true, skipped: `Status is ${status || "blank"} – only Approved POs are issued` };
  if (["Rejected", "Cancelled", "Requested"].includes(status)) throw new Error(`Status is ${status} – set it to Approved first`);

  const supId = (f[P.supplier] || [])[0];
  if (!supId) throw new Error(f[P.newSupplier] ? `New supplier "${f[P.newSupplier]}" – add them to Suppliers and link them on this PO, then set Status to Approved again` : "No supplier linked");
  const centre = name(f[P.centre]) || ((f[P.job] || []).length ? "Job" : "");
  const jobId = (f[P.job] || [])[0];
  if (centre !== "Overheads" && !jobId) throw new Error("No job linked (or set Cost Centre to Overheads)");

  const [sup, job] = await Promise.all([
    at(env, `${T_SUP}/${supId}?returnFieldsByFieldId=true`),
    centre === "Overheads" ? null : at(env, `${T_JOBS}/${jobId}?returnFieldsByFieldId=true`),
  ]);
  const prefix = centre === "Overheads" ? "OVERH" : String(job.fields[J.legacy] || job.fields[J.no] || "").trim();
  if (!prefix) throw new Error("The job has no job number yet");

  let number = String(f[P.no] || "").trim(), seq = f[P.seq] || null;
  if (!number) {
    const formula = encodeURIComponent(`FIND('${prefix.replace(/'/g, "\\'")}/', {PO Number})=1`);
    const existing = await listAll(H.at, env, T_PO, `&filterByFormula=${formula}&fields[]=${P.no}`);
    const max = existing.reduce((m, r) => { const n = parseInt(String(r.fields[P.no] || "").slice(prefix.length + 1), 10); return Number.isFinite(n) && n > m ? n : m; }, 0);
    seq = max + 1; number = `${prefix}/${String(seq).padStart(3, "0")}`;
  }
  const orderDate = f[P.orderDate] || today();

  let lines = [];
  try { lines = JSON.parse(f[P.lines] || "[]"); } catch {}
  // if the office has changed the value (or the item text) since the request, print what the PO now says
  const linesTotal = Math.round(lines.reduce((t, l) => t + (l.unit != null ? l.qty * l.unit : 0), 0) * 100) / 100;
  const allPriced = lines.length && lines.every((l) => l.unit != null);
  if (lines.length && f[P.value] != null && allPriced && Math.abs(linesTotal - f[P.value]) > 0.01) lines = [];
  if (!lines.length) lines = String(f[P.what] || "As agreed").split(/\n/).map((t) => t.trim()).filter(Boolean).length > 1 && f[P.value] != null
    ? [...String(f[P.what]).split(/\n/).map((t) => t.trim()).filter(Boolean).map((t) => ({ qty: 1, details: t.replace(/^\d+(\.\d+)?\s*x\s*/i, "").replace(/\s*@\s*£[\d,.]+$/, ""), unit: null })), { qty: 1, details: "Agreed order total", unit: f[P.value] }]
    : [{ qty: 1, details: String(f[P.what] || "As agreed").replace(/\n/g, "; "), unit: f[P.value] ?? null }];

  const pdf = await buildPoPdf({
    number, orderDate, lines, value: f[P.value],
    supplier: { name: sup.fields[S.name], address: sup.fields[S.address], contact: sup.fields[S.contact], email: sup.fields[S.email], phone: sup.fields[S.phone] },
    jobRef: centre === "Overheads" ? `Overheads – ${name(f[P.ohType]) || "General"}` : (job.fields[J.ref] || prefix),
    site: centre === "Overheads" ? "" : [job.fields[J.site], job.fields[J.postcode]].filter(Boolean).join(", "),
    siteAddress: centre === "Overheads" ? "" : String(job.fields[J.address] || ""),
    neededBy: f[P.neededBy], delivery: name(f[P.delivery]), deliveryNotes: f[P.deliveryNotes], requestedBy: f[P.requestedBy], category: name(f[P.category]),
  });
  const filename = `PO ${number.replace(/\//g, "-")} - ${String(sup.fields[S.name] || "").replace(/[^\w &.()-]/g, " ").trim()}.pdf`.slice(0, 150);

  if ((f[P.pdf] || []).length) await at(env, `${T_PO}/${poId}`, { method: "PATCH", body: JSON.stringify({ fields: { [P.pdf]: [] } }) });
  await upload(env, poId, P.pdf, pdf, "application/pdf", filename);
  const upd = { [P.no]: number, [P.seq]: seq, [P.orderDate]: orderDate, [P.remake]: false, [P.check]: "OK", [P.fix]: "" };
  if (status === "Approved") upd[P.status] = "Issued";
  if (approvedBy && !f[P.approvedBy]) upd[P.approvedBy] = String(approvedBy).slice(0, 100);
  await at(env, `${T_PO}/${poId}`, { method: "PATCH", body: JSON.stringify({ fields: upd }) });

  // the Daci PO number goes on the job → the Daci LOA automation makes the LOA
  if (f[P.daci] && jobId && job && job.fields[J.daciPo] !== number)
    await at(env, `${T_JOBS}/${jobId}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.daciPo]: number } }) });
  return { ok: true, number, filename, remade: remake };
}

// ---------------------------------------------------------------- automatic Daci PO
export async function handleDaciPo(request, env, H) {
  const { at, json } = H;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const { jobId } = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(String(jobId || ""))) return json({ error: "jobId needed" }, 400);

  const job = await at(env, `${T_JOBS}/${jobId}?returnFieldsByFieldId=true`);
  const jf = job.fields;
  if (!(jf[J.services] || []).map(name).includes("Electrical")) return json({ ok: true, skipped: "Not a full Electrical job – no Daci PO" });
  if (jf[J.daciPo]) return json({ ok: true, skipped: `Job already has Daci PO ${jf[J.daciPo]}` });
  // don't raise a second one if a Daci PO already exists on the job
  const existing = (jf[J.pos] || []).length
    ? await listAll(at, env, T_PO, `&filterByFormula=${encodeURIComponent(`AND({Daci PO}, NOT(OR({Status}='Cancelled',{Status}='Rejected')))`)}&fields[]=${P.job}&fields[]=${P.no}`)
    : [];
  const mine = existing.find((r) => (r.fields[P.job] || []).includes(jobId));
  if (mine) return json({ ok: true, skipped: `Daci PO already raised (${mine.fields[P.no] || mine.id})` });

  const sups = await listAll(at, env, T_SUP, `&fields[]=${S.name}&fields[]=${S.aka}`);
  const daci = sups.find((s) => /\bdaci\b/i.test(`${s.fields[S.name] || ""} ${s.fields[S.aka] || ""}`));
  if (!daci) return json({ ok: false, error: "No Daci supplier in Suppliers (name must contain 'Daci')" }, 422);

  const rates = await Promise.all((jf[J.daciDesign] || []).map((id) => at(env, `${T_DACI}/${id}?returnFieldsByFieldId=true`)));
  const lines = rates.map((r) => ({ qty: 1, details: `Design – ${r.fields[D.category] || r.fields[D.label] || "Daci design"}`, unit: Number(r.fields[D.rate]) || 0 }));
  const site = [jf[J.site], jf[J.postcode]].filter(Boolean).join(", ");
  if (!lines.length) lines.push({ qty: 1, details: `Self-approval design and DNO submission – ${site || jf[J.ref]}`, unit: null });
  const value = lines.every((l) => l.unit != null) ? Math.round(lines.reduce((t, l) => t + l.unit, 0) * 100) / 100 : null;

  const fields = {
    [P.status]: "Approved", [P.source]: "Automatic (Daci)", [P.centre]: "Job", [P.category]: "Design (Daci)", [P.daci]: true,
    [P.job]: [jobId], [P.supplier]: [daci.id], [P.lines]: JSON.stringify(lines), [P.delivery]: "Not applicable",
    [P.what]: lines.map((l) => `${l.qty} x ${l.details}${l.unit != null ? ` @ £${l.unit.toFixed(2)}` : ""}`).join("\n"),
    [P.requestedBy]: "Automatic (quote accepted)", [P.approvedBy]: "Automatic (quote accepted)",
  };
  if (value != null) fields[P.value] = value;
  if (value == null) { fields[P.check] = "Needs fixing"; fields[P.fix] = "No Daci Design rate picked on the job – add the value here and tick Remake PDF."; }
  const rec = await at(env, T_PO, { method: "POST", body: JSON.stringify({ fields, typecast: true }) });
  const issued = await issuePo(env, H, rec.id, {});
  if (value == null) await at(env, `${T_PO}/${rec.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [P.check]: "Needs fixing", [P.fix]: fields[P.fix] } }) });
  return json({ ...issued, poId: rec.id, value });
}

// ---------------------------------------------------------------- PO PDF (invoice style)
const WIN = /[^\x20-\x7E\u00A0-\u00FF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC]/g;
const cl = (s) => String(s ?? "").replace(/\r?\n/g, ", ").replace(WIN, "?");
const n2 = (n) => Number(n || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (iso) => (iso ? iso.split("-").reverse().join("/") : "");

export async function buildPoPdf(po, logoB64) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595.28, 841.89]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await doc.embedPng(Uint8Array.from(atob(logoB64 || PO_LOGO), (c) => c.charCodeAt(0)));
  const H = 841.89, black = rgb(0, 0, 0), grey = rgb(0.35, 0.35, 0.35), orange = rgb(0.91, 0.46, 0);
  const T = (t, x, top, size = 9, f = font, color = black) => page.drawText(cl(t), { x, y: H - top - size, size, font: f, color });
  const R = (t, right, top, size = 9, f = font) => { t = cl(t); page.drawText(t, { x: right - f.widthOfTextAtSize(t, size), y: H - top - size, size, font: f, color: black }); };
  const wrap = (text, f, size, maxW) => {
    const out = []; let line = "";
    for (const w of cl(text).split(" ")) { const t = line ? line + " " + w : w; if (f.widthOfTextAtSize(t, size) > maxW && line) { out.push(line); line = w; } else line = t; }
    if (line) out.push(line);
    return out.length ? out : [""];
  };
  const addr = (s) => String(s || "").split(/\r?\n|,\s*/).map((x) => x.trim()).filter(Boolean);

  // our details
  ["Complete Civil Engineer Ltd", "71 Wenta Business Centre", "Colne Way", "Watford", "Hertfordshire", "WD24 7ND",
    "VAT Reg No:  115375330"].forEach((l, i) => T(l, 43, 34 + i * 13.5));
  const lw = 175, lh = (logo.height / logo.width) * lw;
  page.drawImage(logo, { x: 552 - lw, y: H - 30 - lh, width: lw, height: lh });
  R("Purchase Order", 552, 30 + lh + 10, 12, bold);

  // supplier block
  let y = 178;
  T("SUPPLIER:", 43, y - 14, 8, bold, grey);
  [po.supplier.name, ...addr(po.supplier.address)].filter(Boolean).slice(0, 7).forEach((l) => { T(l, 43, y); y += 12.5; });
  const contact = [po.supplier.contact, po.supplier.email, po.supplier.phone].filter(Boolean).join("  ·  ");
  if (contact) { y += 4; wrap(contact, font, 8, 260).forEach((l) => { T(l, 43, y, 8, font, grey); y += 11; }); }

  // right-hand details
  const rows = [["PO NUMBER:", [po.number]], ["ORDER DATE:", [dmy(po.orderDate)]], ["JOB REF:", [po.jobRef]],
    ...(po.site ? [["SITE:", [po.site]]] : []), ...(po.neededBy ? [["REQUIRED BY:", [dmy(po.neededBy)]]] : []),
    ...(po.requestedBy && !/^Automatic/.test(po.requestedBy) ? [["ORDERED BY:", [po.requestedBy]]] : [])];
  let ry = 163;
  for (const [k, raw] of rows) {
    const vals = raw.flatMap((v) => wrap(v, k === "PO NUMBER:" ? bold : font, 9, 105));
    R(k, 450, ry, 9, bold); vals.forEach((v, i) => T(v, 466, ry + i * 11.5, 9, k === "PO NUMBER:" ? bold : font)); ry += 22 + (vals.length - 1) * 11.5;
  }

  // line items
  let ty = Math.max(ry + 18, Math.max(y + 24, 304));
  T("Quantity", 40, ty, 9, bold); T("Details", 90, ty, 9, bold); R("Unit Price", 430, ty, 9, bold); R("Net Amt", 552, ty, 9, bold);
  ty += 6; page.drawLine({ start: { x: 40, y: H - ty - 8 }, end: { x: 552, y: H - ty - 8 }, thickness: 0.5, color: grey }); ty += 11;
  let anyUnpriced = false;
  for (const l of po.lines) {
    const dl = wrap(l.details, font, 9, 270);
    const lastY = ty + (dl.length - 1) * 12;
    R(n2(l.qty).replace(/\.00$/, ""), 80, ty); dl.forEach((t, i) => T(t, 90, ty + i * 12));
    if (l.unit != null) { R(n2(l.unit), 430, lastY); R(n2(l.qty * l.unit), 552, lastY); } else { anyUnpriced = true; R("TBC", 552, lastY); }
    ty += dl.length * 12 + 8;
    if (ty > 600) { T("…continued – see full order details agreed with the office.", 90, ty, 8, font, grey); break; }
  }

  // delivery
  let dy = Math.max(ty + 24, 520);
  if (po.delivery && po.delivery !== "Not applicable" || po.deliveryNotes) {
    T("DELIVERY", 43, dy, 8, bold); dy += 13;
    const dtxt = [po.delivery === "Deliver to site" ? `Deliver to site${po.siteAddress ? ": " + addr(po.siteAddress).join(", ") : po.site ? ": " + po.site : ""}`
      : po.delivery === "Deliver to yard" ? "Deliver to our yard (please call the office to confirm the address and time)" : po.delivery === "Collect" ? "Collection by CCE" : "",
      po.deliveryNotes].filter(Boolean).join(". ");
    wrap(dtxt, font, 8, 330).slice(0, 6).forEach((l) => { T(l, 43, dy, 8, font, grey); dy += 10; });
    dy += 8;
  }

  // totals
  const total = po.value != null ? po.value : po.lines.reduce((t, l) => t + (l.unit != null ? l.qty * l.unit : 0), 0);
  R("Order Total (ex VAT)", 470, 640, 9, bold); R(po.value != null || !anyUnpriced ? "£" + n2(total) : "TBC", 552, 640, 9, bold);
  T("All prices exclude VAT. VAT to be charged at the applicable rate (or reverse charge where it applies).", 250, 656, 7, font, grey);

  // terms box
  const bx = 43, bw = 510, by = 680, terms = [
    `Please quote PO number ${po.number} on your invoice and delivery note. Invoices without a valid PO number may be delayed.`,
    "Send invoices to accounts@completecivils.com. Do not exceed the order value without written approval from the office.",
    "Any queries about this order: utilities@completecivils.com or 01923 604781.",
  ];
  const tl = terms.flatMap((t) => wrap(t, font, 7.5, 490));
  page.drawRectangle({ x: bx, y: H - by - (22 + tl.length * 11), width: bw, height: 22 + tl.length * 11, borderColor: orange, borderWidth: 0.8 });
  T("PURCHASE ORDER CONDITIONS", bx + 8, by + 7, 8.5, bold);
  tl.forEach((l, i) => T(l, bx + 8, by + 20 + i * 11, 7.5));

  doc.setTitle(`Purchase Order ${po.number}`);
  doc.setAuthor("Complete Civil Engineer Ltd");
  return doc.save();
}
let PO_LOGO = "";
export const setPoLogo = (b64) => { PO_LOGO = b64; };

// ---------------------------------------------------------------- page HTML
export const PO_CSS = `
select,input[type=number],input[type=date],input[type=password]{width:100%;padding:11px;border:1px solid #B9C7C0;border-radius:6px;font-size:16px;font-family:inherit;background:#fff}
.seg{display:flex;gap:8px;margin-top:4px}.seg label{flex:1;margin:0;border:2px solid #B9C7C0;border-radius:8px;padding:10px;text-align:center;cursor:pointer;font-weight:700}
.seg input{display:none}.seg label:has(input:checked){border-color:var(--o);background:#FFF5E8;color:var(--o)}
.line{display:grid;grid-template-columns:70px 1fr 110px 36px;gap:8px;align-items:end;margin-top:8px}
.line input{padding:10px}.line .x{background:#fff;border:1px solid #B9C7C0;border-radius:6px;height:44px;cursor:pointer;font-size:18px;color:#999}
@media(max-width:560px){.line{grid-template-columns:60px 1fr 36px}.line .unit{grid-column:2}}
.lh{display:grid;grid-template-columns:70px 1fr 110px 36px;gap:8px;font-size:12px;color:var(--m);margin-top:10px}@media(max-width:560px){.lh{display:none}}
.add{margin-top:10px;background:#fff;border:1px dashed var(--g);color:var(--g);border-radius:8px;padding:9px 14px;font-weight:700;cursor:pointer}
.tot{margin-top:12px;font-weight:700}.hide{display:none}
.ok{background:#EAF4EF;border:1px solid var(--g);border-radius:10px;padding:18px}
`;

const loginBody = (bad) => `<div class="hero"><div class="in"><div class="kick">Purchase orders</div><h1>Request a PO</h1></div></div>
<main><div class="card"><h2>Team code</h2><p>Enter the team code to use this page. You only need to do this once on each phone or computer.</p>
<form method="post" action="/po/login"><label for="code">Team code</label><input type="password" id="code" name="code" autocomplete="off" required autofocus>
${bad ? `<p class="err" style="display:block">That code isn't right – ask the office for the current code.</p>` : ""}
<p style="margin-top:16px"><button class="btn" type="submit">Continue</button></p></form></div></main>`;

function formBody(jobs, sups) {
  const opt = (arr) => arr.map((o) => `<option value="${o.id}">${escH(o.label)}</option>`).join("");
  const sel = (arr) => arr.map((o) => `<option>${escH(o)}</option>`).join("");
  return `<div class="hero"><div class="in"><div class="kick">Purchase orders</div><h1>Request a PO</h1></div></div>
<main><form id="f" autocomplete="on">
<div class="card"><h2>Who's asking</h2><div class="two">
<div><label for="nm">Your name</label><input type="text" id="nm" required></div>
<div><label for="em">Your email <span>(optional – we'll email you the PO)</span></label><input type="email" id="em"></div></div></div>

<div class="card"><h2>What it's for</h2>
<div class="seg"><label><input type="radio" name="centre" value="Job" checked> A job</label><label><input type="radio" name="centre" value="Overheads"> Overheads</label></div>
<div id="jobBox"><label for="job">Job</label><select id="job"><option value="">Choose the job…</option>${opt(jobs)}</select></div>
<div id="ohBox" class="hide"><label for="oh">Overhead</label><select id="oh"><option value="">Choose…</option>${sel(OH_TYPES)}</select>
<p class="small">Office, yard, stores, vans, plant and tools – anything not for one job. These go on the end-of-year P&amp;L.</p></div></div>

<div class="card"><h2>Supplier</h2>
<label for="sup">Supplier</label><select id="sup"><option value="">Choose the supplier…</option>${opt(sups)}<option value="new">+ New supplier (not in the list)</option></select>
<div id="newSupBox" class="hide"><label for="newSup">New supplier's name <span>(and branch / contact if you know it)</span></label><input type="text" id="newSup"></div>
<label for="cat">Type of spend</label><select id="cat">${sel(CATEGORIES)}</select></div>

<div class="card"><h2>What's needed</h2>
<div class="lh"><span>Qty</span><span>Item / description</span><span>Unit price £ <em>(if known)</em></span><span></span></div>
<div id="lines"></div><button type="button" class="add" id="addLine">+ Add another item</button>
<div class="tot" id="tot"></div>
<div id="valBox" class="hide"><label for="val">Rough total £ (ex VAT) <span>– if you don't have all the prices</span></label><input type="number" id="val" min="0" step="0.01" inputmode="decimal"></div>
<label for="files">Supplier quote / photo <span>(optional, up to 5 files, 5 MB each)</span></label><input type="file" id="files" multiple accept="image/*,application/pdf"></div>

<div class="card"><h2>When and where</h2><div class="two">
<div><label for="need">Needed by</label><input type="date" id="need"></div>
<div><label for="del">Delivery</label><select id="del">${sel(DELIVERY)}</select></div></div>
<label for="dn">Delivery notes <span>(contact on site, access, times…)</span></label><textarea id="dn" rows="2"></textarea>
<label for="notes">Anything else for the office</label><textarea id="notes" rows="2"></textarea></div>

<p class="err" id="err"></p>
<p><button class="btn" type="submit" id="go">Send PO request</button></p>
<p class="small">The office checks the request and issues the PO number. Don't place the order until you have the PO number.</p>
</form>
<div id="done" class="hide"><div class="ok"><h2 style="margin-top:0;color:var(--g)">Request sent</h2><p>The office has been told. You'll get the PO number once it's approved${"<span id='mailNote'></span>"}.</p>
<p><button class="btn sec" type="button" onclick="location.reload()">Request another PO</button></p></div></div>
</main>
<script>
const $=id=>document.getElementById(id);
try{$('nm').value=localStorage.getItem('po_nm')||'';$('em').value=localStorage.getItem('po_em')||'';}catch(e){}
document.querySelectorAll('input[name=centre]').forEach(r=>r.onchange=()=>{const oh=document.querySelector('input[name=centre]:checked').value==='Overheads';$('jobBox').classList.toggle('hide',oh);$('ohBox').classList.toggle('hide',!oh);});
$('sup').onchange=()=>{$('newSupBox').classList.toggle('hide',$('sup').value!=='new');if($('sup').value==='new')$('newSup').focus();};
function addLine(){const d=document.createElement('div');d.className='line';d.innerHTML='<input type="number" class="q" value="1" min="0" step="any" inputmode="decimal" aria-label="Quantity"><input type="text" class="d" placeholder="e.g. 50m 185mm 4c cable" aria-label="Item"><input type="number" class="unit u" min="0" step="0.01" inputmode="decimal" placeholder="£" aria-label="Unit price"><button type="button" class="x" aria-label="Remove">×</button>';d.querySelector('.x').onclick=()=>{if(document.querySelectorAll('.line').length>1){d.remove();calc();}};d.querySelectorAll('input').forEach(i=>i.oninput=calc);$('lines').appendChild(d);}
function lines(){return[...document.querySelectorAll('.line')].map(l=>({qty:l.querySelector('.q').value,details:l.querySelector('.d').value.trim(),unit:l.querySelector('.u').value})).filter(l=>l.details);}
function calc(){const ls=lines();const pr=ls.filter(l=>l.unit!=='');const t=pr.reduce((s,l)=>s+(+l.qty||0)*(+l.unit||0),0);$('tot').textContent=pr.length?('Total: £'+t.toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2})+' + VAT'+(pr.length<ls.length?' (some items not priced)':'')):'';$('valBox').classList.toggle('hide',!ls.length||pr.length===ls.length);}
$('addLine').onclick=addLine;addLine();
$('f').onsubmit=async e=>{e.preventDefault();$('err').style.display='none';
const centre=document.querySelector('input[name=centre]:checked').value;
const data={name:$('nm').value,email:$('em').value,centre,job:$('job').value,ohType:$('oh').value,supplier:$('sup').value==='new'?'':$('sup').value,newSupplier:$('sup').value==='new'?$('newSup').value:'',category:$('cat').value,lines:lines(),value:$('val').value,neededBy:$('need').value,delivery:$('del').value,deliveryNotes:$('dn').value,notes:$('notes').value};
try{localStorage.setItem('po_nm',data.name);localStorage.setItem('po_em',data.email);}catch(e){}
const fd=new FormData();fd.append('data',JSON.stringify(data));for(const f of [...$('files').files].slice(0,5))fd.append('files',f);
$('go').disabled=true;$('go').textContent='Sending…';
try{const r=await fetch('/po/submit',{method:'POST',body:fd});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
$('f').classList.add('hide');$('done').classList.remove('hide');if(data.email)$('mailNote').textContent=' – it will be emailed to '+data.email;window.scrollTo(0,0);}
catch(x){$('err').textContent=x.message;$('err').style.display='block';$('go').disabled=false;$('go').textContent='Send PO request';}};
</script>`;
}
export const escH = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------------------------------------------------------------- bulk import (old Utilities base → new tables)
// POST /hooks/bulk-create  header x-hook-key  body {"table":"po"|"costs"|"suppliers","records":[{fields}…]} (max 100)
// Used for the one-off import and the cut-over catch-up. Returns the new record IDs in the same order.
const BULK_TABLES = { po: T_PO, costs: "tblyE5c3A2G2Q5ocI", suppliers: T_SUP };
export async function handleBulkCreate(request, env, H) {
  const { at, json } = H;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const { table, records } = await request.json().catch(() => ({}));
  const tbl = BULK_TABLES[table];
  if (!tbl || !Array.isArray(records) || !records.length || records.length > 100) return json({ error: "table (po/costs/suppliers) and 1–100 records needed" }, 400);
  const ids = [];
  for (let i = 0; i < records.length; i += 10) {
    const d = await at(env, tbl, { method: "POST", body: JSON.stringify({ records: records.slice(i, i + 10).map((r) => ({ fields: r.fields })), typecast: true }) });
    ids.push(...d.records.map((r) => r.id));
  }
  return json({ ok: true, ids });
}
