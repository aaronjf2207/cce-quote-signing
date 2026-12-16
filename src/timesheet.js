// Weekly timesheets (Mon–Sun) for our own site staff.
//
//   GET  /t/<token>[?w=YYYY-MM-DD]      the person's own timesheet for a week (private link, emailed every Sunday)
//   POST /t/<token>/submit              saves it: Timesheets + Timesheet Entries (one line per day per job)
//   GET  /t/<token>/team[?w=…]          supervisors only: everyone's hours that named them, plant used, sign-off
//   POST /t/<token>/signoff             saves the supervisor sign-off, signature and plant usage
//
// Each line = date, job (or yard / training / holiday / sick), hours, and the van used that day. Labour is costed
// in Airtable as hours ÷ 8 × the person's day rate; a van's day cost is split across that day's jobs by hours.
// Schedules (see index.js): tokens for new staff every 10 min; Sunday 3pm the week's link to everyone;
// Monday 12pm a chase to anyone still missing last week, and a list to the office.

import { listAll, escH } from "./po.js";
import { sendMail } from "./digest.js";

const T = { staff: "tbl7S1VMOwQAWc0VA", veh: "tblknGNL9DLNuA1fy", plant: "tbl9OdgiAJzIp1PaX", ts: "tblupKxi1fsf4Ruks",
  ent: "tblUDPKmDjrnpH0gy", so: "tblLQMtUnc4j2VGAb", pu: "tbltbZ8fI4kN7QT8h", jobs: "tblpcbvem25wx3v8g" };
const ST = { name: "fldV22DH1G7kP8rOp", email: "fldydwbbZ8fEUD0oj", sup: "fld81kMeN5oIhgtcK", active: "fldC68qMGEXCgmodg", token: "fldN5qD7voCUrpa5e" };
const VH = { reg: "fldZ7wsCA30Qu9fUv", desc: "fld0LRmAsi2JlUs5x", active: "fldWLqGTT0HZM0LpW" };
const PL = { name: "fldqUKEOChMEJagcW", active: "fldFgfT7sU2Z9tDuv", addedBy: "fld4fuaVueCsmseP2" };
const TS = { name: "fldalTe8X2TeELhm6", person: "fldGimdaOZ5rXmN9Z", week: "fldZiuykjAGIjyS1K", sup: "fldHsycbbTRALLfPm", status: "fldwqthjg213UvQmF",
  submitted: "fldYc9aCpy2fF65wx", signoff: "fldwMvqWcQFaCaor5", notes: "fldDPP79HvWwmjKwX", entries: "flds91MvbQRoKSG53" };
const EN = { name: "fldKlmE1uMhmyZfKp", ts: "fldzqtox1efCwPSuj", date: "fld0iwxGKOOnX6sxD", job: "fld1BRsg35B5YdsB1", type: "fldqyDg2kDzPKDK54",
  hours: "fldWuhMd90zCZsicO", veh: "fld1wxh3iJ2PyHdu9", share: "fldqhBLuDtylQXvMU", notes: "fldN1RfoY73U28vuK" };
const SO = { name: "fldEjA4Gj7PJU9CJ6", sup: "fldfTZwUj9QXbo9Dx", week: "fldZKUQVucxzmj36l", status: "fldCv7cgyncQYYoEz", signedAt: "fldQ0Na81NW2jP9ip",
  sig: "fldQyHXuYSZzEOXAA", notes: "fldrGT4fpkN7VVJ35", usage: "flduOoxvicnKuuvWb" };
const PU = { name: "fldUBi6eA29pYooPb", so: "fldenDYyus69Y43Wu", job: "fldVmg1D69C2iUFbd", plant: "fldDA6aN4q76r9TOG", days: "fld8cO62sJa8qwYMa",
  which: "fld7rALu7dao837fM", week: "fld5sUIFotCzrpQ7s" };
const J = { no: "fldzewvYqP9k9MzvL", legacy: "fldcM4M608dxVZZUO", ref: "fldbSPIRpxSsyDiMh", site: "fldtozBG6lJjNFfaY", status: "fldGS9bMpvlvZ5YZo", client: "fldb47KffZTnOQWhZ" };
const JOB_STATUSES = ["Live", "Accepted - awaiting deposit", "On hold", "Completed"];
const OTHER = ["Yard / overheads", "Training", "Holiday", "Sick"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const FROM = "enquiries@completecivils.com";
const CHUNK = 12; // emails per request (each email is 2 outbound calls; Cloudflare allows ~50 per request)
const BASE_URL = "https://quote-signing.completecivils.workers.dev";

const nm = (v) => (v && typeof v === "object" ? v.name : v) || "";
const first = (v) => (Array.isArray(v) ? v[0] : v) || "";
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const london = () => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { iso: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: p.weekday };
};
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const mondayOf = (iso) => { const d = new Date(iso + "T12:00:00Z"); return addDays(iso, -((d.getUTCDay() + 6) % 7)); };
const nice = (iso, opts = { day: "numeric", month: "short" }) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" });
// Mon/Tue default to last week (it's being finished off); otherwise this week
const defaultWeek = () => { const n = london(); const m = mondayOf(n.iso); return ["Mon", "Tue"].includes(n.weekday) ? addDays(m, -7) : m; };
const newToken = () => { const b = new Uint8Array(18); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const f = (s) => encodeURIComponent(s);

async function personByToken(at, env, token) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const d = await at(env, `${T.staff}?returnFieldsByFieldId=true&maxRecords=1&filterByFormula=${f(`{Timesheet Token}='${token}'`)}`);
  const p = d.records[0];
  return p && p.fields[ST.active] ? p : null;
}
async function weekSheets(at, env, week) {
  return listAll(at, env, T.ts, `&filterByFormula=${f(`IS_SAME({Week Commencing},'${week}','day')`)}`);
}
async function entriesFor(at, env, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 40) {
    const formula = `OR(${ids.slice(i, i + 40).map((id) => `RECORD_ID()='${id}'`).join(",")})`;
    out.push(...(await listAll(at, env, T.ent, `&filterByFormula=${f(formula)}`)));
  }
  return out;
}
async function batch(at, env, table, method, records) {
  const out = [];
  for (let i = 0; i < records.length; i += 10) {
    const d = await at(env, table, { method, body: JSON.stringify({ typecast: true, records: records.slice(i, i + 10) }) });
    out.push(...(d.records || []));
  }
  return out;
}
async function del(at, env, table, ids) {
  for (let i = 0; i < ids.length; i += 10) await at(env, `${table}?${ids.slice(i, i + 10).map((id) => `records[]=${id}`).join("&")}`, { method: "DELETE" });
}
async function options(at, env) {
  const [jobs, vans, staff] = await Promise.all([
    listAll(at, env, T.jobs, `&fields[]=${J.no}&fields[]=${J.legacy}&fields[]=${J.ref}&fields[]=${J.site}&fields[]=${J.status}&fields[]=${J.client}`),
    listAll(at, env, T.veh, `&fields[]=${VH.reg}&fields[]=${VH.desc}&fields[]=${VH.active}`),
    listAll(at, env, T.staff, `&fields[]=${ST.name}&fields[]=${ST.sup}&fields[]=${ST.active}`),
  ]);
  const jobOpts = jobs.filter((j) => JOB_STATUSES.includes(nm(j.fields[J.status])) && (j.fields[J.no] || j.fields[J.legacy]))
    .map((j) => ({ id: j.id, live: nm(j.fields[J.status]) === "Live",
      label: `${j.fields[J.ref] || j.fields[J.legacy] || j.fields[J.no]} – ${j.fields[J.site] || j.fields[J.client] || "(no site name)"}` }))
    .sort((a, b) => (b.live - a.live) || b.label.localeCompare(a.label, "en", { numeric: true }));
  const vanOpts = vans.filter((v) => v.fields[VH.active] && v.fields[VH.reg])
    .map((v) => ({ id: v.id, label: v.fields[VH.reg] + (v.fields[VH.desc] ? ` – ${v.fields[VH.desc]}` : "") })).sort((a, b) => a.label.localeCompare(b.label));
  const sups = staff.filter((s) => s.fields[ST.active] && s.fields[ST.sup] && s.fields[ST.name])
    .map((s) => ({ id: s.id, label: s.fields[ST.name] })).sort((a, b) => a.label.localeCompare(b.label));
  return { jobOpts, vanOpts, sups };
}

