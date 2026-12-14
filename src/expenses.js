// Expense upload page for site gangs and staff: photo of the invoice/receipt + a few details → Expenses table.
//   GET  /expenses          page (same team code as the PO page – Settings → "PO request code")
//   POST /expenses/submit   multipart: data JSON + photos → Expenses (Review Status = Submitted, Entry Source = Phone upload)
// The office checks each upload in the Expenses interface and sets Approved / Query / Rejected.

import { listAll, teamCode, codeHash, cookieOf, PO_CSS, escH, CATEGORIES, OH_TYPES, PO_JOB_STATUSES } from "./po.js";

const T_EXP = "tblyE5c3A2G2Q5ocI", T_JOBS = "tblpcbvem25wx3v8g", T_SUP = "tblZWlMa1b8eA6rRI";
const E = { desc: "fldUSPz0lsQ0PQjsg", date: "fldgCfdTBJrBAHxhf", centre: "fldPg2e7JLq3NybQc", ohType: "fldZ3SPkqfzEETk5h", source: "fldrzBFRxYF7dUpG7",
  category: "fldUpO7N8EwIxtl25", invNo: "fldUD3nnKZgBhZnad", amount: "fldH5Kwz2iVbuFwm1", vat: "fldMCxUycA2791QrR", method: "fldOVKvlS1VsPdqNh",
  payStatus: "fldRrJAoX89qSLZR1", spentBy: "fldOKJXrH71vyYtfr", files: "fldHr0se88Feb9Qe8", entrySource: "fld98Sko90tvQMmzH", notes: "fldv7CRz9y7l89LOu",
  job: "fldNWnLDhXQHlW8TP", supplier: "fldhrloOQOicd4JJd", review: "fldumlfilsqsGHp9q", total: "fld1nU61Kab1RqA6q", poGiven: "fld6aXQ20KpRxggRu" };
const J = { no: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", ref: "fldbSPIRpxSsyDiMh", site: "fldtozBG6lJjNFfaY", status: "fldGS9bMpvlvZ5YZo", client: "fldb47KffZTnOQWhZ" };
const S = { name: "fldf9YT1W1Phl7tvU", active: "fldb7imyZdjgiXthI" };
const PAID = { "Company card": ["Company card", "Paid", "Card spend"], "My own money (claim back)": ["Personal card (reclaim)", "Unpaid", "Receipt"],
  "Cash": ["Cash", "Paid", "Cash"], "On account / invoice to pay": ["Account", "Unpaid", "Supplier invoice"] };
// jobs you can log spend against: being quoted, won or live (completed jobs can still get late invoices)
const EXP_JOB_STATUSES = new Set([...PO_JOB_STATUSES, "Completed"]);
const nm = (v) => (v && typeof v === "object" ? v.name : v) || "";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });

