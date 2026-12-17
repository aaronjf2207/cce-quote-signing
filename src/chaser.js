// Automatic info-form chasers, sent from Phil's mailbox.
//
// A job whose client hasn't returned the information form gets:
//   chaser 1 – 3 days after we last contacted them (form sent, or any email to them from Phil / enquiries@)
//   chaser 2 – 7 days after that (10 days in all)
// Then it stops; the daily summary to the team lists who still hasn't replied so someone can call.
//
// Skipped when: form submitted, job past Quoting, no client email, "Auto Chase Off" ticked, or the client has
// emailed Phil / enquiries@ since the form went out (someone is already talking to them).
// Each email attaches the branded information request PDF (/info/<token>/letter) and links the form.
//
// Nothing is sent without approval: at 08:00 on weekdays Phil (and the 'Info form chase alert' addresses) get an email
// listing today's chasers with a Review and send button → /chasers/approve page (signed, valid that day only) where
// they untick anyone to skip, or stop a job for good, and press Send.
// The 8am email only goes out when CHASERS_ON is "1" (Cloudflare variable) – see CHASERS_DEFAULT.
// GET/POST /admin/chaser-preview shows exactly what would go out (admin key typed in the page), sends nothing.

import { googleToken, SCOPE_READ, PEOPLE, gmailBatch } from "./digest.js";

const CHASERS_DEFAULT = "1"; // on (17 Dec 2026). Set CHASERS_ON=0 in Cloudflare to stop the 8am emails.
const T_JOBS = "tblpcbvem25wx3v8g";
const T_SETTINGS = "tblGVuqzFF78VD1OJ";
const J = {
  ref: "fldbSPIRpxSsyDiMh", status: "fldGS9bMpvlvZ5YZo", contact: "fldUn4GtyaTHt16a1", email: "fldxRPvUCMVPhDY43",
  company: "fldb47KffZTnOQWhZ", site: "fldtozBG6lJjNFfaY", address: "fldlN0SKtPTpabHWG", services: "fldLHjEq7DYE0M69f",
  source: "fldFwFkiijGtvTguo", token: "fldCNYCSazbSBVWkF", infoStatus: "fldl8EMPkYlBuQF9s", infoChanged: "fldxvUWx2inHIcvJA",
  notes: "fldORtqo0k2OWFdBb", c1: "fldFMBCGlECC4CQ5A", c2: "fldFAFMqKhFf4Y3D3", off: "fldHXSBsSDY7JmEuW", projName: "fldpU9Bzd5OLHQnm4",
};
const BASE = "https://quote-signing.completecivils.workers.dev";
const SHARED = "enquiries" + "@completecivils.com";
const BCC = [SHARED, "aaron" + "@completecivils.com"].join(", ");
const DAY = 86400000;
const FIRST_AFTER = 3, SECOND_AFTER = 7, STILL_NOTHING_AFTER = 5;

export const chasersOn = (env) => String(env.CHASERS_ON ?? CHASERS_DEFAULT) === "1";
const sel = (v) => (v && typeof v === "object" ? v.name : v) || "";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ff = (s) => encodeURIComponent(s);
const ukDate = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/London" });
const phil = () => PEOPLE.find((p) => p.name === "Phil");

