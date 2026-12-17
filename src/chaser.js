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
// SWITCHED OFF until approved: only sends when CHASERS_ON is "1" (Cloudflare variable) – see CHASERS_DEFAULT.
// GET/POST /admin/chaser-preview shows exactly what would go out (admin key typed in the page), sends nothing.

import { googleToken, SCOPE_READ, PEOPLE } from "./digest.js";

const CHASERS_DEFAULT = "0"; // flip to "1" once approved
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
  const link = `${BASE}/info/${f[J.token]}`;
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
<li style="margin-bottom:6px"><b>Complete the form:</b> I've attached it again here. Just fill in what you can and click <b>Send to Complete Civil Engineering</b>, which will email it back to me. <a href="${link}">${link}</a></li>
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
${P(`If it's easier, simply reply with whatever you have (drawings, a site layout or rough power requirements) or let me know a good time for a quick call, and I'll take it from there. I've attached the form again, and you can also fill it in online here: <a href="${link}">${link}</a>`)}
${P("If the project has moved on or the timing isn't right, just let me know and I won't keep chasing.")}${SIG}</div>`,
  };
}

// ------------------------------------------------------------------ Gmail helpers (Phil's + enquiries@ mailboxes)
async function gmailLatest(env, mailbox, q) {
  const token = await googleToken(env, mailbox, SCOPE_READ);
  const g = async (p) => { const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${p}`, { headers: { Authorization: `Bearer ${token}` } }); if (!r.ok) throw new Error(`Gmail ${mailbox} (${r.status})`); return r.json(); };
  const l = await g(`messages?maxResults=1&q=${ff(q)}`);
  const id = l.messages?.[0]?.id; if (!id) return 0;
  const m = await g(`messages/${id}?format=minimal`);
  return Number(m.internalDate) || 0;
}
// latest email TO and FROM the client across Phil's and the shared mailbox (0 if none)
async function contactHistory(env, clientEmail, sinceMs) {
  const after = Math.floor(sinceMs / 1000);
  let lastOut = 0, lastIn = 0;
  for (const box of [phil().email, SHARED]) {
    lastOut = Math.max(lastOut, await gmailLatest(env, box, `in:sent to:${clientEmail} after:${after}`));
    lastIn = Math.max(lastIn, await gmailLatest(env, box, `from:${clientEmail} after:${after}`));
  }
  return { lastOut, lastIn };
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
  for (const r of jobs) {
    const f = r.fields;
    const sentAt = Date.parse(f[J.infoChanged] || "") || 0;
    const c1 = Date.parse(f[J.c1] || "") || 0;
    let lastOut = 0, lastIn = 0, mailErr = "";
    if (checkMail) { try { ({ lastOut, lastIn } = await contactHistory(env, f[J.email], sentAt || now - 60 * DAY)); } catch (e) { mailErr = String(e.message || e); } }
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
async function sendWithPdf(env, from, fromName, to, bcc, subject, html, pdf, pdfName) {
  const token = await googleToken(env, from, "https://www.googleapis.com/auth/gmail.send");
  const boundary = "cce" + crypto.randomUUID().replace(/-/g, "");
  const enc = (s) => `=?UTF-8?B?${btoa(unescape(encodeURIComponent(s)))}?=`;
  const parts = [`From: ${enc(fromName)} <${from}>`, `To: ${to}`, ...(bcc ? [`Bcc: ${bcc}`] : []), `Subject: ${enc(subject)}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`, "",
    `--${boundary}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", btoa(unescape(encodeURIComponent(html))).replace(/(.{76})/g, "$1\r\n")];
  if (pdf) parts.push(`--${boundary}`, `Content-Type: application/pdf; name="${pdfName}"`, `Content-Disposition: attachment; filename="${pdfName}"`, "Content-Transfer-Encoding: base64", "", b64(pdf).replace(/(.{76})/g, "$1\r\n"));
  parts.push(`--${boundary}--`, "");
  const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ raw: b64uStr(parts.join("\r\n")) }) });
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

export async function runChasers(env, D, { force = false } = {}) {
  if (!chasersOn(env) && !force) return { ok: true, skipped: "CHASERS_ON is not 1 – nothing sent" };
  const { at } = D;
  const plan = await buildPlan(env, D);
  const sent = [], failed = [];
  for (const e of plan.filter((x) => x.stage).slice(0, 25)) {
    try {
      const m = chaserEmail(e.f, e.stage);
      const pdf = await requestPdf(env, e.f[J.token]);
      await sendWithPdf(env, phil().email, "Phil D'Souza", e.email, SHARED, m.subject, m.html, pdf, `${e.ref} - Information request.pdf`);
      const when = new Date().toISOString();
      const note = `${ukDate(Date.now())}: automatic chaser ${e.stage} emailed to ${e.contact || e.email} from Phil`;
      await at(env, `${T_JOBS}/${e.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [e.stage === 1 ? J.c1 : J.c2]: when, [J.notes]: [String(e.f[J.notes] || "").trim(), note].filter(Boolean).join("\n") } }) });
      sent.push(e);
    } catch (err) { failed.push({ ...e, error: String(err.message || err) }); }
  }
  // daily summary to the team (replaces the per-job 'Chase info form' alerts)
  const now = Date.now();
  const after2 = await listAfterSecond(at, env, now);
  const replied = plan.filter((x) => x.repliedAt);
  if (sent.length || failed.length || after2.length || replied.length) {
    const to = await settingEmails(at, env, "Info form chase alert");
    if (to.length) {
      const li = (x, extra) => `<li><b>${esc(x.ref)}</b> ${esc(x.site)} – ${esc(x.contact || x.email)}${x.company ? `, ${esc(x.company)}` : ""}${extra ? ` <span style="color:#666">(${esc(extra)})</span>` : ""}</li>`;
      const sec = (t, arr, fn) => arr.length ? `<h3 style="margin:16px 0 6px">${t} (${arr.length})</h3><ul style="margin:0;padding-left:18px">${arr.map(fn).join("")}</ul>` : "";
      const html = `<div style="font-family:Arial,sans-serif;font-size:14px;max-width:640px">
<p>Information form chasers – ${new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" })}</p>
${sec("Chased today from Phil's email", sent, (x) => li(x, x.stage === 1 ? "1st chaser" : "2nd chaser"))}
${sec("Client has emailed us – not chased, check where it's at", replied, (x) => li(x, x.reason))}
${sec("No reply after both chasers – worth a phone call", after2, (x) => li(x, `2nd chaser ${x.when}`))}
${sec("Couldn't send", failed, (x) => li(x, x.error))}
<p style="color:#888;font-size:12px">To stop chasers on a job, tick Auto Chase Off on it in Airtable.</p></div>`;
      for (const addr of to) await sendWithPdf(env, SHARED, "CCE Job System", addr, "", `Form chasers: ${sent.length} sent today${after2.length ? `, ${after2.length} need a call` : ""}`, html, null, "").catch((e2) => console.error("chaser summary failed", e2));
    }
  }
  return { ok: true, sent: sent.map((x) => `${x.ref} (${x.stage})`), failed: failed.map((x) => `${x.ref}: ${x.error}`), replied: replied.map((x) => x.ref), needCall: after2.map((x) => x.ref) };
}
async function listAfterSecond(at, env, now) {
  const f = `AND(OR({Info Form Status}='Sent',{Info Form Status}='Started'),OR({Status}='Enquiry',{Status}='Quoting'),{Chaser 2 Sent}!='',NOT({Auto Chase Off}))`;
  const d = await at(env, `${T_JOBS}?returnFieldsByFieldId=true&pageSize=100&filterByFormula=${ff(f)}`);
  return d.records.filter((r) => now - Date.parse(r.fields[J.c2]) >= STILL_NOTHING_AFTER * DAY)
    .map((r) => ({ ref: r.fields[J.ref], site: r.fields[J.site] || "", contact: r.fields[J.contact] || "", email: r.fields[J.email], company: r.fields[J.company] || "", when: ukDate(Date.parse(r.fields[J.c2])) }));
}

// ------------------------------------------------------------------ hook + preview page
export async function handleChaserHook(request, env, D) {
  if (request.method !== "POST") return D.json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "Not authorised" }, 403);
  try { return D.json(await runChasers(env, D)); } catch (e) { console.error("chasers failed", e); return D.json({ ok: false, error: String(e.message || e) }, 500); }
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
