// Money alerts emailed by the signing server (internal only – never to suppliers or clients).
//
//  1. PO overspend: every 10 minutes, any PO whose supplier invoices (net, ex VAT) add up to more than the
//     PO value, and that hasn't been flagged yet (Overspend Alerted empty), is emailed to OVERSPEND_TO.
//     The PO then gets Overspend Alerted = today so it's only emailed once. Clear that date to re-arm it.
//  2. Weekly supplier statement: Monday 7am (London), what we owe each supplier – unpaid expenses grouped
//     by supplier, oldest first, overdue ones flagged – emailed to WEEKLY_TO.
//
//   POST /admin/supplier-weekly  x-admin-key  {"send":true,"to":"aaron@…"}  -> preview HTML, or send it to "to"
import { sendMail } from "./digest.js";

const T_PO = "tblHAoDkbbmQEKhBI", T_EXP = "tblyE5c3A2G2Q5ocI";
const OVERSPEND_TO = ["aaron@completecivils.com"];
const WEEKLY_TO = ["aaron@completecivils.com", "ciaran@completecivils.com"];
const AT_URL = "https://airtable.com/appHo9L8pJ43Eivy7";
const P = { no: "fldnRazlP72FUZVTo", status: "fldoJQi5oECwgVCC5", value: "fldO8udUJcH2TnOUX", billed: "fldTmSKCUOu8rL4iL",
  what: "fldhjIXBbKT93fhFB", reqBy: "fldBifOBF40kcvj26", jobRef: "fld02MCUWbMnCCpVa", supName: "fldyX63m1iCv5xkIt",
  alerted: "fldayWAHKHTbjqCSu", exps: "fldg46OWxIQ00xp34" };
const E = { desc: "fldUSPz0lsQ0PQjsg", date: "fldgCfdTBJrBAHxhf", invNo: "fldUD3nnKZgBhZnad", net: "fldH5Kwz2iVbuFwm1",
  total: "fldF3mhghTh0H9RaW", pay: "fldRrJAoX89qSLZR1", due: "fldniZpRWVjyj8wad", review: "fldumlfilsqsGHp9q",
  jobRef: "fldG9M3umv1tPDCAG", supName: "fldVcglIM2gOgBbHL", sup: "fldhrloOQOicd4JJd", po: "fldu52ipOCMqUt4Ld" };

