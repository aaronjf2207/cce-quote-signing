// Client information form (enquiry stage) – /info/<token>
//   GET  /info/<token>          the form (pre-filled from the job; saved progress restored)
//   POST /info/<token>/save     save progress (JSON) – client can come back later
//   POST /info/<token>/file?slot=sitePlan   upload one document (raw bytes, header x-filename) – max 5 MB
//   POST /info/<token>/submit   submit answers + signed LOA → job updated, PDFs attached
//   GET  /info/<token>/pdf      the submitted form PDF (after submission)
import { PDFDocument, StandardFonts, rgb, PDFString, PDFName } from "pdf-lib";
import qrcode from "qrcode-generator";

export const T_JOBS = "tblpcbvem25wx3v8g";
const ENQ_STATUS = "fldbbelgA3vUrjem0"; // Enquiry Form Status (short form submitted first)
const T_STAGES = "tbla17ELhIbRNfYyf";
export const J = {
  no: "fldzewvYqP9k9MzvL", status: "fldGS9bMpvlvZ5YZo", title: "fldzlXdlq1BDmGHF7", ref: "fldbSPIRpxSsyDiMh",
  siteName: "fldtozBG6lJjNFfaY", siteAddress: "fldlN0SKtPTpabHWG", postcode: "fldwm9nHyMOKOQVMw",
  contact: "fldUn4GtyaTHt16a1", email: "fldxRPvUCMVPhDY43", phone: "fldDvaGt1WNrFbaIf", company: "fldb47KffZTnOQWhZ",
  houses: "flda5yFrk8blWUbxK", apartments: "fldzCEAAMzUWd9trN", commercial: "fldUDa6zW6lCk4nmm", industrial: "fldAD4cD7kVbClIKz",
  ev: "fldtUgoOJHCvq1aJj", substations: "fld8MqVWViHYjlyTF", mixed: "fldvTaDmQR6mp8koU",
  supply: "fldFTK0RO0YlEOZWz", totalKva: "fldaK2xm51JivWh85",
  kvaHouse: "fldLjqeyKAt4XupfH", kvaApt: "fld7Rz4t7kTCnIdTb", kvaCom: "fldCNKI4uRrlgChGc", kvaInd: "fldo1UuIAQBCLUxQU",
  kvaEv: "fldeFrvxlmjAplgm5", kvaSub: "fldDgVCX7pO4a7QyU", heating: "fld8a29zMRn7iEGEs",
  landlord: "fldsnji8eFUTX2sFb", landlordKva: "fldSNHLGeBam62qy7", energisation: "fldaNQuQZIKiPfSWv",
  existing: "fldRxq7Xqjja6Tiu3", existingDetails: "fldJsFsgOHHCZpOLL", pot: "fld82TuSr0JXanuVb",
  planning: "fldr8eJvnHqZ4ZWfI", siteStart: "fldWZeyB3wuwP3Ri8", heatingNotes: "fldOeaXs07FUY9Xce",
  disc: "fld03rORqQwp1EDor", discDetails: "fldZd1BORM0jkcByV", tbs: "fldk1rX6ipqo9Vhpu", tbsDetails: "fldS8Cb4KHH2hKU4Y",
  accomTyped: "fldXYkp8MytpUDwtU", loaBy: "fldFMuNOjcOuwWfUH", answers: "fldd5PJXcW0CGqKbp", draft: "fld51a4QUcrFCLInc",
  token: "fldCNYCSazbSBVWkF", formStatus: "fldl8EMPkYlBuQF9s", submittedAt: "fldCpvEZjnZfcEmuS", notes: "fldORtqo0k2OWFdBb",
  stages: "fldz2WczlLRzoYmxx", hostDno: "fldZqBs353l5ij522",
  // attachment fields
  loaDno: "fldgZ2V1zBm6jSi79", offerPlans: "fldL5Y9sYvN3bwPo9", sitePlan: "fldv6A4ZkxXBE5bPi", potPlan: "fldkGvZ5FNpuVFUpP",
  floorPlans: "fldFtxjlMD1cW5tQP", accom: "fldK98tfXo44z7xFr", infoPdf: "fldobhTEPScnyUd7R", other: "fldpCzX65bRofDzqz",
};
// upload slots shown on the form → job attachment field
const SLOTS = {
  sitePlan: ["Site plan with the boundary marked", J.sitePlan],
  potPlan: ["Point of termination marked on the building plan", J.potPlan],
  groundFloor: ["Ground floor plan (PDF)", J.floorPlans],
  basement: ["Basement plan, if applicable", J.floorPlans],
  accom: ["Accommodation schedule", J.accom],
  prevQuotes: ["Previous DNO quotes and POC plans", J.offerPlans],
  tbsPlan: ["TBS termination point marked on the site plan", J.other],
  existingSupply: ["Existing supply location marked on a plan", J.other],
  loaLetterhead: ["LOA on company letterhead (if you prefer to use your own)", J.loaDno],
  other: ["Any other relevant drawings", J.other],
};
const UNIT_ROWS = [
  ["house", "House", J.houses, J.kvaHouse], ["apartment", "Apartment", J.apartments, J.kvaApt],
  ["commercial", "Commercial unit", J.commercial, J.kvaCom], ["industrial", "Industrial unit", J.industrial, J.kvaInd],
  ["ev", "EV charger", J.ev, J.kvaEv], ["other", "Other", J.mixed, null],
];
const HEATING = ["Gas", "Electric", "Air source heat pump", "Ground source heat pump"];
const LOA_TEXT = [
  "We hereby authorise Complete Civil Engineering Ltd to act on our behalf as our agent in all matters relating to the application for a new electricity connection, an altered electricity connection, or a disconnection for the above site. This includes submitting applications, requesting and receiving quotations, budget estimates and point of connection (POC) information, and liaising with the DNO / IDNO and other relevant parties regarding the design and delivery of the connection or disconnection.",
  "This authority remains valid until withdrawn by us in writing. Acceptance of any connection offer remains the responsibility of the customer unless otherwise agreed in writing.",
];
const AUTH_WORDING = "I confirm I am authorised to give this Letter of Authority on behalf of the owner / developer named above, and that the information on this form is correct to the best of my knowledge.";

