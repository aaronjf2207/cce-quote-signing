// Enquiry form (first, short form) – /enquiry/<token>   (same private token as the electrical info form)
//   GET  /enquiry/<token>          the form (pre-filled from the job; saved progress restored)
//   GET  /enquiry/<token>/letter   branded PDF with a button + QR code to the form, for the team to email
//   POST /enquiry/<token>/save     save progress
//   POST /enquiry/<token>/file?slot=…   upload one document (max 5 MB)
//   POST /enquiry/<token>/submit   submit → job updated, PDF attached
//   GET  /enquiry/<token>/pdf      the submitted form PDF
// If Electrical is ticked, an Airtable automation emails the client the detailed electrical form (/info/<token>).
import { PDFString, rgb } from "pdf-lib";
import qrcode from "qrcode-generator";
import { T_JOBS, J, GREEN, ORANGE, DARK, GREY, wrap, newDoc, header, footerAll, FORM_CSS, buildLetterPdf as buildElecLetter } from "./info.js";

const T_STAGES = "tbla17ELhIbRNfYyf";
export const E = {
  status: "fldbbelgA3vUrjem0", submittedAt: "fldYJCoSvWxybpRJe", pdf: "flddXUntucBg5FQqv", answers: "fldY3WivXgdC9ZDmI",
  draft: "fldEJHDpHCh67uVou", services: "fldLHjEq7DYE0M69f", brief: "fld4scykHWxsZjofe", siteContact: "fldmvSNIwmnqEY9Iu",
  programme: "fld1iacXuw3FMaNhx", docs: "fld0NXCxsJ4VFEh36", civils: "fldWusLcfCb5TWLcs", drainage: "fldSIznsslHfaXyr4",
  electrical: "fldtMRogZ20C5Dhl8", elecPdf: "fldR7L8dvJtQdaE8D",
};
const SERVICES = [
  ["Civils", "e.g. groundworks, ducting, trenching, roads, bases"],
  ["Drainage", "e.g. foul / storm drainage, sewer connections, SuDS"],
  ["Electrical", "e.g. new / altered supply, substation, cabling, EV charging"],
];
const DOCS = [
  ["Site location plan", "Site location plan (boundary marked)"], ["Site layout / proposed drawings", "Site layout / proposed drawings"],
  ["Topographical survey", "Topographical survey"], ["Utility searches / services drawings", "Utility searches / services drawings"],
  ["Ground / site investigation report", "Ground / site investigation report"], ["Drainage design / strategy", "Drainage design / strategy"],
  ["Electrical load schedule", "Electrical load schedule"], ["Letter of Authority", "Letter of Authority (for DNO applications)"],
  ["Previous quotes / DNO offers", "Previous quotes / DNO offers"], ["Relevant planning conditions", "Relevant planning conditions"],
];
const SLOTS = { sitePlan: ["Site location plan", J.sitePlan], docs: ["Other documents", J.other] };
const MILESTONES = 4;