// ================================================================== routes
export async function handleTimesheet(request, env, ctx, url, H) {
  const { at, json, page, upload } = H;
  const m = url.pathname.match(/^\/t\/([A-Za-z0-9_-]{20,64})(\/(submit|team|signoff))?\/?$/);
  const bad = () => page("Timesheet", `<main><div class="card notice"><h2>Link not recognised</h2><p>This timesheet link isn't active. Ask the office to send you your link again.</p></div></main>`, 404, TS_CSS);
  if (!m) return bad();
  const person = await personByToken(at, env, m[1]);
  if (!person) return request.method === "POST" ? json({ error: "This link isn't active any more. Ask the office for a new one." }, 403) : bad();
  const action = m[3] || "";
  const wq = url.searchParams.get("w");
  const week = /^\d{4}-\d{2}-\d{2}$/.test(wq || "") ? mondayOf(wq) : defaultWeek();

  if (action === "submit" && request.method === "POST") return submit(request, env, H, person);
  if (action === "signoff" && request.method === "POST") return signoff(request, env, H, person);
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  if (action === "team") {
    if (!person.fields[ST.sup]) return page("Timesheet", `<main><div class="card notice"><h2>Supervisors only</h2><p><a href="/t/${m[1]}">Back to your timesheet</a></p></div></main>`, 403, TS_CSS);
    return teamPage(env, H, person, m[1], week);
  }
  return ownPage(env, H, person, m[1], week);
}

// ------------------------------------------------------------------ the person's own week
async function ownPage(env, H, person, token, week) {
  const { at, page } = H;
  const [{ jobOpts, vanOpts, sups }, sheets] = await Promise.all([options(at, env), weekSheets(at, env, week)]);
  const mine = sheets.find((s) => (s.fields[TS.person] || []).includes(person.id));
  const status = nm(mine?.fields[TS.status]);
  const locked = ["Signed by supervisor", "Approved"].includes(status);
  let entries = [];
  if (mine && (mine.fields[TS.entries] || []).length) entries = await entriesFor(at, env, mine.fields[TS.entries]);
  // last supervisor used, to preselect
  let lastSup = first(mine?.fields[TS.sup]);
  if (!lastSup) {
    const prev = await at(env, `${T.ts}?returnFieldsByFieldId=true&maxRecords=1&sort[0][field]=${TS.week}&sort[0][direction]=desc&filterByFormula=${f(`FIND('${String(person.fields[ST.name]).replace(/'/g, "\\'")}',ARRAYJOIN({Person}))`)}`).catch(() => ({ records: [] }));
    lastSup = first(prev.records[0]?.fields[TS.sup]);
  }
  const init = { days: DAYS.map((_, i) => ({ date: addDays(week, i), van: "", lines: [] })), sup: lastSup || "", notes: mine?.fields[TS.notes] || "" };
  for (const e of entries) {
    const d = init.days.find((x) => x.date === String(e.fields[EN.date] || "").slice(0, 10));
    if (!d) continue;
    const type = nm(e.fields[EN.type]) || "Job";
    d.lines.push({ what: type === "Job" ? first(e.fields[EN.job]) : type, hours: e.fields[EN.hours] || 0 });
    if (first(e.fields[EN.veh])) d.van = first(e.fields[EN.veh]);
  }
  const name = person.fields[ST.name];
  const isSup = !!person.fields[ST.sup];
  const weekNav = navLinks(`/t/${token}`, week);
  const hero = `<div class="hero"><div class="in"><div class="kick">Timesheet</div><h1>${escH(name)}</h1><p style="margin:6px 0 0;opacity:.9">Week commencing ${escH(nice(week, { weekday: "long", day: "numeric", month: "long" }))}</p></div></div>`;
  const supLink = isSup ? `<div class="card supcard"><h2>You're a supervisor</h2><p>Once you've done your own hours below, check your team's and sign them off.</p><p><a class="btn sec" href="/t/${token}/team?w=${week}">Check and sign off my team</a></p></div>` : "";
  if (locked) {
    return page("Timesheet", hero + `<main>${weekNav}<div class="card notice"><h2>${status === "Approved" ? "Approved" : "Signed off by your supervisor"}</h2><p>This week can't be changed now. If something's wrong, tell your supervisor or the office.</p></div>${summaryCard(init, jobOpts, vanOpts)}${supLink}</main>`, 200, TS_CSS);
  }
  const queried = status === "Queried" ? `<div class="card" style="border-color:var(--o)"><h2>Your timesheet was queried</h2><p>${escH(mine.fields[TS.notes] || "Please check it and send it again.")}</p></div>` : "";
  const sent = mine && status === "Submitted" ? `<p class="small" style="margin:0 0 12px">You sent this week on ${escH(new Date(mine.fields[TS.submitted] || Date.now()).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}. You can still change it until your supervisor signs it off.</p>` : "";
  return page("Timesheet", hero + `<main>${weekNav}${queried}${sent}
<form id="f">
<div class="card"><h2>Your supervisor this week</h2><select id="sup" required><option value="">Choose your supervisor…</option>${sups.map((s) => `<option value="${s.id}"${s.id === init.sup ? " selected" : ""}>${escH(s.label)}</option>`).join("")}</select></div>
<div id="days"></div>
<div class="card"><h2>Anything else?</h2><label for="notes">Notes for your supervisor or the office <span>(optional)</span></label><textarea id="notes" rows="3">${escH(status === "Queried" ? "" : init.notes)}</textarea></div>
<div class="card exp"><h2>Bought anything this week?</h2><p>Fuel, materials or anything else: log the receipt on the expense page so it goes on the right job.</p><p><a class="btn sec" href="/expenses" target="_blank" rel="noopener">Log a receipt</a></p></div>
<div class="card"><p class="tot" id="tot"></p><button class="btn" type="submit" id="go">Send my timesheet</button><p class="err" id="err"></p></div>
</form>${supLink}
<div class="card ok hide" id="done"><h2>Timesheet sent</h2><p id="doneMsg"></p><p><a href="/t/${token}?w=${week}">View or change it</a></p></div>
</main>
<script>
const JOBS=${JSON.stringify(jobOpts.map((j) => [j.id, j.label, j.live]))},OTHER=${JSON.stringify(OTHER)},VANS=${JSON.stringify(vanOpts.map((v) => [v.id, v.label]))},INIT=${JSON.stringify(init)},WEEK="${week}",T="/t/${token}";
${TS_JS}
</script>`, 200, TS_CSS);
}