export async function handleInfo(request, env, ctx, url, D) {
  const m = url.pathname.match(/^\/info\/([A-Za-z0-9_-]{20,64})(\/(save|file|submit|pdf|letter))?\/?$/);
  if (!m) return D.page("Complete Civil Engineering", D.notice("Link not recognised", "Please use the link we sent you, or contact us and we’ll send it again."), 404);
  const token = m[1], action = m[3];
  const f = encodeURIComponent(`{Info Form Token}='${token}'`);
  const job = (await D.at(env, `${T_JOBS}?filterByFormula=${f}&maxRecords=1&returnFieldsByFieldId=true`)).records[0];
  if (!job) return D.page("Not found", D.notice("Link not recognised", "This link doesn’t match a current enquiry. Please check the link or contact us."), 404);
  const jf = job.fields, submitted = jf[J.formStatus] === "Submitted";

  if (action === "letter") {
    const bytes = await buildLetterPdf(D, jf, `${url.origin}/info/${token}`);
    if (jf[J.formStatus] === "Not sent" || !jf[J.formStatus]) ctx.waitUntil(D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.formStatus]: "Sent" } }) }).catch(() => {}));
    return new Response(bytes, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${String(jf[J.ref] || "Enquiry").replace(/"/g, "")} - Information request.pdf"`, "cache-control": "private, no-store" } });
  }
  if (action === "pdf") {
    const att = D.first(jf[J.infoPdf]);
    if (!att) return D.page("Not available", D.notice("Not available yet", "The form hasn’t been submitted yet."), 404);
    const r = await fetch(att.url);
    return new Response(r.body, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="Information form ${jf[J.ref]}.pdf"`, "cache-control": "private, no-store" } });
  }
  if (action) {
    if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
    if (submitted) return D.json({ error: "This form has already been submitted. Please contact us if anything needs changing." }, 409);
    if (action === "save") return save(request, env, job, D);
    if (action === "file") return uploadFile(request, env, job, url, D);
    if (action === "submit") return submit(request, env, job, D, token);
  }
  if (request.method !== "GET") return D.json({ error: "Method not allowed" }, 405);
  const hero = `<div class="hero"><div class="in"><div class="kick">${D.esc(jf[J.ref] || "")} · ${jf[ENQ_STATUS] === "Submitted" ? "Electrical details" : "Information for your quotation"}</div><h1>${D.esc(jf[J.siteName] || "Your project")}</h1></div></div>`;
  if (submitted) return D.page("Information received", hero + `<main><div class="card notice"><h2>Thank you – we’ve received your information</h2>
<p>Our team is reviewing it and will be in touch. If anything needs changing, just email <a href="mailto:${D.OFFICE_EMAIL}">${D.OFFICE_EMAIL}</a> quoting ${D.esc(jf[J.ref] || "")}.</p>
<p><a class="btn" href="/info/${token}/pdf" target="_blank" rel="noopener">Download a copy of what you sent</a></p></div></main>`);
  if (jf[J.formStatus] === "Not sent" || !jf[J.formStatus]) ctx.waitUntil(D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.formStatus]: "Sent" } }) }).catch(() => {}));
  return D.page(`Information for ${jf[J.ref]}`, hero + formHtml(job, token, D), 200, FORM_CSS);
}

// ------------------------------------------------------------------ save / upload
async function save(request, env, job, D) {
  const txt = await request.text();
  if (txt.length > 60000) return D.json({ error: "Too much data." }, 413);
  try { JSON.parse(txt); } catch { return D.json({ error: "Bad data" }, 400); }
  const upd = { [J.draft]: txt };
  if (job.fields[J.formStatus] !== "Started") upd[J.formStatus] = "Started";
  await D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: upd }) });
  return D.json({ ok: true, savedAt: D.ukNow(new Date()) });
}

async function uploadFile(request, env, job, url, D) {
  const slot = url.searchParams.get("slot");
  if (!SLOTS[slot]) return D.json({ error: "Unknown document type" }, 400);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return D.json({ error: "Empty file" }, 400);
  if (bytes.length > 5_000_000) return D.json({ error: "big", message: `This file is over 5 MB. Please email it to ${D.OFFICE_EMAIL} quoting ${job.fields[J.ref]} instead.` }, 413);
  const raw = decodeURIComponent(request.headers.get("x-filename") || "document");
  const name = `${job.fields[J.ref]} - ${SLOTS[slot][0].split(" (")[0].replace(/[^\w .,&-]/g, "")} - ${raw}`.replace(/[^\w .()&,-]/g, "_").slice(0, 150);
  const type = request.headers.get("content-type") || "application/octet-stream";
  await D.upload(env, job.id, SLOTS[slot][1], bytes, type, name);
  return D.json({ ok: true, name: raw });
}

// ------------------------------------------------------------------ submit
const s = (b, k, max = 300) => String(b[k] ?? "").trim().slice(0, max);
const n = (v) => { const x = parseFloat(String(v ?? "").replace(/[^\d.]/g, "")); return isFinite(x) ? x : null; };
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? v : null);
const ukD = (iso) => (iso ? iso.split("-").reverse().join("/") : "");

