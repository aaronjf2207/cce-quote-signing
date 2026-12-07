// Re-sorts a job's SharePoint folder into the current folder layout.
//   POST /admin/job-folders   header x-admin-key: <ADMIN_KEY>
//   body {"action":"list"}                              -> every job folder under JOBS - AARONS BUILD
//   body {"folderId":"01…","dryRun":true}               -> the plan, nothing changed
//   body {"folderId":"01…","maxWrites":20}              -> does up to maxWrites moves/renames/creates, call again until done:true
//   body {"folderId":"01…","deleteEmpty":true}          -> also deletes the old numbered folders / Management Only job folder,
//                                                          ONLY if they are completely empty
// Nothing is ever overwritten: a name clash gets " (2)", " (3)"… added.

export const LAYOUT = [
  "Approved designs", "As Laids", "Client Docs", "Client Invoices, variation & PO's", "Client Quotations",
  "Completion Folder", "Correspondence", "Daci Folder", "Draft Design pack", "Expenses", "Gas",
  "Health & Safety", "IDNO Folder", "Photos", "Section 50", "Site Drawings", "Superseded",
  "Traffic management", "UKPN-SSE-DNO Docs", "Utility Searches", "Water", "Wayleaves and legals",
];
const INV = "Client Invoices, variation & PO's";

