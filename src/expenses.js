// Expense upload page – for site gangs on their phones and the office on a computer.
//   GET  /expenses          page (same team code as the PO page – Settings → "PO request code")
//   POST /expenses/read     one photo/PDF → Claude reads it → supplier, date, invoice no., totals, VAT, what for
//   POST /expenses/submit   multipart: data JSON + photos → Expenses (Review Status = Submitted)
// Picking one of the job's open POs links the expense to that PO (and its supplier) and moves the PO to
// Part invoiced / Invoiced. "On account" spend is left Unpaid with a due date, which feeds the supplier statements.

const T_HIRE = "tblPmqO00nXfipQKm";
const HI = { item: "fld5VkTfiIBMxgFX0", job: "fldYEz0hdehYNjvhx", company: "fldPwcwt0a0gss1vF", on: "fldLMh9u1tvhHQnL5", off: "fldos7sJQWPTVaHCx" };
const E_HIRE = "fldkUmTScxr1ShsZb";
import { listAll, teamCode, codeHash, cookieOf, PO_CSS, escH, CATEGORIES, OH_TYPES, PO_JOB_STATUSES } from "./po.js";

const T_EXP = "tblyE5c3A2G2Q5ocI", T_JOBS = "tblpcbvem25wx3v8g", T_SUP = "tblZWlMa1b8eA6rRI", T_PO = "tblHAoDkbbmQEKhBI";
const E = { desc: "fldUSPz0lsQ0PQjsg", date: "fldgCfdTBJrBAHxhf", centre: "fldPg2e7JLq3NybQc", ohType: "fldZ3SPkqfzEETk5h", source: "fldrzBFRxYF7dUpG7",
  category: "fldUpO7N8EwIxtl25", invNo: "fldUD3nnKZgBhZnad", amount: "fldH5Kwz2iVbuFwm1", vat: "fldMCxUycA2791QrR", method: "fldOVKvlS1VsPdqNh",
  payStatus: "fldRrJAoX89qSLZR1", spentBy: "fldOKJXrH71vyYtfr", files: "fldHr0se88Feb9Qe8", entrySource: "fld98Sko90tvQMmzH", notes: "fldv7CRz9y7l89LOu",
  job: "fldNWnLDhXQHlW8TP", supplier: "fldhrloOQOicd4JJd", review: "fldumlfilsqsGHp9q", total: "fld1nU61Kab1RqA6q", poGiven: "fld6aXQ20KpRxggRu",
  po: "fldu52ipOCMqUt4Ld", due: "fldniZpRWVjyj8wad" };