export async function handleEnquiry(request, env, ctx, url, D) {
  const m = url.pathname.match(/^\/enquiry\/([A-Za-z0-9_-]{20,64})(\/(save|file|submit|pdf|letter))?\/?$/);
  if (!m) return D.page("Complete Civil Engineering", D.notice("Link not recognised", "Please use the link we sent you, or contact us and we’ll send it again."), 404);
  const token = m[1], action = m[3];
  const f = encodeURIComponent(`{Info Form Token}='${token}'`);
  const job = (await D.at(env, `${T_JOBS}?filterByFormula=${f}&maxRecords=1&returnFieldsByFieldId=true`)).records[0];
  if (!job) return D.page("Not found", D.notice("Link not recognised", "This link doesn’t match a current enquiry. Please check the link or contact us."), 404);
  const jf = job.fields, submitted = jf[E.status] === "Submitted";
  const markSent = () => { if (!jf[E.status] || jf[E.status] === "Not sent") ctx.waitUntil(D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [E.status]: "Sent" } }) }).catch(() => {})); };

  if (action === "letter") {
    const bytes = await buildLetterPdf(D, jf, `${url.origin}/enquiry/${token}`);
    markSent();
    return new Response(bytes, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${String(jf[J.ref] || "Enquiry").replace(/"/g, "")} - Enquiry form.pdf"`, "cache-control": "private, no-store" } });
  }
  if (action === "pdf") {
    const att = D.first(jf[E.pdf]);
    if (!att) return D.page("Not available", D.notice("Not available yet", "The form hasn’t been submitted yet."), 404);
    const r = await fetch(att.url);
    return new Response(r.body, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="Enquiry form ${jf[J.ref]}.pdf"`, "cache-control": "private, no-store" } });
  }
  if (action) {
    if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
    if (submitted) return D.json({ error: "This form has already been submitted. Please contact us if anything needs changing." }, 409);
    if (action === "save") return save(request, env, job, D);
    if (action === "file") return uploadFile(request, env, job, url, D);
    if (action === "submit") return submit(request, env, job, D, token);
  }
  if (request.method !== "GET") return D.json({ error: "Method not allowed" }, 405);
  const hero = `<div class="hero"><div class="in"><div class="kick">${D.esc(jf[J.ref] || "")} · Enquiry form</div><h1>${D.esc(jf[J.siteName] || "Your project")}</h1></div></div>`;
  if (submitted) {
    const elec = (jf[E.services] || []).includes("Electrical") && jf[J.formStatus] !== "Submitted";
    return D.page("Enquiry received", hero + `<main><div class="card notice"><h2>Thank you – we’ve received your enquiry</h2>
<p>Our team is reviewing it and will be in touch. If anything needs changing, just email <a href="mailto:${D.OFFICE_EMAIL}">${D.OFFICE_EMAIL}</a> quoting ${D.esc(jf[J.ref] || "")}.</p>
${elec ? `<p>As you need electrical work, we also need a few more details for the network operator. <a href="/info/${token}">Complete the electrical form</a> – we’ve emailed you the link too.</p>` : ""}
<p><a class="btn" href="/enquiry/${token}/pdf" target="_blank" rel="noopener">Download a copy of what you sent</a></p></div></main>`);
  }
  markSent();
  return D.page(`Enquiry form ${jf[J.ref] || ""}`, hero + formHtml(job, token, D), 200, FORM_CSS + EXTRA_CSS);
}

// ------------------------------------------------------------------ save / upload
async function save(request, env, job, D) {
  const txt = await request.text();
  if (txt.length > 60000) return D.json({ error: "Too much data." }, 413);
  try { JSON.parse(txt); } catch { return D.json({ error: "Bad data" }, 400); }
  const upd = { [E.draft]: txt };
  if (job.fields[E.status] !== "Started") upd[E.status] = "Started";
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
  const name = `${job.fields[J.ref]} - ${SLOTS[slot][0]} - ${raw}`.replace(/[^\w .()&,-]/g, "_").slice(0, 150);
  await D.upload(env, job.id, SLOTS[slot][1], bytes, request.headers.get("content-type") || "application/octet-stream", name);
  return D.json({ ok: true, name: raw });
}

// ------------------------------------------------------------------ submit
const n = (v) => { const x = parseFloat(String(v ?? "").replace(/[^\d.]/g, "")); return isFinite(x) ? x : null; };
const isoDate = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? v : null);
const ukD = (iso) => (iso ? iso.split("-").reverse().join("/") : "");
const arr = (x, allowed) => [].concat(x || []).map(String).filter((v) => !allowed || allowed.includes(v));
const lines = (rows) => rows.filter(([, x]) => x).map(([k, x]) => `${k}: ${x}`).join("\n");

