// Close-out check (runs every morning before the digests).
//
// Any job whose "Works complete" stage is Done is checked for loose ends:
//   - client invoices still unpaid (overdue ones called out)
//   - POs suppliers haven't invoiced yet, and supplier invoices still unpaid
//   - paperwork for each service on the job (Electrical, Electrical subcontract, Civils/Drainage; Gas and Water to follow)
//   - hired kit not off-hired, and stages not ticked off
// Each job gets a to-do ("Close out 1048 …") in Aaron's, Phil's and Ciaran's digests (ids CO-<ref>~<name>). They are rewritten
// each morning and close themselves when everything is clear. If one of the three ticks it off, it closes for all three, and it
// only comes back if the loose ends change.

import { listAll } from "./po.js";
import { F as I } from "./actions.js";

const T = { jobs: "tblpcbvem25wx3v8g", stages: "tbla17ELhIbRNfYyf", inv: "tblIcv0l6qErmOfrh", hire: "tblPmqO00nXfipQKm", items: "tblMlAgwvgSO8pX1w" };
const J = {
  ref: "fldbSPIRpxSsyDiMh", site: "fldtozBG6lJjNFfaY", lead: "fld3GtAigN6qWEjvx", services: "fldLHjEq7DYE0M69f", status: "fldGS9bMpvlvZ5YZo",
  posNotBilled: "fldFRCtRBdPvCSIfO", costsUnpaid: "fldJMM3oKOkwqfw3u",
  jointingCerts: "fldP5JnQHoZksIcvV", completionPack: "fldT1OCGuzIAiRVO1", sornClosed: "fld7AgeoWl8cqcmkz",
  sornDisc: "fldNbFyXmKHyaTlZW", sornConn: "fldkKH8k5oGDDrkHp", sornHv: "fldoVnW4ZjSxv5oqE",
  asLaid: "fldb3xoMFrv81M7N3", s50Licence: "fldpVHVLarQxQxsUE", s50Reinst: "fld958GgFZF3Um02x",
};
const S = { stage: "fldIPnzIh9SObJiEi", job: "fldOCj70rTvpT2uf0", status: "fld73j2BgE2pbldQU", no: "fldliOpOolp9y69om" };
const IV = { no: "fldqBGO8SdoM8odMr", job: "fldSH3cRmbtv1EVu2", outstanding: "flddi9SU4lxSQn5p6", daysOverdue: "fldpr3gwRcZPwBQRG" };
const H = { item: "fld5VkTfiIBMxgFX0", owned: "fld33tkBIOFWtN4FW", status: "fldwAz3h9ekCOUpDp", job: "fldYEz0hdehYNjvhx" };
const OWNERS = ["Aaron", "Phil", "Ciaran"];
const FROM = "Close-out check";

