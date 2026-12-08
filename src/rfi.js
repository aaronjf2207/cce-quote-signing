// RFI form (what Daci needs for the design) – /rfi/<token>
//   GET  /rfi/<token>            the form: only the client RFIs on this job, pre-filled with anything we already hold
//   GET  /rfi/<token>/letter     branded PDF with a button + QR code to the form
//   POST /rfi/<token>/prepare    Airtable automation: builds the letter PDF onto the job and marks it Ready to send
//   POST /admin/rfi-manual       Claude Project: RFI pack for a job we send ourselves (no automatic emails)
//   POST /rfi/<token>/save       save progress (the client can come back any time)
//   POST /rfi/<token>/file?rfi=… upload one file for one RFI (max 5 MB) → the RFI's Files (+ the matching job field)
//   POST /rfi/<token>/submit     send what's filled in → each answered RFI marked Received; the rest stay open
import { PDFString, rgb } from "pdf-lib";
import qrcode from "qrcode-generator";
import { T_JOBS, J, GREEN, ORANGE, DARK, GREY, wrap, newDoc, FORM_CSS } from "./info.js";

const T_RFIS = "tblH0hxssNy7jcOc5";
const T_LIST = "tblaxNwrkIg1Loq3M";
const T_CONTACTS = "tblvHFReRVLjnwe9i";
const ENQUIRIES = "enquiries@completecivils.com";
export const RF = {
  token: "fldjRJu3Vrbx4sn05", status: "fld9Lq4zvkvhKVySy", pdf: "fldPGz8loMjytIkuP", draft: "fldFDPZX84Ud57CTD",
  last: "fldpKcUSclse7AYnf", toEmail: "fldNZm3RSSv8fSXX2", formType: "fldrljU2ksjRbAach", rfis: "fldxllqMJLL2j8tx4", siteLayout: "fldr6PoJ8mp50n2Dh", deeds: "fld1Br85atXhaDInE",
};
const R = {
  name: "fldUjVGqb6KHdH4Wm", job: "fldEWxp41MHxCYRuf", cat: "fldJYZGEmwNICltX5", order: "fld7uBrQhFeZJfJhO", by: "fldLBrXpTYzIHQGH7",
  status: "fld1MG1nDIRjcFQqK", requested: "fldJxtmlbbUGZcsCf", received: "fldpeJQTkCC1teWbp", response: "fldAbRn1OLKt0yHox",
  files: "fldYpsLwMw1zaa1pL", guidance: "fldaWvqmQKI9uvhxM", item: "fldZgEFg7ajhIxEj2",
};
const L = { applies: "fldG2L0jeqfcWcrT9" };
const C = { name: "fldr58VGRBvfOKw8N", role: "fldDul6498me3IQAx", email: "fld0OTEV1qRSnfHkf", phone: "fldN9VuoBKcs3p7eO", jobs: "fldUiwJ12ZN5yQy2u", type: "fldKNrjzfOSQxPf1W", notes: "fldlNrkK7ovbPS0zN" };
const CATS = ["Site & drawings", "Meters & services", "Legal & ownership", "Contacts", "Supply requirements", "Offer & adoption"];
// RFI → job attachment field the uploaded files are also copied to (so the job details and red line checks see them)
const JOB_FILE = {
  "Site layout (DWG and PDF)": RF.siteLayout, "Title deeds and plan": RF.deeds, "Housing accommodation schedule": J.accom,
  "Electric meter locations": J.potPlan, "Apartment floor layouts incl. meter room": J.floorPlans, "Letter of authority": J.loaDno,
  "Schedule of buildings": J.accom,
};
// RFI → job field(s) whose current value we show as "we already have"
const JOB_HAVE = {
  "Site layout (DWG and PDF)": [RF.siteLayout, J.sitePlan], "Title deeds and plan": [RF.deeds], "Housing accommodation schedule": [J.accom, J.accomTyped],
  "Electric meter locations": [J.potPlan, J.pot], "Apartment floor layouts incl. meter room": [J.floorPlans], "Letter of authority": [J.loaDno, J.loaBy],
  "EV charging points": [J.ev], "Temporary building supply (TBS)": [J.tbs, J.tbsDetails], "Landlord supplies": [J.landlord, J.landlordKva],
  "Schedule of buildings": [J.accom, J.accomTyped], "Proposed energisation date": [J.energisation],
};
const formTypeOf = (jf) => { const t = String(jf[RF.formType] || "").trim(); return ["Domestic", "Commercial", "Mixed use"].includes(t) ? t : ""; };
const CONTACT_ROLE = { "Developer contact details": "Developer", "Landowner contact details": "Landowner", "Solicitor contact details": "Solicitor" };