function navLinks(base, week) {
  const now = mondayOf(london().iso);
  const prev = addDays(week, -7), next = addDays(week, 7);
  const canPrev = prev >= addDays(now, -35), canNext = next <= now;
  return `<div class="wknav">${canPrev ? `<a href="${base}?w=${prev}">‹ ${escH(nice(prev))}</a>` : "<span></span>"}<b>w/c ${escH(nice(week, { day: "numeric", month: "short", year: "numeric" }))}</b>${canNext ? `<a href="${base}?w=${next}">${escH(nice(next))} ›</a>` : "<span></span>"}</div>`;
}
function summaryCard(init, jobOpts, vanOpts) {
  const jl = Object.fromEntries(jobOpts.map((j) => [j.id, j.label])), vl = Object.fromEntries(vanOpts.map((v) => [v.id, v.label]));
  let total = 0;
  const rows = init.days.map((d, i) => {
    if (!d.lines.length) return "";
    return d.lines.map((l, k) => { total += Number(l.hours) || 0;
      return `<tr><td>${k ? "" : `${DAYS[i]} ${escH(nice(d.date))}`}</td><td>${escH(jl[l.what] || l.what || "")}</td><td class="n">${l.hours}</td><td>${k ? "" : escH(vl[d.van] || "")}</td></tr>`; }).join("");
  }).join("");
  return `<div class="card"><h2>Your week</h2><table class="tsum"><tr><th>Day</th><th>Job</th><th class="n">Hours</th><th>Van</th></tr>${rows || `<tr><td colspan="4">No hours</td></tr>`}<tr><th colspan="2">Total</th><th class="n">${r2(total)}</th><th></th></tr></table></div>`;
}

async function submit(request, env, H, person) {
  const { at, json } = H;
  const b = await request.json().catch(() => null);
  if (!b || !/^\d{4}-\d{2}-\d{2}$/.test(b.week || "")) return json({ error: "Something went wrong – reload the page and try again." }, 400);
  const week = mondayOf(b.week);
  if (week > mondayOf(london().iso)) return json({ error: "You can't fill in a future week." }, 400);
  if (!/^rec[A-Za-z0-9]{14}$/.test(b.sup || "")) return json({ error: "Choose your supervisor." }, 400);
  const sheets = await weekSheets(at, env, week);
  const mine = sheets.find((s) => (s.fields[TS.person] || []).includes(person.id));
  if (mine && ["Signed by supervisor", "Approved"].includes(nm(mine.fields[TS.status]))) return json({ error: "This week has already been signed off, so it can't be changed. Tell your supervisor or the office." }, 409);
  // build lines
  const lines = [];
  for (const d of Array.isArray(b.days) ? b.days.slice(0, 7) : []) {
    const date = String(d.date || "");
    if (date < week || date > addDays(week, 6)) continue;
    const ls = (Array.isArray(d.lines) ? d.lines : []).map((l) => ({ what: String(l.what || ""), hours: r2(Math.max(0, Math.min(24, Number(l.hours) || 0))) }))
      .filter((l) => l.what && (l.hours > 0 || ["Holiday", "Sick"].includes(l.what)));
    const dayHours = ls.reduce((s, l) => s + l.hours, 0);
    if (dayHours > 24) return json({ error: `${nice(date, { weekday: "long" })} adds up to more than 24 hours.` }, 400);
    const van = /^rec[A-Za-z0-9]{14}$/.test(d.van || "") ? d.van : "";
    const working = ls.filter((l) => !["Holiday", "Sick"].includes(l.what));
    const workHours = working.reduce((s, l) => s + l.hours, 0);
    for (const l of ls) {
      const isJob = /^rec[A-Za-z0-9]{14}$/.test(l.what);
      if (!isJob && !OTHER.includes(l.what)) continue;
      const share = van && workHours > 0 && !["Holiday", "Sick"].includes(l.what) ? Math.round((l.hours / workHours) * 1000) / 1000 : 0;
      lines.push({ date, isJob, what: l.what, hours: l.hours, van: share ? van : "", share });
    }
  }
  if (!lines.length) return json({ error: "Add at least one day's hours (or holiday / sick) before sending." }, 400);
  const name = `${person.fields[ST.name]} – w/c ${nice(week)}`;
  const now = new Date().toISOString();
  const fields = { [TS.name]: name, [TS.person]: [person.id], [TS.week]: week, [TS.sup]: [b.sup], [TS.status]: "Submitted", [TS.submitted]: now,
    [TS.notes]: String(b.notes || "").slice(0, 2000) };
  let tsId;
  if (mine) {
    tsId = mine.id;
    if ((mine.fields[TS.entries] || []).length) await del(at, env, T.ent, mine.fields[TS.entries]);
    await at(env, `${T.ts}/${tsId}`, { method: "PATCH", body: JSON.stringify({ typecast: true, fields }) });
  } else {
    tsId = (await at(env, T.ts, { method: "POST", body: JSON.stringify({ typecast: true, fields }) })).id;
  }
  await batch(at, env, T.ent, "POST", lines.map((l) => ({ fields: {
    [EN.name]: `${person.fields[ST.name]} – ${nice(l.date, { weekday: "short", day: "numeric", month: "short" })}`, [EN.ts]: [tsId], [EN.date]: l.date,
    [EN.type]: l.isJob ? "Job" : l.what, ...(l.isJob ? { [EN.job]: [l.what] } : {}), [EN.hours]: l.hours,
    ...(l.van ? { [EN.veh]: [l.van], [EN.share]: l.share } : {}),
  } })));
  const total = r2(lines.reduce((s, l) => s + l.hours, 0));
  return json({ ok: true, total, lines: lines.length });
}