export async function handleExpenses(request, env, url, H) {
  const { at, json, upload, page } = H;
  const code = await teamCode(at, env);
  const ok = code && cookieOf(request) === (await codeHash(code));
  if (url.pathname === "/expenses/login" && request.method === "POST") {
    const form = await request.formData();
    if (!code || String(form.get("code") || "").trim().toLowerCase() !== code) return page("Upload an expense", login(true), 403, PO_CSS);
    return new Response(null, { status: 303, headers: { location: "/expenses", "set-cookie": `cce_po=${await codeHash(code)}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax` } });
  }
  if (!ok) return request.method === "POST" ? json({ error: "Please enter the team code again (reload the page)." }, 403) : page("Upload an expense", login(false), 200, PO_CSS);

  if (url.pathname === "/expenses/submit" && request.method === "POST") {
    const form = await request.formData();
    let d; try { d = JSON.parse(String(form.get("data") || "{}")); } catch { return json({ error: "Form data not readable" }, 400); }
    const s = (v, n = 300) => String(v ?? "").trim().slice(0, n);
    const files = form.getAll("files").filter((f) => f && typeof f !== "string" && f.size);
    const centre = d.centre === "Overheads" ? "Overheads" : "Job";
    const total = Math.round(Number(d.total) * 100) / 100;
    const errs = [];
    if (!s(d.name)) errs.push("your name");
    if (centre === "Job" && !/^rec[A-Za-z0-9]{14}$/.test(s(d.job))) errs.push("the job");
    if (centre === "Overheads" && !OH_TYPES.includes(d.ohType)) errs.push("what the overhead is for");
    if (!(total > 0)) errs.push("the total on the receipt");
    if (!s(d.what)) errs.push("what it was for");
    if (!PAID[d.paid]) errs.push("how it was paid");
    if (!files.length) errs.push("a photo of the receipt or invoice");
    if (errs.length) return json({ error: "Please add " + errs.join(", ") + "." }, 400);
    if (files.some((f) => f.size > 5 * 1024 * 1024)) return json({ error: "A photo is over 5 MB – please take it again at a smaller size." }, 400);

    const [method, payStatus, source] = PAID[d.paid];
    const vatIncl = d.vat !== "no";
    const fields = {
      [E.desc]: s(d.what, 120), [E.date]: /^\d{4}-\d{2}-\d{2}$/.test(s(d.date)) ? s(d.date) : today(), [E.centre]: centre,
      [E.category]: CATEGORIES.includes(d.category) ? d.category : "Other", [E.total]: total,
      [E.amount]: vatIncl ? Math.round((total / 1.2) * 100) / 100 : total, [E.vat]: vatIncl ? "Standard 20%" : "Zero rated / exempt",
      [E.method]: method, [E.payStatus]: payStatus, [E.source]: source, [E.spentBy]: s(d.name, 100),
      [E.entrySource]: "Phone upload", [E.review]: "Submitted",
      [E.notes]: [s(d.notes, 1000), vatIncl ? "Ex-VAT amount worked out as total ÷ 1.2 – check against the receipt." : "Entered as no VAT on the receipt."].filter(Boolean).join("\n"),
    };
    if (centre === "Job") fields[E.job] = [s(d.job)]; else fields[E.ohType] = d.ohType;
    if (/^rec[A-Za-z0-9]{14}$/.test(s(d.supplier))) fields[E.supplier] = [s(d.supplier)];
    else if (s(d.newSupplier)) fields[E.notes] = `Supplier (not in list): ${s(d.newSupplier, 150)}\n` + fields[E.notes];
    if (s(d.invNo)) fields[E.invNo] = s(d.invNo, 60);
    if (s(d.po)) fields[E.poGiven] = s(d.po, 40);
    const rec = await at(env, T_EXP, { method: "POST", body: JSON.stringify({ fields, typecast: true }) });
    for (const f of files.slice(0, 5))
      await upload(env, rec.id, E.files, new Uint8Array(await f.arrayBuffer()), f.type || "image/jpeg", String(f.name || "receipt.jpg").replace(/[^\w .()-]/g, "_").slice(0, 120));
    return json({ ok: true, id: rec.id });
  }

  if (url.pathname === "/expenses" || url.pathname === "/expenses/") {
    const [jobs, sups] = await Promise.all([
      listAll(at, env, T_JOBS, `&fields[]=${J.no}&fields[]=${J.legacy}&fields[]=${J.ref}&fields[]=${J.site}&fields[]=${J.status}&fields[]=${J.client}`),
      listAll(at, env, T_SUP, `&fields[]=${S.name}&fields[]=${S.active}`),
    ]);
    const jobOpts = jobs.filter((j) => EXP_JOB_STATUSES.has(nm(j.fields[J.status])) && (j.fields[J.no] || j.fields[J.legacy]))
      .map((j) => ({ id: j.id, label: `${j.fields[J.ref] || j.fields[J.legacy] || j.fields[J.no]} – ${j.fields[J.site] || j.fields[J.client] || "(no site name)"}`, live: nm(j.fields[J.status]) === "Live" }))
      .sort((a, b) => (b.live - a.live) || b.label.localeCompare(a.label, "en", { numeric: true }));
    const supOpts = sups.filter((x) => x.fields[S.active] && x.fields[S.name]).map((x) => ({ id: x.id, label: x.fields[S.name] })).sort((a, b) => a.label.localeCompare(b.label));
    return page("Upload an expense", body(jobOpts, supOpts), 200, PO_CSS + EXP_CSS);
  }
  return page("Upload an expense", `<main><div class="card"><h2>Page not found</h2><p><a href="/expenses">Go to the expense upload page</a></p></div></main>`, 404, PO_CSS);
}

const EXP_CSS = `.photo{display:block;border:2px dashed var(--g);border-radius:10px;padding:22px;text-align:center;color:var(--g);font-weight:700;cursor:pointer;background:#F4FAF7}
.photo input{display:none}.thumbs{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.thumbs img{width:84px;height:84px;object-fit:cover;border-radius:6px;border:1px solid #ccc}
.thumbs .pdf{width:84px;height:84px;border-radius:6px;border:1px solid #ccc;display:flex;align-items:center;justify-content:center;font-size:12px;color:#666}`;

const login = (bad) => `<div class="hero"><div class="in"><div class="kick">Expenses</div><h1>Upload an expense</h1></div></div>
<main><div class="card"><h2>Team code</h2><p>Enter the team code to use this page. You only need to do this once on each phone.</p>
<form method="post" action="/expenses/login"><label for="code">Team code</label><input type="password" id="code" name="code" autocomplete="off" required autofocus>
${bad ? `<p class="err" style="display:block">That code isn't right – ask the office for the current code.</p>` : ""}
<p style="margin-top:16px"><button class="btn" type="submit">Continue</button></p></form></div></main>`;

function body(jobs, sups) {
  const opt = (a) => a.map((o) => `<option value="${o.id}">${escH(o.label)}</option>`).join("");
  const sel = (a) => a.map((o) => `<option>${escH(o)}</option>`).join("");
  return `<div class="hero"><div class="in"><div class="kick">Expenses</div><h1>Upload an expense</h1></div></div>
<main><form id="f">
<div class="card"><h2>Photo of the receipt or invoice</h2>
<label class="photo" for="files">📷 Take a photo / choose a file<input type="file" id="files" accept="image/*,application/pdf" multiple></label>
<div class="thumbs" id="thumbs"></div><p class="small">Make sure the total, date and supplier name can be read. Up to 5 photos.</p></div>

