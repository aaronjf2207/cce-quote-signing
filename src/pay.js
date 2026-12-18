// Private pay (CCE Pay base, Aaron + Ciaran only).
//
// The Quoting Register keeps costing timesheets at the standard ganger / supervisor rates. What each person is
// actually paid per hour lives only in the CCE Pay base. Every 10 minutes this copies, one way, into CCE Pay:
//   - People: name, role, CIS and active from the Staff table (never touches Pay per Hour)
//   - Weekly Pay: one row per timesheet for the last few weeks, with hours worked / holiday / sick and its status
// Nothing is ever read back out of CCE Pay into the Quoting Register.

import { listAll } from "./po.js";

export const PAY_BASE = "appe18LqS2WfL46PI";
export const PAY_TABLES = ["tbleWjdxxMVb3o2Hx", "tbl3H4gHrla44QPv1"];
const P = { t: "tbleWjdxxMVb3o2Hx", name: "fldK0D9WJCU601CUn", role: "fld67wERHqyFs4Fbi", cis: "fldQhvEFh9KRPErsq", active: "fld2PeT5N9rKuDdsA", staffId: "fldkdUFsEagnGzx1J" };
const W = { t: "tbl3H4gHrla44QPv1", name: "fld3jxOAUGqMVH5rt", week: "fldBsQXwpXJo2iImz", hours: "fldwDR0W6Bv23GIzZ", hol: "fldE4lpXTILx3uJZD", sick: "fldNcfyOsSFd5R98W",
  status: "fldi5Dn1jwL5zxXyT", paid: "fldahe8EDDz5Qs6qt", tsId: "fldxK0z6PAHqOaSIY", person: "fldkKaNfWiknfnU7J" };

// Quoting Register
const STAFF = { t: "tbl7S1VMOwQAWc0VA", name: "fldV22DH1G7kP8rOp", role: "fldLETzfl0aNM108F", cis: "fldfcaVQxNM2tHEqv", active: "fldC68qMGEXCgmodg" };
const TS = { t: "tblupKxi1fsf4Ruks", person: "fldGimdaOZ5rXmN9Z", week: "fldZiuykjAGIjyS1K", status: "fldwqthjg213UvQmF" };
const EN = { t: "tblUDPKmDjrnpH0gy", ts: "fldzqtox1efCwPSuj", date: "fld0iwxGKOOnX6sxD", type: "fldqyDg2kDzPKDK54", hours: "fldWuhMd90zCZsicO" };
const WEEKS_BACK = 6;

const nm = (v) => (v && typeof v === "object" ? v.name : v) || "";
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100;
const isTest = (name) => /^test\b/i.test(String(name || "").trim());

async function writeMany(at, env, table, method, records) {
  for (let i = 0; i < records.length; i += 10)
    await at(env, table, { method, body: JSON.stringify({ records: records.slice(i, i + 10), typecast: true, returnFieldsByFieldId: true }) });
}