// ------------------------------------------------------------------ supervisor: team + plant + sign-off
async function teamPage(env, H, person, token, week) {
  const { at, page } = H;
  const [{ jobOpts }, sheets, plant, sos, staff] = await Promise.all([
    options(at, env), weekSheets(at, env, week),
    listAll(at, env, T.plant, `&fields[]=${PL.name}&fields[]=${PL.active}`),
    listAll(at, env, T.so, `&filterByFormula=${f(`IS_SAME({Week Commencing},'${week}','day')`)}`),
    listAll(at, env, T.staff, `&fields[]=${ST.name}`),
  ]);
  const names = Object.fromEntries(staff.map((s) => [s.id, s.fields[ST.name]]));
  const mineSo = sos.find((s) => (s.fields[SO.sup] || []).includes(person.id));
  const team = sheets.filter((s) => (s.fields[TS.sup] || []).includes(person.id) || (s.fields[TS.person] || []).includes(person.id));
  const ownDone = team.some((s) => (s.fields[TS.person] || []).includes(person.id));
  const entries = await entriesFor(at, env, team.flatMap((s) => s.fields[TS.entries] || []));
  const jl = Object.fromEntries(jobOpts.map((j) => [j.id, j.label]));
  const byTs = {};
  for (const e of entries) (byTs[first(e.fields[EN.ts])] ||= []).push(e);
  let grand = 0;
  const cards = team.sort((a, b) => String(names[first(a.fields[TS.person])] || "").localeCompare(String(names[first(b.fields[TS.person])] || ""))).map((s) => {
    const es = (byTs[s.id] || []).sort((a, b) => String(a.fields[EN.date]).localeCompare(String(b.fields[EN.date])));
    const tot = r2(es.reduce((t, e) => t + (Number(e.fields[EN.hours]) || 0), 0)); grand += tot;
    const st = nm(s.fields[TS.status]);
    const rows = es.map((e) => `<tr><td>${escH(nice(String(e.fields[EN.date]).slice(0, 10), { weekday: "short", day: "numeric" }))}</td><td>${escH(nm(e.fields[EN.type]) === "Job" ? (jl[first(e.fields[EN.job])] || "Job") : nm(e.fields[EN.type]))}</td><td class="n">${e.fields[EN.hours] || 0}</td></tr>`).join("");
    return `<details class="person"${es.length ? "" : " open"}><summary><span>${escH(names[first(s.fields[TS.person])] || "Someone")}</span><span class="small">${st === "Submitted" ? "" : escH(st) + " · "}${tot} hrs</span></summary>
<table class="tsum"><tr><th>Day</th><th>Job</th><th class="n">Hours</th></tr>${rows}</table>${s.fields[TS.notes] ? `<p class="small">Note: ${escH(s.fields[TS.notes])}</p>` : ""}</details>`;
  }).join("");
  const approved = nm(mineSo?.fields[SO.status]) === "Approved";
  const hero = `<div class="hero"><div class="in"><div class="kick">Supervisor sign-off</div><h1>${escH(person.fields[ST.name])}'s team</h1><p style="margin:6px 0 0;opacity:.9">Week commencing ${escH(nice(week, { weekday: "long", day: "numeric", month: "long" }))}</p></div></div>`;
  const nav = navLinks(`/t/${token}/team`, week);
  if (approved) return page("Sign-off", hero + `<main>${nav}<div class="card notice"><h2>Approved by the office</h2><p>This week is closed.</p></div><div class="card"><h2>Team hours</h2>${cards}</div></main>`, 200, TS_CSS);
  const plantOpts = plant.filter((p) => p.fields[PL.active] && p.fields[PL.name]).map((p) => [p.id, p.fields[PL.name]]).sort((a, b) => a[1].localeCompare(b[1], "en", { numeric: true }));
  const prevUsage = mineSo && (mineSo.fields[SO.usage] || []).length ? await (async () => {
    const formula = `OR(${mineSo.fields[SO.usage].map((id) => `RECORD_ID()='${id}'`).join(",")})`;
    return (await listAll(at, env, T.pu, `&filterByFormula=${f(formula)}`)).map((u) => ({ plant: first(u.fields[PU.plant]), job: first(u.fields[PU.job]), days: String(u.fields[PU.which] || "").split(/,\s*/).filter(Boolean) }));
  })() : [];
  const signedNote = mineSo ? `<p class="small" style="margin:0 0 12px">You signed this week off on ${escH(new Date(mineSo.fields[SO.signedAt] || Date.now()).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }))}. If anyone sends theirs late or changes it, sign again.</p>` : "";
  return page("Sign-off", hero + `<main>${nav}${signedNote}
${ownDone ? "" : `<div class="card" style="border-color:var(--o)"><h2>Do your own hours first</h2><p><a class="btn sec" href="/t/${token}?w=${week}">Fill in my timesheet</a></p></div>`}
<div class="card"><h2>Team hours <span class="small">(${team.length} timesheet${team.length === 1 ? "" : "s"} · ${r2(grand)} hrs)</span></h2>
${cards || `<p>Nobody has sent a timesheet naming you as supervisor for this week yet.</p>`}
<p class="small">Something wrong? Ask them to change it from their link, then sign again. Their timesheet is locked once you sign.</p></div>
<form id="f">
<div class="card"><h2>Plant and machines used</h2><p class="small">Add each machine and the job it was on, then tick the days it was used.</p>
<div id="plant"></div><button type="button" class="add" id="addPlant">+ Add a machine</button></div>
<div class="card"><h2>Sign off</h2><label for="notes">Notes for the office <span>(optional)</span></label><textarea id="notes" rows="3">${escH(mineSo?.fields[SO.notes] || "")}</textarea>
<label>Your signature</label><div class="padwrap"><canvas id="pad"></canvas><div class="padhint" id="hint">Sign here</div></div><div class="padbtns"><button type="button" id="clr">Clear</button></div>
<label class="tick"><input type="checkbox" id="conf"> I've checked these hours and I'm happy they're right.</label>
<p style="margin-top:16px"><button class="btn" type="submit" id="go">Sign off this week</button></p><p class="err" id="err"></p></div>
</form>
<div class="card ok hide" id="done"><h2>Signed off</h2><p>Thanks – the office will approve the week.</p></div>
</main>
<script>
const JOBS=${JSON.stringify(jobOpts.map((j) => [j.id, j.label, j.live]))},PLANT=${JSON.stringify(plantOpts)},PREV=${JSON.stringify(prevUsage)},WEEK="${week}",T="/t/${token}",DAYS=${JSON.stringify(DAYS)};
${SO_JS}
</script>`, 200, TS_CSS);
}