const nm = (v) => (v && typeof v === "object" ? v.name : v) || "";
const gbp = (n) => "£" + Number(n || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const has = (v) => (Array.isArray(v) ? v.length > 0 : !!v);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const ddmm = () => new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "2-digit" }).format(new Date());
const token = () => { const b = crypto.getRandomValues(new Uint8Array(18)); let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const enc = encodeURIComponent;

async function write(at, env, table, method, records) {
  for (let i = 0; i < records.length; i += 10)
    await at(env, table, { method, body: JSON.stringify({ records: records.slice(i, i + 10), typecast: true, returnFieldsByFieldId: true }) });
}

// The loose ends for one job, as short lines.
function looseEnds(job, invoices, hires, openStages) {
  const f = job.fields; const out = [];
  const services = (f[J.services] || []).map(nm);

  // money
  const owed = invoices.reduce((s, i) => s + Number(i.fields[IV.outstanding] || 0), 0);
  if (owed > 0.005) {
    const overdue = invoices.filter((i) => Number(i.fields[IV.daysOverdue] || 0) > 0);
    out.push(`${gbp(owed)} still owed by the client` + (overdue.length ? ` (${overdue.map((i) => `${i.fields[IV.no] || "invoice"} ${i.fields[IV.daysOverdue]} days overdue`).join(", ")})` : ""));
  }
  if (Number(f[J.posNotBilled] || 0) > 0.005) out.push(`${gbp(f[J.posNotBilled])} on POs suppliers haven't invoiced yet`);
  if (Number(f[J.costsUnpaid] || 0) > 0.005) out.push(`${gbp(f[J.costsUnpaid])} of supplier invoices still unpaid`);

  // paperwork, per service
  const elec = services.includes("Electrical"), sub = services.includes("Electrical (subcontract)");
  const civils = services.includes("Civils") || services.includes("Drainage");
  if (elec || sub) { if (!has(f[J.jointingCerts])) out.push("Jointing certificates not uploaded"); }
  if (elec) {
    if (!f[J.completionPack]) out.push("Completion pack not sent to the DNO");
    if ((f[J.sornDisc] || f[J.sornConn] || f[J.sornHv]) && !f[J.sornClosed]) out.push("SORN not closed");
  }
  if (civils) {
    if (!has(f[J.asLaid])) out.push("As-laid drawings not uploaded");
    if (f[J.s50Licence] && !f[J.s50Reinst]) out.push("Section 50 reinstatement notice not sent");
  }
  // Gas / Water close-out paperwork: add here once the steps are settled.

  // kit and stages
  if (hires.length) out.push(`Hired kit not off-hired: ${hires.map((h) => h.fields[H.item] || "item").slice(0, 4).join(", ")}${hires.length > 4 ? ` +${hires.length - 4} more` : ""}`);
  const stages = openStages.filter((s) => !/all invoices settled/i.test(s.fields[S.stage] || ""));
  if (stages.length) out.push(`${stages.length} stage${stages.length === 1 ? "" : "s"} not ticked off: ${stages.slice(0, 3).map((s) => String(s.fields[S.stage] || "").replace(/^\d+\s*/, "")).join(", ")}${stages.length > 3 ? "…" : ""}`);
  return out;
}

export async function runCloseout(env, D) {
  const at = D.at;
  const res = { checked: 0, created: 0, updated: 0, reopened: 0, cleared: 0 };

  // 1. jobs with "Works complete" done
  const done = await listAll(at, env, T.stages, `&fields[]=${S.job}&filterByFormula=${enc(`AND(FIND('Works complete',{Stage}),{Status}='Done')`)}`);
  const jobIds = [...new Set(done.flatMap((s) => s.fields[S.job] || []))];
  // CO items that already exist (any status), newest wins
  const coItems = await listAll(at, env, T.items, `&filterByFormula=${enc(`LEFT({Item ID},3)='CO-'`)}`);
  const coByRef = new Map();
  for (const r of coItems.sort((a, b) => String(a.createdTime).localeCompare(String(b.createdTime)))) coByRef.set(r.fields[I.id], r);

  const jobs = [];
  for (let i = 0; i < jobIds.length; i += 40) {
    const chunk = jobIds.slice(i, i + 40);
    jobs.push(...(await listAll(at, env, T.jobs, `&filterByFormula=${enc(`OR(${chunk.map((id) => `RECORD_ID()='${id}'`).join(",")})`)}`)));
  }
  const live = jobs.filter((j) => nm(j.fields[J.status]) !== "Lost / declined");
  if (!live.length && !coItems.length) return res;

  // 2. supporting records
  const [invoices, hires, openStages] = await Promise.all([
    listAll(at, env, T.inv, `&fields[]=${IV.no}&fields[]=${IV.job}&fields[]=${IV.outstanding}&fields[]=${IV.daysOverdue}&filterByFormula=${enc(`{Outstanding}>0`)}`),
    listAll(at, env, T.hire, `&fields[]=${H.item}&fields[]=${H.job}&filterByFormula=${enc(`AND({Owned / Hired}='Hired',{Status}!='Returned / off-hired')`)}`).catch(() => []),
    listAll(at, env, T.stages, `&fields[]=${S.stage}&fields[]=${S.job}&fields[]=${S.no}&filterByFormula=${enc(`{Open}=1`)}`),
  ]);
  const byJob = (recs, field) => { const m = new Map(); for (const r of recs) for (const j of r.fields[field] || []) { if (!m.has(j)) m.set(j, []); m.get(j).push(r); } return m; };
  const invBy = byJob(invoices, IV.job), hireBy = byJob(hires, H.job), stageBy = byJob(openStages, S.job);
  for (const arr of stageBy.values()) arr.sort((a, b) => Number(a.fields[S.no] || 0) - Number(b.fields[S.no] || 0));

  // 3. one to-do per job, for each of the three owners
  const add = [], upd = [], seen = new Set();
  const closeIt = (r, note) => upd.push({ id: r.id, fields: { [I.status]: "Done", [I.closedVia]: FROM, [I.closedOn]: new Date().toISOString(), [I.notes]: [r.fields[I.notes], `${ddmm()} ${note}`].filter(Boolean).join("\n") } });
  for (const job of live) {
    res.checked++;
    const f = job.fields; const ref = String(f[J.ref] || "").trim(); if (!ref) continue;
    const ends = looseEnds(job, invBy.get(job.id) || [], hireBy.get(job.id) || [], stageBy.get(job.id) || []);
    const title = `Close out ${ref} ${String(f[J.site] || "").split(/[,\n]/)[0]}`.trim().slice(0, 120);
    const detail = ends.map((e) => `• ${e}`).join("\n");
    const mine = OWNERS.map((o) => ({ owner: o, id: `CO-${ref}~${o}`, have: coByRef.get(`CO-${ref}~${o}`) }));
    mine.forEach((m) => seen.add(m.id));
    const isOpen = (r) => r && nm(r.fields[I.status]) === "Open";
    if (!ends.length) { for (const m of mine) if (isOpen(m.have)) { closeIt(m.have, "Close-out check: all clear"); res.cleared++; } continue; }
    // ticked off by a person (not the AI or this check) with the same loose ends: done for everyone
    const tickedBy = mine.find((m) => m.have && !isOpen(m.have) && ![FROM, "AI (resolved by email)"].includes(nm(m.have.fields[I.closedVia])) && m.have.fields[I.detail] === detail);
    if (tickedBy) { for (const m of mine) if (isOpen(m.have)) closeIt(m.have, `Close-out check: ticked off by ${tickedBy.owner}`); continue; }
    for (const m of mine) {
      if (!m.have) { add.push({ fields: { [I.item]: title, [I.id]: m.id, [I.owner]: m.owner, [I.status]: "Open", [I.section]: "This week", [I.detail]: detail, [I.job]: ref, [I.from]: FROM, [I.raised]: today(), [I.token]: token() } }); continue; }
      const h = m.have.fields;
      if (isOpen(m.have)) {
        const fields = {};
        if (h[I.detail] !== detail) fields[I.detail] = detail;
        if (h[I.item] !== title) fields[I.item] = title;
        if (Object.keys(fields).length) { upd.push({ id: m.have.id, fields }); res.updated++; }
      } else {
        upd.push({ id: m.have.id, fields: { [I.status]: "Open", [I.closedVia]: null, [I.closedOn]: null, [I.detail]: detail, [I.item]: title, [I.owner]: m.owner, [I.ownerUser]: null, [I.section]: "This week",
          [I.notes]: [h[I.notes], `${ddmm()} Close-out check: loose ends changed`].filter(Boolean).join("\n"), [I.token]: h[I.token] || token() } });
        res.reopened++;
      }
    }
  }
  // CO items for jobs no longer in the list (e.g. Works complete un-ticked, or job lost) are closed
  for (const [id, r] of coByRef) if (!seen.has(id) && nm(r.fields[I.status]) === "Open") { upd.push({ id: r.id, fields: { [I.status]: "Done", [I.closedVia]: FROM, [I.closedOn]: new Date().toISOString() } }); res.cleared++; }

  if (add.length) { await write(at, env, T.items, "POST", add); res.created = add.length; }
  if (upd.length) await write(at, env, T.items, "PATCH", upd);
  return res;
}

export async function handleCloseoutHook(request, env, D) {
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "forbidden" }, 403);
  return D.json(await runCloseout(env, D));
}