async function submit(request, env, job, D, token) {
  if (Number(request.headers.get("content-length") || 0) > 2_000_000) return D.json({ error: "Submission too large." }, 413);
  const b = await request.json();
  const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  const v0 = Object.fromEntries(Object.keys(b).filter((k) => typeof b[k] === "string").map((k) => [k, s(b, k, k === "accomTable" ? 8000 : 1000)]));
  const v = { ...v0, postcode: (v0.postcode || "").toUpperCase() };
  // heating and termination are now dropdowns; keep the same answers further down (Heating notes / Point of termination)
  if (v.heatingType) v.heatingNotes = v.heatingType === "Other" ? (String(v.heatingNotes || "").trim() ? `Other: ${String(v.heatingNotes).trim()}` : "Other") : v.heatingType;
  if (v.potType) v.potNotes = v.potType === "Other" ? (String(v.potNotes || "").trim() ? `Other: ${String(v.potNotes).trim()}` : "Other") : v.potType;
  const files = (b.files && typeof b.files === "object") ? b.files : {};
  if (!v.contact || !emailOk(v.email || "")) return D.json({ error: "Please give a contact name and a valid email address." }, 400);
  if (!v.siteAddress || !v.postcode) return D.json({ error: "Please give the full site address and postcode." }, 400);
  if (!v.loaName || !v.loaPosition || !v.loaCompany) return D.json({ error: "Please complete the Letter of Authority: name, position and company (or your own name if you are a private client)." }, 400);
  if (b.authorised !== true) return D.json({ error: "Please tick the box to confirm you are authorised to give the Letter of Authority." }, 400);
  const sig = String(b.signature || "");
  const hasLetterhead = Array.isArray(files.loaLetterhead) && files.loaLetterhead.length > 0;
  let sigBytes = null;
  if (sig.startsWith("data:image/png;base64,") && sig.length > 2000) sigBytes = Uint8Array.from(atob(sig.split(",")[1]), (c) => c.charCodeAt(0));
  if (!sigBytes && !hasLetterhead) return D.json({ error: "Please sign the Letter of Authority (or upload it on your company letterhead)." }, 400);

  const jf = job.fields, now = new Date(), when = D.ukNow(now) + " (UK time)";
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const ref = jf[J.ref] || "";

  // ---- build the answers (used for the PDF and the Client Form Answers field)
  const units = UNIT_ROWS.map(([k, label]) => ({ k, label: k === "other" && v.otherLabel ? `Other: ${v.otherLabel}` : label,
    count: n(v[`n_${k}`]), heating: v[`h_${k}`] || "", kva: n(v[`k_${k}`]) })).filter((u) => u.count || u.kva || u.heating);
  const sections = [
    ["Client contact", [["Company", v.company], ["Contact name", v.contact], ["Email", v.email], ["Telephone", v.phone]]],
    ["Site details", [["Project / site name", v.siteName], ["Site address", v.siteAddress], ["Postcode", v.postcode], ["Planning reference", v.planning], ["DNO (if known)", v.dno]]],
    ["Development", [["Development type", [].concat(b.devTypes || []).join(", ") + (v.devOther ? ` (${v.devOther})` : "")], ["Supply required", v.supply],
      ...units.map((u) => [u.label, `${u.count ?? "-"} unit(s) · heating: ${u.heating || "-"} · ${u.kva ?? "-"} kVA per unit`]),
      ["kVA per substation", v.kvaSub], ["Total number of units", v.totalUnits]]],
    ["Landlord's supply & heating", [["Landlord's supply required", v.landlord], ["Landlord's supply (kVA)", v.landlordKva], ["Heating type", v.heatingNotes], ["Supply terminates at", v.potNotes]]],
    ["Programme", [["Target energisation date", ukD(isoDate(v.energisation))], ["Site start date", ukD(isoDate(v.siteStart))]]],
    ["Previous quotes to the DNO", [["Previous DNO quote obtained", v.prevQuote], ["Quote reference", v.prevRef], ["Quote date", ukD(isoDate(v.prevDate))], ["Issued by", v.prevBy]]],
    ["Disconnection", [["Disconnection required", v.disc], ["Existing supply type", v.discType], ["Location of supply", v.discLocation], ["MPAN(s)", v.discMpan], ["Energy supplier", v.discSupplier], ["Required disconnection date", ukD(isoDate(v.discDate))]]],
    ["Temporary building supply (TBS)", [["TBS required", v.tbs], ["Termination point", v.tbsPoint], ["Supply type", v.tbsPhase], ["kVA", v.tbsKva], ["Required by", ukD(isoDate(v.tbsBy))], ["Expected duration / removal", v.tbsDuration], ["Location", v.tbsLocation]]],
    ["Accommodation schedule (typed)", [["Typed schedule", v.accomTable]]],
    ["Documents uploaded", Object.keys(SLOTS).filter((k) => Array.isArray(files[k]) && files[k].length).map((k) => [SLOTS[k][0], files[k].map(String).join(", ")])],
    ["Letter of Authority", [["Given as", v.loaType === "company" ? "Company / business" : "Individual / private client"], ["Name", v.loaName], ["Position", v.loaPosition],
      ["Company (owner / developer)", v.loaCompany], ["Company registered address", v.loaRegAddress], ["Company registration no.", v.loaRegNo],
      ["Signed online", sigBytes ? `Yes – ${when}` : "No – LOA on company letterhead uploaded"]]],
  ];
  const answersText = sections.map(([h, rows]) => `${h.toUpperCase()}\n` + rows.filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join("\n")).join("\n\n")
    + `\n\nSubmitted ${when} from IP ${ip}.`;

  // ---- PDFs
  const formPdf = await buildFormPdf(D, ref, jf[J.siteName] || v.siteName, sections, sigBytes, v, when, ip);
  const loaPdf = sigBytes ? await buildLoaPdf(D, v, sigBytes, when, ip, ref) : null;

  // ---- update the job (fill blanks; list differences rather than overwrite)
  const upd = {}, diffs = [];
  const put = (fid, val, label) => {
    if (val === null || val === undefined || val === "") return;
    const cur = jf[fid];
    const empty = cur === undefined || cur === null || cur === "" || (Array.isArray(cur) && !cur.length);
    if (empty) upd[fid] = val;
    else if (String(typeof cur === "object" ? (cur.name ?? cur) : cur).trim().toLowerCase() !== String(val).trim().toLowerCase()) diffs.push(`${label}: job has "${typeof cur === "object" ? JSON.stringify(cur) : cur}", client says "${val}"`);
  };
  put(J.company, v.company, "Company"); put(J.contact, v.contact, "Contact"); put(J.email, v.email, "Email"); put(J.phone, v.phone, "Phone");
  put(J.siteName, v.siteName, "Site name"); put(J.siteAddress, v.siteAddress, "Site address"); put(J.postcode, v.postcode.toUpperCase(), "Postcode");
  put(J.planning, v.planning, "Planning ref");
  if (["Single phase", "Three phase", "Both"].includes(v.supply)) put(J.supply, v.supply, "Supply");
  let total = 0, anyKva = false;
  for (const [k, label, cField, kField] of UNIT_ROWS) {
    const c = n(v[`n_${k}`]), kv = n(v[`k_${k}`]);
    if (c !== null) put(cField, c, `${label}s`);
    if (kField && kv !== null) put(kField, kv, `kVA per ${label.toLowerCase()}`);
    if (c && kv) { total += c * kv; anyKva = true; }
  }
  if (n(v.kvaSub) !== null) put(J.kvaSub, n(v.kvaSub), "kVA per substation");
  const heat = [...new Set(UNIT_ROWS.map(([k]) => v[`h_${k}`]).filter((h) => HEATING.includes(h)))];
  if (heat.length && !(jf[J.heating] || []).length) upd[J.heating] = heat;
  if (["Yes", "No"].includes(v.landlord)) put(J.landlord, v.landlord, "Landlord's supply");
  if (n(v.landlordKva) !== null) { put(J.landlordKva, n(v.landlordKva), "Landlord's kVA"); if (v.landlord === "Yes") total += n(v.landlordKva); }
  if (anyKva) put(J.totalKva, Math.round(total * 10) / 10, "Total capacity (kVA, worked out from the form)");
  put(J.heatingNotes, v.heatingNotes, "Heating notes");
  put(J.energisation, isoDate(v.energisation), "Target energisation date"); put(J.siteStart, isoDate(v.siteStart), "Site start date");
  if (v.prevQuote === "Yes" || v.prevQuote === "No") {
    if (!jf[J.existing] || jf[J.existing] === "Not asked yet") upd[J.existing] = v.prevQuote;
    if (v.prevQuote === "Yes") {
      const det = `From client form: ref ${v.prevRef || "-"}, dated ${ukD(isoDate(v.prevDate)) || "-"}, issued by ${v.prevBy || "-"}.`;
      upd[J.existingDetails] = jf[J.existingDetails] ? `${jf[J.existingDetails]}\n\n${det}` : det;
    }
  }
  if (["Yes", "No"].includes(v.disc)) {
    put(J.disc, v.disc, "Disconnection");
    if (v.disc === "Yes") upd[J.discDetails] = [`Existing supply: ${v.discType || "-"}`, `Location: ${v.discLocation || "-"}`, `MPAN(s): ${v.discMpan || "-"}`, `Supplier: ${v.discSupplier || "-"}`, `Required by: ${ukD(isoDate(v.discDate)) || "-"}`].join("\n");
  }
  if (["Yes", "No"].includes(v.tbs)) {
    put(J.tbs, v.tbs, "TBS");
    if (v.tbs === "Yes") upd[J.tbsDetails] = [`Termination point: ${v.tbsPoint || "-"}`, `Supply: ${v.tbsPhase || "-"}`, `kVA: ${v.tbsKva || "-"}`, `Required by: ${ukD(isoDate(v.tbsBy)) || "-"}`, `Duration / removal: ${v.tbsDuration || "-"}`, `Location: ${v.tbsLocation || "-"}`].join("\n");
  }
  if (v.accomTable) upd[J.accomTyped] = v.accomTable;
  if (v.potNotes) put(J.pot, v.potNotes, "Point of termination");
  upd[J.loaBy] = `${v.loaName}, ${v.loaPosition}, ${v.loaCompany}${v.loaRegNo ? ` (Co. no. ${v.loaRegNo})` : ""} – ${sigBytes ? "signed online " + when : "letterhead LOA uploaded"}`;
  upd[J.answers] = answersText;
  upd[J.formStatus] = "Submitted";
  upd[J.submittedAt] = now.toISOString();
  upd[J.draft] = "";
  if (diffs.length) upd[J.notes] = `${jf[J.notes] ? jf[J.notes] + "\n\n" : ""}Client form (${D.ukNow(now).slice(0, 10)}) differs from what we had – please check:\n• ${diffs.join("\n• ")}`;

  await D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: upd, typecast: true }) });
  await D.upload(env, job.id, J.infoPdf, formPdf, "application/pdf", `${ref} - Client information form.pdf`);
  if (loaPdf) await D.upload(env, job.id, J.loaDno, loaPdf, "application/pdf", `${ref} - Letter of Authority (DNO) - signed.pdf`);
  try { await tickStages(env, job, D, now); } catch (e) { console.error("stage update failed", e); }
  return D.json({ ok: true, when, pdfUrl: `/info/${token}/pdf` });
}

