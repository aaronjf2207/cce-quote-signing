# CCE quote signing service

The Cloudflare Worker behind quote-signing.completecivils.workers.dev: online quote signing, invoices,
the client enquiry / electrical / RFI forms, and SharePoint job folders for the CCE job system (Airtable).

Pushing to `main` deploys automatically through Cloudflare Workers Builds.

- `src/index.js` – routes, quotes, signing, invoices
- `src/enquiry.js`, `src/info.js`, `src/rfi.js` – client forms
- `src/folders.js`, `src/restructure.js` – SharePoint job folders
- `src/po.js` – PO request page (/po), PO approval → number + PDF, automatic Daci PO on quote acceptance
- `src/loa.js`, `src/loa-assets.js` – automatic Daci LOA (signed by Ciaran) for electrical jobs
- `src/assets.js` – embedded logos

Secrets live only in Cloudflare (Settings → Variables and Secrets), never in this repo.