export async function runPaySync(env, D, opts = {}) {
  const skip = (name) => !opts.includeTest && isTest(name);
  const at = D.at;
  const out = { peopleAdded: 0, peopleUpdated: 0, weeksAdded: 0, weeksUpdated: 0 };

  // ---- People (names / roles only; pay is entered by hand in CCE Pay and never touched here)
  const [staff, people] = await Promise.all([
    listAll(at, env, STAFF.t, `&fields[]=${STAFF.name}&fields[]=${STAFF.role}&fields[]=${STAFF.cis}&fields[]=${STAFF.active}`),
    listAll(at, env, P.t, `&fields[]=${P.name}&fields[]=${P.role}&fields[]=${P.cis}&fields[]=${P.active}&fields[]=${P.staffId}`),
  ]);
  const byStaff = new Map(people.map((p) => [p.fields[P.staffId], p]));
  const addP = [], updP = [];
  for (const s of staff) {
    const name = String(s.fields[STAFF.name] || "").trim();
    if (!name || skip(name)) continue;
    const want = { [P.name]: name, [P.role]: nm(s.fields[STAFF.role]) || null, [P.cis]: !!s.fields[STAFF.cis], [P.active]: !!s.fields[STAFF.active] };
    const have = byStaff.get(s.id);
    if (!have) { addP.push({ fields: { ...want, [P.staffId]: s.id } }); continue; }
    const h = have.fields;
    if (h[P.name] !== want[P.name] || (nm(h[P.role]) || null) !== want[P.role] || !!h[P.cis] !== want[P.cis] || !!h[P.active] !== want[P.active]) updP.push({ id: have.id, fields: want });
  }
  if (addP.length) { await writeMany(at, env, P.t, "POST", addP); out.peopleAdded = addP.length; }
  if (updP.length) { await writeMany(at, env, P.t, "PATCH", updP); out.peopleUpdated = updP.length; }
  // fresh map staff id -> CCE Pay person id (includes anyone just added)
  const peopleNow = addP.length ? await listAll(at, env, P.t, `&fields[]=${P.staffId}`) : people;
  const personOf = new Map(peopleNow.map((p) => [p.fields[P.staffId], p.id]));

  // ---- Weekly Pay: hours per timesheet for the last few weeks
  const since = new Date(Date.now() - WEEKS_BACK * 7 * 86400000).toISOString().slice(0, 10);
  const tsFormula = encodeURIComponent(`IS_AFTER({Week Commencing}, '${since}')`);
  const enFormula = encodeURIComponent(`IS_AFTER({Date}, '${since}')`);
  const [sheets, entries, weeks] = await Promise.all([
    listAll(at, env, TS.t, `&fields[]=${TS.person}&fields[]=${TS.week}&fields[]=${TS.status}&filterByFormula=${tsFormula}`),
    listAll(at, env, EN.t, `&fields[]=${EN.ts}&fields[]=${EN.type}&fields[]=${EN.hours}&filterByFormula=${enFormula}`),
    listAll(at, env, W.t, `&fields[]=${W.tsId}&fields[]=${W.hours}&fields[]=${W.hol}&fields[]=${W.sick}&fields[]=${W.status}&fields[]=${W.paid}&fields[]=${W.person}&fields[]=${W.week}&fields[]=${W.name}`),
  ]);
  const sums = new Map();
  for (const e of entries) {
    const ts = (e.fields[EN.ts] || [])[0]; if (!ts) continue;
    const s = sums.get(ts) || { work: 0, hol: 0, sick: 0 };
    const type = nm(e.fields[EN.type]); const h = Number(e.fields[EN.hours] || 0);
    if (type === "Holiday") s.hol += h; else if (type === "Sick") s.sick += h; else s.work += h;
    sums.set(ts, s);
  }
  const staffName = new Map(staff.map((s) => [s.id, String(s.fields[STAFF.name] || "").trim()]));
  const byTs = new Map(weeks.map((w) => [w.fields[W.tsId], w]));
  const addW = [], updW = [];
  for (const t of sheets) {
    const staffId = (t.fields[TS.person] || [])[0];
    const name = staffName.get(staffId);
    if (!staffId || !name || skip(name) || !personOf.get(staffId)) continue;
    const week = t.fields[TS.week]; const s = sums.get(t.id) || { work: 0, hol: 0, sick: 0 };
    const label = `${name} – w/c ${new Date(week + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;
    const want = { [W.name]: label, [W.week]: week, [W.hours]: r2(s.work), [W.hol]: r2(s.hol), [W.sick]: r2(s.sick), [W.status]: nm(t.fields[TS.status]) || "", [W.person]: [personOf.get(staffId)] };
    const have = byTs.get(t.id);
    if (!have) { addW.push({ fields: { ...want, [W.tsId]: t.id } }); continue; }
    const h = have.fields;
    if (h[W.paid]) continue; // once marked paid, the row is left alone
    if (h[W.name] !== want[W.name] || h[W.week] !== want[W.week] || r2(h[W.hours]) !== want[W.hours] || r2(h[W.hol]) !== want[W.hol] || r2(h[W.sick]) !== want[W.sick]
      || (h[W.status] || "") !== want[W.status] || (h[W.person] || [])[0] !== want[W.person][0]) updW.push({ id: have.id, fields: want });
  }
  if (addW.length) { await writeMany(at, env, W.t, "POST", addW); out.weeksAdded = addW.length; }
  if (updW.length) { await writeMany(at, env, W.t, "PATCH", updW); out.weeksUpdated = updW.length; }
  return out;
}

export async function handlePaySyncHook(request, env, D) {
  if (!env.FOLDER_HOOK_KEY || request.headers.get("x-hook-key") !== env.FOLDER_HOOK_KEY) return D.json({ error: "forbidden" }, 403);
  return D.json(await runPaySync(env, D));
}