<div class="card"><h2>Details</h2>
<label for="nm">Your name</label><input type="text" id="nm" required>
<div class="seg" style="margin-top:14px"><label><input type="radio" name="centre" value="Job" checked> A job</label><label><input type="radio" name="centre" value="Overheads"> Overheads</label></div>
<div id="jobBox"><label for="job">Job</label><select id="job"><option value="">Choose the job…</option>${opt(jobs)}</select></div>
<div id="ohBox" class="hide"><label for="oh">Overhead</label><select id="oh"><option value="">Choose…</option>${sel(OH_TYPES)}</select></div>
<label for="sup">Supplier / shop</label><select id="sup"><option value="">Choose…</option>${opt(sups)}<option value="new">+ Not in the list</option></select>
<div id="newSupBox" class="hide"><label for="newSup">Supplier / shop name</label><input type="text" id="newSup"></div>
<label for="what">What was it for?</label><input type="text" id="what" placeholder="e.g. 10 bags of postcrete, diesel for the dumper">
<label for="cat">Type</label><select id="cat">${sel(CATEGORIES)}</select>
<div class="two"><div><label for="tot">Total on the receipt £</label><input type="number" id="tot" min="0" step="0.01" inputmode="decimal"></div>
<div><label for="dt">Date on the receipt</label><input type="date" id="dt"></div></div>
<label for="vat">Does the receipt show VAT?</label><select id="vat"><option value="yes">Yes / not sure</option><option value="no">No VAT on it</option></select>
<label for="paid">How was it paid?</label><select id="paid"><option value="">Choose…</option>${sel(Object.keys(PAID))}</select>
<div class="two"><div><label for="po">PO number <span>(if there was one)</span></label><input type="text" id="po"></div>
<div><label for="inv">Invoice / receipt no. <span>(optional)</span></label><input type="text" id="inv"></div></div>
<label for="notes">Anything else for the office</label><textarea id="notes" rows="2"></textarea></div>
<p class="err" id="err"></p><p><button class="btn" type="submit" id="go">Send to the office</button></p></form>
<div id="done" class="hide"><div class="ok"><h2 style="margin-top:0;color:var(--g)">Sent – thanks</h2><p>The office has it and will check it against the photo.</p>
<p><button class="btn sec" type="button" onclick="location.reload()">Upload another</button></p></div></div></main>
<script>
const $=id=>document.getElementById(id);
try{$('nm').value=localStorage.getItem('po_nm')||'';}catch(e){}
$('dt').value=new Date().toISOString().slice(0,10);
document.querySelectorAll('input[name=centre]').forEach(r=>r.onchange=()=>{const oh=document.querySelector('input[name=centre]:checked').value==='Overheads';$('jobBox').classList.toggle('hide',oh);$('ohBox').classList.toggle('hide',!oh);});
$('sup').onchange=()=>$('newSupBox').classList.toggle('hide',$('sup').value!=='new');
$('files').onchange=()=>{$('thumbs').innerHTML='';[...$('files').files].slice(0,5).forEach(f=>{if(f.type.startsWith('image/')){const i=document.createElement('img');i.src=URL.createObjectURL(f);$('thumbs').appendChild(i);}else{const d=document.createElement('div');d.className='pdf';d.textContent=f.name.slice(0,14);$('thumbs').appendChild(d);}});};
async function shrink(f){if(!f.type.startsWith('image/')||f.size<1500000)return f;const img=await createImageBitmap(f);const k=Math.min(1,2000/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=img.width*k;c.height=img.height*k;c.getContext('2d').drawImage(img,0,0,c.width,c.height);const b=await new Promise(r=>c.toBlob(r,'image/jpeg',0.85));return new File([b],f.name.replace(/\\.[^.]+$/,'')+'.jpg',{type:'image/jpeg'});}
$('f').onsubmit=async e=>{e.preventDefault();$('err').style.display='none';
const centre=document.querySelector('input[name=centre]:checked').value;
const data={name:$('nm').value,centre,job:$('job').value,ohType:$('oh').value,supplier:$('sup').value==='new'?'':$('sup').value,newSupplier:$('sup').value==='new'?$('newSup').value:'',what:$('what').value,category:$('cat').value,total:$('tot').value,date:$('dt').value,vat:$('vat').value,paid:$('paid').value,po:$('po').value,invNo:$('inv').value,notes:$('notes').value};
try{localStorage.setItem('po_nm',data.name);}catch(e){}
$('go').disabled=true;$('go').textContent='Sending…';
try{const fd=new FormData();fd.append('data',JSON.stringify(data));for(const f of [...$('files').files].slice(0,5))fd.append('files',await shrink(f));
const r=await fetch('/expenses/submit',{method:'POST',body:fd});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
$('f').classList.add('hide');$('done').classList.remove('hide');window.scrollTo(0,0);}
catch(x){$('err').textContent=x.message;$('err').style.display='block';$('go').disabled=false;$('go').textContent='Send to the office';}};
</script>`;
}