// first match wins
const RULES = [
  [/supersed|redundant/, "Superseded"],
  [/as[ -]?laid|as[ -]?built/, "As Laids"],
  [/approved/, "Approved designs"],
  [/draft/, "Draft Design pack"],
  [/daci/, "Daci Folder"],
  [/invoice|purchase order|\bpo'?s?\b|variation/, INV],
  [/expense|receipt|supplier quote|boq/, "Expenses"],
  [/quot/, "Client Quotations"],
  [/wayleave|legal|easement|deed/, "Wayleaves and legals"],
  [/section 50|\bs50\b|street ?works|permit/, "Section 50"],
  [/traffic|\btm\b|\btmp\b/, "Traffic management"],
  [/utility search|searches|line ?search|\bstats\b/, "Utility Searches"],
  [/idno|gtc|energy assets|idcsl|last mile|leep|\bbua\b|eclipse|fulcrum/, "IDNO Folder"],
  [/cadent|\bgas\b|\bsgn\b/, "Gas"],
  [/water|thames|affinity|anglian|sewer/, "Water"],
  [/ukpn|\bsse|\bdno\b|\bpoc\b|sorn|mpan/, "UKPN-SSE-DNO Docs"],
  [/completion|commission|test cert/, "Completion Folder"],
  [/photo/, "Photos"],
  [/rams|risk assess|method statement|h ?& ?s\b|health|safety|\bcpp\b/, "Health & Safety"],
  [/correspond/, "Correspondence"],
  [/drawing|layout|\bplans?\b|\.dwg$/, "Site Drawings"],
  [/client|\bloa\b|letter of authority/, "Client Docs"],
];
export const classify = (name) => {
  const n = String(name).toLowerCase();
  for (const [re, t] of RULES) if (re.test(n)) return t;
  return null;
};
// old numbered folders: default home, and whether everything inside goes there as-is
const NUMBERED = {
  "00": { t: "Client Quotations", whole: false },
  "01": { t: "Site Drawings", whole: false },
  "02": { t: "UKPN-SSE-DNO Docs", whole: false },
  "03": { t: "Section 50", whole: false },
  "04": { t: "Health & Safety", whole: true },
  "05": { t: "Completion Folder", whole: true },
  "06": { t: "Photos", whole: true },
  "07": { t: "Correspondence", whole: true },
  "99": { t: "Superseded", whole: true },
};
const lc = (s) => String(s).toLowerCase();

export function makeRestructure({ graph, dryRun = false, maxWrites = 20 }) {
  const kids = new Map(); // folderId -> array of {id,name,isFolder}
  const log = [], review = [];
  let writes = 0, fake = 0, stopped = false;

  async function list(id) {
    if (kids.has(id)) return kids.get(id);
    if (String(id).startsWith("dry:")) { kids.set(id, []); return []; }
    let url = `items/${id}/children?$select=id,name,folder,file&$top=999`, out = [];
    while (url) {
      const r = await graph(url);
      out.push(...(r.value || []).map((x) => ({ id: x.id, name: x.name, isFolder: !!x.folder })));
      url = r["@odata.nextLink"] ? r["@odata.nextLink"].replace(/^https:\/\/graph\.microsoft\.com\/v1\.0\/drives\/[^/]+\//, "") : null;
    }
    kids.set(id, out);
    return out;
  }
  const can = () => { if (writes >= maxWrites) { stopped = true; return false; } return true; };
  async function freeName(parentId, name) {
    const names = new Set((await list(parentId)).map((x) => lc(x.name)));
    if (!names.has(lc(name))) return name;
    const m = name.match(/^(.*?)(\.[^.]{1,6})?$/);
    for (let i = 2; ; i++) { const n = `${m[1]} (${i})${m[2] || ""}`; if (!names.has(lc(n))) return n; }
  }
  async function create(parentId, name) {
    if (!can()) return null;
    writes++;
    log.push(`create  ${name}`);
    let item = { id: `dry:${++fake}`, name, isFolder: true };
    if (!dryRun) {
      const r = await graph(`items/${parentId}/children`, { method: "POST", body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }) });
      item = { id: r.id, name: r.name, isFolder: true };
    }
    (await list(parentId)).push(item);
    kids.set(item.id, []);
    return item;
  }
  async function move(item, fromId, toId, toLabel, newName) {
    if (!can()) return false;
    const name = await freeName(toId, newName || item.name);
    writes++;
    log.push(`move    ${item.name}  ->  ${toLabel}${name !== item.name ? ` (as "${name}")` : ""}`);
    if (!dryRun) {
      await graph(`items/${item.id}`, { method: "PATCH", body: JSON.stringify({ parentReference: { id: toId }, name }) });
    }
    const from = await list(fromId);
    from.splice(from.findIndex((x) => x.id === item.id), 1);
    (await list(toId)).push({ ...item, name });
    return true;
  }
  async function rename(item, parentId, newName) {
    if (!can()) return false;
    writes++;
    log.push(`rename  ${item.name}  ->  ${newName}`);
    if (!dryRun) await graph(`items/${item.id}`, { method: "PATCH", body: JSON.stringify({ name: newName }) });
    const arr = await list(parentId);
    arr.find((x) => x.id === item.id).name = newName;
    return true;
  }

  // the job's top-level folder for a layout name (created if missing)
  async function target(rootId, t) {
    const hit = (await list(rootId)).find((x) => x.isFolder && lc(x.name) === lc(t));
    return hit || (await create(rootId, t));
  }
  // send a folder's contents to layout folder t (renaming the folder itself into place when t doesn't exist yet)
  async function absorbFolder(rootId, item, fromId, t) {
    const existing = (await list(rootId)).find((x) => x.isFolder && lc(x.name) === lc(t));
    if (!existing) return move(item, fromId, rootId, "job folder", t);
    for (const c of [...(await list(item.id))]) {
      if (stopped) return false;
      await move(c, item.id, existing.id, `${t}/`);
    }
    return true;
  }

  async function sortFolderContents(rootId, folder, dflt, whole, from) {
    for (const c of [...(await list(folder.id))]) {
      if (stopped) return;
      const cls = c.isFolder ? classify(c.name) : classify(c.name);
      const t = whole ? dflt : (cls || dflt);
      if (!t) { review.push(`${from}/${c.name}`); continue; }
      if (c.isFolder && (whole ? cls === dflt : !!cls)) await absorbFolder(rootId, c, folder.id, t);
      else {
        const T = await target(rootId, t);
        if (!T) return;
        await move(c, folder.id, T.id, `${t}/`);
      }
    }
  }

  async function run(rootId, mgmt) {
    const layoutLc = new Set(LAYOUT.map(lc));
    const empties = [];
    // 1. fix capitalisation of layout folders already there
    for (const c of [...(await list(rootId))]) {
      if (stopped) break;
      const canon = LAYOUT.find((t) => lc(t) === lc(c.name));
      if (c.isFolder && canon && canon !== c.name) await rename(c, rootId, canon);
    }
    // 2. old numbered folders
    for (const c of [...(await list(rootId))].filter((x) => x.isFolder && /^\d\d /.test(x.name))) {
      if (stopped) break;
      const spec = NUMBERED[c.name.slice(0, 2)];
      if (!spec) { review.push(c.name); continue; }
      const haveT = (await list(rootId)).some((x) => x.isFolder && lc(x.name) === lc(spec.t));
      if (spec.whole && !haveT) {
        if (!(await rename(c, rootId, spec.t))) break;
        // flatten a same-named folder inside (e.g. "05 Site Records/Completion")
        for (const k of [...(await list(c.id))].filter((x) => x.isFolder && classify(x.name) === spec.t)) {
          for (const g of [...(await list(k.id))]) { if (stopped) break; await move(g, k.id, c.id, `${spec.t}/`); }
          if (!stopped && !(await list(k.id)).length) empties.push({ id: k.id, name: `${spec.t}/${k.name}`, parentId: c.id });
        }
        continue;
      }
      await sortFolderContents(rootId, c, spec.t, spec.whole, c.name);
      if (stopped) break;
      if (!(await list(c.id)).length) {
        if (!(await list(rootId)).some((x) => x.isFolder && lc(x.name) === lc(spec.t))) await rename(c, rootId, spec.t);
        else empties.push({ id: c.id, name: c.name, parentId: rootId });
      }
    }
    // 3. anything else loose at the top
    for (const c of [...(await list(rootId))]) {
      if (stopped) break;
      if (c.isFolder && (layoutLc.has(lc(c.name)) || /^\d\d /.test(c.name))) continue;
      const t = classify(c.name);
      if (!t) { review.push(c.name); continue; }
      if (c.isFolder) await absorbFolder(rootId, c, rootId, t);
      else { const T = await target(rootId, t); if (T) await move(c, rootId, T.id, `${t}/`); }
    }
    // 4. Management Only copy of this job -> into the job folder
    if (mgmt && !stopped) {
      for (const c of [...(await list(mgmt.id))]) {
        if (stopped) break;
        const n = lc(c.name);
        if (c.isFolder && /supplier quote|boq/.test(n)) {
          const T = await target(rootId, "Expenses"); if (T) await move(c, mgmt.id, T.id, "Expenses/");
          continue;
        }
        const t = /invoice|po/.test(n) ? INV : /expense/.test(n) ? "Expenses" : classify(c.name) || INV;
        if (c.isFolder) await absorbFolder(rootId, c, mgmt.id, t);
        else { const T = await target(rootId, t); if (T) await move(c, mgmt.id, T.id, `${t}/`); }
      }
      if (!stopped && !(await list(mgmt.id)).length) empties.push({ id: mgmt.id, name: `Management Only/${mgmt.name}`, parentId: null });
    }
    // 5. any layout folders still missing
    for (const t of LAYOUT) { if (stopped) break; await target(rootId, t); }
    return empties;
  }
  return { run, list, log, review, get writes() { return writes; }, get stopped() { return stopped; } };
}