// ------------------------------------------------------------------ wording
export function firstName(contact) {
  const w = String(contact || "").trim().split(/\s+/)[0] || "";
  return /^[A-Za-z][A-Za-z'’-]+$/.test(w) ? w[0].toUpperCase() + w.slice(1) : "";
}
// Returns the project with its article, e.g. "the Vicarage Lane development in Epping" or "your project".
export function projectPhrase(f) {
  const own = String(f[J.projName] || "").trim();
  if (own) return /^(the|your|our)\s/i.test(own) ? own : `the ${own}`;
  let site = String(f[J.site] || "").trim().replace(/^the\s+/i, "");
  if (!site || /^various/i.test(site)) return "your project";
  site = site.replace(/^site in\s+/i, "");
  const m = site.match(/^(.+?),\s*([A-Z][A-Za-z' -]+)$/); // "Vicarage Lane, Epping" – last part a place name (no digits)
  if (m && !/\d/.test(m[2])) return `the ${m[1]} development in ${m[2]}`;
  return `the ${site} development`;
}
export function servicesPhrase(f) {
  const s = (f[J.services] || []).map(sel);
  if (!s.length || s.some((x) => /electric/i.test(x))) return "electrical infrastructure services";
  return "civils and drainage services";
}
const SIG = `<p style="margin:16px 0 0">Many thanks,</p>
<p style="margin:8px 0 0"><b>Phil D'Souza</b><br>Operations Director<br>Complete Civil Engineer Ltd<br>01923 604781 · <a href="https://www.completecivils.com">www.completecivils.com</a></p>`;

export function chaserEmail(f, stage) {
  const name = firstName(f[J.contact]);
  const hi = `Good morning${name ? ` ${esc(name)}` : ""},`;
  const proj = esc(projectPhrase(f)), svc = esc(servicesPhrase(f));
  const glenigan = sel(f[J.source]) === "Glenigan";
  const thanks = glenigan
    ? `Thank you again for letting us know you were interested in our ${svc} for ${proj}.`
    : `Thank you again for your enquiry about our ${svc} for ${proj}.`;
  const P = (t) => `<p style="margin:0 0 12px">${t}</p>`;
  const style = `font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222;max-width:640px`;
  if (stage === 1) {
    return {
      subject: `Your enquiry form – ${String(f[J.site] || f[J.ref] || "").trim()}`,
      html: `<div style="${style}">${P(hi)}${P(`I hope you're well. ${thanks}`)}
${P("I'm following up on the enquiry form we sent you, as we haven't received it back yet. I know these forms can look like a lot, and at this stage you may not have all the details to hand. Please don't worry about completing every section. Whatever you can share now will help us start working on an accurate quote, and we can fill in any gaps together later.")}
${P("To make it as easy as possible, please choose whichever option suits you best:")}
<ul style="margin:0 0 12px;padding-left:20px">
<li style="margin-bottom:6px"><b>Complete the form:</b> I've attached it again to this email. Just open the PDF and tap <b>Complete the form online</b> – fill in what you can and click <b>Send to Complete Civil Engineering</b>, which will email it back to me.</li>
<li style="margin-bottom:6px"><b>Send what you already have:</b> drawings, a site layout, expected power requirements or a rough programme are all helpful, in any format.</li>
<li style="margin-bottom:6px"><b>Have a quick call:</b> if you'd rather talk it through, let me know a time that suits you and I'll give you a call.</li>
<li style="margin-bottom:6px"><b>Meet on site:</b> once we have a little more information, I'm happy to arrange a site visit at a time that works for you.</li>
</ul>
${P("Just reply to this email with your preference and I'll take it from there.")}${P("I look forward to hearing from you.")}${SIG}</div>`,
    };
  }
  return {
    subject: `Following up – ${String(f[J.site] || f[J.ref] || "").trim()}`,
    html: `<div style="${style}">${P(hi)}
${P(`I hope you're well. I just wanted to check in once more about ${proj}. We'd still be glad to help with your ${svc}, and we haven't yet received the enquiry form back.`)}
${P(`If it's easier, simply reply with whatever you have (drawings, a site layout or rough power requirements) or let me know a good time for a quick call, and I'll take it from there. I've attached the form to this email again – just open the PDF and tap <b>Complete the form online</b> to fill in whatever you have.`)}
${P("If the project has moved on or the timing isn't right, just let me know and I won't keep chasing.")}${SIG}</div>`,
  };
}

// ------------------------------------------------------------------ Gmail look-ups (batched: a handful of calls per mailbox,
// because one Cloudflare run can only make a limited number of outside calls)
// Returns Map(clientEmail -> {lastOut, lastIn}) across Phil's and the shared mailbox.
async function contactHistoryAll(env, emails, sinceMs) {
  const list = [...new Set(emails.map((e) => String(e || "").toLowerCase()).filter((e) => e.includes("@")))];
  const out = new Map(list.map((e) => [e, { lastOut: 0, lastIn: 0 }]));
  if (!list.length) return out;
  const after = Math.floor(sinceMs / 1000);
  const or = `{${list.join(" ")}}`;
  for (const box of [phil().email, SHARED]) {
    const token = await googleToken(env, box, SCOPE_READ);
    const listIds = async (q) => {
      const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=100&q=${ff(q)}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) throw new Error(`Gmail ${box} search failed (${r.status})`);
      return ((await r.json()).messages || []).map((m) => m.id);
    };
    const meta = async (ids, header) => gmailBatch(token, ids.map((id) => `/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=${header}`));
    const hv = (m, n) => (((m.payload?.headers || []).find((h) => h.name.toLowerCase() === n.toLowerCase()) || {}).value || "").toLowerCase();
    for (const m of await meta(await listIds(`from:${or} after:${after}`), "From")) {
      const t = Number(m.internalDate) || 0, from = hv(m, "From");
      for (const e of list) if (from.includes(e)) { const x = out.get(e); x.lastIn = Math.max(x.lastIn, t); }
    }
    for (const m of await meta(await listIds(`in:sent to:${or} after:${after}`), "To")) {
      const t = Number(m.internalDate) || 0, to = hv(m, "To");
      for (const e of list) if (to.includes(e)) { const x = out.get(e); x.lastOut = Math.max(x.lastOut, t); }
    }
  }
  return out;
}

// ------------------------------------------------------------------ the plan
async function candidates(at, env) {
  const f = `AND(OR({Info Form Status}='Sent',{Info Form Status}='Started'),OR({Status}='Enquiry',{Status}='Quoting'),{Client Email}!='',{Info Form Token}!='',NOT({Auto Chase Off}),{Chaser 2 Sent}='')`;
  const out = []; let offset;
  do {
    const qs = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100", filterByFormula: f });
    if (offset) qs.set("offset", offset);
    const d = await at(env, `${T_JOBS}?${qs}`);
    out.push(...d.records); offset = d.offset;
  } while (offset);
  return out;
}

// Works out, for every open form, whether a chaser is due today. checkMail=false skips the Gmail look-ups (preview only).
export async function buildPlan(env, D, { checkMail = true, now = Date.now() } = {}) {
  const jobs = await candidates(D.at, env);
  const plan = [];
  let hist = new Map(), mailErr = "";
  if (checkMail && jobs.length) {
    const since = Math.min(...jobs.map((r) => Date.parse(r.fields[J.infoChanged] || "") || now - 60 * DAY));
    try { hist = await contactHistoryAll(env, jobs.map((r) => r.fields[J.email]), since); } catch (e) { mailErr = String(e.message || e); }
  }
  for (const r of jobs) {
    const f = r.fields;
    const sentAt = Date.parse(f[J.infoChanged] || "") || 0;
    const c1 = Date.parse(f[J.c1] || "") || 0;
    const h = hist.get(String(f[J.email] || "").toLowerCase()) || { lastOut: 0, lastIn: 0 };
    const lastOut = h.lastOut, lastIn = h.lastIn;
    const e = { id: r.id, ref: f[J.ref], contact: f[J.contact] || "", email: f[J.email], company: f[J.company] || "", site: f[J.site] || "", f, stage: 0, reason: "", due: 0 };
    if (mailErr) { e.reason = `Couldn't check Phil's / enquiries@ email (${mailErr}) – not chased`; plan.push(e); continue; }
    if (lastIn && lastIn > sentAt) { e.reason = `Client emailed us ${ukDate(lastIn)} – not chased`; e.repliedAt = lastIn; plan.push(e); continue; }
    if (!c1) {
      const base = Math.max(sentAt, lastOut);
      e.due = base + FIRST_AFTER * DAY;
      if (now >= e.due) e.stage = 1; else e.reason = `First chaser due ${ukDate(e.due)}`;
    } else {
      const base = Math.max(c1, lastOut);
      e.due = base + SECOND_AFTER * DAY;
      if (now >= e.due) e.stage = 2; else e.reason = `Second chaser due ${ukDate(e.due)}`;
    }
    plan.push(e);
  }
  return plan.sort((a, b) => String(a.ref).localeCompare(String(b.ref)));
}

// ------------------------------------------------------------------ sending
function b64(bytes) { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); }
const b64uStr = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const sendTokens = new Map();
async function sendWithPdf(env, from, fromName, to, bcc, subject, html, pdf, pdfName) {
  if (!sendTokens.has(from)) sendTokens.set(from, await googleToken(env, from, "https://www.googleapis.com/auth/gmail.send"));
  const token = sendTokens.get(from);
  const boundary = "cce" + crypto.randomUUID().replace(/-/g, "");
  const enc = (s) => `=?UTF-8?B?${btoa(unescape(encodeURIComponent(s)))}?=`;
  const parts = [`From: ${enc(fromName)} <${from}>`, `To: ${to}`, ...(bcc ? [`Bcc: ${bcc}`] : []), `Subject: ${enc(subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
    `--${boundary}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", btoa(unescape(encodeURIComponent(html))).replace(/(.{76})/g, "$1\r\n")];
  if (pdf) parts.push(`--${boundary}`, `Content-Type: application/pdf; name="${pdfName}"`, `Content-Disposition: attachment; filename="${pdfName}"`, "Content-Transfer-Encoding: base64", "", b64(pdf).replace(/(.{76})/g, "$1\r\n"));
  parts.push(`--${boundary}--`, "");
  // raw upload: the message goes as-is, no second base64 pass over the whole thing (keeps CPU low)
  const r = await fetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "message/rfc822" }, body: parts.join("\r\n") });
  if (!r.ok) throw new Error(`Sending failed (${r.status}): ${(await r.text()).slice(0, 200)}`);
}
async function requestPdf(env, token) {
  const req = new Request(`${BASE}/info/${token}/letter`);
  const r = env.SELF ? await env.SELF.fetch(req) : await fetch(req);
  if (!r.ok || !String(r.headers.get("content-type") || "").includes("pdf")) throw new Error(`couldn't make the form PDF (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}
async function settingEmails(at, env, key) {
  const d = await at(env, `${T_SETTINGS}?returnFieldsByFieldId=true&maxRecords=1&filterByFormula=${ff(`{Setting}='${key}'`)}`).catch(() => ({ records: [] }));
  return String(d.records[0]?.fields?.fldgHqhlSYjGcS02h || "").split(/[,;\s]+/).filter((x) => x.includes("@"));
}

// Sends the chasers that were approved (ids), only if each is still due right now.
export async function runChasers(env, D, { approved = [], stop = [], by = "" } = {}) { // keep each call to ~6 chasers (Cloudflare call limits)
  const { at } = D;
  for (const id of stop) await at(env, `${T_JOBS}/${id}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.off]: true } }) }).catch(() => {});
  const plan = await buildPlan(env, D);
  const ok = new Set(approved);
  const sent = [], failed = [];
  for (const e of plan.filter((x) => x.stage && ok.has(x.id) && !stop.includes(x.id)).slice(0, 30)) {
    try {
      const m = chaserEmail(e.f, e.stage);
      const pdf = await requestPdf(env, e.f[J.token]);
      await sendWithPdf(env, phil().email, "Phil D'Souza", e.email, BCC, m.subject, m.html, pdf, `${e.ref} - Information request.pdf`);
      const when = new Date().toISOString();
      const note = `${ukDate(Date.now())}: chaser ${e.stage} emailed to ${e.contact || e.email} from Phil${by ? ` (approved by ${by})` : ""}`;
      await at(env, `${T_JOBS}/${e.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [e.stage === 1 ? J.c1 : J.c2]: when, [J.notes]: [String(e.f[J.notes] || "").trim(), note].filter(Boolean).join("\n") } }) });
      sent.push(e);
    } catch (err) { failed.push({ ...e, error: String(err.message || err) }); }
  }
  return { ok: true, sent, failed };
}
async function sendSummary(env, D, sent, failed, by) {
  if (!sent.length && !failed.length) return;
  const to = await settingEmails(D.at, env, "Info form chase alert");
  const li = (x, extra) => `<li><b>${esc(x.ref)}</b> ${esc(x.site)} – ${esc(x.contact || x.email)}${x.company ? `, ${esc(x.company)}` : ""}${extra ? ` <span style="color:#666">(${esc(extra)})</span>` : ""}</li>`;
  const sec = (t, arr, fn) => arr.length ? `<h3 style="margin:16px 0 6px">${t} (${arr.length})</h3><ul style="margin:0;padding-left:18px">${arr.map(fn).join("")}</ul>` : "";
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;max-width:640px">${sec("Chasers sent from Phil's email", sent, (x) => li(x, x.stage === 1 ? "1st chaser" : "2nd chaser"))}${sec("Couldn't send", failed, (x) => li(x, x.error))}
${by ? `<p style="color:#666">Approved by ${esc(by)}.</p>` : ""}<p style="color:#888;font-size:12px">To stop chasers on a job, tick Auto Chase Off on it in Airtable.</p></div>`;
  for (const addr of to) await sendWithPdf(env, SHARED, "CCE Job System", addr, "", `Form chasers sent: ${sent.length}${failed.length ? `, ${failed.length} failed` : ""}${by ? ` (approved by ${by})` : ""}`, html, null, "").catch((e) => console.error("chaser summary failed", e));
}
// /hooks/chasers-send {id, stage, by} – sends ONE chaser in its own request (PDF + email are CPU-heavy).
// Re-checks the job first so nobody is chased twice.
export async function handleChaserSendHook(request, env, D) {
  if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  try {
    const d = await D.at(env, `${T_JOBS}/${b.id}?returnFieldsByFieldId=true`);
    const f = d.fields, stage = Number(b.stage);
    const e = { id: d.id, ref: f[J.ref], contact: f[J.contact] || "", email: f[J.email], company: f[J.company] || "", site: f[J.site] || "", stage };
    const st = sel(f[J.infoStatus]), js = sel(f[J.status]);
    if (!["Sent", "Started"].includes(st) || !["Enquiry", "Quoting"].includes(js) || f[J.off] || !f[J.email] || !f[J.token]) return D.json({ ok: true, skipped: true, ...e, reason: "no longer due" });
    if ((stage === 1 && f[J.c1]) || (stage === 2 && (f[J.c2] || !f[J.c1]))) return D.json({ ok: true, skipped: true, ...e, reason: "already sent" });
    const m = chaserEmail(f, stage);
    const pdf = await requestPdf(env, f[J.token]);
    await sendWithPdf(env, phil().email, "Phil D'Souza", e.email, BCC, m.subject, m.html, pdf, `${e.ref} - Information request.pdf`);
    const note = `${ukDate(Date.now())}: chaser ${stage} emailed to ${e.contact || e.email} from Phil${b.by ? ` (approved by ${b.by})` : ""}`;
    await D.at(env, `${T_JOBS}/${d.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [stage === 1 ? J.c1 : J.c2]: new Date().toISOString(), [J.notes]: [String(f[J.notes] || "").trim(), note].filter(Boolean).join("\n") } }) });
    return D.json({ ok: true, sent: true, ...e });
  } catch (err) { return D.json({ ok: false, error: String(err.message || err) }, 500); }
}
async function listAfterSecond(at, env, now) {
  const f = `AND(OR({Info Form Status}='Sent',{Info Form Status}='Started'),OR({Status}='Enquiry',{Status}='Quoting'),{Chaser 2 Sent}!='',NOT({Auto Chase Off}))`;
  const d = await at(env, `${T_JOBS}?returnFieldsByFieldId=true&pageSize=100&filterByFormula=${ff(f)}`);
  return d.records.filter((r) => now - Date.parse(r.fields[J.c2]) >= STILL_NOTHING_AFTER * DAY)
    .map((r) => ({ ref: r.fields[J.ref], site: r.fields[J.site] || "", contact: r.fields[J.contact] || "", email: r.fields[J.email], company: r.fields[J.company] || "", when: ukDate(Date.parse(r.fields[J.c2])) }));
}