async function signoff(request, env, H, person) {
  const { at, json, upload } = H;
  if (!person.fields[ST.sup]) return json({ error: "Supervisors only." }, 403);
  const b = await request.json().catch(() => null);
  if (!b || !/^\d{4}-\d{2}-\d{2}$/.test(b.week || "")) return json({ error: "Something went wrong – reload and try again." }, 400);
  const week = mondayOf(b.week);
  const sig = String(b.signature || "");
  if (!sig.startsWith("data:image/png;base64,") || sig.length < 2000) return json({ error: "Please sign in the box." }, 400);
  const [sheets, sos, plant] = await Promise.all([weekSheets(at, env, week),
    listAll(at, env, T.so, `&filterByFormula=${f(`IS_SAME({Week Commencing},'${week}','day')`)}`),
    listAll(at, env, T.plant, `&fields[]=${PL.name}`)]);
  let so = sos.find((s) => (s.fields[SO.sup] || []).includes(person.id));
  if (so && nm(so.fields[SO.status]) === "Approved") return json({ error: "This week has already been approved by the office." }, 409);
  const team = sheets.filter((s) => (s.fields[TS.sup] || []).includes(person.id) || (s.fields[TS.person] || []).includes(person.id))
    .filter((s) => nm(s.fields[TS.status]) !== "Approved");
  if (!team.length) return json({ error: "There are no timesheets to sign off for this week yet." }, 400);
  // plant: add any new machines to the list
  const byName = Object.fromEntries(plant.map((p) => [String(p.fields[PL.name] || "").trim().toLowerCase(), p.id]));
  const usage = [];
  for (const u of (Array.isArray(b.plant) ? b.plant : []).slice(0, 30)) {
    const days = (Array.isArray(u.days) ? u.days : []).filter((d) => DAYS.includes(d));
    if (!days.length || !/^rec[A-Za-z0-9]{14}$/.test(u.job || "")) continue;
    let pid = /^rec[A-Za-z0-9]{14}$/.test(u.plant || "") ? u.plant : "";
    const newName = String(u.newName || "").trim().slice(0, 80);
    if (!pid && newName) {
      pid = byName[newName.toLowerCase()];
      if (!pid) {
        pid = (await at(env, T.plant, { method: "POST", body: JSON.stringify({ fields: { [PL.name]: newName, [PL.active]: true, [PL.addedBy]: `${person.fields[ST.name]} (timesheet, w/c ${nice(week)})` } }) })).id;
        byName[newName.toLowerCase()] = pid;
      }
    }
    if (pid) usage.push({ pid, job: u.job, days });
  }
  const now = new Date().toISOString();
  const soFields = { [SO.name]: `${person.fields[ST.name]} – w/c ${nice(week)}`, [SO.sup]: [person.id], [SO.week]: week, [SO.status]: "Signed by supervisor",
    [SO.signedAt]: now, [SO.notes]: String(b.notes || "").slice(0, 2000) };
  if (so) {
    if ((so.fields[SO.usage] || []).length) await del(at, env, T.pu, so.fields[SO.usage]);
    await at(env, `${T.so}/${so.id}`, { method: "PATCH", body: JSON.stringify({ typecast: true, fields: { ...soFields, [SO.sig]: [] } }) });
  } else {
    so = await at(env, T.so, { method: "POST", body: JSON.stringify({ typecast: true, fields: soFields }) });
  }
  const png = Uint8Array.from(atob(sig.split(",")[1]), (c) => c.charCodeAt(0));
  await upload(env, so.id, SO.sig, png, "image/png", `Signature ${person.fields[ST.name]} w-c ${week}.png`);
  if (usage.length) await batch(at, env, T.pu, "POST", usage.map((u) => ({ fields: {
    [PU.name]: `w/c ${nice(week)} – ${u.days.length} day${u.days.length === 1 ? "" : "s"}`, [PU.so]: [so.id], [PU.job]: [u.job], [PU.plant]: [u.pid],
    [PU.days]: u.days.length, [PU.which]: u.days.join(", "), [PU.week]: week } })));
  await batch(at, env, T.ts, "PATCH", team.map((s) => ({ id: s.id, fields: { [TS.status]: "Signed by supervisor", [TS.signoff]: [so.id] } })));
  return json({ ok: true, signed: team.length, plant: usage.length });
}

