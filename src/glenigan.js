// Glenigan lead -> Quoting Register job: copy the outreach letter + brochure onto the job, and for brochure
// "I'm interested" clicks set up the automatic thank-you + enquiry form email.
//
//   POST /hooks/glenigan-docs  x-hook-key: FOLDER_HOOK_KEY
//   {"lead_id":"rec…","auto_send":true,"files":[{"url":"https://…","filename":"Letter.pdf"}]}
// Called by the Glenigan base ("Lead has a job → copy letter & brochure to the job") once the lead's Job ref is filled,
// so the job already exists with its number and form token. Idempotent: files already on the job (same name) are skipped,
// and the enquiry email is only set up once.

const T_JOBS = "tblpcbvem25wx3v8g";
const F = {
  leadId: "fldRwvQBGHciNqJ9f", token: "fldCNYCSazbSBVWkF", ref: "fldbSPIRpxSsyDiMh", docs: "fldfXEGRHcpLdd9rg",
  interest: "fldsAd4YB28JlGa52", pdfFile: "fldtFOpEsVMXpzpsS", emailed: "fldPDuGcLVwwMnzaY", enqStatus: "fldbbelgA3vUrjem0", email: "fldxRPvUCMVPhDY43",
};
import { enquiryLetterPdf } from "./enquiry.js";
const SELF = "https://quote-signing.completecivils.workers.dev";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function handleGleniganDocs(request, env, ctx, D) {
  const { at, json } = D;
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  const leadId = String(b.lead_id || "").trim();
  if (!/^rec[A-Za-z0-9]{14}$/.test(leadId)) return json({ error: "lead_id missing" }, 400);

  const qs = new URLSearchParams({ returnFieldsByFieldId: "true", maxRecords: "1", filterByFormula: `{Glenigan Lead ID}='${leadId}'` });
  Object.values(F).forEach((f) => qs.append("fields[]", f));
  const found = await at(env, `${T_JOBS}?${qs}`);
  const job = found.records[0];
  if (!job) return json({ ok: false, error: "No job for this lead yet" }, 404);
  const f = job.fields;

  const fields = {};
  // 1) letter + brochure
  const have = new Set((f[F.docs] || []).map((a) => a.filename));
  const add = (Array.isArray(b.files) ? b.files : [])
    .filter((x) => x && /^https:\/\//.test(String(x.url || "")) && !have.has(String(x.filename || "")))
    .map((x) => ({ url: String(x.url), filename: String(x.filename || "document.pdf").slice(0, 200) }));
  if (add.length) fields[F.docs] = [...(f[F.docs] || []).map((a) => ({ id: a.id })), ...add];

  // 2) brochure click: tick Brochure Interest and save the Enquiry Request PDF as a file for the email
  let emailQueued = false;
  const enq = f[F.enqStatus]?.name || f[F.enqStatus] || "";
  const notSentYet = !enq || enq === "Not sent"; // never email a client whose Enquiry Form has already gone out (by hand or otherwise)
  if (Object.keys(fields).length) await at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields, typecast: true }) });
  if (b.auto_send === true && f[F.token] && f[F.email] && !f[F.emailed] && notSentYet) {
    emailQueued = true;
    // Done in the background after a pause, so Airtable has finished re-hosting the letter/brochure files first
    // (Gmail refuses attachments that are still on an outside link). The Enquiry Form PDF is uploaded straight
    // into Airtable, then Brochure Interest is ticked last – that is what fires the email automation.
    ctx.waitUntil((async () => {
      try {
        await sleep(15000);
        const full = await at(env, `${T_JOBS}/${job.id}?returnFieldsByFieldId=true`);
        const jf = full.fields;
        if (!(jf[F.pdfFile] || []).length) {
          const bytes = await enquiryLetterPdf(D, jf, `${SELF}/enquiry/${jf[F.token]}`);
          await D.upload(env, job.id, F.pdfFile, bytes, "application/pdf", `Enquiry form - ${jf[F.ref] || "CCE"}.pdf`);
          await sleep(3000);
        }
        await at(env, `${T_JOBS}/${job.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [F.interest]: true, [F.enqStatus]: "Sent" }, typecast: true }) });
      } catch (e) { console.error("glenigan auto-send setup failed", e); }
    })());
  }
  return json({ ok: true, job: f[F.ref] || job.id, filesAdded: add.length, emailQueued });
}