const gbp = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
const money = (n) => gbp.format(Number(n) || 0);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const txt = (v) => Array.isArray(v) ? v.filter((x) => x != null && x !== "").map((x) => (typeof x === "object" ? x.name || "" : x)).join(", ") : v && typeof v === "object" ? v.name || "" : String(v ?? "");
const num = (v) => Array.isArray(v) ? v.reduce((a, b) => a + (Number(b) || 0), 0) : Number(v) || 0;
const sel = (v) => (v && typeof v === "object" ? v.name : v) || "";
const londonNow = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: p.weekday };
};
const niceDate = (iso) => iso ? new Date(String(iso).slice(0, 10) + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "";

async function listAll(at, env, table, fields) {
  const out = []; let offset = "";
  const q = fields.map((f) => `fields%5B%5D=${f}`).join("&");
  do {
    const d = await at(env, `${table}?returnFieldsByFieldId=true&pageSize=100&${q}${offset ? `&offset=${offset}` : ""}`);
    out.push(...d.records); offset = d.offset || "";
  } while (offset);
  return out;
}

const shell = (title, body) => `<!doctype html><html><body style="margin:0;background:#f4f5f4;font-family:Arial,Helvetica,sans-serif;color:#2b2b2b">
<div style="max-width:720px;margin:0 auto;padding:24px">
<div style="background:#498b71;color:#fff;padding:18px 22px;border-radius:8px 8px 0 0"><div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.85">Complete Civil Engineering</div><div style="font-size:22px;font-weight:bold;margin-top:4px">${esc(title)}</div></div>
<div style="background:#fff;padding:20px 22px;border-radius:0 0 8px 8px;border-top:3px solid #e87600">${body}</div>
<p style="font-size:12px;color:#777;margin:14px 4px">Sent automatically by the CCE job system. Internal only.</p></div></body></html>`;
const th = (s, right) => `<th style="text-align:${right ? "right" : "left"};font-size:12px;color:#6b6b6b;font-weight:normal;padding:6px 8px;border-bottom:1px solid #ddd">${s}</th>`;
const td = (s, right, extra = "") => `<td style="text-align:${right ? "right" : "left"};font-size:14px;padding:7px 8px;border-bottom:1px solid #eee;vertical-align:top;${extra}">${s}</td>`;

// ------------------------------------------------------------------ 1. PO overspend
export async function runOverspendCheck(env, D) {
  if (env.OVERSPEND_OFF === "1") return { skipped: true };
  const pos = await listAll(D.at, env, T_PO, Object.values(P));
  const over = pos.filter((r) => {
    const f = r.fields, value = num(f[P.value]), billed = num(f[P.billed]);
    return !f[P.alerted] && value > 0 && billed - value > 0.005 && !["Cancelled", "Rejected"].includes(sel(f[P.status]));
  });
  if (!over.length) return { alerted: 0 };
  const exIds = over.flatMap((r) => r.fields[P.exps] || []);
  const exById = {};
  for (let i = 0; i < exIds.length; i += 40) {
    const f = encodeURIComponent(`OR(${exIds.slice(i, i + 40).map((id) => `RECORD_ID()='${id}'`).join(",")})`);
    const q = [E.desc, E.date, E.invNo, E.net, E.supName].map((x) => `fields%5B%5D=${x}`).join("&");
    const d = await D.at(env, `${T_EXP}?returnFieldsByFieldId=true&filterByFormula=${f}&${q}`);
    for (const r of d.records) exById[r.id] = r.fields;
  }
  const today = londonNow().iso;
  for (const r of over) {
    const f = r.fields, value = num(f[P.value]), billed = num(f[P.billed]);
    const lines = (f[P.exps] || []).map((id) => exById[id]).filter(Boolean).sort((a, b) => String(a[E.date] || "").localeCompare(String(b[E.date] || "")));
    const body = `<p style="font-size:15px;margin:0 0 14px">Supplier invoices against <b>PO ${esc(txt(f[P.no]))}</b> have gone over the PO value.</p>
<table style="border-collapse:collapse;width:100%;margin-bottom:16px">
<tr>${td("PO value (ex VAT)")}${td(money(value), true)}</tr>
<tr>${td("Invoiced so far (ex VAT)")}${td(money(billed), true)}</tr>
<tr>${td("<b>Over by</b>")}${td(`<b style="color:#b3261e">${money(billed - value)}</b>`, true)}</tr>
<tr>${td("Job")}${td(esc(txt(f[P.jobRef])) || "–", true)}</tr>
<tr>${td("Supplier")}${td(esc(txt(f[P.supName])) || "–", true)}</tr>
<tr>${td("What for")}${td(esc(txt(f[P.what])) || "–", true)}</tr>
<tr>${td("Requested by")}${td(esc(txt(f[P.reqBy])) || "–", true)}</tr></table>
${lines.length ? `<p style="font-size:13px;color:#6b6b6b;margin:0 0 4px">Invoices against this PO</p><table style="border-collapse:collapse;width:100%"><tr>${th("Date")}${th("Invoice")}${th("What")}${th("Net", true)}</tr>
${lines.map((x) => `<tr>${td(niceDate(x[E.date]))}${td(esc(txt(x[E.invNo])) || "–")}${td(esc(txt(x[E.desc])))}${td(money(num(x[E.net])), true)}</tr>`).join("")}</table>` : ""}
<p style="font-size:14px;margin:18px 0 0">Either raise the PO value, or leave it as a known overspend. <a href="${AT_URL}/${T_PO}/${r.id}" style="color:#498b71">Open the PO in Airtable</a></p>
<p style="font-size:12px;color:#777;margin:10px 0 0">You won't be emailed about this PO again unless its Overspend Alerted date is cleared.</p>`;
    for (const to of OVERSPEND_TO) await sendMail(env, to, to, `PO ${txt(f[P.no])} is over budget by ${money(billed - value)}`, shell("PO over budget", body), "CCE Job System");
    await D.at(env, `${T_PO}/${r.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [P.alerted]: today } }) });
  }
  return { alerted: over.length };
}

// ------------------------------------------------------------------ 2. Weekly supplier statement
export async function buildSupplierWeekly(env, D) {
  const ex = await listAll(D.at, env, T_EXP, Object.values(E));
  const today = londonNow().iso;
  const unpaid = ex.filter((r) => sel(r.fields[E.pay]) === "Unpaid" && sel(r.fields[E.review]) !== "Rejected");
  const bySup = {};
  for (const r of unpaid) {
    const name = txt(r.fields[E.supName]) || "No supplier set";
    (bySup[name] ||= []).push(r.fields);
  }
  const groups = Object.entries(bySup).map(([name, rows]) => {
    rows.sort((a, b) => String(a[E.date] || "").localeCompare(String(b[E.date] || "")));
    const owed = rows.reduce((s, x) => s + num(x[E.total]), 0);
    const overdue = rows.filter((x) => x[E.due] && String(x[E.due]).slice(0, 10) < today);
    return { name, rows, owed, overdueAmt: overdue.reduce((s, x) => s + num(x[E.total]), 0), overdueN: overdue.length };
  }).sort((a, b) => b.overdueAmt - a.overdueAmt || b.owed - a.owed);
  const total = groups.reduce((s, g) => s + g.owed, 0), totalOver = groups.reduce((s, g) => s + g.overdueAmt, 0);
  const summary = `<table style="border-collapse:collapse;width:100%;margin-bottom:8px"><tr>${th("Supplier")}${th("Invoices", true)}${th("Overdue", true)}${th("We owe", true)}</tr>
${groups.map((g) => `<tr>${td(esc(g.name))}${td(g.rows.length, true)}${td(g.overdueAmt ? `<span style="color:#b3261e;font-weight:bold">${money(g.overdueAmt)}</span>` : "–", true)}${td(`<b>${money(g.owed)}</b>`, true)}</tr>`).join("")}
<tr>${td("<b>Total</b>")}${td(unpaid.length, true)}${td(totalOver ? `<b style="color:#b3261e">${money(totalOver)}</b>` : "–", true)}${td(`<b>${money(total)}</b>`, true)}</tr></table>`;
  const detail = groups.map((g) => `<h3 style="font-size:16px;margin:26px 0 6px">${esc(g.name)} <span style="font-weight:normal;color:#6b6b6b">· ${money(g.owed)}</span></h3>
<table style="border-collapse:collapse;width:100%"><tr>${th("Date")}${th("Invoice")}${th("Job / what")}${th("Due")}${th("Gross", true)}</tr>
${g.rows.map((x) => { const due = x[E.due] ? String(x[E.due]).slice(0, 10) : "", late = due && due < today;
    return `<tr>${td(niceDate(x[E.date]))}${td(esc(txt(x[E.invNo])) || "–")}${td(esc([txt(x[E.jobRef]), txt(x[E.desc])].filter(Boolean).join(" · ")))}${td(due ? (late ? `<span style="color:#b3261e;font-weight:bold">Overdue · ${niceDate(due)}</span>` : niceDate(due)) : "–")}${td(money(num(x[E.total])), true)}</tr>`; }).join("")}</table>`).join("");
  const body = unpaid.length
    ? `<p style="font-size:15px;margin:0 0 14px">We owe <b>${money(total)}</b> across ${groups.length} supplier${groups.length === 1 ? "" : "s"}${totalOver ? `, of which <b style="color:#b3261e">${money(totalOver)}</b> is overdue` : ""}.</p>${summary}${detail}
<p style="font-size:14px;margin:22px 0 0">When you pay, press <b>Mark paid</b> on the supplier's page in the CCE Job System so it drops off this list.</p>`
    : `<p style="font-size:15px;margin:0">Nothing unpaid – every supplier invoice is marked as paid.</p>`;
  return { html: shell(`Supplier statement – w/c ${niceDate(today)}`, body), total, totalOver, suppliers: groups.length, invoices: unpaid.length };
}
export async function runSupplierWeekly(env, D, to = WEEKLY_TO) {
  if (env.SUPPLIER_WEEKLY_OFF === "1") return { skipped: true };
  const w = await buildSupplierWeekly(env, D);
  const subj = `Supplier statement: we owe ${money(w.total)}${w.totalOver ? ` (${money(w.totalOver)} overdue)` : ""}`;
  for (const addr of to) await sendMail(env, addr, addr, subj, w.html, "CCE Job System");
  return { sent: to, total: w.total, overdue: w.totalOver, suppliers: w.suppliers, invoices: w.invoices };
}
// called by the 10-minute schedule: Monday 7:00–7:09 London
export function weeklyDue() { const n = londonNow(); return n.weekday === "Mon" && n.hour === 7 && n.minute < 10; }

export async function handleSupplierWeeklyAdmin(request, env, D) {
  if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
  if (!env.ADMIN_KEY || request.headers.get("x-admin-key") !== env.ADMIN_KEY) return D.json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  if (b.send) return D.json({ ok: true, ...(await runSupplierWeekly(env, D, [b.to || "aaron@completecivils.com"])) });
  const w = await buildSupplierWeekly(env, D);
  return D.json({ ok: true, ...w });
}