export async function handleRfi(request, env, ctx, url, D) {
  const m = url.pathname.match(/^\/rfi\/([A-Za-z0-9_-]{20,64})(\/(save|file|submit|letter|prepare))?\/?$/);
  if (!m) return D.page("Complete Civil Engineering", D.notice("Link not recognised", "Please use the link we sent you, or contact us and we’ll send it again."), 404);
  const token = m[1], action = m[3];
  const f = encodeURIComponent(`{RFI Form Token}='${token}'`);
  const job = (await D.at(env, `${T_JOBS}?filterByFormula=${f}&maxRecords=1&returnFieldsByFieldId=true`)).records[0];
  if (!job) return D.page("Not found", D.notice("Link not recognised", "This link doesn’t match a current job. Please check the link or contact us."), 404);
  const jf = job.fields;
  const link = `${url.origin}/rfi/${token}`;

  if (action === "letter" || action === "prepare") {
    const items = await loadRfis(env, job, D, true);
    const bytes = await buildLetterPdf(D, jf, link, items, false);
    if (action === "letter") return new Response(bytes, { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${String(jf[J.ref] || "Job").replace(/"/g, "")} - Design information (RFI) form.pdf"`, "cache-control": "private, no-store" } });
    if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
    if ((jf[RF.pdf] || []).length) return D.json({ ok: true, already: true });
    await D.upload(env, job.id, RF.pdf, bytes, "application/pdf", `${jf[J.ref] || "Job"} - Design information (RFI) form.pdf`);
    await patchJob(env, job, D, { [RF.status]: "Ready to send" });
    return D.json({ ok: true, open: items.filter((r) => r.open).length });
  }
  if (action) {
    if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
    if (action === "save") return save(request, env, job, D);
    if (action === "file") return uploadFile(request, env, job, url, D);
    if (action === "submit") return submit(request, env, job, D, link);
  }
  if (request.method !== "GET") return D.json({ error: "Method not allowed" }, 405);
  const rfis = await loadRfis(env, job, D);
  const hero = `<div class="hero"><div class="in"><div class="kick">${D.esc(jf[J.ref] || "")} · ${D.esc(formTypeOf(jf) ? formTypeOf(jf) + " RFI" : "Design information (RFI)")}</div><h1>${D.esc(jf[J.siteName] || "Your project")}</h1></div></div>`;
  if (!rfis.length) return D.page("Nothing needed", hero + `<main><div class="card notice"><h2>Nothing needed right now</h2><p>We don’t need any information from you at the moment. Any questions, email <a href="mailto:${ENQUIRIES}">${ENQUIRIES}</a> quoting ${D.esc(jf[J.ref] || "")}.</p></div></main>`);
  return D.page(`Design information ${jf[J.ref] || ""}`, hero + formHtml(job, token, rfis, D), 200, FORM_CSS + EXTRA_CSS);
}

const patchJob = (env, job, D, fields) => D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields, typecast: true }) });

// The job's client RFIs, with what we already hold
async function loadRfis(env, job, D, withNA = false) {
  const ids = job.fields[RF.rfis] || [];
  if (!ids.length) return [];
  const recs = [];
  for (let i = 0; i < ids.length; i += 40) {
    const formula = encodeURIComponent(`OR(${ids.slice(i, i + 40).map((x) => `RECORD_ID()='${x}'`).join(",")})`);
    recs.push(...(await D.at(env, `${T_RFIS}?filterByFormula=${formula}&returnFieldsByFieldId=true`)).records);
  }
  const listIds = [...new Set(recs.flatMap((r) => r.fields[R.item] || []))];
  const applies = {};
  if (listIds.length) {
    const formula = encodeURIComponent(`OR(${listIds.map((x) => `RECORD_ID()='${x}'`).join(",")})`);
    for (const r of (await D.at(env, `${T_LIST}?filterByFormula=${formula}&returnFieldsByFieldId=true`)).records) applies[r.id] = r.fields[L.applies] || "";
  }
  const jf = job.fields;
  const val = (fid) => {
    const v = jf[fid];
    if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) return "";
    if (Array.isArray(v)) return v.map((a) => (a && a.filename) || (a && a.name) || String(a)).join(", ");
    if (typeof v === "object") return v.name || "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(v))) return String(v).split("-").reverse().join("/");
    return String(v);
  };
  return recs
    .filter((r) => (r.fields[R.by] || "Client") === "Client" && (withNA || r.fields[R.status] !== "Not needed"))
    .map((r) => {
      const name = r.fields[R.name] || "";
      const have = [
        ...(r.fields[R.files] || []).map((a) => a.filename),
        ...(JOB_HAVE[name] || []).map(val).filter(Boolean),
      ];
      return {
        id: r.id, name, cat: r.fields[R.cat] || "Other", order: r.fields[R.order] || 99, guidance: r.fields[R.guidance] || "",
        status: r.fields[R.status] || "To request", response: r.fields[R.response] || "", have: [...new Set(have)],
        optional: (r.fields[R.item] || []).some((x) => applies[x] === "If applicable"),
        contact: !!CONTACT_ROLE[name], na: r.fields[R.status] === "Not needed", open: !["Received", "Not needed"].includes(r.fields[R.status]),
      };
    })
    .sort((a, b) => (CATS.indexOf(a.cat) - CATS.indexOf(b.cat)) || (a.order - b.order));
}

// ------------------------------------------------------------------ save / upload
async function save(request, env, job, D) {
  const txt = await request.text();
  if (txt.length > 90000) return D.json({ error: "Too much data." }, 413);
  try { JSON.parse(txt); } catch { return D.json({ error: "Bad data" }, 400); }
  const upd = { [RF.draft]: txt };
  if (["Ready to send", "Sent", undefined, null, ""].includes(job.fields[RF.status])) upd[RF.status] = "Started";
  await patchJob(env, job, D, upd);
  return D.json({ ok: true, savedAt: D.ukNow(new Date()) });
}
async function uploadFile(request, env, job, url, D) {
  const rid = url.searchParams.get("rfi") || "";
  if (!(job.fields[RF.rfis] || []).includes(rid)) return D.json({ error: "Unknown item" }, 400);
  const rec = await D.at(env, `${T_RFIS}/${rid}?returnFieldsByFieldId=true`);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (!bytes.length) return D.json({ error: "Empty file" }, 400);
  if (bytes.length > 5_000_000) return D.json({ error: "big", message: `This file is over 5 MB. Please email it to ${ENQUIRIES} quoting ${job.fields[J.ref]} instead.` }, 413);
  const raw = decodeURIComponent(request.headers.get("x-filename") || "document");
  const label = rec.fields[R.name] || "RFI";
  const name = `${job.fields[J.ref]} - ${label} - ${raw}`.replace(/[^\w .()&,-]/g, "_").slice(0, 150);
  const type = request.headers.get("content-type") || "application/octet-stream";
  await D.upload(env, rid, R.files, bytes, type, name);
  if (JOB_FILE[label]) { try { await D.upload(env, job.id, JOB_FILE[label], bytes, type, name); } catch (e) { console.error("job copy failed", e); } }
  return D.json({ ok: true, name: raw });
}

// ------------------------------------------------------------------ submit
async function submit(request, env, job, D, link) {
  if (Number(request.headers.get("content-length") || 0) > 500_000) return D.json({ error: "Submission too large." }, 413);
  const b = await request.json();
  const items = (b.items && typeof b.items === "object") ? b.items : {};
  const files = (b.files && typeof b.files === "object") ? b.files : {};
  const rfis = await loadRfis(env, job, D);
  const now = new Date(), today = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" }), when = D.ukNow(now) + " (UK time)";
  const by = String(b.byName || "").trim().slice(0, 120);
  if (!by) return D.json({ error: "Please add your name at the bottom of the form." }, 400);
  const clip = (s, n = 3000) => String(s || "").trim().slice(0, n);
  const updates = [], contacts = [], done = [];
  for (const r of rfis) {
    const it = items[r.id] || {}, fl = [].concat(files[r.id] || []).map(String);
    let text = "";
    if (r.contact) {
      const c = it.c || {};
      const parts = [["Company", c.company], ["Contact name", c.name], ["Address", c.address], ["Phone", c.phone], ["Email", c.email]].filter(([, v]) => clip(v)).map(([k, v]) => `${k}: ${clip(v, 400)}`);
      if (parts.length) {
        text = parts.join("\n");
        contacts.push({ fields: { [C.name]: clip(c.name || c.company, 200), [C.role]: `${CONTACT_ROLE[r.name]}${c.company ? " – " + clip(c.company, 150) : ""}`, [C.email]: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clip(c.email)) ? clip(c.email) : undefined, [C.phone]: clip(c.phone, 40) || undefined, [C.jobs]: [job.id], [C.type]: ["Other"], [C.notes]: `${CONTACT_ROLE[r.name]} (from the client's RFI form ${today})${c.address ? "\nAddress: " + clip(c.address, 400) : ""}` } });
      }
    } else text = clip(it.text);
    const na = r.optional && it.na === true;
    if (!text && !fl.length && !na) continue;
    const resp = [na ? "Client says: not applicable to this site." : "", text, fl.length ? `Files uploaded: ${fl.join(", ")}` : ""].filter(Boolean).join("\n");
    const stamped = `${resp}\n(Sent by ${by} on the online form, ${D.ukNow(now)})`;
    updates.push({ id: r.id, fields: { [R.status]: na ? "Not needed" : "Received", [R.received]: today, [R.response]: (r.response && !r.open ? r.response + "\n\n" : "") + stamped } });
    done.push(r.name);
  }
  if (!updates.length) return D.json({ error: "Nothing to send yet – answer at least one item or upload a file." }, 400);
  for (let i = 0; i < updates.length; i += 10) await D.at(env, T_RFIS, { method: "PATCH", body: JSON.stringify({ records: updates.slice(i, i + 10), typecast: true }) });
  for (const c of contacts) Object.keys(c.fields).forEach((k) => c.fields[k] === undefined && delete c.fields[k]);
  for (let i = 0; i < contacts.length; i += 10) { try { await D.at(env, T_CONTACTS, { method: "POST", body: JSON.stringify({ records: contacts.slice(i, i + 10), typecast: true }) }); } catch (e) { console.error("contacts failed", e); } }
  const sentIds = new Set(updates.map((u) => u.id));
  const left = rfis.filter((r) => r.open && !sentIds.has(r.id));
  // keep the draft only for what's still open
  let draft = {}; try { draft = JSON.parse(job.fields[RF.draft] || "{}"); } catch {}
  if (draft.items) for (const id of sentIds) delete draft.items[id];
  if (draft.files) for (const id of sentIds) delete draft.files[id];
  // rebuild the checklist PDF (ticked = received) so the client can be emailed an up-to-date copy
  let pdfOk = false;
  try {
    const all = await loadRfis(env, job, D, true);
    const bytes = await buildLetterPdf(D, job.fields, link, all, true);
    await patchJob(env, job, D, { [RF.pdf]: [] });
    const stamp = now.toLocaleDateString("en-GB", { timeZone: "Europe/London" }).replace(/\//g, "-");
    await D.upload(env, job.id, RF.pdf, bytes, "application/pdf", `${job.fields[J.ref] || "Job"} - RFI checklist (updated ${stamp}).pdf`);
    pdfOk = true;
  } catch (e) { console.error("checklist pdf failed", e); }
  await patchJob(env, job, D, { [RF.status]: left.length ? "Part received" : "Complete", [RF.last]: now.toISOString(), [RF.draft]: JSON.stringify(draft), ...(pdfOk ? { [RF.toEmail]: true } : {}) });
  return D.json({ ok: true, when, sent: done, left: left.map((r) => r.name) });
}

// ------------------------------------------------------------------ letter PDF
async function buildLetterPdf(D, jf, link, all, update) {
  const items = all, openN = all.filter((i) => i.open).length, doneN = all.length - openN;
  const P = await newDoc(D);
  const W = 595.28, H = 841.89, Lm = 50, Rm = W - 50, TW = Rm - Lm;
  let pg = P.doc.addPage([W, H]);
  if (P.logo) pg.drawImage(P.logo, { x: Rm - 160, y: H - 32 - 56.5, width: 160, height: 56.5 });
  const ref = D.clean(jf[J.ref] || ""), site = D.clean(jf[J.siteName] || ""), today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
  let y = H - 60;
  pg.drawText("Design information", { x: Lm, y, size: 22, font: P.bold, color: GREEN }); y -= 22;
  const ftype = formTypeOf(jf);
  // keep the subtitle clear of the logo (logo sits in the top-right 160pt + gap)
  const sub = ftype ? `${ftype} RFI: what we need from you to design your connection` : "What we need from you to design your connection";
  const subLines = wrap(sub, P.font, 13, TW - 180);
  for (const l of subLines) { pg.drawText(l, { x: Lm, y, size: 13, font: P.font, color: DARK }); y -= 16; }
  y = Math.min(y, H - 32 - 56.5 - 10);
  pg.drawRectangle({ x: Lm, y: y - 12, width: TW, height: 3, color: ORANGE }); y -= 38;
  for (const [k, v] of [["Our reference", ref], ["Project / site", site], ["For", D.clean([jf[J.contact], jf[J.company]].filter(Boolean).join(", "))], ["Date", today]]) {
    if (!v) continue; pg.drawText(k, { x: Lm, y, size: 10, font: P.bold, color: GREY }); pg.drawText(v, { x: Lm + 110, y, size: 10.5, font: P.font, color: DARK }); y -= 16;
  }
  y -= 10;
  const para = (t, size = 10.5, font = P.font, color = DARK, gap = 8) => { for (const l of wrap(D.clean(t), font, size, TW)) { pg.drawText(l, { x: Lm, y, size, font, color }); y -= size + 4; } y -= gap; };
  if (!update) {
    para(`To start the design of your new electrical network we need some information and drawings from you. This is known as our RFI (request for information).`);
    para("Please use our online form via the button or QR code below. It shows anything you've already sent us and saves as you go. You can send part of it now and come back with the rest when you have it. Each time you send something we'll email you this checklist again with those items ticked off.");
  } else if (openN) {
    para("Thank you – we've received the information you sent. Here's your updated checklist: ticked items we now have, and anything with an empty box is still needed.");
    para("When you have the rest, use the same button or QR code below to send it. You'll get an updated checklist each time.");
  } else {
    para("Thank you – we now have everything we need from you. Every item on your checklist is ticked, so there's nothing more to send. We'll be in touch as the design progresses.");
  }
  y -= 4;
  const bw = 250, bh = 40, by = y - bh;
  pg.drawRectangle({ x: Lm, y: by, width: bw, height: bh, color: ORANGE });
  const label = "Open the RFI form";
  pg.drawText(label, { x: Lm + (bw - P.bold.widthOfTextAtSize(label, 14)) / 2, y: by + 14, size: 14, font: P.bold, color: rgb(1, 1, 1) });
  const mk = (rect) => pg.node.addAnnot(P.doc.context.register(P.doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: rect, Border: [0, 0, 0], A: { Type: "Action", S: "URI", URI: PDFString.of(link) } })));
  mk([Lm, by, Lm + bw, by + bh]);
  const qr = qrcode(0, "M"); qr.addData(link); qr.make();
  const cnt = qr.getModuleCount(), qs = 110, cell = qs / cnt, qx = Rm - qs, qy = y - qs + 10;
  for (let r = 0; r < cnt; r++) for (let c = 0; c < cnt; c++) if (qr.isDark(r, c)) pg.drawRectangle({ x: qx + c * cell, y: qy + qs - (r + 1) * cell, width: cell + 0.05, height: cell + 0.05, color: DARK });
  mk([qx, qy, qx + qs, qy + qs]);
  pg.drawText("Scan with your phone", { x: qx + (qs - P.font.widthOfTextAtSize("Scan with your phone", 8.5)) / 2, y: qy - 12, size: 8.5, font: P.font, color: GREY });
  y = by - 16;
  for (const l of wrap("Or copy this link into your browser: " + link, P.font, 8.5, TW - qs - 20)) { pg.drawText(l, { x: Lm, y, size: 8.5, font: P.font, color: GREY }); y -= 11; }
  y = Math.min(y, qy - 30);
  pg.drawText("Your checklist", { x: Lm, y, size: 13, font: P.bold, color: GREEN });
  const prog = `${doneN} of ${all.length} done`;
  pg.drawText(prog, { x: Lm + 120, y: y + 1, size: 10, font: P.bold, color: openN ? ORANGE : GREEN }); y -= 20;
  const groups = CATS.map((c) => [c, items.filter((i) => i.cat === c)]).filter(([, l]) => l.length);
  for (const [c, list] of groups) {
    if (y < 120) { pg = P.doc.addPage([W, H]); y = H - 60; }
    pg.drawText(c, { x: Lm, y, size: 10.5, font: P.bold, color: DARK }); y -= 15;
    for (const it of list) {
      const tail = it.open ? (it.optional ? " (if applicable)" : "") : (it.na ? " – not required" : " – received");
      const ls = wrap(D.clean(it.name + tail), P.font, 10, TW - 18);
      if (y - ls.length * 13 < 70) { pg = P.doc.addPage([W, H]); y = H - 60; }
      const bx = Lm, byy = y - 2, bs = 9;
      if (it.open) pg.drawRectangle({ x: bx, y: byy, width: bs, height: bs, borderColor: ORANGE, borderWidth: 1.2 });
      else if (it.na) pg.drawRectangle({ x: bx, y: byy, width: bs, height: bs, borderColor: rgb(0.75, 0.75, 0.75), borderWidth: 1 });
      else {
        pg.drawRectangle({ x: bx, y: byy, width: bs, height: bs, color: GREEN });
        pg.drawLine({ start: { x: bx + 2, y: byy + 4.6 }, end: { x: bx + 3.9, y: byy + 2.4 }, thickness: 1.4, color: rgb(1, 1, 1) });
        pg.drawLine({ start: { x: bx + 3.9, y: byy + 2.4 }, end: { x: bx + 7.2, y: byy + 7 }, thickness: 1.4, color: rgb(1, 1, 1) });
      }
      ls.forEach((l, i) => {
        pg.drawText(l, { x: Lm + 18, y: y - i * 13, size: 10, font: P.font, color: it.open ? DARK : GREY });
        // not required: line through the wording instead of a tick
        if (it.na) pg.drawLine({ start: { x: Lm + 18, y: y - i * 13 + 3.4 }, end: { x: Lm + 18 + P.font.widthOfTextAtSize(l, 10), y: y - i * 13 + 3.4 }, thickness: 0.8, color: GREY });
      });
      y -= ls.length * 13 + 5;
    }
    y -= 6;
  }
  if (y < 130) { pg = P.doc.addPage([W, H]); y = H - 60; }
  y -= 4;
  pg.drawRectangle({ x: Lm, y: y - 34, width: TW, height: 44, color: rgb(0.957, 0.973, 0.965) });
  let yy = y - 4;
  for (const l of wrap(`Each upload must be under 5 MB – email anything larger to ${ENQUIRIES} quoting ${ref}. Any questions, call ${D.OFFICE_PHONE} or reply to the email this came with.`, P.font, 9.5, TW - 20)) { pg.drawText(l, { x: Lm + 10, y: yy, size: 9.5, font: P.font, color: DARK }); yy -= 12.5; }
  y -= 58;
  para("Complete Civil Engineering", 10.5, P.bold, GREEN, 0);
  for (const p of P.doc.getPages()) p.drawText(`Complete Civil Engineering Ltd · www.completecivils.com · ${ref}`, { x: Lm, y: 28, size: 8, font: P.font, color: GREY });
  return P.doc.save();
}

// ------------------------------------------------------------------ the form
const EXTRA_CSS = `.rfi{border:1px solid var(--l);border-radius:8px;padding:12px 14px;margin-top:12px}.rfi h3{margin:0 0 4px;font-size:16px}
.rfi .g{font-size:14px;color:var(--m);margin:0 0 8px}.chip{display:inline-block;font-size:12px;font-weight:700;border-radius:12px;padding:2px 9px;margin-left:6px;vertical-align:middle}
.chip.got{background:#E6F4EA;color:#1E6B3A}.chip.need{background:#FFF1E0;color:#9A4A00}.have{background:#F4F8F6;border-radius:6px;padding:8px 10px;font-size:14px;margin:6px 0}
.rfi textarea{min-height:60px}.na{font-weight:400;display:flex;gap:8px;align-items:center;margin-top:8px}.na input{accent-color:var(--o);width:18px;height:18px}
.rfi.closed{opacity:.75}.rfi.closed .body{display:none}.rfi.closed.open .body{display:block}.upd{font-size:13px;margin-left:8px}`;

function formHtml(job, token, rfis, D) {
  const jf = job.fields, e = D.esc;
  let draft = {}; try { draft = JSON.parse(jf[RF.draft] || "{}"); } catch {}
  const openN = rfis.filter((r) => r.open).length;
  const cats = CATS.map((c) => [c, rfis.filter((r) => r.cat === c)]).filter(([, l]) => l.length);
  const box = (r) => {
    const have = r.have.length ? `<div class="have"><b>We already have:</b> ${e(r.have.join(" · "))}<br><span class="small">Only add something if it has changed or is missing.</span></div>` : "";
    const prev = !r.open && r.response ? `<div class="have"><b>You told us:</b> ${e(r.response).replace(/\n/g, "<br>")}</div>` : "";
    const input = r.contact
      ? `<div class="two"><div><label>Company</label><input data-c="${r.id}" name="company"></div><div><label>Contact name</label><input data-c="${r.id}" name="name"></div>
<div><label>Phone</label><input data-c="${r.id}" name="phone" type="tel"></div><div><label>Email</label><input data-c="${r.id}" name="email" type="email"></div></div>
<label>Address</label><textarea data-c="${r.id}" name="address" rows="2"></textarea>`
      : `<label for="t_${r.id}">Your answer / notes <span>(optional if you upload a file)</span></label><textarea id="t_${r.id}" data-t="${r.id}" rows="2"></textarea>
<div class="up"><b>Upload files</b> <span class="small">(each under 5 MB)</span><br><input type="file" multiple data-rfi="${r.id}" accept=".pdf,.dwg,.dxf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx"><ul class="files" id="fl_${r.id}"></ul></div>`;
    const na = r.optional && r.open ? `<label class="na"><input type="checkbox" data-na="${r.id}"> Not applicable to this site</label>` : "";
    return `<div class="rfi${r.open ? "" : " closed"}" id="r_${r.id}"><h3>${e(r.name)}${r.optional ? ' <span class="small">(if applicable)</span>' : ""}${r.open ? '<span class="chip need">Needed</span>' : '<span class="chip got">Received</span><a href="#" class="upd" data-open="' + r.id + '">Update</a>'}</h3>
${r.guidance ? `<p class="g">${e(r.guidance)}</p>` : ""}<div class="body">${have}${prev}${input}${na}</div></div>`;
  };
  const init = { items: draft.items || {}, files: draft.files || {}, byName: draft.byName || jf[J.contact] || "" };
  return `<main><form id="f" novalidate>
<div class="card"><p style="margin:0">To design your new network we need the items below. <b>${openN ? `${openN} item${openN === 1 ? " is" : "s are"} still needed.` : "We have everything we need – thank you."}</b></p>
<p class="small" style="margin:8px 0 0">Fill in what you have, then press <b>Save and submit form</b> at the bottom. You don’t need to complete everything in one go.</p></div>
${cats.map(([c, list], i) => `<div class="card"><div class="step"><b>${i + 1}</b><h2>${e(c)}</h2></div>${list.map(box).join("")}</div>`).join("")}
<div class="card"><div class="step"><b>${cats.length + 1}</b><h2>Save and submit</h2></div><div class="two"><div><label for="byName">Your name</label><input id="byName" name="byName"></div></div>
<p class="err" id="err"></p>
<p class="small" style="margin-top:14px"><b>Whatever you’ve filled in will be sent to us when you press the button.</b> We’ll then email you an updated checklist PDF showing what we’ve received and what’s still needed – use the same link on that PDF to add the rest whenever you have it.</p>
<p style="margin-top:12px"><button class="btn" id="go" type="submit">Save and submit form</button></p></div>
</form></main>
<div class="bar" style="display:none"><span class="small" id="saved"></span></div>
<script>
(()=>{const T=${JSON.stringify("/rfi/" + token)},init=${JSON.stringify(init).replace(/</g, "\\u003c")};const F=document.getElementById('f');
let files=init.files||{};
document.getElementById('byName').value=init.byName||'';
for(const [id,it] of Object.entries(init.items||{})){const t=F.querySelector('[data-t="'+id+'"]');if(t&&it.text)t.value=it.text;
 const n=F.querySelector('[data-na="'+id+'"]');if(n)n.checked=!!it.na;
 if(it.c)for(const [k,v] of Object.entries(it.c)){const el=F.querySelector('[data-c="'+id+'"][name="'+k+'"]');if(el)el.value=v}}
document.querySelectorAll('[data-open]').forEach(a=>a.onclick=ev=>{ev.preventDefault();document.getElementById('r_'+a.dataset.open).classList.add('open');a.remove()});
function data(){const items={};F.querySelectorAll('[data-t]').forEach(t=>{(items[t.dataset.t]=items[t.dataset.t]||{}).text=t.value});
 F.querySelectorAll('[data-na]').forEach(n=>{(items[n.dataset.na]=items[n.dataset.na]||{}).na=n.checked});
 F.querySelectorAll('[data-c]').forEach(el=>{const it=(items[el.dataset.c]=items[el.dataset.c]||{});(it.c=it.c||{})[el.name]=el.value});
 return {items,files,byName:document.getElementById('byName').value}}
const saved=document.getElementById('saved');let timer=null;
function dirty(){clearTimeout(timer);saved.textContent='Unsaved changes…';timer=setTimeout(saveNow,2500)}
async function saveNow(){clearTimeout(timer);try{const r=await fetch(T+'/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data())});const d=await r.json();if(!r.ok)throw 0;saved.textContent='Saved '+d.savedAt.slice(12,17)+' – you can close this page and come back to the same link.'}catch(e){saved.textContent='Couldn’t save just now – we’ll try again.'}}
F.addEventListener('input',dirty);F.addEventListener('change',dirty);
function listFiles(id){const ul=document.getElementById('fl_'+id);if(!ul)return;ul.innerHTML='';(files[id]||[]).forEach(n=>{const li=document.createElement('li');li.textContent='✓ '+n;ul.appendChild(li)})}
Object.keys(files).forEach(listFiles);
F.querySelectorAll('input[type=file]').forEach(inp=>inp.addEventListener('change',async()=>{const id=inp.dataset.rfi,ul=document.getElementById('fl_'+id);
 for(const file of inp.files){const li=document.createElement('li');li.textContent='Uploading '+file.name+'…';ul.appendChild(li);
  if(file.size>5e6){li.className='bad';li.textContent=file.name+' is over 5 MB – please email it to ${e(ENQUIRIES)} quoting ${e(jf[J.ref] || "")}.';continue}
  try{const r=await fetch(T+'/file?rfi='+id,{method:'POST',headers:{'content-type':file.type||'application/octet-stream','x-filename':encodeURIComponent(file.name)},body:file});const d=await r.json();
   if(!r.ok)throw new Error(d.message||d.error||'Upload failed');files[id]=(files[id]||[]).concat(d.name);li.textContent='✓ '+d.name;saveNow()}
  catch(e){li.className='bad';li.textContent=file.name+': '+e.message}}inp.value=''}));
const err=document.getElementById('err');
F.addEventListener('submit',async ev=>{ev.preventDefault();err.style.display='none';const show=m=>{err.textContent=m;err.style.display='block';err.scrollIntoView({block:'center',behavior:'smooth'})};
 if(!document.getElementById('byName').value.trim())return show('Please add your name.');
 const btn=document.getElementById('go');btn.disabled=true;btn.textContent='Sending…';
 try{const r=await fetch(T+'/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data())});const d=await r.json();if(!r.ok)throw new Error(d.error||'Something went wrong.');
  document.querySelector('.bar').remove();
  const left=d.left.length?'<p>Still needed: <b>'+d.left.map(x=>x.replace(/[<>&]/g,'')).join(', ')+'</b>. We’ve emailed you an updated checklist – use the link on it to send these when you have them.</p><p><a class="btn" href="'+T+'">Back to the form</a></p>':'<p>That’s everything we need for now – thank you.</p>';
  document.querySelector('main').innerHTML='<div class="card notice"><h2>Thank you – received</h2><p>Sent on '+d.when+': '+d.sent.length+' item'+(d.sent.length===1?'':'s')+'.</p>'+left+'</div>';window.scrollTo(0,0)}
 catch(e){btn.disabled=false;btn.textContent='Save and submit form';show(e.message)}});
})();
</script>`;
}

// ------------------------------------------------------------------ RFI pack sent by hand (admin, used by the Claude Project)
//   POST /admin/rfi-manual  header x-admin-key   body {"jobId":"rec…"}
// For jobs we want to send RFIs to ourselves (e.g. the client never did the online info form).
// Marks the job "Sent manually" FIRST, so the automatic RFI emails never fire for it, then makes sure the job has its
// RFIs (ticks Make RFI List and waits for them), gives it a private form link, marks the client RFIs Requested
// (due in 14 days) and attaches the branded RFI PDF to the job. Returns the PDF and form links. Nothing is emailed.
const MANUAL = "Sent manually";
const MAKE_LIST = "flduxGdcWbJJVXknA";
const R_DUE = "fldD9Oz9zKad60lcr";
export async function handleRfiManual(request, env, url, D) {
  if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return D.json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(b.jobId || "")) return D.json({ ok: false, error: "jobId missing" }, 400);
  const getJob = async () => (await D.at(env, `${T_JOBS}/${b.jobId}?returnFieldsByFieldId=true`));
  let job = await getJob();
  let jf = job.fields;
  const status = (jf[RF.status] && jf[RF.status].name) || jf[RF.status] || "";
  if (["Ready to send", "Sent"].includes(status)) {
    return D.json({ ok: false, error: `This job's RFI form has already gone out automatically (RFI Form Status: ${status}). Use the existing form link / PDF on the job.` }, 409);
  }
  if (!formTypeOf(jf)) {
    return D.json({ ok: false, error: "RFI Form Type is blank: fill in the number of houses / apartments / commercial units on the job first, so the right Domestic / Commercial / Mixed use list is used." }, 400);
  }
  // 1. block the automatic emails before anything else can trigger them
  if (status !== MANUAL) await patchJob(env, job, D, { [RF.status]: MANUAL });
  // 2. RFIs: create them if the job has none yet
  if (!(jf[RF.rfis] || []).length) {
    await patchJob(env, job, D, { [MAKE_LIST]: true });
    for (let i = 0; i < 12 && !(jf[RF.rfis] || []).length; i++) {
      await new Promise((r) => setTimeout(r, 2500));
      job = await getJob(); jf = job.fields;
    }
    if (!(jf[RF.rfis] || []).length) {
      return D.json({ ok: false, error: "The job has no RFIs yet. Make RFI List is ticked – the RFI automation normally adds them within a minute (it skips civils-only and Electrical (subcontract) jobs). Try again shortly." }, 202);
    }
  }
  // 3. private form link
  let token = jf[RF.token];
  if (!token) {
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    token = Array.from(bytes, (x) => abc[x % 64]).join("");
    await patchJob(env, job, D, { [RF.token]: token });
    job = await getJob(); jf = job.fields;
  }
  // 4. client RFIs still "To request" -> Requested, due in 14 days
  const today = new Date(), iso = (d) => d.toISOString().slice(0, 10);
  const due = new Date(today.getTime() + 14 * 86400000);
  const ids = jf[RF.rfis] || [];
  let requested = 0;
  for (let i = 0; i < ids.length; i += 40) {
    const formula = encodeURIComponent(`OR(${ids.slice(i, i + 40).map((x) => `RECORD_ID()='${x}'`).join(",")})`);
    const recs = (await D.at(env, `${T_RFIS}?filterByFormula=${formula}&returnFieldsByFieldId=true`)).records
      .filter((r) => (r.fields[R.by] || "Client") === "Client" && (r.fields[R.status] || "To request") === "To request");
    for (let k = 0; k < recs.length; k += 10) {
      const batch = recs.slice(k, k + 10).map((r) => ({ id: r.id, fields: { [R.status]: "Requested", [R.requested]: iso(today), [R_DUE]: iso(due) } }));
      await D.at(env, T_RFIS, { method: "PATCH", body: JSON.stringify({ records: batch, typecast: true }) });
      requested += batch.length;
    }
  }
  // 5. the branded PDF onto the job
  const link = `${url.origin}/rfi/${token}`;
  const items = await loadRfis(env, job, D, true);
  const pdf = await buildLetterPdf(D, jf, link, items, false);
  const fname = `${jf[J.ref] || "Job"} - Design information (RFI) form.pdf`;
  await D.at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [RF.pdf]: [] } }) });
  await D.upload(env, job.id, RF.pdf, pdf, "application/pdf", fname);
  return D.json({
    ok: true, job: jf[J.ref] || "", site: jf[J.siteName] || "", formType: formTypeOf(jf),
    clientItems: items.length, openItems: items.filter((r) => r.open).length, newlyRequested: requested,
    formLink: link, pdfLink: `${link}/letter`, pdfFileName: fname,
    note: "Nothing was emailed. RFI Form Status is 'Sent manually', so the automatic RFI emails will not fire for this job.",
    clientEmail: jf[J.email] || "",
    ...(jf[J.email] ? {} : { warning: "This job has NO client email. When the client fills in the online form they will NOT get their updated checklist email. Add the client's email to the job (Client Email field) before or straight after sending the pack." }),
  });
}