async function tickStages(env, job, D, now) {
  const ids = job.fields[J.stages] || [];
  if (!ids.length) return;
  const formula = encodeURIComponent(`OR(${ids.map((i) => `RECORD_ID()='${i}'`).join(",")})`);
  const st = await D.at(env, `${T_STAGES}?filterByFormula=${formula}&returnFieldsByFieldId=true`);
  const today = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  // v2: stage 03 "Electrical form & LOA returned" is a red line, so the form coming back
  // moves it to In progress; the team ticks the must-haves (LOA, site plan...) to close it.
  const note = `Client submitted the electrical form online (${today}) - check the red line items and tick them.`;
  const records = st.records.filter((r) => r.fields.fldliOpOolp9y69om === 3 && !["Done", "N/A"].includes(r.fields.fld73j2BgE2pbldQU))
    .map((r) => ({ id: r.id, fields: { fld73j2BgE2pbldQU: "In progress", fldUFMek6uKfbYaqQ: (r.fields.fldUFMek6uKfbYaqQ ? r.fields.fldUFMek6uKfbYaqQ + "\n" : "") + note } }));
  if (records.length) await D.at(env, T_STAGES, { method: "PATCH", body: JSON.stringify({ records }) });
}

// ------------------------------------------------------------------ PDFs
export const GREEN = rgb(0.286, 0.545, 0.443), ORANGE = rgb(0.91, 0.463, 0), DARK = rgb(0.17, 0.17, 0.17), GREY = rgb(0.42, 0.42, 0.42);
export function wrap(text, font, size, width) {
  const out = [];
  for (const para of String(text ?? "").split(/\r?\n/)) {
    let line = "";
    for (const w of para.split(/\s+/)) {
      const t = line ? line + " " + w : w;
      if (font.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = w; } else line = t;
    }
    out.push(line);
  }
  return out;
}
export async function newDoc(D) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let logo = null; try { logo = await doc.embedPng(Uint8Array.from(atob(D.LOGO), (c) => c.charCodeAt(0))); } catch {}
  return { doc, font, bold, logo };
}
export function header(P, title, sub) {
  const pg = P.doc.addPage([595.28, 841.89]);
  if (P.logo) pg.drawImage(P.logo, { x: 595.28 - 40 - 150, y: 841.89 - 40 - 53, width: 150, height: 53 });
  pg.drawText(title, { x: 40, y: 841.89 - 62, size: 17, font: P.bold, color: GREEN });
  if (sub) pg.drawText(sub, { x: 40, y: 841.89 - 80, size: 10, font: P.font, color: GREY });
  pg.drawRectangle({ x: 40, y: 841.89 - 104, width: 515.28, height: 2.5, color: ORANGE });
  return { pg, y: 841.89 - 126 };
}
async function buildFormPdf(D, ref, site, sections, sigBytes, v, when, ip) {
  const P = await newDoc(D);
  let { pg, y } = header(P, "Information for quotation & application", `${ref} · ${site || ""} · submitted ${when}`);
  const need = (h) => { if (y - h < 60) { ({ pg, y } = header(P, "Information form (continued)", ref)); } };
  for (const [h, rows] of sections) {
    const shown = rows.filter(([, x]) => x);
    if (!shown.length) continue;
    need(40); pg.drawText(h, { x: 40, y, size: 12, font: P.bold, color: GREEN }); y -= 18;
    for (const [k, x] of shown) {
      const lines = String(x).split(/\r?\n/).flatMap((l) => wrap(D.clean(l), P.font, 10, 330));
      need(lines.length * 13 + 6);
      pg.drawText(D.clean(k), { x: 40, y, size: 10, font: P.bold, color: DARK, maxWidth: 170 });
      lines.forEach((l, i) => pg.drawText(l, { x: 220, y: y - i * 13, size: 10, font: P.font, color: DARK }));
      y -= lines.length * 13 + 6;
    }
    y -= 8;
  }
  if (sigBytes) await loaPage(P, D, v, sigBytes, when, ip, ref);
  footerAll(P, ref);
  return P.doc.save();
}
async function buildLoaPdf(D, v, sigBytes, when, ip, ref) {
  const P = await newDoc(D);
  await loaPage(P, D, v, sigBytes, when, ip, ref);
  footerAll(P, ref);
  return P.doc.save();
}
async function loaPage(P, D, v, sigBytes, when, ip, ref) {
  let { pg, y } = header(P, "Letter of Authority (LOA)", "To: The Distribution Network Operator (DNO) / Independent DNO");
  const rows = [["Date", when.slice(0, 10)], ["Name", v.loaName], ["Position", v.loaPosition], ["Company (owner / developer)", v.loaCompany],
    ["Company registered address", v.loaRegAddress || "-"], ["Site address & postcode", `${v.siteAddress}, ${v.postcode}`]];
  for (const [k, x] of rows) {
    const lines = wrap(D.clean(x), P.font, 10.5, 320);
    pg.drawRectangle({ x: 40, y: y - lines.length * 14 + 9, width: 515.28, height: lines.length * 14 + 6, borderColor: rgb(0.85, 0.88, 0.86), borderWidth: 0.6 });
    pg.drawText(k, { x: 48, y, size: 10, font: P.bold, color: DARK });
    lines.forEach((l, i) => pg.drawText(l, { x: 225, y: y - i * 14, size: 10.5, font: P.font, color: DARK }));
    y -= lines.length * 14 + 10;
  }
  y -= 8;
  for (const para of LOA_TEXT) { for (const l of wrap(para, P.font, 10.5, 515)) { pg.drawText(l, { x: 40, y, size: 10.5, font: P.font, color: DARK }); y -= 14.5; } y -= 6; }
  y -= 6;
  const sig = await P.doc.embedPng(sigBytes);
  const sc = Math.min(220 / sig.width, 90 / sig.height), sw = sig.width * sc, sh = sig.height * sc;
  pg.drawText("Signature", { x: 40, y, size: 10, font: P.bold, color: DARK });
  pg.drawImage(sig, { x: 40, y: y - 8 - sh, width: sw, height: sh });
  pg.drawText("Print name", { x: 320, y, size: 10, font: P.bold, color: DARK });
  pg.drawText(D.clean(v.loaName), { x: 320, y: y - 16, size: 10.5, font: P.font, color: DARK });
  pg.drawText("Company registration no.", { x: 320, y: y - 40, size: 10, font: P.bold, color: DARK });
  pg.drawText(D.clean(v.loaRegNo || "-"), { x: 320, y: y - 56, size: 10.5, font: P.font, color: DARK });
  y -= 118;
  const cert = [`Signed electronically on ${when} via Complete Civil Engineering's secure online form (${ref}).`,
    `Signer: ${v.loaName}, ${v.loaPosition}, ${v.loaCompany}. Email: ${v.email}. IP address: ${ip}.`, AUTH_WORDING + " (ticked)"];
  pg.drawRectangle({ x: 40, y: y - 52, width: 515.28, height: 66, color: rgb(0.957, 0.973, 0.965) });
  let yy = y;
  for (const c of cert) for (const l of wrap(D.clean(c), P.font, 8.5, 500)) { pg.drawText(l, { x: 48, y: yy, size: 8.5, font: P.font, color: GREY }); yy -= 11; }
}
export function footerAll(P, ref) {
  const pages = P.doc.getPages();
  pages.forEach((pg, i) => pg.drawText(`Complete Civil Engineering Ltd · www.completecivils.com · ${ref} · page ${i + 1} of ${pages.length}`, { x: 40, y: 28, size: 8, font: P.font, color: GREY }));
}