// ================================================================== schedules
// every 10 minutes: give new staff a private link
export async function ensureTokens(env, D) {
  const d = await D.at(env, `${T.staff}?returnFieldsByFieldId=true&pageSize=50&filterByFormula=${f(`AND({Active},{Timesheet Token}='')`)}&fields[]=${ST.name}`);
  if (!d.records.length) return 0;
  await batch(D.at, env, T.staff, "PATCH", d.records.map((r) => ({ id: r.id, fields: { [ST.token]: newToken() } })));
  return d.records.length;
}
const mail = (title, body) => `<!doctype html><html><body style="margin:0;background:#f4f5f4;font-family:Arial,Helvetica,sans-serif;color:#2b2b2b"><div style="max-width:560px;margin:0 auto;padding:20px">
<div style="background:#498b71;color:#fff;padding:16px 20px;border-radius:8px 8px 0 0"><div style="font-size:12px;letter-spacing:.06em;text-transform:uppercase;opacity:.85">Complete Civil Engineering</div><div style="font-size:20px;font-weight:bold;margin-top:4px">${escH(title)}</div></div>
<div style="background:#fff;padding:18px 20px;border-radius:0 0 8px 8px;border-top:3px solid #e87600;font-size:15px;line-height:1.5">${body}</div></div></body></html>`;
const button = (href, text) => `<p style="margin:18px 0"><a href="${href}" style="background:#e87600;color:#fff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:8px;display:inline-block">${escH(text)}</a></p>`;

async function activeStaff(env, D) {
  return (await listAll(D.at, env, T.staff, `&fields[]=${ST.name}&fields[]=${ST.email}&fields[]=${ST.sup}&fields[]=${ST.active}&fields[]=${ST.token}`))
    .filter((s) => s.fields[ST.active] && s.fields[ST.token]);
}
// Sunday 3pm: this week's link to everyone with an email
export async function sendSundayLinks(env, D, start = 0, onlyTo = "") {
  const week = mondayOf(london().iso);
  const all = (await activeStaff(env, D)).filter((s) => s.fields[ST.email] && (!onlyTo || s.fields[ST.email] === onlyTo))
    .sort((a, b) => String(a.fields[ST.name]).localeCompare(String(b.fields[ST.name])));
  const staff = all.slice(start, start + CHUNK);
  let sent = 0;
  for (const s of staff) {
    const link = `${BASE_URL}/t/${s.fields[ST.token]}?w=${week}`;
    const html = mail(`Timesheet – w/c ${nice(week, { day: "numeric", month: "long" })}`, `<p>Hi ${escH(String(s.fields[ST.name]).split(" ")[0])},</p>
<p>Please fill in your hours for this week: which job each day, how many hours, and the van you used. It takes a couple of minutes on your phone.</p>
${button(link, "Fill in my timesheet")}
<p>Bought fuel or materials? Log the receipts on the <a href="${BASE_URL}/expenses">expense page</a> too.</p>
${s.fields[ST.sup] ? `<p>As a supervisor, once your team have sent theirs, <a href="${BASE_URL}/t/${s.fields[ST.token]}/team?w=${week}">check and sign them off here</a>.</p>` : ""}
<p style="color:#6b6b6b;font-size:13px">Please send it by Monday morning. This link is just for you – don't share it.</p>`);
    try { await sendMail(env, FROM, s.fields[ST.email], `Timesheet for w/c ${nice(week)} – please fill in`, html, "CCE Timesheets"); sent++; } catch (e) { console.error("timesheet link", s.fields[ST.email], e.message); }
  }
  return { week, sent, next: start + CHUNK < all.length ? start + CHUNK : null };
}
// Monday 12pm: chase anyone missing last week, remind supervisors with unsigned teams, list to the office
export async function sendMondayChase(env, D, start = 0) {
  const week = addDays(mondayOf(london().iso), -7);
  const [staff, sheets, sos] = await Promise.all([activeStaff(env, D), weekSheets(D.at, env, week),
    listAll(D.at, env, T.so, `&filterByFormula=${f(`IS_SAME({Week Commencing},'${week}','day')`)}`)]);
  const done = new Set(sheets.flatMap((s) => s.fields[TS.person] || []));
  const missing = staff.filter((s) => !done.has(s.id));
  const signed = new Set(sos.flatMap((s) => s.fields[SO.sup] || []));
  const supsDue = [...new Set(sheets.filter((s) => nm(s.fields[TS.status]) === "Submitted").flatMap((s) => s.fields[TS.sup] || []))].filter((id) => !signed.has(id));
  const byId = Object.fromEntries(staff.map((s) => [s.id, s]));
  let chased = 0;
  const toChase = [...missing.filter((x) => x.fields[ST.email]).map((s) => ["guy", s]), ...supsDue.map((id) => ["sup", byId[id]]).filter((x) => x[1] && x[1].fields[ST.email])]
    .slice(start, start + CHUNK);
  for (const s of toChase.filter((x) => x[0] === "guy").map((x) => x[1])) {
    const link = `${BASE_URL}/t/${s.fields[ST.token]}?w=${week}`;
    try { await sendMail(env, FROM, s.fields[ST.email], `Reminder: your timesheet for w/c ${nice(week)}`, mail("Timesheet reminder", `<p>Hi ${escH(String(s.fields[ST.name]).split(" ")[0])},</p><p>We haven't had your timesheet for the week commencing ${escH(nice(week, { day: "numeric", month: "long" }))} yet. Please fill it in today.</p>${button(link, "Fill in my timesheet")}`), "CCE Timesheets"); chased++; } catch (e) { console.error(e.message); }
  }
  for (const s of toChase.filter((x) => x[0] === "sup").map((x) => x[1])) {
    try { await sendMail(env, FROM, s.fields[ST.email], `Please sign off your team's timesheets – w/c ${nice(week)}`, mail("Timesheets to sign off", `<p>Hi ${escH(String(s.fields[ST.name]).split(" ")[0])},</p><p>Your team's timesheets for the week commencing ${escH(nice(week, { day: "numeric", month: "long" }))} are waiting for you to check, add the plant used and sign off.</p>${button(`${BASE_URL}/t/${s.fields[ST.token]}/team?w=${week}`, "Check and sign off")}`), "CCE Timesheets"); } catch (e) { console.error(e.message); }
  }
  const list = (arr) => arr.length ? `<ul>${arr.map((s) => `<li>${escH(s.fields[ST.name])}${s.fields[ST.email] ? "" : " <span style='color:#b3261e'>(no email – chase by phone)</span>"}</li>`).join("")}</ul>` : "<p>None.</p>";
  const html = mail(`Timesheets – w/c ${nice(week, { day: "numeric", month: "long" })}`, `<p><b>${sheets.length}</b> timesheet${sheets.length === 1 ? "" : "s"} in, <b>${missing.length}</b> missing.</p>
<p style="margin-bottom:4px"><b>Still missing</b> (reminder emailed):</p>${list(missing)}
<p style="margin-bottom:4px"><b>Supervisors yet to sign off</b> (reminder emailed):</p>${list(supsDue.map((id) => byId[id]).filter(Boolean))}`);
  if (start === 0) await sendMail(env, "aaron@completecivils.com", "aaron@completecivils.com", `Timesheets w/c ${nice(week)}: ${missing.length} missing`, html, "CCE Timesheets");
  const totalChase = missing.filter((x) => x.fields[ST.email]).length + supsDue.filter((id) => byId[id]?.fields[ST.email]).length;
  return { week, missing: missing.length, chased, supervisors: supsDue.length, next: start + CHUNK < totalChase ? start + CHUNK : null };
}