export function enquirySections(b, files = {}) {
  const v = Object.fromEntries(Object.keys(b).filter((k) => typeof b[k] === "string").map((k) => [k, String(b[k]).trim().slice(0, 1500)]));
  const services = arr(b.services, SERVICES.map((s) => s[0]));
  const docs = arr(b.docs, DOCS.map((d) => d[0]));
  const ms = [];
  for (let i = 1; i <= MILESTONES; i++) if (v[`ms${i}`] || v[`msDate${i}`] || v[`msNote${i}`]) ms.push(`${v[`ms${i}`] || "Milestone"} – ${ukD(isoDate(v[`msDate${i}`])) || "date TBC"}${v[`msNote${i}`] ? ` – ${v[`msNote${i}`]}` : ""}`);
  const has = (s) => services.includes(s);
  const civils = has("Civils") ? [["Surface types affected", arr(b.surfaces).join(", ")], ["Approx. trench length (m)", v.trenchLen], ["Ducts / materials supplied by", v.ductsBy],
    ["Bases / plinths required", v.bases], ["Reinstatement by", v.reinstatement], ["Design by", v.civilsDesign]] : [];
  const drainage = has("Drainage") ? [["Drainage type", v.drainType], ["Connecting to public sewer?", v.sewer], ["To be adopted (S104)?", v.s104],
    ["Sewer connection (S106) applied for?", v.s106], ["Attenuation / SuDS required?", v.suds], ["CCTV survey required?", v.cctv],
    ["Approx. pipe run length & depth", v.pipeRun], ["Water authority / sewerage undertaker", v.waterAuth]] : [];
  const elec = has("Electrical") ? [["Connection type", arr(b.connType).join(", ")], ["Supply", v.supply], ["Substation required?", v.substation],
    ["Temporary building supply needed?", v.tbs], ["Total kVA required", v.totalKva], ["No. of connections / meters", v.connections],
    ["EV chargers (qty & rating)", v.evChargers], ["DNO / IDNO", v.dno], ["Existing MPAN(s)", v.mpan]] : [];
  const sections = [
    ["Client contact", [["Company name", v.company], ["Contact name", v.contact], ["Email", v.email], ["Telephone", v.phone]]],
    ["Site details", [["Project / site name", v.siteName], ["Full site address", v.siteAddress], ["Postcode", (v.postcode || "").toUpperCase()],
      ["Planning reference", v.planning], ["Site contact / access", v.siteContact]]],
    ["Services required", SERVICES.filter(([s]) => has(s)).map(([s]) => [s, v[`desc_${s}`] || "(no description)"])],
    ["Programme", [["Target work start date", ukD(isoDate(v.workStart))], ["Target completion / energisation", ukD(isoDate(v.targetEnd))],
      ["Other milestones", ms.join("\n")], ["Programme notes", v.programmeNotes]]],
    ["Documents you can provide", [["Ticked", docs.join(", ")], ["Other", v.docsOther],
      ...Object.keys(SLOTS).filter((k) => Array.isArray(files[k]) && files[k].length).map((k) => [`Uploaded: ${SLOTS[k][0]}`, files[k].map(String).join(", ")])]],
    ["Civils", civils], ["Drainage", drainage], ["Electrical", elec],
    ["Completed by", [["Name", v.byName], ["Position", v.byPosition]]],
  ];
  return { v, services, docs, ms, sections, civils, drainage, elec };
}