// ------------------------------------------------------------------ the form
export const FORM_CSS = `
select,input[type=number],input[type=date]{width:100%;padding:11px;border:1px solid #B9C7C0;border-radius:6px;font-size:16px;font-family:inherit;background:#fff}
.step{display:flex;gap:10px;align-items:center;margin:0 0 12px}.step b{background:var(--g);color:#fff;border-radius:50%;width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;font-size:14px;flex:none}.step h2{margin:0}
.yn{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}.yn label{margin:0;font-weight:400;border:1px solid #B9C7C0;border-radius:20px;padding:7px 14px;cursor:pointer;background:#fff}
.yn input{accent-color:var(--o);margin-right:6px}.yn label:has(input:checked){border-color:var(--o);background:#FFF5E8}
.units{width:100%;border-collapse:collapse;font-size:14px}.units th{text-align:left;color:var(--m);font-weight:700;padding:6px 4px;font-size:12px}
.units td{padding:4px}.units input,.units select{padding:8px;font-size:15px}
@media(max-width:640px){.units thead{display:none}.units tr{display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;border-bottom:1px solid var(--l);padding:8px 0}.units td:first-child{grid-column:1/-1;font-weight:700}
.units td[data-l]::before{content:attr(data-l);display:block;font-size:11px;color:var(--m)}}
.cond{display:none;margin-top:6px}.cond.on{display:block}
.files{margin:6px 0 0;padding:0;list-style:none;font-size:14px}.files li{padding:3px 0;color:var(--dg)}.files li.bad{color:#B3261E}
.up{border:1px solid var(--l);border-radius:8px;padding:10px 12px;margin-top:10px}.up b{font-size:14px}.up input{margin-top:6px;font-size:14px}
.bar{position:sticky;bottom:0;background:#fff;border-top:1px solid var(--l);padding:10px 18px;display:flex;gap:10px;align-items:center;justify-content:space-between;z-index:5}
.bar .small{flex:1}.loa{background:#F9FBFA;border:1px solid var(--l);border-radius:8px;padding:12px 14px;font-size:14px}
`;
function formHtml(job, token, D) {
  const jf = job.fields, e = D.esc;
  let draft = {}; try { draft = JSON.parse(jf[J.draft] || "{}"); } catch {}
  const pre = {
    company: jf[J.company] || "", contact: jf[J.contact] || "", email: jf[J.email] || "", phone: jf[J.phone] || "",
    siteName: jf[J.siteName] || "", siteAddress: jf[J.siteAddress] || "", postcode: jf[J.postcode] || "", planning: jf[J.planning] || "",
    dno: jf[J.hostDno] || "", supply: jf[J.supply] || "",
    n_house: jf[J.houses] ?? "", n_apartment: jf[J.apartments] ?? "", n_commercial: jf[J.commercial] ?? "", n_industrial: jf[J.industrial] ?? "", n_ev: jf[J.ev] ?? "", n_other: jf[J.mixed] ?? "",
    k_house: jf[J.kvaHouse] ?? "", k_apartment: jf[J.kvaApt] ?? "", k_commercial: jf[J.kvaCom] ?? "", k_industrial: jf[J.kvaInd] ?? "", k_ev: jf[J.kvaEv] ?? "",
    kvaSub: jf[J.kvaSub] ?? "", landlord: jf[J.landlord] || "", landlordKva: jf[J.landlordKva] ?? "", energisation: jf[J.energisation] || "", siteStart: jf[J.siteStart] || "",
    prevQuote: jf[J.existing] === "Yes" ? "Yes" : jf[J.existing] === "No" ? "No" : "",
    loaCompany: jf[J.company] || "", loaName: jf[J.contact] || "",
    disc: jf[J.disc] || "", tbs: jf[J.tbs] || "",
  };
  const fromEnquiry = jf[ENQ_STATUS] === "Submitted";
  const init = { ...pre, ...draft };
  const txt = (id, label, opt = "", type = "text") => `<div><label for="${id}">${label}${opt ? ` <span>(${opt})</span>` : ""}</label><input id="${id}" name="${id}" type="${type}"></div>`;
  const yn = (name, label, opts = ["Yes", "No"]) => `<label>${label}</label><div class="yn">${opts.map((o) => `<label><input type="radio" name="${name}" value="${o}">${o}</label>`).join("")}</div>`;
  const heatOpts = `<option value="">– select –</option>${HEATING.map((h) => `<option>${h}</option>`).join("")}<option>Mixed / other (see notes)</option><option>Not applicable</option>`;
  const unitRows = UNIT_ROWS.map(([k, label]) => `<tr><td>${k === "other" ? `<input id="otherLabel" name="otherLabel" type="text" placeholder="Other (describe)">` : label}</td>
<td data-l="No. of units"><input type="number" min="0" inputmode="numeric" id="n_${k}" name="n_${k}"></td>
<td data-l="${k === "ev" ? "Charger type / rating" : "Heating type"}">${k === "ev" ? `<input type="text" id="h_${k}" name="h_${k}" placeholder="e.g. 7 kW AC">` : `<select id="h_${k}" name="h_${k}">${heatOpts}</select>`}</td>
<td data-l="kVA per unit"><input type="number" min="0" step="0.1" inputmode="decimal" id="k_${k}" name="k_${k}"></td></tr>`).join("");
  const carried = (html) => fromEnquiry ? `<details class="card"><summary><b>From your enquiry form</b> <span class="small">– tap to check or change</span></summary>${html.replace(/<div class="card">/g, '<div style="margin-top:14px">')}</details>\n` : html;
  const upl = (k) => `<div class="up"><b>${e(SLOTS[k][0])}</b><br><input type="file" multiple data-slot="${k}" accept=".pdf,.dwg,.dxf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx"><ul class="files" id="fl_${k}"></ul></div>`;
  return `<main><form id="f" novalidate>
${fromEnquiry ? `<div class="card"><p style="margin:0">Thanks for your enquiry. As you need electrical work, we need a few more details to prepare your quotation and apply to the Distribution Network Operator (DNO) on your behalf. <b>We’ve carried over what you already told us</b>, and your progress saves automatically.</p>
<p class="small" style="margin:8px 0 0">Not sure about something? Leave it blank or add a note – we’ll pick it up with you.</p></div>
` : `<div class="card"><p style="margin:0">To review your development and prepare your quotation and application to the Distribution Network Operator (DNO), please complete this form. We’ve filled in what we already know – please check it. <b>Your progress saves automatically</b>, so you can come back to this link at any time.</p>
<p class="small" style="margin:8px 0 0">Not sure about something? Leave it blank or add a note – we’ll pick it up with you.</p></div>
`}
${carried(`<div class="card"><div class="step"><b>1</b><h2>Your details</h2></div><div class="two">
${txt("company", "Company name", "if applicable")}${txt("contact", "Contact name")}${txt("email", "Email", "", "email")}${txt("phone", "Telephone", "", "tel")}</div></div>

<div class="card"><div class="step"><b>2</b><h2>Site details</h2></div>
${txt("siteName", "Project / site name")}<label for="siteAddress">Full site address <span>(street, town / city)</span></label><textarea id="siteAddress" name="siteAddress" rows="2"></textarea>
<div class="two">${txt("postcode", "Postcode")}${txt("planning", "Planning reference", "if known")}${txt("dno", "DNO", "if known")}</div></div>

`)}<div class="card"><div class="step"><b>3</b><h2>Development</h2></div>
<label>Development type <span>(tick all that apply)</span></label><div class="yn">${["Residential", "Commercial", "Industrial", "Mixed use", "EV charging", "Other"].map((t) => `<label><input type="checkbox" name="devTypes" value="${t}">${t}</label>`).join("")}</div>
<div class="cond" data-show="devTypes=Other">${txt("devOther", "Other development type")}</div>
${yn("supply", "Supply required", ["Single phase", "Three phase", "Both"])}
<label style="margin-top:16px">Units, heating and electrical demand</label>
<table class="units"><thead><tr><th>Unit type</th><th>No. of units</th><th>Heating type</th><th>kVA per unit</th></tr></thead><tbody>${unitRows}</tbody></table>
<div class="two">${txt("kvaSub", "kVA per substation", "if applicable", "number")}${txt("totalUnits", "Total number of units", "", "number")}</div></div>

<div class="card"><div class="step"><b>4</b><h2>Landlord’s supply & heating notes</h2></div>
${yn("landlord", "Is a landlord’s supply required?")}<div class="cond" data-show="landlord=Yes">${txt("landlordKva", "Landlord’s supply (kVA)", "", "number")}</div>
<label for="heatingType">Heating type</label><select id="heatingType" name="heatingType"><option value="">– select –</option>${["Electrical Heating", "Gas Heating", "Air Source Heat Pump", "Ground Source Heat Pump", "Communal Plant", "Other"].map((o) => `<option>${o}</option>`).join("")}</select>
<div class="cond" data-show="heatingType=Other"><label for="heatingNotes">Please describe the heating</label><textarea id="heatingNotes" name="heatingNotes" rows="2"></textarea></div>
<label for="potType">Where should the supply terminate?</label><select id="potType" name="potType"><option value="">– select –</option>${["External Meter Box", "Internal Plant Room", "External GRP Kiosk", "Internal Meter Cupboard", "Other"].map((o) => `<option>${o}</option>`).join("")}</select>
<div class="cond" data-show="potType=Other"><label for="potNotes">Please describe where it should terminate</label><textarea id="potNotes" name="potNotes" rows="2"></textarea></div></div>

${carried(`<div class="card"><div class="step"><b>5</b><h2>Programme</h2></div><div class="two">
${txt("energisation", "Target energisation date", "", "date")}${txt("siteStart", "Site start date", "if known", "date")}</div></div>

`)}<div class="card"><div class="step"><b>6</b><h2>Previous quotes to the DNO</h2></div>
${yn("prevQuote", "Has a quote previously been obtained from the DNO for this site?")}
<div class="cond" data-show="prevQuote=Yes"><div class="two">${txt("prevRef", "Quote reference")}${txt("prevDate", "Quote date", "", "date")}${txt("prevBy", "Issued by (DNO / IDNO)")}</div>${upl("prevQuotes")}</div></div>

<div class="card"><div class="step"><b>7</b><h2>Disconnection</h2></div>
${yn("disc", "Is a disconnection of an existing supply required?")}
<div class="cond" data-show="disc=Yes">${yn("discType", "Existing supply type", ["Single phase", "Three phase", "HV", "Unknown"])}
<label for="discLocation">Address / location of the supply to be disconnected</label><textarea id="discLocation" name="discLocation" rows="2"></textarea>
<div class="two">${txt("discMpan", "MPAN number(s)", "if known")}${txt("discSupplier", "Energy supplier", "if known")}${txt("discDate", "Required disconnection date", "", "date")}</div>${upl("existingSupply")}</div></div>

<div class="card"><div class="step"><b>8</b><h2>Temporary building supply (TBS)</h2></div>
${yn("tbs", "Is a temporary building supply required?")}
<div class="cond" data-show="tbs=Yes">${yn("tbsPoint", "TBS termination point", ["Kiosk (GRP)", "Wall-mounted meter box", "Other"])}${yn("tbsPhase", "TBS supply type", ["Single phase", "Three phase"])}
<div class="two">${txt("tbsKva", "kVA required for the TBS", "", "number")}${txt("tbsBy", "TBS required by", "", "date")}${txt("tbsDuration", "Expected duration / removal")}</div>
<label for="tbsLocation">Location of the TBS termination point</label><textarea id="tbsLocation" name="tbsLocation" rows="2"></textarea>${upl("tbsPlan")}</div></div>

<div class="card"><div class="step"><b>9</b><h2>Documents</h2></div>
<p class="small" style="margin:0">PDF preferred. Each file must be under 5 MB – for anything bigger, email it to ${e(D.OFFICE_EMAIL)} quoting ${e(jf[J.ref] || "")}. Files upload as soon as you choose them.</p>
${["sitePlan", "potPlan", "groundFloor", "basement", "accom", "other"].map(upl).join("")}
<details style="margin-top:14px"><summary>No accommodation schedule? Type it here instead</summary>
<label for="accomTable">One line per plot / flat: plot no., floor, type (e.g. 2 bed apt), SQM, heating type, kVA</label>
<textarea id="accomTable" name="accomTable" rows="6" placeholder="e.g.&#10;Plot 1, Ground, 3 bed house, 95, ASHP, 15&#10;Flat 2, First, 2 bed apt, 70, Electric, 12"></textarea></details></div>

<div class="card"><div class="step"><b>10</b><h2>Letter of Authority (LOA)</h2></div>
<p class="small" style="margin:0 0 6px">This lets us apply to the DNO on your behalf. Some DNOs require their own LOA template – we’ll let you know if so.</p>
${yn("loaType", "The LOA is being given by", ["Individual / private client", "Company / business"]).replace('value="Individual / private client"', 'value="individual"').replace('value="Company / business"', 'value="company"')}
<div class="two">${txt("loaName", "Name")}${txt("loaPosition", "Position", "e.g. Director, Owner, Homeowner")}${txt("loaCompany", "Company (owner / developer)", "or your name if a private client")}${txt("loaRegNo", "Company registration no.", "if a company")}</div>
<label for="loaRegAddress">Company registered address <span>(if a company)</span></label><textarea id="loaRegAddress" name="loaRegAddress" rows="2"></textarea>
<div class="loa" style="margin-top:12px"><p style="margin:0 0 8px"><b>To: The Distribution Network Operator (DNO) / Independent DNO</b><br>Site: <span id="loaSite"></span></p>${LOA_TEXT.map((p) => `<p style="margin:0 0 8px">${e(p)}</p>`).join("")}</div>
<label>Signature <span>(draw with your finger or mouse)</span></label>
<div class="padwrap"><canvas id="pad"></canvas><div class="padhint" id="hint">Sign here</div></div>
<div class="padbtns"><button type="button" id="undo">Undo</button><button type="button" id="clear">Clear</button></div>
<div class="cond" data-show="loaType=company">${upl("loaLetterhead")}<p class="small">Prefer to use your company letterhead? Upload it here instead of signing above.</p></div>
<label class="tick"><input type="checkbox" id="authorised"><span>${e(AUTH_WORDING)}</span></label>
<p class="err" id="err"></p>
<p style="margin-top:18px"><button class="btn" id="go" type="submit">Send to Complete Civil Engineering</button></p>
<p class="small">When you send this we record your answers, signature, the date and time and your IP address, to evidence the Letter of Authority. You’ll be able to download a copy.</p></div>
</form></main>
<div class="bar"><span class="small" id="saved">Your progress saves automatically.</span><button type="button" class="btn sec" id="saveBtn" style="padding:9px 14px">Save now</button></div>
<script>
(()=>{const T=${JSON.stringify("/info/" + token)},init=${JSON.stringify(init).replace(/</g, "\\u003c")};const F=document.getElementById('f');
let files=init.files||{};delete init.files;
for(const [k,v] of Object.entries(init)){const els=F.querySelectorAll('[name="'+k+'"]');if(!els.length)continue;
 if(els[0].type==='radio'||els[0].type==='checkbox'){const vals=[].concat(v);els.forEach(el=>el.checked=vals.includes(el.value))}else els[0].value=v??''}
if(init.authorised)document.getElementById('authorised').checked=true;
function data(){const o={};for(const el of F.elements){if(!el.name)continue;if(el.type==='radio'){if(el.checked)o[el.name]=el.value}else if(el.type==='checkbox'){o[el.name]=o[el.name]||[];if(el.checked)o[el.name].push(el.value)}else if(el.type!=='file')o[el.name]=el.value}o.files=files;return o}
function conds(){document.querySelectorAll('.cond').forEach(c=>{const [n,val]=c.dataset.show.split('=');const d=data()[n];c.classList.toggle('on',Array.isArray(d)?d.includes(val):d===val)});
 document.getElementById('loaSite').textContent=[F.siteAddress.value.trim(),F.postcode.value.trim()].filter(Boolean).join(', ')||'(site address above)'}
conds();F.addEventListener('input',()=>{conds();dirty()});F.addEventListener('change',()=>{conds();dirty()});
const saved=document.getElementById('saved');let timer=null;
function dirty(){clearTimeout(timer);saved.textContent='Unsaved changes…';timer=setTimeout(saveNow,2500)}
async function saveNow(){clearTimeout(timer);try{const r=await fetch(T+'/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data())});const d=await r.json();if(!r.ok)throw 0;saved.textContent='Saved '+d.savedAt.slice(12,17)+' – you can close this page and come back to the same link.'}catch(e){saved.textContent='Couldn’t save just now – we’ll try again.'}}
document.getElementById('saveBtn').onclick=saveNow;
function listFiles(slot){const ul=document.getElementById('fl_'+slot);if(!ul)return;ul.innerHTML='';(files[slot]||[]).forEach(n=>{const li=document.createElement('li');li.textContent='✓ '+n;ul.appendChild(li)})}
Object.keys(files).forEach(listFiles);
F.querySelectorAll('input[type=file]').forEach(inp=>inp.addEventListener('change',async()=>{const slot=inp.dataset.slot,ul=document.getElementById('fl_'+slot);
 for(const file of inp.files){const li=document.createElement('li');li.textContent='Uploading '+file.name+'…';ul.appendChild(li);
  if(file.size>5e6){li.className='bad';li.textContent=file.name+' is over 5 MB – please email it to ${e(D.OFFICE_EMAIL)} quoting ${e(jf[J.ref] || "")}.';continue}
  try{const r=await fetch(T+'/file?slot='+slot,{method:'POST',headers:{'content-type':file.type||'application/octet-stream','x-filename':encodeURIComponent(file.name)},body:file});const d=await r.json();
   if(!r.ok)throw new Error(d.message||d.error||'Upload failed');files[slot]=(files[slot]||[]).concat(d.name);li.textContent='✓ '+d.name;saveNow()}
  catch(e){li.className='bad';li.textContent=file.name+': '+e.message}}inp.value=''}));
const c=document.getElementById('pad'),x=c.getContext('2d'),hint=document.getElementById('hint');let strokes=[],cur=null;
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
const err=document.getElementById('err'),v=n=>(F[n]&&F[n].value||'').trim();
F.addEventListener('submit',async ev=>{ev.preventDefault();err.style.display='none';const show=m=>{err.textContent=m;err.style.display='block';err.scrollIntoView({block:'center',behavior:'smooth'})};
 if(!v('contact'))return show('Please give a contact name (section 1).');
 if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v('email')))return show('Please enter a valid email address (section 1).');
 if(!v('siteAddress')||!v('postcode'))return show('Please give the full site address and postcode (section 2).');
 if(!v('loaName')||!v('loaPosition')||!v('loaCompany'))return show('Please complete the Letter of Authority: name, position and company (section 10).');
 const pts=strokes.reduce((a,s)=>a+s.length,0),letterhead=(files.loaLetterhead||[]).length>0;
 if(pts<12&&!letterhead)return show('Please sign the Letter of Authority (section 10).');
 if(!document.getElementById('authorised').checked)return show('Please tick the box to confirm you are authorised (section 10).');
 const btn=document.getElementById('go');btn.disabled=true;btn.textContent='Sending…';
 const body=data();body.authorised=true;body.signature=pts>=12?sigData():'';
 try{const r=await fetch(T+'/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const d=await r.json();if(!r.ok)throw new Error(d.error||'Something went wrong.');
  document.querySelector('.bar').remove();document.querySelector('main').innerHTML='<div class="card notice"><h2>Thank you – we’ve received your information</h2><p>Sent on '+d.when+'. Our team will review it and be in touch.</p><p><a class="btn" target="_blank" rel="noopener" href="'+d.pdfUrl+'">Download a copy of what you sent</a></p></div>';window.scrollTo(0,0)}
 catch(e){btn.disabled=false;btn.textContent='Send to Complete Civil Engineering';show(e.message)}});
})();
</script>`;
}