// ================================================================== page CSS + scripts
export const TS_CSS = `
select,input[type=number]{width:100%;padding:11px;border:1px solid #B9C7C0;border-radius:6px;font-size:16px;font-family:inherit;background:#fff}
.wknav{display:flex;justify-content:space-between;align-items:center;margin:0 0 12px}.wknav a{color:var(--g);font-weight:700;text-decoration:none;padding:6px 0}
.day h2{display:flex;justify-content:space-between;align-items:baseline}.day h2 span{font-size:14px;color:var(--m);font-weight:400}
.day.off{opacity:.75}.row{display:grid;grid-template-columns:1fr 92px 40px;gap:8px;margin-top:8px;align-items:center}
.row .x{background:#fff;border:1px solid #B9C7C0;border-radius:6px;height:44px;cursor:pointer;font-size:18px;color:#999}
.add{margin-top:10px;background:#fff;border:1px dashed var(--g);color:var(--g);border-radius:8px;padding:9px 14px;font-weight:700;cursor:pointer}
.quick{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.quick button{background:#F4F6F5;border:1px solid var(--l);border-radius:16px;padding:6px 12px;font-size:13px;cursor:pointer}
.van{margin-top:10px}.van label{margin-top:6px}
.tot{font-weight:700;font-size:18px;margin:0 0 12px}.hide{display:none}
.ok{background:#EAF4EF;border:1px solid var(--g)}.exp{background:#FFF5E8;border-color:var(--o)}.supcard{border-color:var(--g)}
.tsum{width:100%;border-collapse:collapse;font-size:14px}.tsum td,.tsum th{padding:6px 4px;border-bottom:1px solid var(--l);text-align:left;vertical-align:top}.tsum .n{text-align:right}
details.person{margin-top:8px}details.person summary{display:flex;justify-content:space-between;gap:8px}
.prow{border:1px solid var(--l);border-radius:8px;padding:10px;margin-top:10px}.prow .two{gap:0 10px}
.dpick{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}.dpick label{margin:0;border:2px solid #B9C7C0;border-radius:8px;padding:6px 10px;font-weight:700;cursor:pointer}
.dpick input{display:none}.dpick label:has(input:checked){border-color:var(--o);background:#FFF5E8;color:var(--o)}
.prow .rm{float:right;background:none;border:0;color:#999;font-size:20px;cursor:pointer}
`;
const TS_JS = `
const $=(s)=>document.querySelector(s),esc=(s)=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const DN=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
function whatOpts(v){let h='<option value="">Choose job…</option><optgroup label="Live jobs">';JOBS.filter(j=>j[2]).forEach(j=>h+='<option value="'+j[0]+'"'+(j[0]===v?' selected':'')+'>'+esc(j[1])+'</option>');
h+='</optgroup><optgroup label="Other jobs">';JOBS.filter(j=>!j[2]).forEach(j=>h+='<option value="'+j[0]+'"'+(j[0]===v?' selected':'')+'>'+esc(j[1])+'</option>');
h+='</optgroup><optgroup label="Not on a job">';OTHER.forEach(o=>h+='<option'+(o===v?' selected':'')+'>'+o+'</option>');return h+'</optgroup>'}
function vanOpts(v){return '<option value="">No van</option>'+VANS.map(x=>'<option value="'+x[0]+'"'+(x[0]===v?' selected':'')+'>'+esc(x[1])+'</option>').join('')}
function addRow(box,l){const r=document.createElement('div');r.className='row';r.innerHTML='<select class="w">'+whatOpts(l&&l.what||'')+'</select><input class="h" type="number" inputmode="decimal" min="0" max="24" step="0.25" placeholder="Hours" value="'+(l&&l.hours!=null?l.hours:'')+'"><button type="button" class="x" aria-label="Remove">×</button>';
r.querySelector('.x').onclick=()=>{r.remove();tot()};r.querySelectorAll('select,input').forEach(e=>e.oninput=tot);box.appendChild(r)}
let last=null;
INIT.days.forEach((d,i)=>{const c=document.createElement('div');c.className='card day';c.dataset.date=d.date;
c.innerHTML='<h2>'+DN[i]+' <span>'+new Date(d.date+'T12:00:00').toLocaleDateString('en-GB',{day:'numeric',month:'short'})+'</span></h2><div class="rows"></div><button type="button" class="add">+ Add '+(d.lines.length?'another job':'a job')+'</button>'+(i?'<div class="quick"><button type="button" class="same">Same as yesterday</button></div>':'')+'<div class="van"><label>Van used this day</label><select class="v">'+vanOpts(d.van)+'</select></div>';
const rows=c.querySelector('.rows');d.lines.forEach(l=>addRow(rows,l));
c.querySelector('.add').onclick=()=>{addRow(rows);c.querySelector('.add').textContent='+ Add another job'};
const s=c.querySelector('.same');if(s)s.onclick=()=>{const p=c.previousElementSibling;rows.innerHTML='';p.querySelectorAll('.row').forEach(r=>addRow(rows,{what:r.querySelector('.w').value,hours:r.querySelector('.h').value}));c.querySelector('.v').value=p.querySelector('.v').value;tot()};
$('#days').appendChild(c)});
function collect(){return [...document.querySelectorAll('.day')].map(c=>({date:c.dataset.date,van:c.querySelector('.v').value,lines:[...c.querySelectorAll('.row')].map(r=>({what:r.querySelector('.w').value,hours:r.querySelector('.h').value}))}))}
function tot(){let t=0,days=0;collect().forEach(d=>{let h=0;d.lines.forEach(l=>{if(!['Holiday','Sick'].includes(l.what))h+=Number(l.hours)||0});t+=h;if(h)days++});$('#tot').textContent='Total: '+(Math.round(t*100)/100)+' hours over '+days+' day'+(days===1?'':'s')}
tot();
$('#f').onsubmit=async(e)=>{e.preventDefault();const err=$('#err');err.style.display='none';const go=$('#go');
const days=collect();for(const d of days){for(const l of d.lines){if(l.what&&!(Number(l.hours)>0)&&!['Holiday','Sick'].includes(l.what)){err.textContent='Put the hours in for every job (or remove the line).';err.style.display='block';return}if(!l.what&&Number(l.hours)>0){err.textContent='Choose the job for every line with hours.';err.style.display='block';return}}}
if(!$('#sup').value){err.textContent='Choose your supervisor.';err.style.display='block';return}
go.disabled=true;go.textContent='Sending…';
try{const r=await fetch(T+'/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({week:WEEK,sup:$('#sup').value,notes:$('#notes').value,days})});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
$('#f').classList.add('hide');$('#done').classList.remove('hide');$('#doneMsg').textContent=j.total+' hours sent to your supervisor. Thanks!';window.scrollTo(0,0)}
catch(x){err.textContent=x.message;err.style.display='block';go.disabled=false;go.textContent='Send my timesheet'}};
`;
const SO_JS = `
const $=(s)=>document.querySelector(s),esc=(s)=>String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
function jobOpts(v){return '<option value="">Which job…</option>'+JOBS.map(j=>'<option value="'+j[0]+'"'+(j[0]===v?' selected':'')+'>'+esc(j[1])+'</option>').join('')}
function plantOpts(v){return '<option value="">Choose machine…</option>'+PLANT.map(p=>'<option value="'+p[0]+'"'+(p[0]===v?' selected':'')+'>'+esc(p[1])+'</option>').join('')+'<option value="__new">+ Add a new machine…</option>'}
let n=0;function addPlant(u){const id='p'+(n++);const d=document.createElement('div');d.className='prow';
d.innerHTML='<button type="button" class="rm" aria-label="Remove">×</button><div class="two"><div><label>Machine</label><select class="pl">'+plantOpts(u&&u.plant||'')+'</select><input type="text" class="nn hide" placeholder="New machine name, e.g. 8 tonne machine"></div><div><label>Job</label><select class="jb">'+jobOpts(u&&u.job||'')+'</select></div></div><div class="dpick">'+DAYS.map(x=>'<label><input type="checkbox" value="'+x+'"'+(u&&u.days&&u.days.includes(x)?' checked':'')+'>'+x+'</label>').join('')+'</div>';
d.querySelector('.rm').onclick=()=>d.remove();const pl=d.querySelector('.pl');pl.onchange=()=>d.querySelector('.nn').classList.toggle('hide',pl.value!=='__new');$('#plant').appendChild(d)}
PREV.forEach(addPlant);$('#addPlant').onclick=()=>addPlant();
const c=$('#pad'),x=c.getContext('2d');let drawing=false,inked=false,pts=[];
function size(){const r=c.getBoundingClientRect(),dp=window.devicePixelRatio||1;c.width=r.width*dp;c.height=r.height*dp;x.setTransform(dp,0,0,dp,0,0);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#1d2b4f'}
size();addEventListener('resize',()=>{if(!inked)size()});
function pt(e){const r=c.getBoundingClientRect();return[e.clientX-r.left,e.clientY-r.top]}
c.onpointerdown=e=>{drawing=true;c.setPointerCapture(e.pointerId);const p=pt(e);x.beginPath();x.moveTo(p[0],p[1]);$('#hint').style.display='none'};
c.onpointermove=e=>{if(!drawing)return;const p=pt(e);x.lineTo(p[0],p[1]);x.stroke();inked=true};
c.onpointerup=()=>drawing=false;$('#clr').onclick=()=>{x.clearRect(0,0,c.width,c.height);inked=false;$('#hint').style.display=''};
$('#f').onsubmit=async(e)=>{e.preventDefault();const err=$('#err');err.style.display='none';const go=$('#go');
const plant=[...document.querySelectorAll('.prow')].map(d=>({plant:d.querySelector('.pl').value==='__new'?'':d.querySelector('.pl').value,newName:d.querySelector('.pl').value==='__new'?d.querySelector('.nn').value:'',job:d.querySelector('.jb').value,days:[...d.querySelectorAll('.dpick input:checked')].map(i=>i.value)}));
for(const p of plant){if((p.plant||p.newName)&&(!p.job||!p.days.length)){err.textContent='For each machine, choose the job and tick the days it was used.';err.style.display='block';return}}
if(!inked){err.textContent='Please sign in the box.';err.style.display='block';return}
if(!$('#conf').checked){err.textContent='Tick to confirm you have checked the hours.';err.style.display='block';return}
go.disabled=true;go.textContent='Signing…';
try{const r=await fetch(T+'/signoff',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({week:WEEK,notes:$('#notes').value,plant,signature:c.toDataURL('image/png')})});const j=await r.json();if(!r.ok)throw new Error(j.error||'Something went wrong');
$('#f').classList.add('hide');$('#done').classList.remove('hide');window.scrollTo(0,0)}
catch(z){err.textContent=z.message;err.style.display='block';go.disabled=false;go.textContent='Sign off this week'}};
`;

// POST /hooks/timesheet-mail  x-hook-key  {"kind":"sunday"|"monday","start":0}  – one chunk per request, chains itself
export async function handleTimesheetMailHook(request, env, ctx, D) {
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "Not authorised" }, 403);
  const b = await request.json().catch(() => ({}));
  const start = Number(b.start) || 0;
  const r = b.kind === "monday" ? await sendMondayChase(env, D, start) : await sendSundayLinks(env, D, start);
  if (r.next != null && env.SELF) ctx.waitUntil(env.SELF.fetch(new Request("https://internal/hooks/timesheet-mail", { method: "POST",
    headers: { "x-hook-key": env.FOLDER_HOOK_KEY, "content-type": "application/json" }, body: JSON.stringify({ kind: b.kind, start: r.next }) })));
  return D.json({ ok: true, ...r });
}