async function submit(request, env, job, D, token) {
  if (Number(request.headers.get("content-length") || 0) > 500_000) return D.json({ error: "Submission too large." }, 413);
  const b = await request.json();
  const files = (b.files && typeof b.files === "object") ? b.files : {};
  const { v, services, docs, ms, sections, civils, drainage, elec } = enquirySections(b, files);
  if (!v.contact || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email || "")) return D.json({ error: "Please give a contact name and a valid email address." }, 400);
  if (!v.siteAddress || !v.postcode) return D.json({ error: "Please give the full site address and postcode." }, 400);
  if (!services.length) return D.json({ error: "Please tick at least one service you need (section 3)." }, 400);
  if (!v.byName) return D.json({ error: "Please add your name under ‘Completed by’." }, 400);

  const jf = job.fields, now = new Date(), when = D.ukNow(now) + " (UK time)", ref = jf[J.ref] || "";
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  sections[8][1].push(["Date", when]);
  const answersText = sections.map(([h, rows]) => `${h.toUpperCase()}\n${lines(rows)}`).filter((t) => t.includes(":")).join("\n\n") + `\n\nSubmitted ${when} from IP ${ip}.`;
  const pdf = await buildFormPdf(D, ref, jf[J.siteName] || v.siteName, sections, when);

  const upd = {}, diffs = [];
  const put = (fid, val, label) => {
    if (val === null || val === undefined || val === "") return;
    const cur = jf[fid];
    const empty = cur === undefined || cur === null || cur === "" || (Array.isArray(cur) && !cur.length);
    if (empty) upd[fid] = val;
    else if (String(typeof cur === "object" ? (cur.name ?? cur) : cur).trim().toLowerCase() !== String(val).trim().toLowerCase()) diffs.push(`${label}: job has "${typeof cur === "object" ? JSON.stringify(cur) : cur}", client says "${val}"`);
  };
  put(J.company, v.company, "Company"); put(J.contact, v.contact, "Contact"); put(J.email, v.email, "Email"); put(J.phone, v.phone, "Phone");
  put(J.siteName, v.siteName, "Site name"); put(J.siteAddress, v.siteAddress, "Site address"); put(J.postcode, (v.postcode || "").toUpperCase(), "Postcode");
  put(J.planning, v.planning, "Planning ref"); put(E.siteContact, v.siteContact, "Site contact / access");
  put(J.siteStart, isoDate(v.workStart), "Target work start"); put(J.energisation, isoDate(v.targetEnd), "Target completion / energisation");
  upd[E.services] = services;
  upd[E.brief] = SERVICES.filter(([s]) => services.includes(s)).map(([s]) => `${s}: ${v[`desc_${s}`] || "-"}`).join("\n");
  const prog = [ms.length ? `Milestones:\n${ms.map((x) => "• " + x).join("\n")}` : "", v.programmeNotes].filter(Boolean).join("\n\n");
  if (prog) upd[E.programme] = prog;
  if (docs.length || v.docsOther) upd[E.docs] = v.docsOther ? [...docs, "Other"] : docs;
  if (civils.length) upd[E.civils] = lines(civils);
  if (drainage.length) upd[E.drainage] = lines(drainage);
  if (elec.length) {
    upd[E.electrical] = lines(elec);
    if (["Single phase", "Three phase"].includes(v.supply)) put(J.supply, v.supply, "Supply");
    if (n(v.totalKva) !== null) put(J.totalKva, n(v.totalKva), "Total kVA");
    if (["Yes", "No"].includes(v.tbs)) put(J.tbs, v.tbs, "TBS");
    if (arr(b.connType).includes("Disconnection")) { put(J.disc, "Yes", "Disconnection"); if (v.mpan) put(J.discDetails, `MPAN(s): ${v.mpan}`, "Disconnection details"); }
  }
  upd[E.answers] = answersText;
  upd[E.status] = "Submitted";
  upd[E.submittedAt] = now.toISOString();
  upd[E.draft] = "";
  if (diffs.length) upd[J.notes] = `${jf[J.notes] ? jf[J.notes] + "\n\n" : ""}Enquiry form (${D.ukNow(now).slice(0, 10)}) differs from what we had – please check:\n• ${diffs.join("\n• ")}`;

  // Electrical: attach the branded electrical-form PDF *before* the job is marked Submitted, so the
  // Airtable automation that emails it to the client finds it already on the job.
  if (services.includes("Electrical")) {
    try {
      const jf2 = { ...jf, [J.contact]: jf[J.contact] || v.contact, [J.company]: jf[J.company] || v.company, [J.siteName]: jf[J.siteName] || v.siteName };
      const origin = new URL(request.url).origin;
      const lp = await buildElecLetter(D, jf2, `${origin}/info/${token}`, { electrical: true });
      await D.upload(env, job.id, E.elecPdf, lp, "application/pdf", `${ref || "Enquiry"} - Electrical details form.pdf`);
    } catch (e) { console.error("electrical letter failed", e); }
  }
  await D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: upd, typecast: true }) });
  await D.upload(env, job.id, E.pdf, pdf, "application/pdf", `${ref} - Enquiry form.pdf`);
  try { await tickStage2(env, job, D, now); } catch (e) { console.error("stage update failed", e); }
  return D.json({ ok: true, when, pdfUrl: `/enquiry/${token}/pdf`, electrical: services.includes("Electrical"), infoUrl: `/info/${token}` });
}

async function tickStage2(env, job, D, now) {
  const ids = job.fields[J.stages] || [];
  if (!ids.length) return;
  const formula = encodeURIComponent(`OR(${ids.map((i) => `RECORD_ID()='${i}'`).join(",")})`);
  const st = await D.at(env, `${T_STAGES}?filterByFormula=${formula}&returnFieldsByFieldId=true`);
  const today = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const records = st.records.filter((r) => r.fields.fldliOpOolp9y69om === 2 && !["Done", "N/A"].includes(r.fields.fld73j2BgE2pbldQU))
    .map((r) => ({ id: r.id, fields: { fld73j2BgE2pbldQU: "Done", fldtv8bBbC9xzfPD5: "Client (online form)", fldhBpmQM2iCaZIat: today } }));
  if (records.length) await D.at(env, T_STAGES, { method: "PATCH", body: JSON.stringify({ records }) });
}

// ------------------------------------------------------------------ PDFs
async function buildFormPdf(D, ref, site, sections, when) {
  const P = await newDoc(D);
  let { pg, y } = header(P, "Enquiry form", `${ref} · ${site || ""} · submitted ${when}`);
  const need = (h) => { if (y - h < 60) ({ pg, y } = header(P, "Enquiry form (continued)", ref)); };
  for (const [h, rows] of sections) {
    const shown = rows.filter(([, x]) => x);
    if (!shown.length) continue;
    need(40); pg.drawText(h, { x: 40, y, size: 12, font: P.bold, color: GREEN }); y -= 18;
    for (const [k, x] of shown) {
      const ls = String(x).split(/\r?\n/).flatMap((l) => wrap(D.clean(l), P.font, 10, 330));
      need(ls.length * 13 + 6);
      const kl = wrap(D.clean(k), P.bold, 10, 170);
      kl.forEach((l, i) => pg.drawText(l, { x: 40, y: y - i * 13, size: 10, font: P.bold, color: DARK }));
      ls.forEach((l, i) => pg.drawText(l, { x: 220, y: y - i * 13, size: 10, font: P.font, color: DARK }));
      y -= Math.max(ls.length, kl.length) * 13 + 6;
    }
    y -= 8;
  }
  footerAll(P, ref);
  return P.doc.save();
}

