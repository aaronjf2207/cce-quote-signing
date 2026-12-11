// Daci LOA: CCE's letter of authority to Daci, signed by Ciaran Feeney, made for each electrical job.
// Called by the Airtable automation "Electrical job → make the Daci LOA":
//   POST /hooks/daci-loa   header x-hook-key: <FOLDER_HOOK_KEY>   body {"jobId":"rec…"}
// Builds the PDF from the job's details (PROJECT REFERENCE = the job's Daci PO Number, e.g. 1051/01) and puts it in the job's "Signed LOA (Daci)" field
// (the SharePoint filing then copies it into the job's Daci Folder). If "Remake Daci LOA" is
// ticked, the old LOA is replaced and the box unticked. Only full Electrical jobs get one –
// not civils-only or "Electrical (subcontract)" jobs (the client handles the DNO there).

import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { LOA_LOGO, CIARAN_SIG } from "./loa-assets.js";

const T_JOBS = "tblpcbvem25wx3v8g";
const T_CLIENTS = "tbluVLYOklvqo4Kri";
const CLIENT_COMPANY = "fldcD1v4AYaZv3FVz";
const F = {
  jobNo: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", status: "fldGS9bMpvlvZ5YZo",
  site: "fldtozBG6lJjNFfaY", address: "fldlN0SKtPTpabHWG", postcode: "fldwm9nHyMOKOQVMw",
  clientName: "fldb47KffZTnOQWhZ", client: "fld9G8mJDnOSGICK9", dno: "fldZqBs353l5ij522",
  services: "fldLHjEq7DYE0M69f", po: "fldSNjPsqvLjU73zA", loa: "fldCswIXvZS5Bvyvk", remake: "fldUv97PpdT5IjAKn",
};

const COMPANY = "Complete Civil Engineer Ltd"; // as registered at Companies House
const COMPANY_NO = "06845428";
const ADDRESS = ["71 Wenta Business Centre", "Colne Way", "Watford", "WD24 7ND"];
const SIGNER = { name: "Ciaran Feeney", title: "Director" };
const DNO_SHORT = {
  "UK Power Networks": "UKPN", "SSEN": "SSEN", "National Grid Electricity Distribution": "NGED",
  "SP Energy Networks": "SPEN", "Northern Powergrid": "Northern Powergrid", "Electricity North West": "ENWL",
};

const name = (v) => (v && typeof v === "object" ? v.name : v) || "";
const b64bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function handleDaciLoa(request, env, { at, upload, json }) {
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const { jobId } = await request.json().catch(() => ({}));
  if (!/^rec[A-Za-z0-9]{14}$/.test(String(jobId || ""))) return json({ error: "jobId needed" }, 400);

  const job = await at(env, `${T_JOBS}/${jobId}?returnFieldsByFieldId=true`);
  const f = job.fields;
  const remake = !!f[F.remake];
  const untick = () => (remake ? at(env, `${T_JOBS}/${jobId}`, { method: "PATCH", body: JSON.stringify({ fields: { [F.remake]: false } }) }) : null);

  const services = (f[F.services] || []).map(name);
  if (!services.includes("Electrical")) { await untick(); return json({ ok: true, skipped: "Not a full Electrical job (civils-only or subcontract) – no Daci LOA" }); }
  if ((f[F.loa] || []).length && !remake) return json({ ok: true, skipped: "Job already has a Daci LOA – tick Remake Daci LOA to replace it" });

  // job details for the letter
  let customer = "";
  const clientId = (f[F.client] || [])[0];
  if (clientId) {
    const c = await at(env, `${T_CLIENTS}/${clientId}?returnFieldsByFieldId=true`).catch(() => null);
    customer = String((c && c.fields[CLIENT_COMPANY]) || "").trim();
  }
  if (!customer) customer = String(f[F.clientName] || "").trim();
  const ref = String(f[F.po] || "").trim(); // the Daci PO for this job, e.g. 1051/01
  const site = siteLine(f);
  const missing = [!customer && "client", !ref && "Daci PO number", !site && "site address"].filter(Boolean);
  if (missing.length) { await untick(); return json({ ok: false, error: `Can't make the Daci LOA yet – missing ${missing.join(", ")}` }, 422); }

  const pdf = await buildDaciLoa({ customer, ref, site, dno: DNO_SHORT[name(f[F.dno])] || "" });
  const filename = `LOA CCE - DACI ${clean(String(f[F.site] || site)).toUpperCase()}.pdf`.slice(0, 150);
  if (remake) await at(env, `${T_JOBS}/${jobId}`, { method: "PATCH", body: JSON.stringify({ fields: { [F.loa]: [] } }) });
  await upload(env, jobId, F.loa, pdf, "application/pdf", filename);
  await untick();
  return json({ ok: true, filename, customer, ref, site, replaced: remake });
}