// ------------------------------------------------------------------ information request letter (PDF to email to the client)
export async function buildLetterPdf(D, jf, link, opts = {}) {
  const elec = opts.electrical ?? jf[ENQ_STATUS] === "Submitted", EMAIL = elec ? "enquiries@completecivils.com" : D.OFFICE_EMAIL;
  const P = await newDoc(D);
  const W = 595.28, H = 841.89, L = 50, R = W - 50, TW = R - L;
  const pg = P.doc.addPage([W, H]);
  if (P.logo) pg.drawImage(P.logo, { x: R - 160, y: H - 32 - 56.5, width: 160, height: 56.5 });
  const ref = D.clean(jf[J.ref] || ""), site = D.clean(jf[J.siteName] || ""), today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  let y = H - 60;
  pg.drawText(elec ? "Electrical details" : "Information required", { x: L, y, size: 22, font: P.bold, color: GREEN }); y -= 22;
  pg.drawText("for your quotation & DNO application", { x: L, y, size: 13, font: P.font, color: DARK }); y -= 16;
  pg.drawRectangle({ x: L, y: y - 12, width: TW, height: 3, color: ORANGE }); y -= 38;
  const meta = [["Our reference", ref], ["Project / site", site], ["For", D.clean([jf[J.contact], jf[J.company]].filter(Boolean).join(", "))], ["Date", today]];
  for (const [k, v] of meta) { if (!v) continue; pg.drawText(k, { x: L, y, size: 10, font: P.bold, color: GREY }); pg.drawText(v, { x: L + 110, y, size: 10.5, font: P.font, color: DARK }); y -= 16; }
  y -= 10;
  const para = (t, size = 10.5, font = P.font, color = DARK, gap = 8) => { for (const l of wrap(D.clean(t), font, size, TW)) { pg.drawText(l, { x: L, y, size, font, color }); y -= size + 4; } y -= gap; };
  para(elec ? "Thank you for sending us your enquiry. As you need electrical work, we need a few more details and drawings to prepare your quotation and apply to the Distribution Network Operator (DNO), plus a signed Letter of Authority so we can apply on your behalf. We've carried over everything you've already told us." : "Thank you for your enquiry. To review your development and prepare your quotation and application to the Distribution Network Operator (DNO), we need a few details and drawings from you, plus a signed Letter of Authority so we can apply on your behalf.");
  para("Please complete our short online form using the button or QR code below. It works on a phone or computer, saves as you go so you can come back to it, and lets you upload your drawings and sign the Letter of Authority on screen.");
  // button + QR
  y -= 4;
  const bw = 250, bh = 40, by = y - bh;
  pg.drawRectangle({ x: L, y: by, width: bw, height: bh, color: ORANGE });
  const label = elec ? "Complete the electrical form" : "Complete the form online";
  pg.drawText(label, { x: L + (bw - P.bold.widthOfTextAtSize(label, 14)) / 2, y: by + 14, size: 14, font: P.bold, color: rgb(1, 1, 1) });
  const annot = P.doc.context.register(P.doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [L, by, L + bw, by + bh], Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of(link) } }));
  pg.node.addAnnot(annot);
  const qr = qrcode(0, "M"); qr.addData(link); qr.make();
  const n = qr.getModuleCount(), qs = 110, cell = qs / n, qx = R - qs, qy = y - qs + 10;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) pg.drawRectangle({ x: qx + c * cell, y: qy + qs - (r + 1) * cell, width: cell + 0.05, height: cell + 0.05, color: DARK });
  const qa = P.doc.context.register(P.doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [qx, qy, qx + qs, qy + qs], Border: [0, 0, 0], A: { Type: "Action", S: "URI", URI: PDFString.of(link) } }));
  pg.node.addAnnot(qa);
  pg.drawText("Scan with your phone", { x: qx + (qs - P.font.widthOfTextAtSize("Scan with your phone", 8.5)) / 2, y: qy - 12, size: 8.5, font: P.font, color: GREY });
  y = by - 16;
  for (const l of wrap("Or copy this link into your browser: " + link, P.font, 8.5, TW - qs - 20)) { pg.drawText(l, { x: L, y, size: 8.5, font: P.font, color: GREY }); y -= 11; }
  y = Math.min(y, qy - 30);
  // what we need
  pg.drawText("What the form asks for", { x: L, y, size: 13, font: P.bold, color: GREEN }); y -= 20;
  const col = (items, x, w, y0) => { let yy = y0; for (const it of items) { const ls = wrap(D.clean(it), P.font, 10, w - 14);
    pg.drawRectangle({ x, y: yy - 1, width: 6, height: 6, color: ORANGE }); ls.forEach((l, i) => pg.drawText(l, { x: x + 14, y: yy - i * 13, size: 10, font: P.font, color: DARK })); yy -= ls.length * 13 + 5; } return yy; };
  const half = TW / 2 - 10;
  pg.drawText("Details", { x: L, y, size: 10.5, font: P.bold, color: DARK }); pg.drawText("Documents to upload (PDF preferred)", { x: L + half + 20, y, size: 10.5, font: P.bold, color: DARK }); y -= 16;
  const y1 = col(["Full site address and postcode", "Development type and number of units", "Heating type for all units", "kVA required per unit (and per substation, if applicable)", "Landlord's supply requirement (kVA)", "Target energisation date", "Any previous quotes from the DNO", "Disconnection requirements (if applicable)", "Temporary building supply (TBS) details (if applicable)"], L, half, y);
  const y2 = col(["Site plan with the boundary marked", "Point of termination marked on the building plan", "Ground floor / basement plan", "Accommodation schedule (or type it into the form)", "Previous DNO quotes and POC plans (if any)", "Letter of Authority: signed on screen, or on your company letterhead"], L + half + 20, half, y);
  y = Math.min(y1, y2) - 10;
  pg.drawRectangle({ x: L, y: y - 46, width: TW, height: 56, color: rgb(0.957, 0.973, 0.965) });
  let yy = y - 4;
  for (const l of wrap(`Not sure about something? Leave it blank or add a note and we'll pick it up with you. Each upload must be under 5 MB – email anything larger to ${EMAIL} quoting ${ref}. Prefer paper? Reply to this email and we'll send you the PDF version of the form instead.`, P.font, 9.5, TW - 20)) { pg.drawText(l, { x: L + 10, y: yy, size: 9.5, font: P.font, color: DARK }); yy -= 13; }
  y -= 70;
  para(`Any questions, please contact us on ${D.OFFICE_PHONE} or ${EMAIL}.`, 10.5, P.font, DARK, 4);
  para("Complete Civil Engineering", 10.5, P.bold, GREEN, 0);
  pg.drawText(`Complete Civil Engineering Ltd · www.completecivils.com · ${ref}`, { x: L, y: 28, size: 8, font: P.font, color: GREY });
  return P.doc.save();
}