export async function enquiryLetterPdf(D, jf, link) { return buildLetterPdf(D, jf, link); }

async function buildLetterPdf(D, jf, link) {
  const P = await newDoc(D);
  const W = 595.28, H = 841.89, L = 50, R = W - 50, TW = R - L;
  const pg = P.doc.addPage([W, H]);
  if (P.logo) pg.drawImage(P.logo, { x: R - 160, y: H - 32 - 56.5, width: 160, height: 56.5 });
  const ref = D.clean(jf[J.ref] || ""), site = D.clean(jf[J.siteName] || ""), today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  let y = H - 60;
  pg.drawText("Enquiry form", { x: L, y, size: 22, font: P.bold, color: GREEN }); y -= 22;
  pg.drawText("a quick outline of the work you need", { x: L, y, size: 13, font: P.font, color: DARK }); y -= 16;
  pg.drawRectangle({ x: L, y: y - 12, width: TW, height: 3, color: ORANGE }); y -= 38;
  for (const [k, v] of [["Our reference", ref], ["Project / site", site], ["For", D.clean([jf[J.contact], jf[J.company]].filter(Boolean).join(", "))], ["Date", today]]) {
    if (!v) continue; pg.drawText(k, { x: L, y, size: 10, font: P.bold, color: GREY }); pg.drawText(v, { x: L + 110, y, size: 10.5, font: P.font, color: DARK }); y -= 16;
  }
  y -= 10;
  const para = (t, size = 10.5, font = P.font, color = DARK, gap = 8) => { for (const l of wrap(D.clean(t), font, size, TW)) { pg.drawText(l, { x: L, y, size, font, color }); y -= size + 4; } y -= gap; };
  para("Thank you for your enquiry. So we can understand what you need and price it accurately, please give us a brief outline of the work using our short online enquiry form.");
  para("It takes a few minutes, works on a phone or computer, and saves as you go so you can come back to it. If you need electrical work, we'll then send you a second form for the details the network operator needs.");
  y -= 4;
  const bw = 250, bh = 40, by = y - bh;
  pg.drawRectangle({ x: L, y: by, width: bw, height: bh, color: ORANGE });
  const label = "Complete the enquiry form";
  pg.drawText(label, { x: L + (bw - P.bold.widthOfTextAtSize(label, 14)) / 2, y: by + 14, size: 14, font: P.bold, color: rgb(1, 1, 1) });
  const mk = (rect) => pg.node.addAnnot(P.doc.context.register(P.doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: rect, Border: [0, 0, 0], A: { Type: "Action", S: "URI", URI: PDFString.of(link) } })));
  mk([L, by, L + bw, by + bh]);
  const qr = qrcode(0, "M"); qr.addData(link); qr.make();
  const cnt = qr.getModuleCount(), qs = 110, cell = qs / cnt, qx = R - qs, qy = y - qs + 10;
  for (let r = 0; r < cnt; r++) for (let c = 0; c < cnt; c++) if (qr.isDark(r, c)) pg.drawRectangle({ x: qx + c * cell, y: qy + qs - (r + 1) * cell, width: cell + 0.05, height: cell + 0.05, color: DARK });
  mk([qx, qy, qx + qs, qy + qs]);
  pg.drawText("Scan with your phone", { x: qx + (qs - P.font.widthOfTextAtSize("Scan with your phone", 8.5)) / 2, y: qy - 12, size: 8.5, font: P.font, color: GREY });
  y = by - 16;
  for (const l of wrap("Or copy this link into your browser: " + link, P.font, 8.5, TW - qs - 20)) { pg.drawText(l, { x: L, y, size: 8.5, font: P.font, color: GREY }); y -= 11; }
  y = Math.min(y, qy - 30);
  pg.drawText("What the form asks for", { x: L, y, size: 13, font: P.bold, color: GREEN }); y -= 20;
  const col = (items, x, w, y0) => { let yy = y0; for (const it of items) { const ls = wrap(D.clean(it), P.font, 10, w - 14);
    pg.drawRectangle({ x, y: yy - 1, width: 6, height: 6, color: ORANGE }); ls.forEach((l, i) => pg.drawText(l, { x: x + 14, y: yy - i * 13, size: 10, font: P.font, color: DARK })); yy -= ls.length * 13 + 5; } return yy; };
  const half = TW / 2 - 10;
  pg.drawText("About you and the site", { x: L, y, size: 10.5, font: P.bold, color: DARK }); pg.drawText("About the work", { x: L + half + 20, y, size: 10.5, font: P.bold, color: DARK }); y -= 16;
  const y1 = col(["Your contact details", "Site name, full address and postcode", "Planning reference (if known)", "Site contact / access arrangements", "Target start and completion dates"], L, half, y);
  const y2 = col(["The services you need: civils, drainage and / or electrical, with a brief description", "A few quick questions for each service you tick", "Which drawings and documents you can send us"], L + half + 20, half, y);
  y = Math.min(y1, y2) - 10;
  pg.drawRectangle({ x: L, y: y - 34, width: TW, height: 44, color: rgb(0.957, 0.973, 0.965) });
  let yy = y - 4;
  for (const l of wrap(`Not sure about something? Leave it blank – approximate figures are fine and we'll pick it up with you. Any questions, call ${D.OFFICE_PHONE} or email ${D.OFFICE_EMAIL} quoting ${ref}.`, P.font, 9.5, TW - 20)) { pg.drawText(l, { x: L + 10, y: yy, size: 9.5, font: P.font, color: DARK }); yy -= 12.5; }
  y -= 58;
  para("Complete Civil Engineering", 10.5, P.bold, GREEN, 0);
  pg.drawText(`Complete Civil Engineering Ltd · www.completecivils.com · ${ref}`, { x: L, y: 28, size: 8, font: P.font, color: GREY });
  return P.doc.save();
}