const clean = (s) => s.replace(/[^\w .,&()'-]/g, " ").replace(/\s+/g, " ").trim();

// "1H & 1G Parsifal Road, London NW6 2QT" – the site address on one line, with the postcode.
function siteLine(f) {
  const addr = String(f[F.address] || "").split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean).join(", ");
  const pc = String(f[F.postcode] || "").trim().toUpperCase();
  const base = addr || String(f[F.site] || "").trim();
  if (!base) return "";
  if (!pc || base.toUpperCase().replace(/\s/g, "").includes(pc.replace(/\s/g, ""))) return base;
  return `${base} ${pc}`;
}

const ukShortDate = () => new Date().toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "2-digit", year: "2-digit" });

export async function buildDaciLoa({ customer, ref, site, dno, date }) {
  const doc = await PDFDocument.create();
  doc.setTitle(`Letter of Authority – Daci – ${site}`);
  doc.setAuthor(COMPANY);
  const page = doc.addPage([595.28, 841.89]); // A4
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const logo = await doc.embedPng(b64bytes(LOA_LOGO));
  const sig = await doc.embedPng(b64bytes(CIARAN_SIG));
  const ink = rgb(0.1, 0.1, 0.1);
  const L = 72, R = 595.28 - 72, W = R - L, size = 11, lh = 15;

  page.drawText("LOA", { x: (595.28 - font.widthOfTextAtSize("LOA", 11)) / 2, y: 841.89 - 40, size: 11, font, color: ink });

  const lw = 210, lhh = lw * logo.height / logo.width;
  const top = 841.89 - 72;
  page.drawImage(logo, { x: R - lw, y: top - lhh + 6, width: lw, height: lhh });

  let y = top - 4;
  const line = (t, opts = {}) => { page.drawText(t, { x: L, y, size, font, color: ink, ...opts }); y -= lh; };
  for (const t of [COMPANY, ...ADDRESS, date || ukShortDate()]) line(t);
  y -= lh;
  line("To whom it may concern");
  y -= lh;

  const field = (label, value) => {
    page.drawText(label, { x: L, y, size, font: bold, color: ink });
    const x0 = L + bold.widthOfTextAtSize(label + " ", size);
    const lines = wrap(value, font, size, R - x0);
    lines.forEach((t, i) => { page.drawText(t, { x: x0, y, size, font, color: ink }); if (i < lines.length - 1) y -= lh; });
    y -= lh;
  };
  line(COMPANY.toUpperCase(), { font: bold });
  field("CONNECTING CUSTOMER:", customer);
  field("PROJECT REFERENCE:", ref);
  field("SITE ADDRESS:", site);
  y -= lh;

  const to = dno || "the Distribution Network Operator (DNO)";
  const paras = [
    `I, ${SIGNER.name}, a DIRECTOR OF ${COMPANY}, a company registered in England, with Company Number ${COMPANY_NO}, hereby give authority to DACI to act on our behalf for the self-approval design and to submit any relevant documentation to ${to} on our behalf in relation to the above project to make an application to the electricity distributor for an electricity connection design at the site address.`,
    "This authorisation will remain in effect unless terminated, or the Connecting Customer becomes the landowner.",
  ];
  for (const p of paras) { for (const t of wrap(p, font, size, W)) line(t); y -= lh; }
  y += lh;
  line("Yours faithfully,");

  const sw = 80, sh = sw * sig.height / sig.width;
  page.drawImage(sig, { x: L - 2, y: y - sh + 8, width: sw, height: sh });
  y -= sh + 4;
  for (const t of [SIGNER.name, SIGNER.title, COMPANY]) line(t);

  return doc.save();
}

function wrap(text, font, size, width) {
  const out = []; let cur = "";
  for (const w of String(text).split(/\s+/)) {
    const t = cur ? cur + " " + w : w;
    if (font.widthOfTextAtSize(t, size) > width && cur) { out.push(cur); cur = w; } else cur = t;
  }
  if (cur) out.push(cur);
  return out;
}