const J = { no: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", ref: "fldbSPIRpxSsyDiMh", site: "fldtozBG6lJjNFfaY", status: "fldGS9bMpvlvZ5YZo", client: "fldb47KffZTnOQWhZ" };
const S = { name: "fldf9YT1W1Phl7tvU", active: "fldb7imyZdjgiXthI", aka: "fldaOiOaS2k89EAyL" };
const P = { no: "fldnRazlP72FUZVTo", status: "fldoJQi5oECwgVCC5", job: "fldKVkWaLh8j5pUl3", supplier: "fldAf5GfpFOyRDWvv", value: "fldO8udUJcH2TnOUX",
  centre: "fldofRzUpWK0Efr9Y", billed: "fldTmSKCUOu8rL4iL", what: "fldhjIXBbKT93fhFB", supName: "fldyX63m1iCv5xkIt" };
const PAID = { "Company card": ["Company card", "Paid", "Card spend"], "My own money (claim back)": ["Personal card (reclaim)", "Unpaid", "Receipt"],
  "Cash": ["Cash", "Paid", "Cash"], "On account / invoice to pay": ["Account", "Unpaid", "Supplier invoice"] };
const EXP_JOB_STATUSES = new Set(["Live"]);   // only Live jobs in the job dropdown (no quoted or completed jobs)
const OPEN_PO = new Set(["Issued", "Part invoiced"]);
const nm = (v) => (v && typeof v === "object" ? v.name : v) || "";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const r2 = (n) => Math.round(Number(n) * 100) / 100;

export async function handleExpenses(request, env, url, H) {
  const { at, json, upload, page } = H;
  const code = await teamCode(at, env);
  const ok = code && cookieOf(request) === (await codeHash(code));
  if (url.pathname === "/expenses/login" && request.method === "POST") {
    const form = await request.formData();
    if (!code || String(form.get("code") || "").trim().toLowerCase() !== code) return page("Log an expense", login(true), 403, PO_CSS);
    return new Response(null, { status: 303, headers: { location: "/expenses", "set-cookie": `cce_po=${await codeHash(code)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (!ok) return request.method === "POST" ? json({ error: "Please enter the team code again (reload the page)." }, 403) : page("Log an expense", login(false), 200, PO_CSS);

  if (url.pathname === "/expenses/read" && request.method === "POST") return readReceipt(request, env, json);
  if (url.pathname === "/expenses/submit" && request.method === "POST") return submit(request, env, H);

  if (url.pathname === "/expenses" || url.pathname === "/expenses/") {
    const [jobs, sups, pos, hires] = await Promise.all([
      listAll(at, env, T_JOBS, `&fields[]=${J.no}&fields[]=${J.legacy}&fields[]=${J.ref}&fields[]=${J.site}&fields[]=${J.status}&fields[]=${J.client}`),
      listAll(at, env, T_SUP, `&fields[]=${S.name}&fields[]=${S.active}&fields[]=${S.aka}`),
      listAll(at, env, T_PO, `&filterByFormula=${encodeURIComponent("OR({Status}='Issued',{Status}='Part invoiced')")}&fields[]=${P.no}&fields[]=${P.job}&fields[]=${P.supplier}&fields[]=${P.value}&fields[]=${P.centre}&fields[]=${P.billed}&fields[]=${P.what}&fields[]=${P.supName}`),
      listAll(at, env, T_HIRE, `&filterByFormula=${encodeURIComponent("AND({Owned / Hired}='Hired',NOT({Invoicing Complete}))")}&fields[]=${HI.item}&fields[]=${HI.job}&fields[]=${HI.company}&fields[]=${HI.on}&fields[]=${HI.off}`).catch(() => [])
    ]);
    const jobOpts = jobs.filter((j) => EXP_JOB_STATUSES.has(nm(j.fields[J.status])) && (j.fields[J.no] || j.fields[J.legacy]))
      .map((j) => ({ id: j.id, label: `${j.fields[J.ref] || j.fields[J.legacy] || j.fields[J.no]} – ${j.fields[J.site] || j.fields[J.client] || "(no site name)"}`, live: nm(j.fields[J.status]) === "Live" }))
      .sort((a, b) => (b.live - a.live) || b.label.localeCompare(a.label, "en", { numeric: true }));
    const supOpts = sups.filter((x) => x.fields[S.active] && x.fields[S.name])
      .map((x) => ({ id: x.id, label: x.fields[S.name], aka: String(x.fields[S.aka] || "").split(/\n/).map((t) => t.trim()).filter(Boolean) }))
      .sort((a, b) => a.label.localeCompare(b.label));
    const poOpts = pos.filter((p) => p.fields[P.no]).map((p) => ({
      id: p.id, no: p.fields[P.no], job: (p.fields[P.job] || [])[0] || "", oh: nm(p.fields[P.centre]) === "Overheads",
      sup: (p.fields[P.supplier] || [])[0] || "", supName: (p.fields[P.supName] || [])[0] || "",
      left: p.fields[P.value] != null ? r2(p.fields[P.value] - (p.fields[P.billed] || 0)) : null,
      what: String(p.fields[P.what] || "").split("\n")[0].slice(0, 60),
    }));
    const hireOpts = hires.map((h) => ({ id: h.id, item: String(h.fields[HI.item] || "Hired item"), job: (h.fields[HI.job] || [])[0] || "", sup: (h.fields[HI.company] || [])[0] || "",
      on: h.fields[HI.on] || "", off: h.fields[HI.off] || "" }));
    return page("Log an expense", body(jobOpts, supOpts, poOpts, hireOpts), 200, PO_CSS + EXP_CSS);
  }
  return page("Log an expense", `<main><div class="card"><h2>Page not found</h2><p><a href="/expenses">Go to the expense page</a></p></div></main>`, 404, PO_CSS);
}

// ---------------------------------------------------------------- AI receipt reading
async function readReceipt(request, env, json) {
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Reading receipts isn't switched on" }, 503);
  const form = await request.formData();
  const f = form.get("file");
  if (!f || typeof f === "string" || !f.size) return json({ error: "No photo" }, 400);
  if (f.size > 5 * 1024 * 1024) return json({ error: "Photo too big to read" }, 400);
  const bytes = new Uint8Array(await f.arrayBuffer());
  let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const b64 = btoa(bin);
  const isPdf = (f.type || "").includes("pdf");
  const mt = isPdf ? "application/pdf" : (/^image\/(jpeg|png|gif|webp)$/.test(f.type) ? f.type : "image/jpeg");
  const doc = isPdf ? { type: "document", source: { type: "base64", media_type: mt, data: b64 } } : { type: "image", source: { type: "base64", media_type: mt, data: b64 } };
  const prompt = `This is a photo or PDF of a UK supplier invoice or till receipt for a civil engineering company (Complete Civil Engineer Ltd / CCE). Read it and reply with ONLY one JSON object, no other text:
{"supplier": "trading name of the shop or supplier (not CCE)", "date": "YYYY-MM-DD invoice/receipt date or null", "invoice_number": "invoice or receipt number or null",
 "total_inc_vat": number or null, "vat_amount": number or null (0 if the document shows no VAT), "net_ex_vat": number or null,
 "description": "short plain summary of what was bought, max 60 characters, e.g. '10 bags postcrete, 2 spades'", "po_number": "any PO / order reference written on it, or null",
 "category": one of ${JSON.stringify(CATEGORIES)}, "is_invoice_to_pay": true if it's an invoice on account / to be paid later, false if it's a paid till receipt or card receipt,
 "due_date": "YYYY-MM-DD payment due date if shown, else null", "readable": true or false}
Use the numbers exactly as printed. If something isn't on it, use null. Dates in the UK are day/month/year.`;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env.RECEIPT_MODEL || env.DIGEST_MODEL || "claude-sonnet-5-5", max_tokens: 600, messages: [{ role: "user", content: [doc, { type: "text", text: prompt }] }] }),
    });
    const d = await r.json();
    if (!r.ok) return json({ error: "Couldn't read it: " + String(d?.error?.message || r.status).slice(0, 150) }, 502);
    const txt = (d.content || []).map((c) => c.text || "").join("");
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) return json({ error: "Couldn't read it" }, 502);
    return json({ ok: true, read: JSON.parse(m[0]) });
  } catch (e) { return json({ error: "Couldn't read it: " + String(e.message || e).slice(0, 150) }, 502); }
}

// ---------------------------------------------------------------- submit
async function submit(request, env, H) {
  const { at, json, upload } = H;
  const form = await request.formData();
  let d; try { d = JSON.parse(String(form.get("data") || "{}")); } catch { return json({ error: "Form data not readable" }, 400); }
  const s = (v, n = 300) => String(v ?? "").trim().slice(0, n);
  const isId = (v) => /^rec[A-Za-z0-9]{14}$/.test(s(v));
  const files = form.getAll("files").filter((f) => f && typeof f !== "string" && f.size);
  const centre = d.centre === "Overheads" ? "Overheads" : "Job";
  const total = r2(d.total);
  const vatAmt = d.vatAmount === "" || d.vatAmount == null ? null : r2(d.vatAmount);
  const errs = [];
  if (!s(d.name)) errs.push("your name");
  if (centre === "Job" && !isId(d.job)) errs.push("the job");
  if (centre === "Overheads" && !OH_TYPES.includes(d.ohType)) errs.push("what the overhead is for");
  if (!(total > 0)) errs.push("the total");
  if (!s(d.what)) errs.push("what it was for");
  if (!PAID[d.paid]) errs.push("how it was paid");
  if (!files.length) errs.push("a photo or PDF of the receipt or invoice");
  if (errs.length) return json({ error: "Please add " + errs.join(", ") + "." }, 400);
  if (files.some((f) => f.size > 5 * 1024 * 1024)) return json({ error: "A file is over 5 MB – please take the photo again at a smaller size." }, 400);

  // the PO (if picked) must be one of the open ones; it also gives the supplier
  let po = null;
  if (isId(d.po)) {
    po = await at(env, `${T_PO}/${s(d.po)}?returnFieldsByFieldId=true`).catch(() => null);
    if (!po || !OPEN_PO.has(nm(po.fields[P.status]))) po = null;
  }
  const [method, payStatus, source] = PAID[d.paid];
  const vat = vatAmt == null ? r2(total / 6) : vatAmt;               // not entered → assume 20% included
  const net = r2(total - vat);
  const rate = net > 0 ? vat / net : 0;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(s(d.date)) ? s(d.date) : today();
  const fields = {
    [E.desc]: s(d.what, 120), [E.date]: date, [E.centre]: centre, [E.category]: CATEGORIES.includes(d.category) ? d.category : "Other",
    [E.total]: total, [E.amount]: net,
    [E.vat]: vat === 0 ? (d.reverseCharge ? "Reverse charge" : "Zero rated / exempt") : Math.abs(rate - 0.05) < 0.01 ? "Reduced 5%" : "Standard 20%",
    [E.method]: method, [E.payStatus]: payStatus, [E.source]: po ? "Supplier invoice" : source, [E.spentBy]: s(d.name, 100),
    [E.entrySource]: "Phone upload", [E.review]: "Submitted",
    [E.notes]: [s(d.notes, 1000), d.aiRead ? "Details read from the photo by AI and checked by the person logging it." : "",
      vatAmt == null ? "VAT not entered – worked out as 20% included (total ÷ 6). Check against the receipt." : ""].filter(Boolean).join("\n"),
  };
  if (centre === "Job") fields[E.job] = [s(d.job)]; else fields[E.ohType] = d.ohType;
  const supId = isId(d.supplier) ? s(d.supplier) : po && (po.fields[P.supplier] || [])[0];
  if (supId) fields[E.supplier] = [supId];
  else if (s(d.newSupplier)) fields[E.notes] = `Supplier (not in list): ${s(d.newSupplier, 150)}\n` + fields[E.notes];
  if (s(d.invNo)) fields[E.invNo] = s(d.invNo, 60);
  if (po) { fields[E.po] = [po.id]; fields[E.poGiven] = po.fields[P.no]; }
  const hireIds = (Array.isArray(d.hires) ? d.hires : []).filter(isId).slice(0, 10);
  if (hireIds.length) fields[E_HIRE] = hireIds;
  else if (s(d.poText)) fields[E.poGiven] = s(d.poText, 40);
  if (payStatus === "Unpaid") fields[E.due] = /^\d{4}-\d{2}-\d{2}$/.test(s(d.due)) ? s(d.due) : addDays(date, 30);

  const rec = await at(env, T_EXP, { method: "POST", body: JSON.stringify({ fields, typecast: true }) });
  for (const f of files.slice(0, 5))
    await upload(env, rec.id, E.files, new Uint8Array(await f.arrayBuffer()), f.type || "image/jpeg", String(f.name || "receipt.jpg").replace(/[^\w .()-]/g, "_").slice(0, 120));

  // move the PO along: part or fully invoiced
  if (po) {
    const fresh = await at(env, `${T_PO}/${po.id}?returnFieldsByFieldId=true`).catch(() => null);
    const value = fresh?.fields[P.value], billed = fresh?.fields[P.billed] || 0;
    if (fresh && nm(fresh.fields[P.status]) !== "Closed")
      await at(env, `${T_PO}/${po.id}`, { method: "PATCH", body: JSON.stringify({ fields: { [P.status]: value != null && billed >= value - 0.01 ? "Invoiced" : "Part invoiced" } }) }).catch(() => {});
  }
  return json({ ok: true, id: rec.id });
}

const EXP_CSS = `.photo{display:block;border:2px dashed var(--g);border-radius:10px;padding:22px;text-align:center;color:var(--g);font-weight:700;cursor:pointer;background:#F4FAF7}
.photo input{display:none}.thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.thumbs img{width:84px;height:84px;object-fit:cover;border-radius:6px;border:1px solid #ccc}
.thumbs .pdf{width:84px;height:84px;border-radius:6px;border:1px solid #ccc;display:flex;align-items:center;justify-content:center;font-size:12px;color:#666;text-align:center;padding:4px}
.ai{margin-top:12px;padding:10px 12px;border-radius:8px;font-size:14px;display:none}.ai.busy{display:block;background:#FFF5E8;color:#8a5200}.ai.done{display:block;background:#EAF4EF;color:var(--g)}.ai.fail{display:block;background:#fdecea;color:#a12}
.filled{background:#F4FAF7 !important;border-color:var(--g) !important}.pohint{font-size:13px;color:var(--m);margin-top:4px}`;

const login = (bad) => `<div class="hero"><div class="in"><div class="kick">Expenses</div><h1>Log an expense</h1></div></div>
<main><div class="card"><h2>Team code</h2><p>Enter the team code to use this page. You only need to do this once on each phone or computer.</p>
<form method="post" action="/expenses/login"><label for="code">Team code</label><input type="password" id="code" name="code" autocomplete="off" required autofocus>
${bad ? `<p class="err" style="display:block">That code isn't right – ask the office for the current code.</p>` : ""}
<p style="margin-top:16px"><button class="btn" type="submit">Continue</button></p></form></div></main>`;

function body(jobs, sups, pos, hires = []) {
  const opt = (a) => a.map((o) => `<option value="${o.id}">${escH(o.label)}</option>`).join("");
  const sel = (a) => a.map((o) => `<option>${escH(o)}</option>`).join("");
  const data = JSON.stringify({ sups: sups.map((x) => ({ id: x.id, n: x.label, aka: x.aka })), pos, hires }).replace(/</g, "\\u003c");
  return `<div class="hero"><div class="in"><div class="kick">Expenses</div><h1>Log an expense</h1></div></div>
<main><form id="f">
<div class="card"><h2>1. Photo of the receipt or invoice</h2>
<label class="photo" for="files">📷 Take a photo / choose a file<input type="file" id="files" accept="image/*,application/pdf" multiple></label>
<div class="thumbs" id="thumbs"></div><div class="ai" id="ai"></div>
<p class="small">The first photo is read automatically and fills in the details below – always check them. Up to 5 photos or PDFs.</p></div>

<div class="card"><h2>2. What it's for</h2>
<label for="nm">Your name</label><input type="text" id="nm" required>
<div class="seg" style="margin-top:14px"><label><input type="radio" name="centre" value="Job" checked> A job</label><label><input type="radio" name="centre" value="Overheads"> Overheads</label></div>
<div id="jobBox"><label for="job">Job</label><select id="job"><option value="">Choose the job…</option>${opt(jobs)}</select></div>
<div id="ohBox" class="hide"><label for="oh">Overhead</label><select id="oh"><option value="">Choose…</option>${sel(OH_TYPES)}</select></div>
<label for="po">Purchase order</label><select id="po"><option value="">No PO / not sure</option></select>
<div class="pohint" id="pohint">Choose the job first to see its open POs.</div>
<div id="poTextBox" class="hide"><label for="poText">PO number on the receipt <span>(not in the list – the office will check it)</span></label><input type="text" id="poText"></div>
<div id="hireBox" class="hide"><label>Plant or tool hire this invoice is for <span>(tick any – stops hire being counted twice)</span></label><div id="hires"></div></div></div>

<div class="card"><h2>3. Details</h2>
<label for="sup">Supplier / shop</label><select id="sup"><option value="">Choose…</option>${opt(sups)}<option value="new">+ Not in the list</option></select>
<div id="newSupBox" class="hide"><label for="newSup">Supplier / shop name</label><input type="text" id="newSup"></div>
<label for="what">What was it for?</label><input type="text" id="what" placeholder="e.g. 10 bags of postcrete, diesel for the dumper">
<label for="cat">Type</label><select id="cat">${sel(CATEGORIES)}</select>
<div class="two"><div><label for="dt">Date on the receipt</label><input type="date" id="dt"></div>
<div><label for="inv">Invoice / receipt no.</label><input type="text" id="inv"></div></div>
<div class="two"><div><label for="tot">Total £ <span>(inc VAT)</span></label><input type="number" id="tot" min="0" step="0.01" inputmode="decimal"></div>
<div><label for="vatA">VAT £ <span>(0 if none – blank = 20% included)</span></label><input type="number" id="vatA" min="0" step="0.01" inputmode="decimal"></div></div>
<label for="paid">How was it paid?</label><select id="paid"><option value="">Choose…</option>${sel(Object.keys(PAID))}</select>
<div id="dueBox" class="hide"><label for="due">Payment due by <span>(blank = 30 days)</span></label><input type="date" id="due"></div>
<label for="notes">Anything else for the office</label><textarea id="notes" rows="2"></textarea></div>
<p class="err" id="err"></p><p><button class="btn" type="submit" id="go">Send to the office</button></p></form>
<div id="done" class="hide"><div class="ok"><h2 style="margin-top:0;color:var(--g)">Logged – thanks</h2><p>The office has it and will check it against the photo.</p>
<p><button class="btn sec" type="button" onclick="location.reload()">Log another</button></p></div></div></main>
<script>
const D=${data};const $=id=>document.getElementById(id);let aiRead=false;
try{$('nm').value=localStorage.getItem('po_nm')||'';}catch(e){}
$('dt').value=new Date().toISOString().slice(0,10);
const centre=()=>document.querySelector('input[name=centre]:checked').value;
function fillPOs(){const oh=centre()==='Overheads',job=$('job').value;const list=D.pos.filter(p=>oh?p.oh:(p.job&&p.job===job));const keep=$('po').value;
$('po').innerHTML='<option value="">No PO / not sure</option>'+list.map(p=>'<option value="'+p.id+'">'+p.no+' – '+(p.supName||'')+(p.left!=null?' (£'+p.left.toFixed(2)+' left)':'')+(p.what?' – '+p.what.replace(/</g,''):'')+'</option>').join('')+'<option value="other">PO not in the list…</option>';
if([...$('po').options].some(o=>o.value===keep))$('po').value=keep;
$('pohint').textContent=(!oh&&!job)?'Choose the job first to see its open POs.':list.length?'Pick the PO this invoice is against – it links automatically.':'No open POs for this '+(oh?'overheads':'job')+'.';}
document.querySelectorAll('input[name=centre]').forEach(r=>r.onchange=()=>{const oh=centre()==='Overheads';$('jobBox').classList.toggle('hide',oh);$('ohBox').classList.toggle('hide',!oh);fillPOs();fillHires();});
function fillHires(){const oh=centre()==='Overheads',job=$('job').value,sup=$('sup').value;const keep=new Set([...document.querySelectorAll('#hires input:checked')].map(i=>i.value));
const list=oh||!job?[]:D.hires.filter(h=>h.job===job&&(!sup||sup==='new'||!h.sup||h.sup===sup));
$('hireBox').classList.toggle('hide',!list.length);
$('hires').innerHTML=list.map(h=>'<label class="tick" style="margin-top:6px"><input type="checkbox" value="'+h.id+'"'+(keep.has(h.id)?' checked':'')+'> '+h.item.replace(/</g,'&lt;')+(h.on?' – on hire '+new Date(h.on+'T12:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short'}):'')+'</label>').join('');}
$('job').onchange=()=>{fillPOs();fillHires()};
$('po').onchange=()=>{$('poTextBox').classList.toggle('hide',$('po').value!=='other');const p=D.pos.find(x=>x.id===$('po').value);if(p&&p.sup){$('sup').value=p.sup;$('newSupBox').classList.add('hide');}};
$('sup').onchange=()=>{$('newSupBox').classList.toggle('hide',$('sup').value!=='new');fillHires()};
$('paid').onchange=()=>$('dueBox').classList.toggle('hide',$('paid').value!=='On account / invoice to pay');
const norm=s=>String(s||'').toLowerCase().replace(/\\b(ltd|limited|plc|uk|the|builders|merchants?)\\b/g,'').replace(/[^a-z0-9]/g,'');
function matchSup(name){const n=norm(name);if(!n)return null;let best=null;for(const s of D.sups){for(const c of [s.n,...s.aka]){const m=norm(c);if(!m)continue;if(m===n||m.includes(n)||n.includes(m)){if(!best||m.length>best.l)best={id:s.id,l:m.length};}}}return best&&best.id;}
function setV(id,v){if(v==null||v==='')return;const el=$(id);if(el.value&&id!=='dt')return;el.value=v;el.classList.add('filled');}
async function shrink(f){if(!f.type.startsWith('image/')||f.size<1500000)return f;try{const img=await createImageBitmap(f);const k=Math.min(1,2000/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=img.width*k;c.height=img.height*k;c.getContext('2d').drawImage(img,0,0,c.width,c.height);const b=await new Promise(r=>c.toBlob(r,'image/jpeg',0.85));return new File([b],f.name.replace(/\\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'});}catch(e){return f;}}
$('files').onchange=async()=>{const fs=[...$('files').files].slice(0,5);$('thumbs').innerHTML='';fs.forEach(f=>{if(f.type.startsWith('image/')){const i=document.createElement('img');i.src=URL.createObjectURL(f);$('thumbs').appendChild(i);}else{const d=document.createElement('div');d.className='pdf';d.textContent=f.name.slice(0,20);$('thumbs').appendChild(d);}});
if(!fs.length)return;const ai=$('ai');ai.className='ai busy';ai.textContent='Reading the receipt…';
try{const fd=new FormData();fd.append('file',await shrink(fs[0]));const r=await fetch('/expenses/read',{method:'POST',body:fd});const j=await r.json();if(!r.ok)throw new Error(j.error||'Could not read it');const x=j.read||{};
if(x.readable===false)throw new Error('The photo is hard to read – fill the details in by hand, or take it again.');
const sid=matchSup(x.supplier);if(sid&&!$('sup').value){$('sup').value=sid;$('sup').classList.add('filled');}else if(x.supplier&&!$('sup').value){$('sup').value='new';$('newSupBox').classList.remove('hide');setV('newSup',x.supplier);}
setV('what',x.description);if(x.date)$('dt').value=x.date,$('dt').classList.add('filled');setV('inv',x.invoice_number);
setV('tot',x.total_inc_vat!=null?Number(x.total_inc_vat).toFixed(2):'');setV('vatA',x.vat_amount!=null?Number(x.vat_amount).toFixed(2):'');
if(x.category&&!$('cat').classList.contains('filled')){$('cat').value=x.category;$('cat').classList.add('filled');}
if(x.is_invoice_to_pay&&!$('paid').value){$('paid').value='On account / invoice to pay';$('dueBox').classList.remove('hide');}
setV('due',x.due_date);
if(x.po_number){const pn=String(x.po_number).toLowerCase().replace(/\\s/g,'').replace(/^(po|p\\.o\\.|order)[#:.\\-]*/,'');const p=D.pos.find(p=>p.no.replace(/\\s/g,'').toLowerCase()===pn);if(p){if(p.oh){document.querySelector('input[name=centre][value=Overheads]').click();}else if(p.job){$('job').value=p.job;}fillPOs();$('po').value=p.id;$('po').onchange();}else{$('po').value='other';$('poTextBox').classList.remove('hide');setV('poText',x.po_number);}}
aiRead=true;ai.className='ai done';ai.textContent='✓ Details read from the photo (green boxes) – please check them before sending.';}
catch(e){ai.className='ai fail';ai.textContent=e.message+' You can still fill it in by hand.';}};
$('f').onsubmit=async e=>{e.preventDefault();$('err').style.display='none';
const data={hires:[...document.querySelectorAll('#hires input:checked')].map(i=>i.value),name:$('nm').value,centre:centre(),job:$('job').value,ohType:$('oh').value,po:$('po').value==='other'?'':$('po').value,poText:$('po').value==='other'?$('poText').value:'',supplier:$('sup').value==='new'?'':$('sup').value,newSupplier:$('sup').value==='new'?$('newSup').value:'',what:$('what').value,category:$('cat').value,total:$('tot').value,vatAmount:$('vatA').value,date:$('dt').value,invNo:$('inv').value,paid:$('paid').value,due:$('due').value,notes:$('notes').value,aiRead};
try{localStorage.setItem('po_nm',data.name);}catch(e){}
$('go').disabled=true;$('go').textContent='Sending…';
try{const fd=new FormData();fd.append('data',JSON.stringify(data));for(const f of [...$('files').files].slice(0,5))fd.append('files',await shrink(f));
const r=await fetch('/expenses/submit',{method:'POST',body:fd});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
$('f').classList.add('hide');$('done').classList.remove('hide');window.scrollTo(0,0);}
catch(x){$('err').textContent=x.message;$('err').style.display='block';$('go').disabled=false;$('go').textContent='Send to the office';}};
</script>`;
}