// ------------------------------------------------------------------ the form
const EXTRA_CSS = `.svc{border:1px solid var(--l);border-radius:8px;padding:10px 12px;margin-top:10px}.svc>label{margin:0;font-weight:700;display:flex;gap:8px;align-items:center;cursor:pointer}
.svc input[type=checkbox]{accent-color:var(--o);width:18px;height:18px}.ms{width:100%;border-collapse:collapse}.ms td{padding:3px}.ms input{padding:8px;font-size:15px;width:100%;box-sizing:border-box}.ms{table-layout:fixed}
@media(max-width:640px){.ms tr{display:grid;grid-template-columns:1fr 1fr;gap:4px;border-bottom:1px solid var(--l);padding:6px 0}.ms td:last-child{grid-column:1/-1}}
.svcsec{display:none}.svcsec.on{display:block}.docs{display:grid;grid-template-columns:1fr 1fr;gap:4px 14px}@media(max-width:640px){.docs{grid-template-columns:1fr}}
.docs label{font-weight:400;margin:0;display:flex;gap:8px;align-items:flex-start}.docs input{accent-color:var(--o);margin-top:4px}`;

function formHtml(job, token, D) {
  const jf = job.fields, e = D.esc;
  let draft = {}; try { draft = JSON.parse(jf[E.draft] || "{}"); } catch {}
  const pre = { company: jf[J.company] || "", contact: jf[J.contact] || "", email: jf[J.email] || "", phone: jf[J.phone] || "",
    siteName: jf[J.siteName] || "", siteAddress: jf[J.siteAddress] || "", postcode: jf[J.postcode] || "", planning: jf[J.planning] || "",
    siteContact: jf[E.siteContact] || "", workStart: jf[J.siteStart] || "", targetEnd: jf[J.energisation] || "", byName: jf[J.contact] || "" };
  const init = { ...pre, ...draft };
  const txt = (id, label, opt = "", type = "text") => `<div><label for="${id}">${label}${opt ? ` <span>(${opt})</span>` : ""}</label><input id="${id}" name="${id}" type="${type}"></div>`;
  const yn = (name, label, opts = ["Yes", "No", "Unknown"], type = "radio") => `<label>${label}</label><div class="yn">${opts.map((o) => `<label><input type="${type}" name="${name}" value="${o}">${o}</label>`).join("")}</div>`;
  const upl = (k, label) => `<div class="up"><b>${e(label)}</b><br><input type="file" multiple data-slot="${k}" accept=".pdf,.dwg,.dxf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx"><ul class="files" id="fl_${k}"></ul></div>`;
  const msRows = Array.from({ length: MILESTONES }, (_, i) => `<tr><td><input name="ms${i + 1}" placeholder="Milestone"></td><td><input type="date" name="msDate${i + 1}"></td><td><input name="msNote${i + 1}" placeholder="Short description"></td></tr>`).join("");
  return `<main><form id="f" novalidate>
<div class="card"><p style="margin:0">Please give us a brief outline of the work you need. It only takes a few minutes and <b>your progress saves automatically</b>, so you can come back to this link at any time.</p>
<p class="small" style="margin:8px 0 0">Approximate figures are fine. Not sure about something? Leave it blank – we’ll pick it up with you.</p></div>

<div class="card"><div class="step"><b>1</b><h2>Client contact</h2></div><div class="two">
${txt("company", "Company name", "if applicable")}${txt("contact", "Contact name")}${txt("email", "Email", "", "email")}${txt("phone", "Telephone", "", "tel")}</div></div>

<div class="card"><div class="step"><b>2</b><h2>Site details</h2></div>
${txt("siteName", "Project / site name")}<label for="siteAddress">Full site address <span>(street, town / city)</span></label><textarea id="siteAddress" name="siteAddress" rows="2"></textarea>
<div class="two">${txt("postcode", "Postcode")}${txt("planning", "Planning reference", "if known")}</div>${txt("siteContact", "Site contact / access", "if different")}</div>

<div class="card"><div class="step"><b>3</b><h2>Services required</h2></div><p class="small" style="margin:0">Tick all that apply and add a brief description of the work.</p>
${SERVICES.map(([s, eg]) => `<div class="svc"><label><input type="checkbox" name="services" value="${s}">${s}</label><div class="cond" data-show="services=${s}"><label for="desc_${s}">Brief description <span>(${eg})</span></label><textarea id="desc_${s}" name="desc_${s}" rows="2"></textarea></div></div>`).join("")}</div>

<div class="card"><div class="step"><b>4</b><h2>Programme</h2></div><div class="two">
${txt("workStart", "Target work start date", "", "date")}${txt("targetEnd", "Target completion / energisation date", "if known", "date")}</div>
<label>Other target milestones <span>(e.g. drainage complete, substation ready, energisation, handover)</span></label><table class="ms"><tbody>${msRows}</tbody></table>
<label for="programmeNotes">Programme notes <span>(phasing, working hours, access restrictions, key dependencies)</span></label><textarea id="programmeNotes" name="programmeNotes" rows="3"></textarea></div>

<div class="card"><div class="step"><b>5</b><h2>Documents you can provide</h2></div><p class="small" style="margin:0 0 8px">Tick anything you can send. It helps us price accurately and avoid delays.</p>
<div class="docs">${DOCS.map(([v, l]) => `<label><input type="checkbox" name="docs" value="${v}">${e(l)}</label>`).join("")}</div>
${txt("docsOther", "Other")}
<details style="margin-top:12px"><summary>Upload documents now <span class="small">(optional, each under 5 MB)</span></summary>${upl("sitePlan", "Site location plan")}${upl("docs", "Any other documents")}</details></div>

<div class="card svcsec" data-svc="Civils"><div class="step"><b>6</b><h2>Civils</h2></div>
${yn("surfaces", "Surface types affected", ["Soft / verge", "Footway", "Carriageway", "Private hardstanding"], "checkbox")}
<div class="two">${txt("trenchLen", "Approx. trench length (m)", "", "number")}${txt("ductsBy", "Ducts / materials supplied by", "client / CCE")}</div>${txt("bases", "Bases / plinths required", "qty and type")}
${yn("reinstatement", "Reinstatement by", ["CCE", "Client / others", "To be agreed"])}${yn("civilsDesign", "Design by", ["CCE", "Client / others", "Existing design available"])}</div>

<div class="card svcsec" data-svc="Drainage"><div class="step"><b>7</b><h2>Drainage</h2></div>
${yn("drainType", "Drainage type", ["Foul", "Surface water", "Both"])}${yn("sewer", "Connecting to public sewer?")}${yn("s104", "To be adopted (S104)?")}
${yn("s106", "Sewer connection (S106) applied for?", ["Yes", "No", "Not required"])}${yn("suds", "Attenuation / SuDS required?")}${yn("cctv", "CCTV survey required?", ["Pre-works", "Post-works", "Both", "No"])}
<div class="two">${txt("pipeRun", "Approx. pipe run length (m) and depth")}${txt("waterAuth", "Water authority / sewerage undertaker", "if known")}</div></div>

<div class="card svcsec" data-svc="Electrical"><div class="step"><b>8</b><h2>Electrical</h2></div>
<p class="small" style="margin:0">After you send this, we’ll email you a link to a short electrical form for the extra details the network operator needs – we’ll carry over what you’ve told us here.</p>
${yn("connType", "Connection type", ["New supply", "Increase / alteration", "Diversion", "Disconnection"], "checkbox")}${yn("supply", "Supply", ["Single phase", "Three phase", "HV", "Unknown"])}
${yn("substation", "Substation required?")}${yn("tbs", "Temporary building supply needed?", ["Yes", "No"])}
<div class="two">${txt("totalKva", "Total kVA required", "", "number")}${txt("connections", "No. of connections / meters", "", "number")}${txt("evChargers", "EV chargers", "qty and rating")}${txt("dno", "DNO / IDNO", "if known")}</div>
${txt("mpan", "Existing MPAN(s)", "if altering / disconnecting")}</div>

<div class="card"><div class="step"><b>9</b><h2>Completed by</h2></div><div class="two">${txt("byName", "Name")}${txt("byPosition", "Position")}</div>
<p class="err" id="err"></p>
<p style="margin-top:18px"><button class="btn" id="go" type="submit">Send to Complete Civil Engineering</button></p>
<p class="small">Once we receive this we’ll review your requirements and confirm next steps. You’ll be able to download a copy.</p></div>
</form></main>
<div class="bar"><span class="small" id="saved">Your progress saves automatically.</span><button type="button" class="btn sec" id="saveBtn" style="padding:9px 14px">Save now</button></div>
<script>
(()=>{const T=${JSON.stringify("/enquiry/" + token)},init=${JSON.stringify(init).replace(/</g, "\\u003c")};const F=document.getElementById('f');
let files=init.files||{};delete init.files;
for(const [k,v] of Object.entries(init)){const els=F.querySelectorAll('[name="'+k+'"]');if(!els.length)continue;
 if(els[0].type==='radio'||els[0].type==='checkbox'){const vals=[].concat(v);els.forEach(el=>el.checked=vals.includes(el.value))}else els[0].value=v??''}
function data(){const o={};for(const el of F.elements){if(!el.name)continue;if(el.type==='radio'){if(el.checked)o[el.name]=el.value}else if(el.type==='checkbox'){o[el.name]=o[el.name]||[];if(el.checked)o[el.name].push(el.value)}else if(el.type!=='file')o[el.name]=el.value}o.files=files;return o}
function conds(){const d=data();document.querySelectorAll('.cond').forEach(c=>{const [n,val]=c.dataset.show.split('=');const x=d[n];c.classList.toggle('on',Array.isArray(x)?x.includes(val):x===val)});
 document.querySelectorAll('.svcsec').forEach(c=>c.classList.toggle('on',(d.services||[]).includes(c.dataset.svc)));
 let i=0;document.querySelectorAll('#f>.card').forEach(c=>{const b=c.querySelector('.step b');if(b&&c.offsetParent!==null)b.textContent=++i})}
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
const err=document.getElementById('err'),v=n=>(F[n]&&F[n].value||'').trim();
F.addEventListener('submit',async ev=>{ev.preventDefault();err.style.display='none';const show=m=>{err.textContent=m;err.style.display='block';err.scrollIntoView({block:'center',behavior:'smooth'})};
 if(!v('contact'))return show('Please give a contact name (section 1).');
 if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(v('email')))return show('Please enter a valid email address (section 1).');
 if(!v('siteAddress')||!v('postcode'))return show('Please give the full site address and postcode (section 2).');
 if(!(data().services||[]).length)return show('Please tick at least one service you need (section 3).');
 if(!v('byName'))return show('Please add your name (section 9).');
 const btn=document.getElementById('go');btn.disabled=true;btn.textContent='Sending…';
 try{const r=await fetch(T+'/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data())});const d=await r.json();if(!r.ok)throw new Error(d.error||'Something went wrong.');
  document.querySelector('.bar').remove();document.querySelector('main').innerHTML='<div class="card notice"><h2>Thank you – we’ve received your enquiry</h2><p>Sent on '+d.when+'. Our team will review it and be in touch.</p>'+(d.electrical?'<p>As you need electrical work, we’ll email you a link to a short electrical form for the extra details the network operator needs. <a href="'+d.infoUrl+'">Start it now</a></p>':'')+'<p><a class="btn" target="_blank" rel="noopener" href="'+d.pdfUrl+'">Download a copy of what you sent</a></p></div>';window.scrollTo(0,0)}
 catch(e){btn.disabled=false;btn.textContent='Send to Complete Civil Engineering';show(e.message)}});
})();
</script>`;
}