// ------------------------------------------------------------------ approval: 8am email + approve page
const todayLon = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
async function sign(env, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.FOLDER_HOOK_KEY || "x"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("chasers:" + text)));
  return btoa(String.fromCharCode(...mac)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "").slice(0, 32);
}
const approveUrl = async (env, day) => `${BASE}/chasers/approve?d=${day}&s=${await sign(env, day)}`;

// 08:00 weekdays: email Phil + the alert list what's due today, with the Review and send button. Sends no client email.
export async function morningApprovalEmail(env, D) {
  if (!chasersOn(env)) return { ok: true, skipped: "CHASERS_ON is not 1" };
  const { at } = D;
  const plan = await buildPlan(env, D);
  const due = plan.filter((x) => x.stage), replied = plan.filter((x) => x.repliedAt);
  const after2 = await listAfterSecond(at, env, Date.now());
  if (!due.length && !replied.length && !after2.length) return { ok: true, nothing: true };
  const li = (x, extra) => `<li style="margin:4px 0"><b>${esc(x.ref)}</b> ${esc(x.site)} – ${esc(x.contact || x.email)}${x.company ? `, ${esc(x.company)}` : ""}${extra ? ` <span style="color:#666">(${esc(extra)})</span>` : ""}</li>`;
  const sec = (t, arr, fn) => arr.length ? `<h3 style="margin:18px 0 6px;font-size:15px">${t} (${arr.length})</h3><ul style="margin:0;padding-left:18px">${arr.map(fn).join("")}</ul>` : "";
  const url = await approveUrl(env, todayLon());
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;max-width:640px;color:#222">
<p>Morning – ${due.length ? `<b>${due.length}</b> client${due.length === 1 ? " is" : "s are"} due a form chaser today. Nothing goes out until it's approved.` : "no chasers due today."}</p>
${due.length ? `<p><a href="${url}" style="display:inline-block;background:#E87600;color:#fff;padding:11px 18px;border-radius:8px;font-weight:bold;text-decoration:none">Review and send</a></p>` : ""}
${sec("Due a chaser today", due, (x) => li(x, x.stage === 1 ? "1st chaser" : "2nd chaser"))}
${sec("Client has emailed us – not chased, check where it's at", replied, (x) => li(x, x.reason))}
${sec("No reply after both chasers – worth a phone call", after2, (x) => li(x, `2nd chaser ${x.when}`))}
<p style="color:#888;font-size:12px">Sent from Phil's email, BCC enquiries@ and aaron@, with the information request PDF attached. If nobody approves today, nobody is chased and they'll show again tomorrow.</p></div>`;
  const to = [...new Set([phil().email, ...(await settingEmails(at, env, "Info form chase alert"))])];
  for (const addr of to) await sendWithPdf(env, SHARED, "CCE Job System", addr, "", due.length ? `Form chasers to approve: ${due.length} today` : "Form chasers: nothing due today", html, null, "");
  return { ok: true, due: due.length, emailed: to.length };
}
export async function handleChaserHook(request, env, D) {
  if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "Not authorised" }, 403);
  try { return D.json(await morningApprovalEmail(env, D)); } catch (e) { console.error("chaser morning email failed", e); return D.json({ ok: false, error: String(e.message || e) }, 500); }
}

// /chasers/approve?d=YYYY-MM-DD&s=… – today's list with tick boxes; POST sends the ticked ones
export async function handleChaserApprove(request, env, D, url) {
  const html = (body, status = 200) => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Form chasers</title>
<body style="font-family:Arial,sans-serif;max-width:720px;margin:24px auto;padding:0 16px;color:#1d2b24;background:#f4f6f5">${body}</body>`, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  const day = url.searchParams.get("d") || "", s = url.searchParams.get("s") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || s !== (await sign(env, day))) return html("<h2>Link not recognised</h2>", 403);
  if (day !== todayLon()) return html("<h2>This link has expired</h2><p>It was for " + esc(day) + ". Use the button in today's email.</p>", 410);
  if (request.method === "POST") {
    const form = await request.formData();
    const approved = form.getAll("send").map(String), stop = form.getAll("stop").map(String);
    const by = String(form.get("by") || "").slice(0, 40);
    if (!approved.length && !stop.length) return html(`<h2>Nothing ticked</h2><p><a href="${esc(url.pathname + url.search)}">Back</a></p>`);
    for (const id of stop) await D.at(env, `${T_JOBS}/${id}`, { method: "PATCH", body: JSON.stringify({ fields: { [J.off]: true } }) }).catch(() => {});
    const want = new Set(approved.filter((id) => !stop.includes(id)));
    const due = (await buildPlan(env, D)).filter((x) => x.stage && want.has(x.id));
    const r = { sent: [], failed: [] };
    for (const x of due) {
      const base = { ref: x.ref, contact: x.contact, email: x.email, company: x.company, site: x.site, stage: x.stage };
      try {
        const req = new Request("https://internal/hooks/chasers-send", { method: "POST", headers: { "x-hook-key": env.FOLDER_HOOK_KEY, "content-type": "application/json" }, body: JSON.stringify({ id: x.id, stage: x.stage, by }) });
        const res = await (env.SELF ? env.SELF.fetch(req) : handleChaserSendHook(req, env, D));
        const j = await res.json().catch(() => ({ ok: false, error: `no reply (${res.status})` }));
        if (j.sent) r.sent.push(base); else if (!j.ok) r.failed.push({ ...base, error: j.error || `failed (${res.status})` });
      } catch (e) { r.failed.push({ ...base, error: String(e.message || e) }); }
    }
    await sendSummary(env, D, r.sent, r.failed, by);
    return html(`<h2 style="color:#067647">Done</h2><p><b>${r.sent.length}</b> chaser${r.sent.length === 1 ? "" : "s"} sent from Phil's email.${stop.length ? ` ${stop.length} job${stop.length === 1 ? "" : "s"} won't be chased again.` : ""}</p>
${r.sent.length ? `<ul>${r.sent.map((x) => `<li>${esc(x.ref)} – ${esc(x.contact || x.email)} (${x.stage === 1 ? "1st" : "2nd"})</li>`).join("")}</ul>` : ""}
${r.failed.length ? `<p style="color:#b42318"><b>Couldn't send:</b></p><ul>${r.failed.map((x) => `<li>${esc(x.ref)}: ${esc(x.error)}</li>`).join("")}</ul>` : ""}`);
  }
  const plan = await buildPlan(env, D);
  const due = plan.filter((x) => x.stage);
  if (!due.length) return html("<h2>Nothing due today</h2><p>Either they've all been sent already or nobody's due.</p>");
  const row = (x) => { const m = chaserEmail(x.f, x.stage); return `<div style="background:#fff;border:1px solid #d6ded9;border-radius:10px;padding:12px 14px;margin:10px 0">
<label style="display:flex;gap:10px;align-items:flex-start;font-size:15px"><input type="checkbox" name="send" value="${esc(x.id)}" checked style="width:20px;height:20px;margin-top:2px;accent-color:#E87600">
<span><b>${esc(x.ref)}</b> ${esc(x.site)}<br><span style="color:#46584f">${esc(x.contact)}${x.company ? `, ${esc(x.company)}` : ""} · ${esc(x.email)} · ${x.stage === 1 ? "1st chaser" : "2nd chaser"}</span></span></label>
<details style="margin:8px 0 0 30px"><summary style="cursor:pointer;color:#1d4ed8;font-size:13px">See the email</summary><div style="border-top:1px solid #eee;margin-top:8px;padding-top:8px"><div style="font-weight:bold;margin-bottom:8px">${esc(m.subject)}</div>${m.html}</div></details>
<label style="display:flex;gap:8px;align-items:center;margin:8px 0 0 30px;font-size:13px;color:#b42318"><input type="checkbox" name="stop" value="${esc(x.id)}"> Stop chasing this job (won't be chased again)</label></div>`; };
  return html(`<h2 style="margin-bottom:4px">Form chasers – ${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" })}</h2>
<p style="color:#46584f;margin-top:0">Untick anyone you don't want chased today. Each one is sent from Phil's email with the PDF attached (BCC enquiries@ and aaron@).</p>
<form method="post">${due.map(row).join("")}
<p><label style="font-size:14px">Your name <input name="by" style="padding:8px;border:1px solid #B9C7C0;border-radius:6px"></label></p>
<button style="background:#E87600;color:#fff;border:0;border-radius:8px;padding:13px 22px;font-size:16px;font-weight:bold">Send ticked chasers</button></form>`);
}

export async function handleChaserPreview(request, env, D) {
  const html = (body) => new Response(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Chaser preview</title><body style="font-family:Arial,sans-serif;max-width:760px;margin:30px auto;padding:0 16px;color:#222">${body}</body>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
  if (request.method === "GET") return html(`<h2>Form chaser preview</h2><p>Shows what would be sent today. Nothing is sent.</p><form method="post"><p><label>Admin key<br><input type="password" name="key" style="width:100%;padding:10px;font-size:16px"></label></p><p><button style="background:#E87600;color:#fff;border:0;border-radius:8px;padding:12px 20px;font-size:16px;font-weight:bold">Show preview</button></p></form>`);
  const form = await request.formData();
  if (!env.ADMIN_KEY || String(form.get("key") || "") !== env.ADMIN_KEY) return html(`<h2>Wrong key</h2>`);
  const plan = await buildPlan(env, D);
  const due = plan.filter((x) => x.stage), not = plan.filter((x) => !x.stage);
  return html(`<h2>Would send today: ${due.length}</h2><p>Switch is ${chasersOn(env) ? "<b style='color:#067647'>ON</b>" : "<b style='color:#b42318'>OFF – nothing will send</b>"}.</p>
${due.map((x) => { const m = chaserEmail(x.f, x.stage); return `<div style="border:1px solid #ddd;border-radius:8px;padding:12px;margin:14px 0"><div style="color:#666;font-size:13px">${esc(x.ref)} · chaser ${x.stage} · to ${esc(x.email)} · from Phil · PDF attached</div><div style="font-weight:bold;margin:6px 0">${esc(m.subject)}</div>${m.html}</div>`; }).join("")}
<h3>Not chased today (${not.length})</h3><ul>${not.map((x) => `<li>${esc(x.ref)} ${esc(x.site)} – ${esc(x.reason)}</li>`).join("")}</ul>`);
}

// Practice run: chaser 1 and 2 for one job, sent from Phil to one internal address only, marked [TEST]. Changes nothing on the job.
export async function sendSamples(env, D, recId, to) {
  const d = await D.at(env, `${T_JOBS}/${recId}?returnFieldsByFieldId=true`);
  const f = d.fields;
  const pdf = await requestPdf(env, f[J.token]);
  for (const stage of [1, 2]) {
    const m = chaserEmail(f, stage);
    await sendWithPdf(env, phil().email, "Phil D'Souza", to, "", `[TEST] ${m.subject}`, m.html, pdf, `${f[J.ref]} - Information request.pdf`);
  }
  return { ok: true };
}

// Send chaser 1 to a hand-picked list now (skips the "we emailed them recently" rule). One request per chaser, then a summary.
export async function sendListNow(env, D, ids, by) {
  const r = { sent: [], failed: [] };
  for (const id of ids) {
    try {
      const req = new Request("https://internal/hooks/chasers-send", { method: "POST", headers: { "x-hook-key": env.FOLDER_HOOK_KEY, "content-type": "application/json" }, body: JSON.stringify({ id, stage: 1, by }) });
      const res = await (env.SELF ? env.SELF.fetch(req) : handleChaserSendHook(req, env, D));
      const j = await res.json().catch(() => ({ ok: false, error: `no reply (${res.status})` }));
      if (j.sent) r.sent.push(j); else if (!j.ok) r.failed.push({ ref: id, error: j.error });
    } catch (e) { r.failed.push({ ref: id, error: String(e.message || e) }); }
  }
  await sendSummary(env, D, r.sent, r.failed, by);
  return r;
}
