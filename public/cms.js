const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

let state = {
  user: null,
  csrf: "",
  permissions: null,
  links: {},
  categories: { kasBesar: [], kasKecil: [] },
  entities: [],
  formOptions: { kas_besar: null, kas_kecil: null },
  driveUploadReady: false,
  driveUploadHint: "",
  driveUpload: null,
  hubSheetMode: true,
  sheetsReady: false,
  geminiReady: false
};

let toastTimer;

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 4200);
}

function escapeHtml(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function rupiah(value) {
  return new Intl.NumberFormat("id-ID", { style: "currency", currency: "IDR", maximumFractionDigits: 0 }).format(value || 0);
}

function formatTanggalId(iso) {
  const s = String(iso ?? "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return s || "—";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function sheetCell(row, pattern) {
  for (const [k, v] of Object.entries(row || {})) {
    if (String(k).startsWith("_")) continue;
    if (pattern.test(k)) return String(v ?? "").trim();
  }
  return "";
}

function formatPdfAmount(n) {
  return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(Math.round(Number(n) || 0));
}

function formatPdfLongDate(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso || "—";
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** Area gambar bukti di Word (A4 − margin 16mm, judul, + sengaja ~8% lebih kecil = pinggir putih). */
const WORD_BUKTI_PAGE_FILL = 0.92;
const WORD_BUKTI_MAX_W_MM = 178 * WORD_BUKTI_PAGE_FILL;
const WORD_BUKTI_MAX_H_MM = 228 * WORD_BUKTI_PAGE_FILL;

function mmToPx(mm) {
  return (mm / 25.4) * 96;
}

function fitBuktiImageForWord(naturalW, naturalH) {
  const maxWPx = mmToPx(WORD_BUKTI_MAX_W_MM);
  const maxHPx = mmToPx(WORD_BUKTI_MAX_H_MM);
  let w = Number(naturalW) || maxWPx;
  let h = Number(naturalH) || maxHPx * 0.65;
  const scale = Math.min(maxWPx / w, maxHPx / h, 1);
  const widthPx = Math.max(1, Math.round(w * scale));
  const heightPx = Math.max(1, Math.round(h * scale));
  const widthMm = (widthPx / 96) * 25.4;
  const heightMm = (heightPx / 96) * 25.4;
  const widthPt = Math.round((widthMm / 25.4) * 72);
  const heightPt = Math.round((heightMm / 25.4) * 72);
  return {
    widthPx,
    heightPx,
    widthCm: Math.round(widthMm) / 10,
    heightCm: Math.round(heightMm) / 10,
    widthPt,
    heightPt
  };
}

function measureDataUrlImage(dataUrl) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function wordBuktiImageMarkup(src, p, index) {
  const alt = escapeHtml(p.caption);
  const wPt = p.widthPt || 482;
  const hPt = p.heightPt || 620;
  const wPx = p.widthPx || Math.round(wPt / 0.75);
  const hPx = p.heightPx || Math.round(hPt / 0.75);
  const wCm = p.widthCm ?? Math.round((wPt / 72) * 2.54 * 10) / 10;
  const hCm = p.heightCm ?? Math.round((hPt / 72) * 2.54 * 10) / 10;
  const vmlId = `bukti_vml_${index}`;
  return `<!--[if gte vml 1]><v:shape id="${vmlId}" o:spid="_x0000_i${1025 + index}" type="#_x0000_t75" style="width:${wPt}pt;height:${hPt}pt;"><v:imagedata src="${src}" o:title="${alt}"/></v:shape><![endif]--><!--[if !vml]--><img src="${src}" alt="${alt}" width="${wPx}" height="${hPx}" style="width:${wCm}cm;height:${hCm}cm;"/><!--[endif]-->`;
}

function buildBuktiPageSections(buktiPages, imageSrc, wordLayout) {
  if (!buktiPages?.length) return "";
  const srcFor = typeof imageSrc === "function" ? imageSrc : p => p.dataUrl;
  return buktiPages
    .map((p, i) => {
      const src = srcFor(p, i);
      const imgHtml = wordLayout
        ? wordBuktiImageMarkup(src, p, i)
        : `<img src="${src}" alt="${escapeHtml(p.caption)}">`;
      return `<section class="page bukti-only">
        <div class="bukti-page-head">
          <span class="bukti-page-no">Bukti ${i + 1} / ${buktiPages.length}</span>
          <span>${escapeHtml(p.caption)}</span>
        </div>
        <div class="bukti-full" align="center">${imgHtml}</div>
      </section>`;
    })
    .join("");
}

function parseDataUrl(dataUrl) {
  const s = String(dataUrl || "");
  const m = s.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  if (!m) return null;
  return { mime: m[1].trim(), base64: m[2].replace(/\s/g, "") };
}

function wrapBase64Lines(b64) {
  const clean = String(b64 || "").replace(/\s/g, "");
  const lines = [];
  for (let i = 0; i < clean.length; i += 76) lines.push(clean.slice(i, i + 76));
  return lines.join("\r\n");
}

/** Word tidak menampilkan img data: — pakai MHTML + CID (didukung Word). */
function buildKasKeluarWordMhtml(vouchers, buktiPages, meta) {
  const boundary = `----=_GBC_Export_${Date.now().toString(36)}`;
  const html = buildKasKeluarHtml(vouchers, buktiPages, meta, {
    imageSrc: (_p, i) => `cid:bukti${i}`,
    wordImageLayout: true
  });
  const chunks = [
    "MIME-Version: 1.0\r\n",
    `Content-Type: multipart/related; boundary="${boundary}"; type="text/html"\r\n\r\n`,
    `--${boundary}\r\n`,
    `Content-Type: text/html; charset="utf-8"\r\n`,
    `Content-Transfer-Encoding: 8bit\r\n`,
    `Content-Location: file:///KasKeluar.htm\r\n\r\n`,
    html,
    "\r\n"
  ];
  buktiPages.forEach((p, i) => {
    const parsed = parseDataUrl(p.dataUrl);
    if (!parsed) return;
    chunks.push(
      `--${boundary}\r\n`,
      `Content-Type: ${parsed.mime}\r\n`,
      `Content-Transfer-Encoding: base64\r\n`,
      `Content-ID: <bukti${i}>\r\n\r\n`,
      wrapBase64Lines(parsed.base64),
      "\r\n"
    );
  });
  chunks.push(`--${boundary}--\r\n`);
  return chunks.join("");
}

function buildKasKeluarHtml(vouchers, buktiPages, meta, options) {
  const imageSrc = options?.imageSrc;
  const wordImageLayout = Boolean(options?.wordImageLayout);
  const pages = vouchers
    .map(v => {
      const penerima = v.penerima.length
        ? v.penerima.map(name => `<div>${escapeHtml(name)}</div>`).join("")
        : "<div>—</div>";
      const lines = v.lines
        .map(
          line => `<tr><td>${escapeHtml(line.name)}</td><td class="num">${escapeHtml(formatPdfAmount(line.amount))}</td></tr>`
        )
        .join("");
      const notes = v.notes.length
        ? v.notes.map(note => `<div>${escapeHtml(note)}</div>`).join("")
        : "<div>—</div>";
      return `<section class="page">
        <header class="brand">
          <div>
            <b>${escapeHtml(v.entity)}</b>
            <small>${escapeHtml(meta.kindLabel)} · GBC Expense Management</small>
          </div>
          <div class="doc-title">Pembayaran</div>
        </header>
        <div class="meta">
          <div class="box">
            <div class="box-label">Penerima</div>
            ${penerima}
          </div>
          <div class="box pay">
            <h2>Pembayaran</h2>
            <div class="kv"><span>Nomor</span><b>: ${escapeHtml(v.nomor)}</b></div>
            <div class="kv"><span>Tanggal</span><b>: ${escapeHtml(formatPdfLongDate(v.date))}</b></div>
            <div class="kv"><span>Sumber dana</span><b>: ${escapeHtml(v.sumber)}</b></div>
          </div>
        </div>
        <table>
          <thead><tr><th>Nama Beban/Biaya</th><th class="num">Nilai</th></tr></thead>
          <tbody>${lines}</tbody>
        </table>
        <div class="foot">
          <div>
            <div class="box-label">Keterangan</div>
            ${notes}
          </div>
          <div class="total"><span>Total</span><b>${escapeHtml(formatPdfAmount(v.total))}</b></div>
        </div>
        <div class="sign">Disetujui Oleh,<div class="line"></div><span>Tgl.</span></div>
      </section>`;
    })
    .join("");
  const buktiHtml = buildBuktiPageSections(buktiPages, imageSrc, wordImageLayout);
  const htmlNs = wordImageLayout
    ? `xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns:v="urn:schemas-microsoft-com:vml"`
    : `xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"`;
  return `<!doctype html><html lang="id" ${htmlNs}><head><meta charset="utf-8"><title>${escapeHtml(meta.title)}</title>
<meta name="ProgId" content="Word.Document">
<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->
<style>
  ${wordImageLayout ? "v\\:* { behavior: url(#default#VML); display: inline-block; }\n  " : ""}
  @page { size: A4; margin: 16mm; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #1e293b; font: 12px "Segoe UI", sans-serif; }
  .page { page-break-after: always; }
  .page:last-child { page-break-after: auto; }
  .brand { display: flex; justify-content: space-between; align-items: flex-end; margin-bottom: 22px; }
  .brand b { display: block; font-size: 22px; }
  .brand small, .doc-title { color: #64748b; }
  .doc-title { font-size: 18px; font-weight: 700; color: #0f172a; }
  .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-bottom: 22px; }
  .box { border: 1px solid #cbd5e1; background: #f8fafc; padding: 8px 10px; min-height: 92px; }
  .box-label, .kv span { font-weight: 700; }
  .pay h2 { margin: 0 0 8px; font-size: 18px; }
  .kv { display: grid; grid-template-columns: 92px 1fr; gap: 6px; margin: 2px 0; }
  table { width: 100%; border-collapse: collapse; }
  th { background: #1e3a5f; color: #fff; text-align: left; padding: 7px 8px; }
  td { padding: 6px 8px; border-bottom: 1px solid #e2e8f0; }
  .num { text-align: right; white-space: nowrap; }
  .foot { display: grid; grid-template-columns: 1fr 220px; gap: 16px; margin-top: 8px; }
  .total { display: flex; justify-content: space-between; background: #1e3a5f; color: #fff; padding: 8px 10px; align-self: end; font-weight: 700; }
  .sign { margin-top: 36px; margin-left: auto; width: 220px; }
  .line { border-bottom: 1px solid #0f172a; height: 48px; margin: 8px 0; }
  .bukti-only { padding-top: 8px; }
  .bukti-page-head { display: flex; flex-direction: column; gap: 4px; font-size: 12px; margin-bottom: 10px; color: #334155; }
  .bukti-page-no { font-weight: 700; color: #1e3a5f; }
  .bukti-full { min-height: 88vh; display: flex; align-items: center; justify-content: center; text-align: center; }
  .bukti-full img { max-width: 100%; max-height: 88vh; width: auto; height: auto; object-fit: contain; }
  ${wordImageLayout ? `.bukti-only .bukti-full { min-height: 0; display: block; margin-top: 6pt; }\n  ` : ""}
</style></head><body>${pages}${buktiHtml}</body></html>`;
}

async function fetchBuktiAsDataUrl(fileId) {
  if (!fileId) return null;
  try {
    const res = await fetch(`/api/export/bukti/${encodeURIComponent(fileId)}`, { credentials: "same-origin" });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function collectSortedBuktiItems(rows) {
  const items = [];
  const sortedRows = [...rows].sort((a, b) => {
    const d = String(a._date || "").localeCompare(String(b._date || ""));
    if (d) return d;
    const ent = sheetCell(a, /entitas/i).localeCompare(sheetCell(b, /entitas/i), "id");
    if (ent) return ent;
    return (Number(a._rowNumber) || 0) - (Number(b._rowNumber) || 0);
  });
  for (const row of sortedRows) {
    const entity = sheetCell(row, /entitas/i) || "—";
    const date = row._date || "";
    const cat = row._category || sheetCell(row, /kategori/i) || "Bukti";
    const nama = sheetCell(row, /nama transaksi/i);
    const rawBukti = sheetCell(row, /bukti/i);
    const hrefs = resolveBuktiHrefs(rawBukti);
    hrefs.forEach((href, fileIdx) => {
      const id = driveFileIdFromPart(href);
      if (!id) return;
      const caption = [formatTanggalId(date), entity, cat, nama].filter(Boolean).join(" · ");
      items.push({
        id,
        caption,
        sortKey: `${date}|${entity}|${String(row._rowNumber || 0).padStart(8, "0")}|${fileIdx}`
      });
    });
  }
  return items;
}

async function buildBuktiPagesFromRows(rows) {
  const items = collectSortedBuktiItems(rows);
  const maxTotal = 60;
  const pages = [];
  for (const item of items) {
    if (pages.length >= maxTotal) break;
    const dataUrl = await fetchBuktiAsDataUrl(item.id);
    if (!dataUrl) continue;
    const measured = await measureDataUrlImage(dataUrl);
    const fit = fitBuktiImageForWord(measured?.w, measured?.h);
    pages.push({ dataUrl, caption: item.caption, ...fit });
  }
  return pages;
}

function downloadKasKeluarFile(html, filename, mime) {
  const blob = new Blob(["\ufeff", html], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function fieldVal(form, name) {
  const el = form.querySelector(`[name="${name}"]`);
  return String(el?.value ?? "").trim();
}

function buktiItemKey(item) {
  const id = String(item?.id || "").trim();
  if (id) return `id:${id}`;
  return `href:${String(item?.href || item?.name || "").trim()}`;
}

function formatBuktiConfirmLine(item) {
  const name = String(item?.name || "Bukti").trim();
  const id = String(item?.id || "").trim();
  if (id) return `${name} (ID …${id.slice(-8)})`;
  const href = String(item?.href || "").trim();
  if (href.length > 48) return `${name} — ${href.slice(0, 32)}…`;
  return href ? `${name} — ${href}` : name;
}

function revisiPayloadFromForm(form) {
  const picked = fieldVal(form, "category");
  return {
    tanggal: fieldVal(form, "tanggal"),
    entitas: fieldVal(form, "entitas"),
    category: picked,
    categoryOther: picked === OTHER_CATEGORY ? fieldVal(form, "categoryOther") : "",
    namaTransaksi: fieldVal(form, "namaTransaksi"),
    amount: fieldVal(form, "amount"),
    keterangan: fieldVal(form, "keterangan"),
    dibayarkan: fieldVal(form, "dibayarkan"),
    sumberDana: fieldVal(form, "sumberDana"),
    pic: fieldVal(form, "pic")
  };
}

function revisiCategoryLabel(p) {
  if (p?.category === OTHER_CATEGORY && p?.categoryOther) {
    return `${OTHER_CATEGORY} — ${p.categoryOther}`;
  }
  return String(p?.category || "—");
}

function snapshotRevisiOriginalPayload(payload) {
  let category = payload.category || "";
  let categoryOther = String(payload.categoryOther || "").trim();
  const otherMatch = /^Beban lainnya\s*[—–-]\s*(.*)$/i.exec(category);
  if (otherMatch) {
    category = OTHER_CATEGORY;
    categoryOther = categoryOther || String(otherMatch[1] || "").trim();
  }
  return {
    tanggal: String(payload.tanggal || "").trim(),
    entitas: String(payload.entitas || "").trim(),
    category,
    categoryOther,
    namaTransaksi: String(payload.namaTransaksi || "").trim(),
    amount: String(payload.amount ?? "").trim(),
    keterangan: String(payload.keterangan || "").trim(),
    dibayarkan: String(payload.dibayarkan || "").trim(),
    sumberDana: String(payload.sumberDana || "").trim(),
    pic: String(payload.pic || "").trim()
  };
}

function buildRevisiFieldChanges(before, after) {
  const rows = [];
  const push = (label, from, to, fmt = v => String(v ?? "").trim() || "—") => {
    const a = fmt(from);
    const b = fmt(to);
    if (a !== b) rows.push({ label, from: a, to: b });
  };
  push("Tanggal", before.tanggal, after.tanggal, formatTanggalId);
  push("Entitas", before.entitas, after.entitas);
  push("Kategori", before, after, revisiCategoryLabel);
  push("Nama transaksi", before.namaTransaksi, after.namaTransaksi);
  push("Jumlah", before.amount, after.amount, v => {
    const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
    return Number.isFinite(n) && n > 0 ? rupiah(n) : String(v ?? "").trim() || "—";
  });
  push("Dibayarkan kepada", before.dibayarkan, after.dibayarkan);
  push("Sumber dana", before.sumberDana, after.sumberDana);
  push("Keterangan", before.keterangan, after.keterangan);
  push("PIC", before.pic, after.pic);
  return rows;
}

function buildRevisiBuktiChangeSummary(originalBukti, keptBukti, uploadHeld) {
  const origKeys = new Set(originalBukti.map(buktiItemKey));
  const keptKeys = new Set(keptBukti.map(buktiItemKey));
  const removed = originalBukti.filter(i => !keptKeys.has(buktiItemKey(i)));
  const kept = keptBukti.filter(i => origKeys.has(buktiItemKey(i)));
  const addedLinks = keptBukti.filter(i => !origKeys.has(buktiItemKey(i)));
  const addedFiles = (uploadHeld || []).map(f => String(f.name || "file").trim()).filter(Boolean);
  return { removed, kept, addedLinks, addedFiles };
}

function buktiChangeListHtml(label, items, emptyNote) {
  if (!items.length) return "";
  const list = items.map(i => `<li>${escapeHtml(typeof i === "string" ? i : formatBuktiConfirmLine(i))}</li>`).join("");
  return `<p class="confirm-bukti-change-head"><strong>${escapeHtml(label)}</strong></p><ul class="confirm-bukti-list">${list}</ul>`;
}

/** Modal konfirmasi sebelum simpan revisi — ringkasan field + bukti (dari / ke). */
function showRevisiSaveConfirmModal(summary) {
  return new Promise(resolve => {
    document.getElementById("revisiSaveConfirmModal")?.remove();
    const fieldRows = summary.fieldChanges || [];
    const b = summary.bukti || {};
    const buktiParts = [
      buktiChangeListHtml(
        "Dihapus (ke sampah Drive saat simpan):",
        b.removed || [],
        "Tidak ada bukti yang dihapus."
      ),
      buktiChangeListHtml("Tetap disimpan:", b.kept || [], ""),
      buktiChangeListHtml("Baru (link ditambahkan):", b.addedLinks || [], ""),
      buktiChangeListHtml("Baru (file akan di-upload):", b.addedFiles || [], "")
    ].filter(Boolean);
    const buktiUnchanged =
      !b.removed?.length && !b.addedLinks?.length && !b.addedFiles?.length && (b.kept?.length || 0) > 0;
    const buktiHtml = buktiUnchanged
      ? `<p class="confirm-bukti-unchanged">Bukti tidak berubah (${b.kept.length} file).</p>`
      : `<div class="confirm-bukti-changes">${buktiParts.join("")}</div>`;

    const fieldHtml =
      fieldRows.length > 0
        ? fieldRows
            .map(
              r => `<div class="confirm-row confirm-row-change"><dt>${escapeHtml(r.label)}</dt><dd><span class="confirm-from">${escapeHtml(r.from)}</span> <span class="confirm-arrow" aria-hidden="true">→</span> <span class="confirm-to">${escapeHtml(r.to)}</span></dd></div>`
            )
            .join("")
        : `<p class="confirm-bukti-unchanged">Tidak ada perubahan pada field data (hanya bukti berubah).</p>`;

    const overlay = document.createElement("div");
    overlay.id = "revisiSaveConfirmModal";
    overlay.className = "confirm-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "revisiSaveConfirmTitle");
    overlay.innerHTML = `
      <button type="button" class="confirm-modal-backdrop" aria-label="Tutup"></button>
      <div class="confirm-modal-panel">
        <div class="confirm-modal-head">
          <span class="confirm-modal-badge">Revisi</span>
          <h3 id="revisiSaveConfirmTitle">Konfirmasi simpan revisi</h3>
          <p class="confirm-modal-lead">Periksa perubahan untuk <strong>baris #${escapeHtml(String(summary.rowNo || ""))}</strong> sebelum data disimpan ke spreadsheet dan Drive.</p>
        </div>
        <h4 class="confirm-subhead">Perubahan data</h4>
        <dl class="confirm-summary">${fieldHtml}</dl>
        <h4 class="confirm-subhead">Bukti transaksi</h4>
        <div class="confirm-summary confirm-summary-bukti">${buktiHtml}</div>
        <p class="confirm-modal-note">Bukti yang dihapus (×) akan dipindahkan ke sampah Google Drive. Upload/link baru aktif setelah Anda klik simpan.</p>
        <div class="confirm-modal-actions">
          <button type="button" class="btn btn-soft btn-full-mobile" id="revisiSaveConfirmCancel">Batal, periksa lagi</button>
          <button type="button" class="btn btn-primary btn-full-mobile" id="revisiSaveConfirmOk">Ya, simpan revisi</button>
        </div>
      </div>`;

    document.body.append(overlay);
    document.body.classList.add("confirm-modal-open");

    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      document.body.classList.remove("confirm-modal-open");
      resolve(ok);
    };
    const onKey = ev => {
      if (ev.key === "Escape") finish(false);
    };
    document.addEventListener("keydown", onKey);
    overlay.querySelector("#revisiSaveConfirmCancel").addEventListener("click", () => finish(false));
    overlay.querySelector(".confirm-modal-backdrop").addEventListener("click", () => finish(false));
    overlay.querySelector("#revisiSaveConfirmOk").addEventListener("click", () => finish(true));
    requestAnimationFrame(() => overlay.querySelector("#revisiSaveConfirmOk")?.focus());
  });
}

/** Modal verifikasi sebelum submit transaksi (hindari kepencet). */
function showTxSubmitConfirmModal(summary) {
  return new Promise(resolve => {
    document.getElementById("txConfirmModal")?.remove();
    const kind = summary.kindLabel || "Kas Kecil";
    const dest = summary.destinationTab ? ` (tab ${summary.destinationTab})` : "";
    const buktiHtml =
      summary.buktiFiles?.length > 0
        ? `<ul class="confirm-bukti-list">${summary.buktiFiles
            .map(f => `<li>${escapeHtml(f)}</li>`)
            .join("")}</ul>`
        : escapeHtml(summary.buktiLink || "—");

    const rows = [
      ["Tanggal", formatTanggalId(summary.tanggal)],
      ["Entitas", summary.entitas],
      ["Kategori", summary.category],
      ["Nama transaksi", summary.namaTransaksi],
      ["Jumlah", summary.amountLabel],
      ["Dibayarkan kepada", summary.dibayarkan],
      ["Sumber dana", summary.sumberDana],
      ["Keterangan", summary.keterangan || "—"],
      ["Bukti", buktiHtml],
      ["PIC", summary.pic]
    ];

    const overlay = document.createElement("div");
    overlay.id = "txConfirmModal";
    overlay.className = "confirm-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "txConfirmTitle");
    overlay.innerHTML = `
      <button type="button" class="confirm-modal-backdrop" aria-label="Tutup"></button>
      <div class="confirm-modal-panel">
        <div class="confirm-modal-head">
          <span class="confirm-modal-badge">Verifikasi</span>
          <h3 id="txConfirmTitle">Konfirmasi pengiriman</h3>
          <p class="confirm-modal-lead">Apakah Anda yakin kirim transaksi dengan detail berikut ke <strong>${escapeHtml(kind)}</strong>${escapeHtml(dest)}?</p>
        </div>
        <dl class="confirm-summary">
          ${rows
            .map(([label, val]) => {
              const isHtml = label === "Bukti" && summary.buktiFiles?.length;
              return `<div class="confirm-row"><dt>${escapeHtml(label)}</dt><dd>${isHtml ? val : escapeHtml(String(val || "—"))}</dd></div>`;
            })
            .join("")}
        </dl>
        <p class="confirm-modal-note">Setelah dikirim, data masuk spreadsheet dan bukti di-upload ke Drive. Periksa kembali sebelum melanjutkan.</p>
        <div class="confirm-modal-actions">
          <button type="button" class="btn btn-soft btn-full-mobile" id="txConfirmCancel">Batal, periksa lagi</button>
          <button type="button" class="btn btn-primary btn-full-mobile" id="txConfirmOk">Ya, kirim &amp; simpan</button>
        </div>
      </div>`;

    document.body.append(overlay);
    document.body.classList.add("confirm-modal-open");

    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      document.body.classList.remove("confirm-modal-open");
      resolve(ok);
    };

    const onKey = ev => {
      if (ev.key === "Escape") finish(false);
    };
    document.addEventListener("keydown", onKey);

    overlay.querySelector("#txConfirmCancel").addEventListener("click", () => finish(false));
    overlay.querySelector(".confirm-modal-backdrop").addEventListener("click", () => finish(false));
    overlay.querySelector("#txConfirmOk").addEventListener("click", () => finish(true));

    requestAnimationFrame(() => overlay.querySelector("#txConfirmOk")?.focus());
  });
}

/** Konfirmasi sebelum kirim batch (maks. 10 transaksi, satu entitas). */
function showBatchSubmitConfirmModal(summary) {
  return new Promise(resolve => {
    document.getElementById("batchTxConfirmModal")?.remove();
    const kind = summary.kindLabel || "Kas Kecil";
    const dest = summary.destinationTab ? ` (tab ${summary.destinationTab})` : "";
    const lines = summary.lines || [];
    const rowsHtml = lines
      .map(line => {
        const bukti =
          line.buktiFiles?.length > 0
            ? `${line.buktiFiles.length} file (${escapeHtml(line.buktiFiles.map(f => f.name).join(", "))})`
            : line.buktiLink
              ? `Link: ${escapeHtml(line.buktiLink)}`
              : "—";
        return `<tr>
          <th scope="row">#${line.index}</th>
          <td>${escapeHtml(formatTanggalId(line.tanggal))}</td>
          <td>${escapeHtml(line.categoryLabel)}</td>
          <td>${escapeHtml(line.namaTransaksi || "—")}</td>
          <td>${escapeHtml(line.amountLabel)}</td>
          <td>${escapeHtml(line.sumberDana || "—")}</td>
          <td class="batch-confirm-bukti">${bukti}</td>
        </tr>`;
      })
      .join("");

    const overlay = document.createElement("div");
    overlay.id = "batchTxConfirmModal";
    overlay.className = "confirm-modal";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "batchTxConfirmTitle");
    overlay.innerHTML = `
      <button type="button" class="confirm-modal-backdrop" aria-label="Tutup"></button>
      <div class="confirm-modal-panel batch-confirm-panel">
        <div class="confirm-modal-head">
          <span class="confirm-modal-badge">Batch</span>
          <h3 id="batchTxConfirmTitle">Konfirmasi kirim ${lines.length} transaksi</h3>
          <p class="confirm-modal-lead">Semua baris akan disimpan untuk entitas <strong>${escapeHtml(summary.entitas)}</strong> ke <strong>${escapeHtml(kind)}</strong>${escapeHtml(dest)}. Proses berjalan satu per satu (upload bukti + spreadsheet), rekap diperbarui sekali di akhir.</p>
        </div>
        <div class="confirm-summary batch-confirm-table-wrap">
          <table class="batch-confirm-table">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Tanggal</th>
                <th scope="col">Kategori</th>
                <th scope="col">Nama</th>
                <th scope="col">Jumlah</th>
                <th scope="col">Sumber dana</th>
                <th scope="col">Bukti</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
        <p class="confirm-modal-note">Setelah Anda klik kirim, progress bar menampilkan transaksi ke berapa yang sedang diproses.</p>
        <div class="confirm-modal-actions">
          <button type="button" class="btn btn-soft btn-full-mobile" id="batchTxConfirmCancel">Batal, periksa lagi</button>
          <button type="button" class="btn btn-primary btn-full-mobile" id="batchTxConfirmOk">Ya, kirim ${lines.length} transaksi</button>
        </div>
      </div>`;

    document.body.append(overlay);
    document.body.classList.add("confirm-modal-open");

    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      document.removeEventListener("keydown", onKey);
      overlay.remove();
      document.body.classList.remove("confirm-modal-open");
      resolve(ok);
    };
    const onKey = ev => {
      if (ev.key === "Escape") finish(false);
    };
    document.addEventListener("keydown", onKey);
    overlay.querySelector("#batchTxConfirmCancel").addEventListener("click", () => finish(false));
    overlay.querySelector(".confirm-modal-backdrop").addEventListener("click", () => finish(false));
    overlay.querySelector("#batchTxConfirmOk").addEventListener("click", () => finish(true));
    requestAnimationFrame(() => overlay.querySelector("#batchTxConfirmOk")?.focus());
  });
}

function buildBatchLineFormData(entitas, line) {
  const fd = new FormData();
  fd.set("entitas", entitas);
  fd.set("tanggal", line.tanggal);
  fd.set("category", line.category);
  if (line.category === OTHER_CATEGORY && line.categoryOther) {
    fd.set("categoryOther", line.categoryOther);
  }
  fd.set("namaTransaksi", line.namaTransaksi);
  fd.set("amount", line.amount);
  fd.set("keterangan", line.keterangan);
  fd.set("dibayarkan", line.dibayarkan);
  fd.set("sumberDana", line.sumberDana);
  const buktiLink = normalizeBuktiLinkInput(line.bukti);
  if (buktiLink) fd.set("bukti", buktiLink);
  const fileInput = line.card?.querySelector('input[type="file"]');
  if (fileInput?.files?.length) {
    for (const f of fileInput.files) fd.append("buktiFiles", f);
  }
  return fd;
}

function compactRupiah(value) {
  const v = Number(value) || 0;
  if (Math.abs(v) >= 1e9) return "Rp" + (v / 1e9).toFixed(1) + "M";
  if (Math.abs(v) >= 1e6) return "Rp" + (v / 1e6).toFixed(1) + "jt";
  if (Math.abs(v) >= 1e3) return "Rp" + (v / 1e3).toFixed(0) + "rb";
  return "Rp" + Math.round(v);
}

function todayIso() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jakarta",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function prettyHeader(raw) {
  let s = String(raw || "").trim();
  if (!s) return "Kolom";
  s = s.replace(/^\d+\.\s*/, "");
  const alias = {
    Timestamp: "Waktu submit"
  };
  return alias[s] || s;
}

function isHttpUrl(val) {
  const s = String(val || "").trim();
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function driveFileIdFromPart(part) {
  const s = String(part ?? "").trim();
  if (!s) return "";
  if (/drive\.google\.com\/drive\/folders\//i.test(s) || /\/folders\//i.test(s)) return "";
  if (/^[a-zA-Z0-9_-]{20,}$/.test(s) && !/^https?:/i.test(s)) return s;
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9_-]+)/,
    /googleusercontent\.com\/d\/([a-zA-Z0-9_-]+)/,
    /\/d\/([a-zA-Z0-9_-]+)/,
    /[?&]id=([a-zA-Z0-9_-]+)/
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m?.[1]) return m[1];
  }
  return "";
}

function extractGoogleDriveFileId(raw) {
  const hrefs = resolveBuktiHrefs(raw);
  if (!hrefs.length) return driveFileIdFromPart(raw);
  return driveFileIdFromPart(hrefs[0]);
}

/** Semua link bukti (baris baru / koma / titik koma). */
function resolveBuktiHrefs(raw) {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  const parts = s.split(/[\r\n]+|[,;]+/).map(p => p.trim()).filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const part of parts) {
    let href = "";
    if (/^https?:\/\//i.test(part)) href = part;
    else {
      const id = driveFileIdFromPart(part);
      if (id) href = `https://drive.google.com/file/d/${id}/view`;
    }
    if (href && !seen.has(href)) {
      seen.add(href);
      out.push(href);
    }
  }
  return out;
}

/** Link bukti pertama (kompatibilitas). */
function resolveBuktiHref(raw) {
  const hrefs = resolveBuktiHrefs(raw);
  return hrefs[0] || "";
}

function formatBuktiCellHtml(raw) {
  const hrefs = resolveBuktiHrefs(raw);
  if (!hrefs.length) {
    const s = String(raw ?? "").trim();
    return s ? escapeHtml(s) : '<span class="cell-empty">—</span>';
  }
  if (hrefs.length === 1) {
    return `<a class="cell-link" href="${escapeHtml(hrefs[0])}" target="_blank" rel="noopener noreferrer">Buka bukti ↗</a>`;
  }
  return `<span class="cell-bukti-multi">${hrefs
    .map(
      (href, i) =>
        `<a class="cell-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">Bukti ${i + 1} ↗</a>`
    )
    .join(" ")}</span>`;
}

function parseMoney(val) {
  const raw = String(val ?? "")
    .replace(/[^\d,.-]/g, "")
    .replace(/\.(?=\d{3}(\D|$))/g, "")
    .replace(",", ".");
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function formatSheetCell(header, value) {
  const v = String(value ?? "").trim();
  if (!v) return '<span class="cell-empty">—</span>';
  if (/bukti|lampiran|file upload/i.test(header.toLowerCase())) {
    return formatBuktiCellHtml(v);
  }
  const linkHref = isHttpUrl(v) ? v : "";
  if (linkHref) {
    const isDrive = /drive\.google|docs\.google/i.test(linkHref);
    const label = isDrive ? "Buka Drive ↗" : "Buka link ↗";
    return `<a class="cell-link" href="${escapeHtml(linkHref)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  }
  const h = header.toLowerCase();
  if (/jumlah|nominal|uang|amount|biaya|rp/i.test(h)) {
    const n = parseMoney(v);
    if (n !== null) return `<span class="cell-money">${escapeHtml(rupiah(n))}</span>`;
  }
  return escapeHtml(v);
}

function orderSheetHeaders(headers) {
  const list = (headers || []).filter(h => String(h || "").trim());
  const rank = (h) => {
    const l = h.toLowerCase();
    if (l === "timestamp") return 0;
    if (/tanggal/.test(l)) return 1;
    if (/entitas/.test(l)) return 2;
    if (/kategori/.test(l)) return 3;
    if (/nama transaksi/.test(l)) return 4;
    if (/jumlah|nominal|uang/.test(l)) return 5;
    if (/keterangan/.test(l)) return 6;
    if (/dibayarkan/.test(l)) return 7;
    if (/\bpic\b|person in charge|penanggung jawab/.test(l)) return 8;
    if (/sumber dana/.test(l)) return 9;
    if (/drive|image|bukti|lampiran|file upload|upload/.test(l)) return 10;
    return 40;
  };
  return list.slice().sort((a, b) => {
    const d = rank(a) - rank(b);
    return d !== 0 ? d : headers.indexOf(a) - headers.indexOf(b);
  });
}

const OWNER_BUSINESS_UNITS = [
  {
    id: "bkt",
    name: "PT Bersama Karunia Terang",
    short: "BKT",
    buktiUrl: "https://drive.google.com/drive/folders/1LiYyJkMDonyjQCN3ZMCWlOo_0baPOzXK?usp=sharing"
  },
  {
    id: "cv-anugerah",
    name: "CV Anugerah Impian Mandiri",
    short: "AIM",
    buktiUrl: "https://drive.google.com/drive/folders/1k6VQBmpofysURBDwA5bPe1Ebx5YHBals?usp=sharing"
  },
  {
    id: "mjl",
    name: "PT Mata Jendela Langit",
    short: "MJL",
    buktiUrl: "https://drive.google.com/drive/folders/1M0E5XEAChjGKRUhr9uKO7s1YVpxtOede?usp=sharing"
  },
  {
    id: "kediri",
    name: "Kediri",
    short: "KDR",
    buktiUrl: "https://drive.google.com/drive/folders/1t0WrK3kX0qU0UV5AKouw-c1NqaYTZpom?usp=sharing"
  },
  {
    id: "gbc",
    name: "GBC",
    short: "GBC",
    buktiUrl: "https://drive.google.com/drive/folders/1gqW2HwnUysen6V57Tn2eI5OxROictqtS?usp=sharing"
  }
];

function routeInfo() {
  const p = window.location.pathname;
  if (p.includes("/owner/business-units")) return { view: "ownerBu", kind: null, title: "Business Unit" };
  if (p.includes("/owner/dashboard")) return { view: "dashboard", kind: null, title: "Dashboard Owner" };
  if (p.includes("/admin/user-access")) return { view: "userAccess", kind: null, title: "User Access" };
  if (p.includes("/admin/form-options")) return { view: "formOptions", kind: null, title: "Opsi Form" };
  if (p.includes("/member/welcome")) return { view: "memberWelcome", kind: null, title: "Selamat datang" };
  if (p.includes("/kas-besar/revisi")) {
    return { view: "kas", kind: "kas_besar", layout: "revisi", title: "Bank — Revisi data" };
  }
  if (p.includes("/kas-kecil/revisi")) {
    return { view: "kas", kind: "kas_kecil", layout: "revisi", title: "Kas Kecil — Revisi data" };
  }
  if (p.includes("/kas-besar/history")) {
    return { view: "kas", kind: "kas_besar", layout: "history", title: "Bank — History data" };
  }
  if (p.includes("/kas-besar/dashboard")) {
    return { view: "kasDashboard", kind: "kas_besar", title: "Bank — Dashboard" };
  }
  if (p.includes("/kas-besar/form") || p.includes("kas-besar")) {
    return { view: "kas", kind: "kas_besar", layout: "form", title: "Bank — Form" };
  }
  if (p.includes("/kas-kecil/history")) {
    return { view: "kas", kind: "kas_kecil", layout: "history", title: "Kas Kecil — History data" };
  }
  if (p.includes("/kas-kecil/dashboard") || p.includes("/admin/kas-kecil/recap")) {
    return { view: "kasDashboard", kind: "kas_kecil", title: "Kas Kecil — Dashboard" };
  }
  if (p.includes("/kas-kecil/form") || p.includes("kas-kecil")) {
    return { view: "kas", kind: "kas_kecil", layout: "form", title: "Kas Kecil — Form" };
  }
  if (p.includes("/super-admin/recap")) return { view: "kasDashboard", kind: "kas_besar", title: "Bank — Dashboard" };
  return { view: "unknown", kind: null, title: "—" };
}

function kasMenuBasePath(kind) {
  const isBesar = kind === "kas_besar";
  const role = state.user?.role;
  if (role === "admin") return isBesar ? "/admin/kas-besar" : "/admin/kas-kecil";
  if (role === "super_admin") return isBesar ? "/super-admin/kas-besar" : "/super-admin/kas-kecil";
  if (role === "owner") return isBesar ? "/owner/kas-besar" : "/owner/kas-kecil";
  if (role === "member") return isBesar ? "/member/kas-besar" : "/member/kas-kecil";
  return null;
}

function userCanSubmitKind(kind) {
  const isBesar = kind === "kas_besar";
  const role = state.user?.role;
  if (role === "super_admin" || role === "admin") return true;
  if (role === "member") {
    return isBesar ? !!state.permissions?.submitKasBesar : !!state.permissions?.submitKasKecil;
  }
  return false;
}

function userCanEditKind(kind) {
  const isBesar = kind === "kas_besar";
  if (isBesar) return !!state.permissions?.editKasBesar;
  return !!state.permissions?.editKasKecil;
}

/** Hubungkan Drive OAuth hanya untuk admin — bukan login member. */
function canConnectDriveOAuth() {
  const r = state.user?.role;
  return r === "admin" || r === "super_admin";
}

function buktiUploadNoteForForm() {
  if (state.driveUploadReady) {
    return "Unggah kuitansi/invoice (PDF, foto). Maks. 5 file × 10 MB.";
  }
  if (!canConnectDriveOAuth()) {
    return "Upload foto lewat form sedang tidak aktif (admin sedang mengatur server). Upload bukti ke Google Drive, lalu tempel link di kolom bukti di bawah.";
  }
  return (
    state.driveUploadHint ||
    "Upload otomatis tidak aktif — hubungkan Google Drive (admin) atau tempel link bukti manual."
  );
}

function buktiManualLinkHintForForm() {
  if (state.driveUploadReady) return "";
  if (!canConnectDriveOAuth()) {
    return "Upload foto lewat form sedang nonaktif. Unggah bukti lewat aplikasi Google Drive dulu, lalu tempel link di sini (harus diawali https://).";
  }
  return "Sementara upload otomatis belum aktif, tempel link file yang sudah di-upload manual.";
}

function normalizeBuktiLinkInput(raw) {
  return String(raw || "")
    .trim()
    .replace(/^[\s\u200b\uFEFF]+|[\s\u200b\uFEFF]+$/g, "");
}

/** Validasi longgar — hindari type=url di HP yang sering menolak link Drive. */
function buktiLinkLooksValid(raw) {
  const t = normalizeBuktiLinkInput(raw);
  if (t.length < 15) return false;
  if (/^https?:\/\//i.test(t)) return true;
  if (/drive\.google\.com|docs\.google\.com/i.test(t)) return true;
  return false;
}

const BUKTI_LINK_INPUT_ATTRS =
  'type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false"';

function kasNavGroup(kind) {
  const isBesar = kind === "kas_besar";
  const role = state.user?.role;
  if (role === "member") {
    if (isBesar && !state.permissions?.kasBesar) return null;
    if (!isBesar && !state.permissions?.kasKecil) return null;
  }
  const base = kasMenuBasePath(kind);
  if (!base) return null;
  const children = [];
  if (userCanSubmitKind(kind)) {
    children.push({ href: `${base}/form`, label: "Form" });
  }
  children.push({ href: `${base}/history`, label: "History data" });
  if (userCanEditKind(kind)) {
    children.push({ href: `${base}/revisi`, label: "Revisi data" });
  }
  children.push({ href: `${base}/dashboard`, label: "Dashboard" });
  return {
    group: isBesar ? "kas-besar" : "kas-kecil",
    label: isBesar ? "Bank" : "Kas Kecil",
    icon: isBesar ? "▦" : "◫",
    children
  };
}

function navItems() {
  const role = state.user?.role;
  const items = [];
  const kb = kasNavGroup("kas_besar");
  const kk = kasNavGroup("kas_kecil");
  if (role === "owner") {
    items.push({ href: "/owner/dashboard", label: "Dashboard Rekap", icon: "⌁" });
    items.push({ href: "/owner/business-units", label: "Business Unit", icon: "◉" });
    if (kb) items.push(kb);
    if (kk) items.push(kk);
  } else if (role === "super_admin") {
    if (kb) items.push(kb);
    if (kk) items.push(kk);
    items.push({ href: "/admin/form-options", label: "Opsi Form", icon: "☰" });
    items.push({ href: "/admin/user-access", label: "User Access", icon: "◎" });
  } else if (role === "admin") {
    if (kb) items.push(kb);
    if (kk) items.push(kk);
    items.push({ href: "/admin/form-options", label: "Opsi Form", icon: "☰" });
    items.push({ href: "/admin/user-access", label: "User Access", icon: "◎" });
  } else if (role === "member") {
    if (kk) items.push(kk);
    if (kb) items.push(kb);
    if (!state.permissions?.kasKecil && !state.permissions?.kasBesar) {
      items.push({ href: "/member/welcome", label: "Beranda", icon: "⌂" });
    }
  }
  return items;
}

function renderNav() {
  const nav = $("#sideNav");
  nav.replaceChildren();
  const path = window.location.pathname;
  for (const item of navItems()) {
    if (item.group) {
      const details = document.createElement("details");
      details.className = "nav-group";
      const childActive = item.children.some(c => path === c.href || path.startsWith(c.href + "/"));
      const seg = item.group === "kas-besar" ? "/kas-besar" : "/kas-kecil";
      if (childActive || path.includes(seg)) details.open = true;
      const summary = document.createElement("summary");
      summary.className = "nav-link nav-group-summary" + (childActive ? " active" : "");
      summary.innerHTML = `<span>${item.icon}</span> ${escapeHtml(item.label)}`;
      details.append(summary);
      const sub = document.createElement("div");
      sub.className = "nav-sub";
      for (const child of item.children) {
        const a = document.createElement("a");
        a.className = "nav-link nav-sublink" + (path === child.href ? " active" : "");
        a.href = child.href;
        a.textContent = child.label;
        sub.append(a);
      }
      details.append(sub);
      nav.append(details);
      continue;
    }
    const a = document.createElement("a");
    a.className = "nav-link" + (path === item.href ? " active" : "");
    a.href = item.href;
    a.innerHTML = `<span>${item.icon}</span> ${escapeHtml(item.label)}`;
    nav.append(a);
  }
}

function formatRoleLabel(role) {
  if (role === "admin") return "Admin";
  if (role === "super_admin") return "Super Admin";
  if (role === "owner") return "Owner";
  if (role === "member") return "Member";
  return String(role || "").replace(/_/g, " ");
}

function setUserChip() {
  const u = state.user;
  const title = u?.display_name || u?.username || "";
  const subtitle = u?.role === "admin" ? u.username : formatRoleLabel(u?.role);
  $("#userChip").innerHTML = u
    ? `<span class="avatar">${escapeHtml(title.slice(0, 1).toUpperCase())}</span><span><b>${escapeHtml(title)}</b><small>${escapeHtml(subtitle)}</small></span>`
    : "";
  $("#connectionLabel").textContent = u ? "Session aktif" : "Belum login";
}

async function api(url, options = {}) {
  const { progressLabel, silentProgress, ...fetchOpts } = options;
  const headers = { ...(fetchOpts.headers || {}) };
  if (fetchOpts.method && fetchOpts.method !== "GET") {
    headers["X-CSRF-Token"] = state.csrf;
  }
  if (fetchOpts.body instanceof FormData) {
    delete headers["Content-Type"];
  }
  let label = progressLabel;
  if (!label && !silentProgress) {
    label =
      fetchOpts.method === "POST" || fetchOpts.method === "PATCH" || fetchOpts.method === "DELETE"
        ? "Menyimpan…"
        : "Memuat data…";
  }
  if (!silentProgress && typeof progressStart === "function") progressStart(label);
  try {
    const res = await fetch(url, { credentials: "same-origin", ...fetchOpts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      window.location.href = "/login";
      throw new Error("Session berakhir.");
    }
    if (!res.ok) throw new Error(data.error || `Request gagal (${res.status})`);
    return data;
  } finally {
    if (!silentProgress && typeof progressDone === "function") progressDone();
  }
}

function openExternal(url) {
  if (!url) return toast("Tautan belum dikonfigurasi.");
  window.open(url, "_blank", "noopener,noreferrer");
}

function renderOwnerBusinessUnits(root) {
  root.innerHTML = `
    <div class="page-heading">
      <small>OWNER · BUSINESS UNIT</small>
      <h1>Business Unit</h1>
      <p>Enam entitas operasional — buka folder bukti pengeluaran di Google Drive atau data rekap (segera).</p>
    </div>
    <div class="entity-grid bu-unit-grid" id="buUnitGrid"></div>`;

  const grid = $("#buUnitGrid");
  OWNER_BUSINESS_UNITS.forEach(unit => {
    const card = document.createElement("article");
    card.className = "entity-card bu-unit-card";
    card.innerHTML = `
      <div class="entity-top">
        <span class="entity-logo">${escapeHtml(unit.short)}</span>
        <span class="entity-status">Drive</span>
      </div>
      <h3>${escapeHtml(unit.name)}</h3>
      <p class="entity-legal">Bukti pengeluaran</p>
      <p class="entity-description">Struktur folder: KAS BESAR &amp; KAS KECIL per bulan.</p>
      <div class="entity-actions">
        <button type="button" class="entity-action bu-action-recap">
          <span class="action-icon">▤</span>
          <span>Data rekap</span>
          <span class="arrow">→</span>
        </button>
        <button type="button" class="entity-action bu-action-bukti">
          <span class="action-icon">⌁</span>
          <span>Bukti</span>
          <span class="arrow">↗</span>
        </button>
      </div>`;
    card.querySelector(".bu-action-bukti").addEventListener("click", () => openExternal(unit.buktiUrl));
    card.querySelector(".bu-action-recap").addEventListener("click", () => {
      toast(`Data rekap ${unit.name} — fitur menyusul.`);
    });
    grid.append(card);
  });
}

function renderDashboard(root) {
  root.innerHTML = `
    <div class="page-heading"><small>OWNER · EXECUTIVE</small><h1>Dashboard Rekap &amp; Insight</h1>
      <p>Visualisasi bisnis Kas Besar + Kas Kecil, dengan rekomendasi AI (Gemini): root cause, rencana, dan solusi.</p></div>
    <div class="sheet-filter">
      <div class="sheet-filter-head"><b>Periode analisis</b><span>Filter tanggal pengeluaran</span></div>
      <div class="sheet-filter-grid recap-filter-grid">
        <label class="filter-field"><span>Dari tanggal</span><input type="date" id="dashFrom"></label>
        <label class="filter-field"><span>Sampai tanggal</span><input type="date" id="dashTo"></label>
        <div class="filter-actions recap-filter-actions"><button type="button" class="btn btn-primary" id="dashRefresh">↻ Perbarui dashboard</button></div>
      </div>
    </div>
    <div id="dashMessage" class="inline-message">Memuat dashboard...</div>
    <div class="metric-grid sa-recap-metrics">
      <div class="metric-card"><span>Kas Besar (Bank)</span><strong id="mKb">—</strong><small id="cKb">—</small></div>
      <div class="metric-card"><span>Kas Kecil</span><strong id="mKk">—</strong><small id="cKk">—</small></div>
      <div class="metric-card accent-metric"><span>Total gabungan</span><strong id="mCombined">—</strong><small id="cCombined">—</small></div>
    </div>
    <div class="panel owner-insight-panel">
      <div class="panel-head">
        <div><h3>Business insight · Gemini</h3><p>Executive summary, root cause, next plan, dan solusi berbasis data periode</p></div>
        <div class="owner-insight-actions">
          <button type="button" class="btn btn-soft" id="dashInsightsRefresh">✦ Generate insight</button>
        </div>
      </div>
      <div id="dashInsightsMeta" class="owner-insight-meta"></div>
      <div id="dashInsightsBody" class="owner-insight-body">
        <div class="chart-empty">Klik <b>Generate insight</b> sekali setelah data dimuat. Free tier Gemini ~5 request/menit — hasil sukses di-cache ~30 menit.</div>
      </div>
    </div>
    <div class="owner-charts-grid">
      <div class="panel recap-trend-panel owner-span-3 owner-chart-compact-trend">
        <div class="panel-head"><div><h3>Tren pengeluaran per bulan</h3></div>
          <div class="recap-dual-legend"><span><i class="leg-kb"></i> Kas Besar</span><span><i class="leg-kk"></i> Kas Kecil</span></div></div>
        <div id="dashChart"></div><div class="chart-labels" id="dashChartLabels"></div>
      </div>
      <div class="panel recap-chart-panel owner-span-1"><div class="panel-head"><div><h3>Jenis kas</h3></div></div><div id="dashJenis"></div></div>
      <div class="panel recap-chart-panel owner-span-1"><div class="panel-head"><div><h3>Entitas (share)</h3></div></div><div id="dashEntity"></div></div>
      <div class="panel recap-chart-panel owner-span-1">
        <div class="panel-head"><div><h3>Entitas · Bank vs Kas Kecil</h3></div>
          <div class="recap-dual-legend recap-dual-legend-mini"><span><i class="leg-kb"></i> Bank</span><span><i class="leg-kk"></i> Kecil</span></div></div>
        <div id="dashEntitySplit"></div>
      </div>
      <div class="panel recap-chart-panel owner-span-2"><div class="panel-head"><div><h3>Kategori</h3></div></div><div id="dashCat"></div></div>
      <div class="panel recap-chart-panel owner-span-1"><div class="panel-head"><div><h3>PIC</h3></div></div><div id="dashPic"></div></div>
      <div class="panel recap-chart-panel owner-span-3"><div class="panel-head"><div><h3>Sumber dana</h3></div></div><div id="dashSumber"></div></div>
    </div>
    <div class="panel table-panel"><div class="panel-head"><div><h3>Transaksi terbaru</h3></div></div>
      <div class="table-scroll"><table class="recap-table"><thead><tr>
        <th>No.</th><th>Jenis</th><th>Tanggal</th><th>Entitas</th><th>Kategori</th><th>Nama transaksi</th><th>Jumlah</th><th>PIC</th>
      </tr></thead><tbody id="dashRecent"></tbody></table></div>
    </div>`;

  const now = new Date();
  $("#dashTo").value = todayIso();
  $("#dashFrom").value = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
  $("#dashRefresh").addEventListener("click", () => { loadDashboard(); });
  $("#dashInsightsRefresh").addEventListener("click", loadOwnerInsights);
  loadDashboard();
}

function ownerDashboardQuery() {
  const q = new URLSearchParams();
  if ($("#dashFrom").value) q.set("dateFrom", $("#dashFrom").value);
  if ($("#dashTo").value) q.set("dateTo", $("#dashTo").value);
  return q;
}

async function loadDashboard() {
  const msg = $("#dashMessage");
  msg.textContent = "Memuat data spreadsheet...";
  msg.className = "inline-message";
  try {
    const data = await api("/api/owner/dashboard?" + ownerDashboardQuery().toString());
    $("#mKb").textContent = rupiah(data.kasBesar?.total);
    $("#cKb").textContent = `${data.kasBesar?.count || 0} transaksi`;
    $("#mKk").textContent = rupiah(data.kasKecil?.total);
    $("#cKk").textContent = `${data.kasKecil?.count || 0} transaksi`;
    $("#mCombined").textContent = rupiah(data.total);
    $("#cCombined").textContent = `${data.count} transaksi · rata-rata ${rupiah(data.average)}`;
    msg.textContent = "Dashboard diperbarui. Generate insight untuk analisis bisnis.";
    msg.className = "inline-message success";
    renderRecapKasTrendDual($("#dashChart"), $("#dashChartLabels"), data.trend || []);
    renderRecapPieChart($("#dashJenis"), data.byJenis, "Belum ada data.");
    renderRecapPieChart($("#dashEntity"), data.byEntity, "Belum ada entitas.");
    renderEntityKasSplitChart($("#dashEntitySplit"), data.byEntityKasSplit, "Belum ada entitas.");
    renderRecapBarChart($("#dashCat"), data.byCategory, "Belum ada kategori.");
    renderRecapBarChart($("#dashPic"), data.byPic, "Belum ada PIC.");
    renderRecapBarChart($("#dashSumber"), data.bySumberDana, "Belum ada sumber dana.");
    renderOwnerRecentTable(data.recent || []);
  } catch (e) {
    msg.textContent = e.message;
    msg.className = "inline-message error";
  }
}

function renderOwnerRecentTable(rows) {
  const body = $("#dashRecent");
  body.replaceChildren();
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="8" class="table-empty">Belum ada transaksi.</td></tr>';
    return;
  }
  rows.slice(0, 20).forEach(r => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${r.no}</td>
      <td><span class="sa-jenis-badge" data-jenis="${escapeHtml(r.jenis)}">${escapeHtml(r.jenis || "—")}</span></td>
      <td>${escapeHtml(r.tanggal || "—")}</td>
      <td>${escapeHtml(r.entitas || "—")}</td>
      <td>${escapeHtml(r.category || "—")}</td>
      <td>${escapeHtml(r.namaTransaksi || "—")}</td>
      <td class="cell-money">${escapeHtml(rupiah(r.amount))}</td>
      <td>${escapeHtml(r.pic || "—")}</td>`;
    body.append(tr);
  });
}

function renderOwnerInsights(payload) {
  const body = $("#dashInsightsBody");
  const meta = $("#dashInsightsMeta");
  const ins = payload?.insights;
  if (!ins) {
    body.innerHTML = '<div class="chart-empty">Insight tidak tersedia.</div>';
    return;
  }
  const when = payload.generatedAt
    ? new Intl.DateTimeFormat("id-ID", { dateStyle: "medium", timeStyle: "short" }).format(new Date(payload.generatedAt))
    : "—";
  meta.innerHTML = `<span>Model: <b>${escapeHtml(payload.model || "Gemini")}</b></span>
    <span>Diperbarui: ${escapeHtml(when)}</span>${payload.cached ? "<span>Cache aktif (10 menit)</span>" : ""}`;

  const listItems = (arr, mapFn) => (arr?.length ? arr.map(mapFn).join("") : '<li class="owner-insight-empty">—</li>');

  body.innerHTML = `
    <div class="owner-insight-exec">${escapeHtml(ins.executiveSummary || "")}</div>
    <ul class="owner-highlight-list">${listItems(ins.highlights, h => `<li>${escapeHtml(h)}</li>`)}</ul>
    <div class="owner-insight-grid">
      <section class="owner-insight-card root">
        <h4>Root cause</h4>
        <ul>${listItems(ins.rootCauses, rc => `<li><b>${escapeHtml(rc.title)}</b><p>${escapeHtml(rc.detail)}</p><small>Bukti: ${escapeHtml(rc.evidence || "—")}</small></li>`)}</ul>
      </section>
      <section class="owner-insight-card plan">
        <h4>Next plan</h4>
        <ul>${listItems(ins.nextPlan, p => `<li><b>${escapeHtml(p.title)}</b><span class="owner-tag">${escapeHtml(p.horizon || "")}</span><p>${escapeHtml(p.action)}</p></li>`)}</ul>
      </section>
      <section class="owner-insight-card solution">
        <h4>Solutions</h4>
        <ul>${listItems(ins.solutions, s => `<li><b>${escapeHtml(s.title)}</b><span class="owner-tag pri-${escapeHtml(s.priority || "sedang")}">${escapeHtml(s.priority || "")}</span><p>${escapeHtml(s.expectedImpact)}</p></li>`)}</ul>
      </section>
      <section class="owner-insight-card watch">
        <h4>Watchlist</h4>
        <ul>${listItems(ins.watchlist, w => `<li>${escapeHtml(w)}</li>`)}</ul>
      </section>
    </div>`;
}

let ownerInsightsInFlight = false;

async function loadOwnerInsights(silent) {
  const body = $("#dashInsightsBody");
  const meta = $("#dashInsightsMeta");
  const btn = $("#dashInsightsRefresh");
  if (!state.geminiReady) {
    if (!silent) toast("Gemini belum dikonfigurasi — set GEMINI_API_KEY di .env");
    body.innerHTML = '<div class="chart-empty">Set <code>GEMINI_API_KEY</code> di file .env server, restart <code>npm start</code>, lalu Generate insight.</div>';
    return;
  }
  if (ownerInsightsInFlight) {
    if (!silent) toast("Insight masih diproses — tunggu sebentar, jangan klik lagi.");
    return;
  }
  ownerInsightsInFlight = true;
  if (btn) btn.disabled = true;
  body.innerHTML = '<div class="owner-insight-loading">Gemini menganalisis data periode… (±30–60 detik, satu klik saja)</div>';
  meta.textContent = "";
  try {
    const data = await api("/api/owner/insights?" + ownerDashboardQuery().toString());
    renderOwnerInsights(data);
    if (!silent) toast("Insight bisnis diperbarui.");
  } catch (e) {
    body.innerHTML = `<div class="inline-message error">${escapeHtml(e.message)}</div>`;
    if (!silent) toast(e.message);
  } finally {
    ownerInsightsInFlight = false;
    if (btn) btn.disabled = false;
  }
}

function formSelectOptions(list, placeholder) {
  const opts = (list || []).map(v => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
  return `<option value="">${escapeHtml(placeholder)}</option>${opts}`;
}

const OTHER_CATEGORY = "Beban lainnya";

function bindSearchCombo(box, initialOptions, hooks = {}) {
  const input = box.querySelector(".combo-input");
  const hidden = box.querySelector(".combo-value");
  const menu = box.querySelector(".combo-menu");
  let items = (initialOptions || []).slice();
  let matched = items.slice();
  let active = -1;

  function render(q) {
    const query = String(q || "").trim().toLowerCase();
    matched = items.filter(v => !query || v.toLowerCase().includes(query));
    menu.replaceChildren();
    if (!matched.length) {
      const li = document.createElement("li");
      li.className = "combo-empty";
      li.textContent = "Tidak ada kategori yang cocok.";
      menu.append(li);
      active = -1;
      return;
    }
    if (active >= matched.length) active = matched.length - 1;
    matched.forEach((v, i) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = v;
      if (i === active) btn.className = "is-active";
      btn.addEventListener("mousedown", e => {
        e.preventDefault();
        choose(v);
      });
      li.append(btn);
      menu.append(li);
    });
  }

  function open() {
    if (input.disabled) return;
    menu.classList.remove("hidden");
    render(input.value);
  }

  function close() {
    menu.classList.add("hidden");
    active = -1;
  }

  function commit(value) {
    if (hidden.value === value) return;
    hidden.value = value;
    hooks.onCommit?.(value);
  }

  function choose(value) {
    input.value = value;
    input.setCustomValidity("");
    commit(value);
    close();
  }

  function setOptions(next) {
    items = (next || []).slice();
    if (hidden.value && !items.includes(hidden.value)) {
      input.value = "";
      commit("");
    }
    if (!menu.classList.contains("hidden")) render(input.value);
  }

  function clear() {
    input.value = "";
    input.setCustomValidity("");
    commit("");
    close();
  }

  input.addEventListener("focus", open);
  input.addEventListener("input", () => {
    const typed = input.value.trim();
    const exact = items.find(v => v.toLowerCase() === typed.toLowerCase());
    input.setCustomValidity("");
    commit(exact || "");
    if (exact && input.value !== exact) input.value = exact;
    open();
  });
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      open();
      active = Math.min(matched.length - 1, active + 1);
      render(input.value);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      active = Math.max(0, active - 1);
      render(input.value);
    } else if (e.key === "Enter" && !menu.classList.contains("hidden")) {
      const pick = active >= 0 ? matched[active] : input.value.trim() && matched.length === 1 ? matched[0] : null;
      if (pick) {
        e.preventDefault();
        choose(pick);
      }
    } else if (e.key === "Escape") {
      close();
    }
  });

  function onDocClick(e) {
    if (!box.isConnected) {
      document.removeEventListener("click", onDocClick);
      return;
    }
    if (!box.contains(e.target)) close();
  }
  document.addEventListener("click", onDocClick);

  return { setOptions, choose, clear, input, hidden };
}

function revisiBuktiItemsFromPayload(payload, buktiFiles) {
  if (Array.isArray(buktiFiles) && buktiFiles.length) {
    return buktiFiles.map(f => ({
      id: f.id || driveFileIdFromPart(f.href),
      href: f.href || (f.id ? `https://drive.google.com/file/d/${f.id}/view` : ""),
      name: String(f.name || "").trim() || "Bukti",
      mimeType: String(f.mimeType || "")
    }));
  }
  return resolveBuktiHrefs(payload?.bukti || "").map((href, i) => ({
    id: driveFileIdFromPart(href),
    href,
    name: `Bukti ${i + 1}`,
    mimeType: ""
  }));
}

function syncRevisiBuktiHidden(hiddenInput, keptItems) {
  if (!hiddenInput) return;
  hiddenInput.value = keptItems.map(it => it.href).filter(Boolean).join("\n");
}

function revisiBuktiTypeLabel(mimeType, name) {
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "Gambar";
  if (mime === "application/pdf") return "PDF";
  const ext = String(name || "").split(".").pop();
  return ext && ext.length <= 5 ? ext.toUpperCase() : "File";
}

function renderRevisiBuktiList(listEl, hiddenInput, keptItems, onChange) {
  if (!listEl) return;
  listEl.replaceChildren();
  if (!keptItems.length) {
    const empty = document.createElement("p");
    empty.className = "revisi-bukti-empty";
    empty.textContent = "Belum ada bukti tersimpan. Unggah file baru di bawah.";
    listEl.append(empty);
    syncRevisiBuktiHidden(hiddenInput, keptItems);
    return;
  }
  keptItems.forEach((item, index) => {
    const li = document.createElement("li");
    li.className = "revisi-bukti-item";

    const thumbWrap = document.createElement("button");
    thumbWrap.type = "button";
    thumbWrap.className = "revisi-bukti-thumb-btn";
    thumbWrap.title = "Buka pratinjau";
    const typeBadge = document.createElement("span");
    typeBadge.className = "revisi-bukti-type";
    typeBadge.textContent = revisiBuktiTypeLabel(item.mimeType, item.name);
    if (item.id) {
      const img = document.createElement("img");
      img.className = "revisi-bukti-thumb";
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = `/api/export/bukti/${encodeURIComponent(item.id)}`;
      img.addEventListener("error", () => {
        img.classList.add("hidden");
        typeBadge.classList.add("revisi-bukti-type-solo");
      });
      thumbWrap.append(img, typeBadge);
      thumbWrap.addEventListener("click", () => openExternal(item.href));
    } else {
      typeBadge.classList.add("revisi-bukti-type-solo");
      thumbWrap.append(typeBadge);
    }

    const meta = document.createElement("div");
    meta.className = "revisi-bukti-meta";
    const fname = document.createElement("span");
    fname.className = "revisi-bukti-name";
    fname.textContent = item.name;
    fname.title = item.name;
    meta.append(fname);

    const open = document.createElement("a");
    open.className = "cell-link revisi-bukti-open";
    open.href = item.href || "#";
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    open.textContent = "Buka ↗";

    const rm = document.createElement("button");
    rm.type = "button";
    rm.className = "revisi-bukti-exclude";
    rm.setAttribute("aria-label", `Kecualikan ${item.name}`);
    rm.title = "Kecualikan — file dihapus dari Drive saat simpan";
    rm.textContent = "×";
    rm.addEventListener("click", () => {
      keptItems.splice(index, 1);
      onChange();
    });

    li.append(thumbWrap, meta, open, rm);
    listEl.append(li);
  });
  syncRevisiBuktiHidden(hiddenInput, keptItems);
}

const MAX_BUKTI_PER_TX = 5;
const MAX_BATCH_TX = 10;

function formatBuktiFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Kumpulkan file upload revisi (sama seperti form input — bisa tambah beberapa kali). */
function bindRevisiBuktiFileUpload(form, pendingListEl, getKeptCount) {
  const input = form.querySelector("#revisiBuktiFilesInput");
  if (!input || !pendingListEl) return { held: [], count: () => 0 };
  const held = [];
  const sync = () => {
    const dt = new DataTransfer();
    held.forEach(f => dt.items.add(f));
    input.files = dt.files;
    pendingListEl.replaceChildren();
    held.forEach((f, i) => {
      const li = document.createElement("li");
      li.className = "bukti-files-item";
      const meta = document.createElement("span");
      meta.className = "bukti-files-meta";
      const size = formatBuktiFileSize(f.size);
      meta.title = f.name;
      meta.textContent = size ? `${f.name} (${size})` : f.name;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "bukti-files-remove btn btn-soft";
      rm.setAttribute("aria-label", `Batalkan unggah ${f.name}`);
      rm.textContent = "✕ Batal";
      rm.addEventListener("click", () => {
        held.splice(i, 1);
        sync();
      });
      li.append(meta, rm);
      pendingListEl.append(li);
    });
  };
  input.addEventListener("change", () => {
    const incoming = [...input.files];
    if (!incoming.length) return;
    const kept = getKeptCount();
    for (const f of incoming) {
      if (kept + held.length >= MAX_BUKTI_PER_TX) {
        toast(`Maksimal ${MAX_BUKTI_PER_TX} bukti per transaksi (termasuk yang sudah ada).`);
        break;
      }
      const dup = held.some(
        h => h.name === f.name && h.size === f.size && h.lastModified === f.lastModified
      );
      if (!dup) held.push(f);
    }
    input.value = "";
    sync();
  });
  return { held, count: () => held.length, sync };
}

function bindRevisiBuktiLinkPaste(form, keptItems, refreshList) {
  const draft = form.querySelector("#revisiBuktiLinkDraft");
  const btn = form.querySelector("#revisiBuktiLinkAdd");
  if (!draft || !btn) return;
  const addLinks = () => {
    const hrefs = resolveBuktiHrefs(draft.value);
    if (!hrefs.length) {
      toast("Tempel minimal satu link Drive yang valid.");
      return;
    }
    let added = 0;
    for (const href of hrefs) {
      if (keptItems.length >= MAX_BUKTI_PER_TX) {
        toast(`Maksimal ${MAX_BUKTI_PER_TX} bukti per transaksi.`);
        break;
      }
      if (keptItems.some(k => k.href === href)) continue;
      const id = driveFileIdFromPart(href);
      keptItems.push({
        id,
        href,
        name: id ? "Bukti (link baru)" : href,
        mimeType: ""
      });
      added += 1;
    }
    if (added) {
      draft.value = "";
      refreshList();
      toast(`${added} link ditambahkan ke daftar.`);
    } else {
      toast("Link sudah ada di daftar atau tidak dikenali.");
    }
  };
  btn.addEventListener("click", addLinks);
  draft.addEventListener("keydown", e => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      addLinks();
    }
  });
}

function revisiBuktiAddSectionHtml(uploadReady) {
  const uploadNote = escapeHtml(buktiUploadNoteForForm());
  const manualHint = escapeHtml(buktiManualLinkHintForForm());
  const oauthBlock =
    !uploadReady && canConnectDriveOAuth() && state.driveUpload?.oauthConnectUrl
      ? `<p style="margin:10px 0 0"><a class="btn btn-primary btn-sm" href="${state.driveUpload.oauthConnectUrl}">Hubungkan Google Drive (admin)</a></p>`
      : "";
  const fileBlock = uploadReady
    ? `<label class="revisi-bukti-upload-label">Unggah foto atau PDF
        <input type="file" id="revisiBuktiFilesInput" name="buktiFiles" accept="image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp" multiple>
        <span class="form-hint">${uploadNote} Pilih banyak sekaligus atau tambah bertahap (maks. ${MAX_BUKTI_PER_TX} bukti per transaksi).</span>
      </label>
      <ul class="bukti-files-list" id="revisiBuktiPending" aria-live="polite"></ul>`
    : `<p class="inline-message revisi-bukti-upload-off">${uploadNote}</p>${oauthBlock}`;
  const linkBlock = `<div class="revisi-bukti-link-add${uploadReady ? "" : " revisi-bukti-link-add-primary"}">
      <label>Tempel link bukti baru (Google Drive)
        <textarea id="revisiBuktiLinkDraft" rows="2" placeholder="https://drive.google.com/file/d/…"></textarea>
        <span class="form-hint">${manualHint || "Satu atau banyak link — dipisah baris baru."}</span>
      </label>
      <button type="button" class="btn btn-soft btn-sm" id="revisiBuktiLinkAdd">Tambah link ke daftar</button>
    </div>`;
  return `<div class="revisi-bukti-add">
      <span class="revisi-bukti-add-title">Tambah bukti baru</span>
      ${fileBlock}
      ${linkBlock}
    </div>`;
}

async function openRevisiRowModal(ctx) {
  const rowNo = ctx.row?._rowNumber;
  if (!rowNo) return;
  try {
    const st = await api("/api/drive-upload-status");
    state.driveUploadReady = !!st.driveUploadReady;
    state.driveUpload = st.driveUpload || state.driveUpload;
    state.driveUploadHint = st.driveUploadHint || st.driveUpload?.hint || state.driveUploadHint;
  } catch {
    /* pakai status dari /api/me */
  }
  const uploadReady = !!state.driveUploadReady;
  document.getElementById("revisiModal")?.remove();
  document.body.classList.remove("confirm-modal-open");
  const overlay = document.createElement("div");
  overlay.id = "revisiModal";
  overlay.className = "confirm-modal";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "revisiModalTitle");
  overlay.innerHTML = `
    <button type="button" class="confirm-modal-backdrop" aria-label="Tutup"></button>
    <div class="confirm-modal-panel revisi-modal-panel">
      <div class="confirm-modal-head">
        <span class="confirm-modal-badge">Revisi</span>
        <h3 id="revisiModalTitle">Revisi baris #${escapeHtml(String(rowNo))}</h3>
        <p class="confirm-modal-lead">Ubah data transaksi, tambah bukti baru, atau klik × untuk mengecualikan bukti (terhapus dari Drive saat simpan). Transaksi juga bisa dipindah ke tab Bank / Kas Kecil lain.</p>
      </div>
      <form class="form-grid revisi-modal-form" id="revisiForm" enctype="multipart/form-data" novalidate>
        <label>Tanggal Pengeluaran <span class="req">*</span><input type="date" name="tanggal" required></label>
        <label>Entitas <span class="req">*</span><select name="entitas" required>${formSelectOptions(ctx.entities, "—")}</select></label>
        <label>Kategori <span class="req">*</span>
          <div class="combo" id="revisiCategoryCombo">
            <input type="text" class="combo-input" placeholder="Cari kategori…" autocomplete="off" required>
            <input type="hidden" class="combo-value" name="category">
            <ul class="combo-menu hidden" role="listbox"></ul>
          </div>
        </label>
        <label id="revisiOtherLabel" class="hidden">Beban apa? <span class="req">*</span><input type="text" name="categoryOther" maxlength="120"></label>
        <label>Nama Transaksi <span class="req">*</span><input type="text" name="namaTransaksi" required maxlength="200"></label>
        <label>Jumlah (Rp) <span class="req">*</span><input type="text" name="amount" inputmode="numeric" required></label>
        <label>Keterangan<textarea name="keterangan" rows="2"></textarea></label>
        <label>Dibayarkan kepada <span class="req">*</span><input type="text" name="dibayarkan" required></label>
        <label>${ctx.isBesar ? "Sumber Dana Bank" : "Sumber Dana Kas Kecil"} <span class="req">*</span>
          <select name="sumberDana" required>${formSelectOptions(ctx.sumberList, "—")}</select>
        </label>
        <div class="revisi-bukti-field">
          <span class="revisi-bukti-label">Bukti transaksi</span>
          <input type="hidden" name="bukti" id="revisiBuktiHidden">
          <span class="form-hint revisi-bukti-list-hint">Bukti yang sudah tersimpan — klik × untuk mengecualikan.</span>
          <ul class="revisi-bukti-list" id="revisiBuktiList" aria-live="polite"></ul>
          ${revisiBuktiAddSectionHtml(uploadReady)}
        </div>
        <label>Nama PIC <span class="req">*</span>
          <input type="text" name="pic" value="${escapeHtml(state.user?.display_name || state.user?.username || "")}" readonly required class="input-locked" tabindex="-1">
          <span class="form-hint">Terisi otomatis dari akun yang login (tidak bisa diubah saat revisi).</span>
        </label>
      </form>
      <div id="revisiFormMsg" class="inline-message hidden"></div>
      <div class="confirm-modal-actions revisi-modal-actions">
        <div class="revisi-modal-actions-group revisi-modal-actions-start">
          <button type="button" class="btn btn-danger btn-sm" id="revisiDeleteBtn" disabled title="Hapus baris transaksi dari spreadsheet">Hapus transaksi</button>
          <button type="button" class="btn btn-soft btn-sm" id="revisiTransferBtn" disabled title="Pindah ke modul Bank atau Kas Kecil lain">Pindah ke …</button>
        </div>
        <span class="revisi-modal-actions-spacer" aria-hidden="true"></span>
        <div class="revisi-modal-actions-group revisi-modal-actions-end">
          <button type="button" class="btn btn-soft btn-sm" data-close>Batal</button>
          <button type="submit" form="revisiForm" class="btn btn-primary btn-sm">Simpan revisi</button>
        </div>
      </div>
    </div>`;
  document.body.append(overlay);
  document.body.classList.add("confirm-modal-open");
  const close = () => {
    overlay.remove();
    document.body.classList.remove("confirm-modal-open");
  };
  overlay.querySelector(".confirm-modal-backdrop").addEventListener("click", close);
  overlay.querySelector("[data-close]").addEventListener("click", close);
  const form = overlay.querySelector("#revisiForm");
  const msg = overlay.querySelector("#revisiFormMsg");
  const otherLabel = overlay.querySelector("#revisiOtherLabel");
  const otherInput = overlay.querySelector('[name="categoryOther"]');
  const syncOther = val => {
    const on = val === OTHER_CATEGORY;
    otherLabel?.classList.toggle("hidden", !on);
    if (otherInput) otherInput.required = on;
  };
  const combo = bindSearchCombo(overlay.querySelector("#revisiCategoryCombo"), ctx.cats, {
    onCommit: syncOther
  });
  const deleteBtn = overlay.querySelector("#revisiDeleteBtn");
  const transferBtn = overlay.querySelector("#revisiTransferBtn");
  const transferToLabel = ctx.isBesar ? "Kas Kecil" : "Bank";
  const transferFromLabel = ctx.isBesar ? "Bank" : "Kas Kecil";
  if (transferBtn) {
    transferBtn.textContent = `Pindah ke ${transferToLabel}`;
    transferBtn.title = `Pindah baris dari ${transferFromLabel} ke ${transferToLabel}`;
  }
  let payload;
  let buktiFilesFromApi = [];
  try {
    const data = await api(`${ctx.apiBase}/${rowNo}`);
    payload = data.payload || {};
    buktiFilesFromApi = data.buktiFiles || [];
    if (deleteBtn) deleteBtn.disabled = false;
    if (transferBtn) transferBtn.disabled = false;
  } catch (e) {
    toast(e.message || "Gagal memuat baris.");
    close();
    return;
  }
  form.querySelector('[name="tanggal"]').value = payload.tanggal || ctx.row._date || "";
  form.querySelector('[name="entitas"]').value = payload.entitas || "";
  const cat = payload.category || "";
  if (/^Beban lainnya/i.test(cat)) {
    combo.choose(OTHER_CATEGORY);
    if (otherInput) otherInput.value = payload.categoryOther || cat.replace(/^Beban lainnya\s*[—–-]\s*/i, "");
  } else {
    combo.choose(cat);
  }
  form.querySelector('[name="namaTransaksi"]').value = payload.namaTransaksi || "";
  form.querySelector('[name="amount"]').value = payload.amount ?? "";
  form.querySelector('[name="keterangan"]').value = payload.keterangan || "";
  form.querySelector('[name="dibayarkan"]').value = payload.dibayarkan || "";
  form.querySelector('[name="sumberDana"]').value = payload.sumberDana || "";
  const picLocked = state.user?.display_name || state.user?.username || "";
  const picInput = form.querySelector('[name="pic"]');
  if (picInput && picLocked) picInput.value = picLocked;
  const buktiHidden = form.querySelector("#revisiBuktiHidden");
  const buktiList = form.querySelector("#revisiBuktiList");
  const keptBuktiItems = revisiBuktiItemsFromPayload(payload, buktiFilesFromApi);
  const originalBuktiItems = keptBuktiItems.map(it => ({ ...it }));
  const originalSnapshot = snapshotRevisiOriginalPayload(payload);
  const refreshBuktiList = () => renderRevisiBuktiList(buktiList, buktiHidden, keptBuktiItems, refreshBuktiList);
  refreshBuktiList();
  const pendingListEl = form.querySelector("#revisiBuktiPending");
  const uploadBinding = uploadReady
    ? bindRevisiBuktiFileUpload(form, pendingListEl, () => keptBuktiItems.length)
    : null;
  bindRevisiBuktiLinkPaste(form, keptBuktiItems, refreshBuktiList);
  transferBtn?.addEventListener("click", async () => {
    const tx =
      form.querySelector('[name="namaTransaksi"]')?.value?.trim() ||
      payload?.namaTransaksi ||
      `#${rowNo}`;
    const noDestAccess =
      ctx.isBesar && !state.permissions?.editKasKecil
        ? "\n\nAnda tidak punya akses revisi Kas Kecil — setelah pindah, transaksi tidak akan tampil lagi di aplikasi untuk akun Anda."
        : !ctx.isBesar && !state.permissions?.editKasBesar
          ? "\n\nAnda tidak punya akses revisi Bank — setelah pindah, transaksi tidak akan tampil lagi di aplikasi untuk akun Anda."
          : "";
    if (
      !window.confirm(
        `Pindahkan "${tx}" dari ${transferFromLabel} (baris ${rowNo}) ke ${transferToLabel}?\n\n` +
          `Baris di ${transferFromLabel} akan dihapus; data muncul sebagai baris baru di ${transferToLabel}. ` +
          `Sumber dana tetap sama. Bukti Drive disesuaikan (folder ${transferToLabel}).` +
          noDestAccess
      )
    ) {
      return;
    }
    msg.className = "inline-message";
    msg.textContent = `Memindahkan ke ${transferToLabel}…`;
    msg.classList.remove("hidden");
    try {
      const data = await api(`${ctx.apiBase}/${rowNo}/transfer`, {
        method: "POST",
        progressLabel: `Pindah ke ${transferToLabel} & Drive…`
      });
      toast(data.message || "Transaksi dipindah.");
      close();
      ctx.onDone?.();
    } catch (err) {
      msg.className = "inline-message error";
      msg.textContent = err.message;
    }
  });
  deleteBtn?.addEventListener("click", async () => {
    const tx =
      form.querySelector('[name="namaTransaksi"]')?.value?.trim() ||
      payload?.namaTransaksi ||
      `#${rowNo}`;
    if (
      !window.confirm(
        `Hapus transaksi "${tx}" (baris ${rowNo})?\n\nBaris spreadsheet akan dihapus. Bukti di Drive dipindahkan ke sampah. Tindakan tidak bisa dibatalkan dari aplikasi.`
      )
    ) {
      return;
    }
    msg.className = "inline-message";
    msg.textContent = "Menghapus transaksi & bukti…";
    msg.classList.remove("hidden");
    try {
      const data = await api(`${ctx.apiBase}/${rowNo}`, {
        method: "DELETE",
        progressLabel: "Menghapus transaksi & Drive…"
      });
      toast(data.message || "Transaksi dihapus.");
      close();
      ctx.onDone?.();
    } catch (err) {
      msg.className = "inline-message error";
      msg.textContent = err.message;
    }
  });
  form.addEventListener("submit", async e => {
    e.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    const hasNewFiles = (uploadBinding?.count() || 0) > 0;
    const hasKept = String(buktiHidden?.value || "").trim().length > 0;
    if (!hasKept && !hasNewFiles) {
      msg.className = "inline-message error";
      msg.textContent = "Minimal satu bukti harus ada (sisakan bukti, unggah file, atau tambah link).";
      msg.classList.remove("hidden");
      return;
    }
    if (keptBuktiItems.length + (uploadBinding?.count() || 0) > MAX_BUKTI_PER_TX) {
      msg.className = "inline-message error";
      msg.textContent = `Total bukti tidak boleh lebih dari ${MAX_BUKTI_PER_TX} file.`;
      msg.classList.remove("hidden");
      return;
    }
    uploadBinding?.sync();
    const picked = fieldVal(form, "category");
    const nextPayload = revisiPayloadFromForm(form);
    const buktiSummary = buildRevisiBuktiChangeSummary(
      originalBuktiItems,
      keptBuktiItems,
      uploadBinding?.held || []
    );
    const confirmed = await showRevisiSaveConfirmModal({
      rowNo,
      fieldChanges: buildRevisiFieldChanges(originalSnapshot, nextPayload),
      bukti: buktiSummary
    });
    if (!confirmed) return;

    const fd = new FormData(form);
    if (picked === OTHER_CATEGORY) {
      fd.set("category", OTHER_CATEGORY);
    }
    msg.className = "inline-message";
    msg.textContent = "Menyimpan revisi…";
    msg.classList.remove("hidden");
    try {
      const data = await api(`${ctx.apiBase}/${rowNo}`, {
        method: "PATCH",
        body: fd,
        progressLabel: "Menyimpan revisi & Drive…"
      });
      toast(data.message || "Revisi tersimpan.");
      close();
      ctx.onDone?.();
    } catch (err) {
      msg.className = "inline-message error";
      msg.textContent = err.message;
    }
  });
}

function bindBatchLineCategory(card, cats) {
  const otherLabel = card.querySelector(".batch-other-label");
  const otherInput = card.querySelector('[name="categoryOther"]');
  const syncOther = val => {
    const on = val === OTHER_CATEGORY;
    otherLabel?.classList.toggle("hidden", !on);
    if (otherInput) otherInput.required = on;
    if (!on) otherInput.value = "";
  };
  return bindSearchCombo(card.querySelector(".batch-category-combo"), cats, { onCommit: syncOther });
}

function createBatchLineElement(index, ctx) {
  const { isBesar, sumberList, cats, dis, uploadReady, uploadNote, buktiManualHint } = ctx;
  const article = document.createElement("article");
  article.className = "batch-tx-card";
  article.dataset.batchLine = String(index);
  article.innerHTML = `
    <div class="batch-tx-card-head">
      <strong>Transaksi #${index + 1}</strong>
      <button type="button" class="btn btn-soft btn-sm batch-remove-line" ${index === 0 ? "hidden" : ""} aria-label="Hapus baris">Hapus baris</button>
    </div>
    <div class="form-grid batch-tx-grid">
      <label>Tanggal <span class="req">*</span>
        <input type="date" name="tanggal" class="batch-field-tanggal" required ${dis}>
      </label>
      <label>Kategori <span class="req">*</span>
        <div class="combo batch-category-combo">
          <input type="text" class="combo-input" placeholder="Cari kategori…" autocomplete="off" required ${dis}>
          <input type="hidden" class="combo-value" name="category">
          <ul class="combo-menu hidden" role="listbox"></ul>
        </div>
      </label>
      <label class="batch-other-label hidden">Beban apa? <span class="req">*</span>
        <input type="text" name="categoryOther" maxlength="120" ${dis}>
      </label>
      <label>Nama transaksi <span class="req">*</span>
        <input type="text" name="namaTransaksi" required maxlength="200" ${dis}>
      </label>
      <label>Jumlah (Rp) <span class="req">*</span>
        <input type="text" name="amount" inputmode="numeric" required ${dis}>
      </label>
      <label>${isBesar ? "Sumber dana Bank" : "Sumber dana Kas Kecil"} <span class="req">*</span>
        <select name="sumberDana" required ${dis}>${formSelectOptions(sumberList, "—")}</select>
      </label>
      <label>Dibayarkan kepada <span class="req">*</span>
        <input type="text" name="dibayarkan" required ${dis}>
      </label>
      <label class="batch-span-2">Keterangan
        <textarea name="keterangan" rows="2" ${dis}></textarea>
      </label>
      ${
        uploadReady
          ? `<label class="batch-span-2">Bukti transaksi <span class="req">*</span>
        <input type="file" name="bukti_${index}" accept="image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp" multiple ${dis}>
        <span class="form-hint">${escapeHtml(uploadNote)} Maks. ${MAX_BUKTI_PER_TX} file × 10 MB untuk transaksi ini.</span>
      </label>`
          : `<label class="batch-span-2">Link bukti <span class="req">*</span>
        <input name="bukti" ${BUKTI_LINK_INPUT_ATTRS} placeholder="https://drive.google.com/file/d/…/view" required ${dis}>
        <span class="form-hint">${escapeHtml(buktiManualHint)}</span>
      </label>`
      }
    </div>`;
  const tanggal = article.querySelector(".batch-field-tanggal");
  if (tanggal && !tanggal.value) tanggal.value = todayIso();
  const combo = bindBatchLineCategory(article, cats);
  article._batchCombo = combo;
  return article;
}

function initBatchTransactionForm(panel, ctx) {
  const form = panel.querySelector("#txBatchForm");
  const container = panel.querySelector("#batchLinesContainer");
  const addBtn = panel.querySelector("#batchAddLineBtn");
  const msg = panel.querySelector("#txBatchMessage");
  const submitBtn = panel.querySelector("#txBatchSubmit");
  if (!form || !container || !addBtn) return;

  const lineCombos = [];
  let lineCount = 0;

  const renumber = () => {
    const cards = [...container.querySelectorAll(".batch-tx-card")];
    lineCount = cards.length;
    cards.forEach((card, i) => {
      card.dataset.batchLine = String(i);
      const head = card.querySelector(".batch-tx-card-head strong");
      if (head) head.textContent = `Transaksi #${i + 1}`;
      const rm = card.querySelector(".batch-remove-line");
      if (rm) rm.classList.toggle("hidden", i === 0);
      const fileInput = card.querySelector('input[type="file"]');
      if (fileInput) fileInput.name = `bukti_${i}`;
    });
    addBtn.disabled = lineCount >= MAX_BATCH_TX;
    addBtn.textContent =
      lineCount >= MAX_BATCH_TX ? `Maks. ${MAX_BATCH_TX} transaksi` : "+ Tambah transaksi";
  };

  const addLine = () => {
    if (lineCount >= MAX_BATCH_TX) return;
    const card = createBatchLineElement(lineCount, ctx);
    container.append(card);
    lineCombos.push(card._batchCombo);
    card.querySelector(".batch-remove-line")?.addEventListener("click", () => {
      if (container.querySelectorAll(".batch-tx-card").length <= 1) return;
      const idx = lineCombos.indexOf(card._batchCombo);
      if (idx >= 0) lineCombos.splice(idx, 1);
      card.remove();
      renumber();
    });
    renumber();
  };

  addLine();

  addBtn.addEventListener("click", () => addLine());

  form.addEventListener("reset", () => {
    setTimeout(() => {
      container.replaceChildren();
      lineCombos.length = 0;
      addLine();
    }, 0);
  });

  form.addEventListener("submit", async e => {
    e.preventDefault();
    const entitas = fieldVal(form, "entitas");
    if (!entitas) {
      form.querySelector('[name="entitas"]')?.reportValidity();
      return;
    }
    const cards = [...container.querySelectorAll(".batch-tx-card")];
    const items = [];
    let valid = true;

    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      const category = fieldVal(card, "category");
      const comboInput = card.querySelector(".batch-category-combo .combo-input");
      if (!ctx.cats.includes(category)) {
        comboInput?.setCustomValidity("Pilih kategori dari daftar.");
        comboInput?.reportValidity();
        valid = false;
        break;
      }
      comboInput?.setCustomValidity("");
      const otherInput = card.querySelector('[name="categoryOther"]');
      if (category === OTHER_CATEGORY && fieldVal(card, "categoryOther").length < 2) {
        otherInput?.setCustomValidity("Isi nama beban (min. 2 karakter).");
        otherInput?.reportValidity();
        valid = false;
        break;
      }
      otherInput?.setCustomValidity("");

      const tanggal = fieldVal(card, "tanggal") || todayIso();
      const amountNum = parseMoney(fieldVal(card, "amount"));
      if (!amountNum || amountNum <= 0) {
        card.querySelector('[name="amount"]')?.setCustomValidity("Nominal harus lebih dari 0.");
        card.querySelector('[name="amount"]')?.reportValidity();
        valid = false;
        break;
      }
      card.querySelector('[name="amount"]')?.setCustomValidity("");

      const fileInput = card.querySelector('input[type="file"]');
      const hasFiles = (fileInput?.files?.length || 0) > 0;
      const linkRaw = fieldVal(card, "bukti");
      const link = normalizeBuktiLinkInput(linkRaw);
      const linkInput = card.querySelector('[name="bukti"]');
      if (!hasFiles && !link) {
        msg.className = "inline-message error";
        msg.textContent = `Transaksi #${i + 1}: lampirkan bukti (file atau link).`;
        msg.classList.remove("hidden");
        return;
      }
      if (!hasFiles && link && !buktiLinkLooksValid(link)) {
        linkInput?.setCustomValidity(
          "Link tidak dikenali. Tempel link lengkap dari Google Drive (contoh: https://drive.google.com/file/d/…/view)."
        );
        linkInput?.reportValidity();
        valid = false;
        break;
      }
      linkInput?.setCustomValidity("");
      if ((fileInput?.files?.length || 0) > MAX_BUKTI_PER_TX) {
        msg.className = "inline-message error";
        msg.textContent = `Transaksi #${i + 1}: maks. ${MAX_BUKTI_PER_TX} file bukti.`;
        msg.classList.remove("hidden");
        return;
      }

      const amountRaw = fieldVal(card, "amount");
      items.push({
        card,
        tanggal,
        category,
        categoryOther: category === OTHER_CATEGORY ? fieldVal(card, "categoryOther") : "",
        categoryLabel:
          category === OTHER_CATEGORY
            ? `${OTHER_CATEGORY} — ${fieldVal(card, "categoryOther")}`
            : category,
        namaTransaksi: fieldVal(card, "namaTransaksi"),
        amount: amountRaw,
        amountLabel: rupiah(amountNum),
        keterangan: fieldVal(card, "keterangan"),
        dibayarkan: fieldVal(card, "dibayarkan"),
        sumberDana: fieldVal(card, "sumberDana"),
        bukti: link,
        buktiFiles: fileInput?.files?.length ? [...fileInput.files].map(f => ({ name: f.name })) : [],
        buktiLink: link
      });
    }
    if (!valid) return;

    const confirmLines = items.map((line, i) => ({ ...line, index: i + 1 }));
    const confirmed = await showBatchSubmitConfirmModal({
      kindLabel: ctx.isBesar ? "Bank (Kas Besar)" : "Kas Kecil",
      destinationTab: ctx.isBesar
        ? state.links.kasBesarTab || "Bank"
        : state.links.kasKecilTab || "KAS KECIL",
      entitas,
      lines: confirmLines
    });
    if (!confirmed) return;

    const total = items.length;
    const compileUrl = ctx.isBesar ? "/api/kas-besar/compile-recap" : "/api/kas-kecil/compile-recap";
    const saved = [];
    const failed = [];

    submitBtn.disabled = true;
    msg.className = "inline-message";
    msg.textContent = `Menyimpan ${total} transaksi…`;
    msg.classList.remove("hidden");
    if (typeof progressStart === "function") progressStart(`Menyiapkan ${total} transaksi…`);
    try {
      for (let i = 0; i < items.length; i++) {
        const n = i + 1;
        const stepMsg = `Memproses transaksi ${n} dari ${total}…`;
        if (typeof progressSetStep === "function") progressSetStep(n, total, stepMsg);
        else if (typeof progressMessage === "function") progressMessage(stepMsg);
        const fd = buildBatchLineFormData(entitas, items[i]);
        try {
          await api(ctx.apiBase, { method: "POST", body: fd, silentProgress: true });
          saved.push(n);
        } catch (lineErr) {
          failed.push({ index: n, error: lineErr.message || "Gagal menyimpan." });
        }
      }
      if (saved.length) {
        if (typeof progressSetStep === "function") {
          progressSetStep(total, total, "Memperbarui rekap…");
        } else if (typeof progressMessage === "function") {
          progressMessage("Memperbarui rekap…");
        }
        try {
          await api(compileUrl, { method: "POST", silentProgress: true });
        } catch (compileErr) {
          console.warn("compile after batch:", compileErr.message);
        }
      }
      const failLines = failed.map(f => `#${f.index}: ${f.error}`).join("\n");
      if (failed.length) {
        msg.className = "inline-message error";
        msg.textContent = failLines || `${saved.length} tersimpan, ${failed.length} gagal.`;
        toast(`${saved.length} tersimpan, ${failed.length} gagal. Lihat detail di bawah.`);
      } else {
        msg.className = "inline-message success";
        msg.textContent = `${saved.length} transaksi tersimpan. Rekap diperbarui.`;
        toast(`${saved.length} transaksi tersimpan.`);
      }
      if (saved.length > 0) {
        form.querySelector('[name="entitas"]').value = "";
        container.replaceChildren();
        lineCombos.length = 0;
        addLine();
        if (ctx.onSaved) await ctx.onSaved();
      }
    } catch (err) {
      msg.className = "inline-message error";
      msg.textContent = err.message;
      toast(err.message);
    } finally {
      if (typeof progressDone === "function") progressDone();
      submitBtn.disabled = false;
    }
  });
}

function initFormModeSwitch(panel, batchCtx) {
  const single = panel.querySelector("#txForm");
  const batch = panel.querySelector("#txBatchForm");
  const btns = [...panel.querySelectorAll(".form-mode-btn")];
  if (!single || !batch || !btns.length) return;
  panel._batchCtx = batchCtx;

  const setMode = mode => {
    const batchOn = mode === "batch";
    single.classList.toggle("hidden", batchOn);
    batch.classList.toggle("hidden", !batchOn);
    btns.forEach(b => b.classList.toggle("is-active", b.dataset.formMode === mode));
  };
  btns.forEach(b => {
    b.addEventListener("click", () => setMode(b.dataset.formMode || "single"));
  });
  if (!panel.dataset.batchInited) {
    panel.dataset.batchInited = "1";
    initBatchTransactionForm(panel, batchCtx);
  }
}

function renderKasPage(root, kind, layout = "form") {
  const isBesar = kind === "kas_besar";
  const isRevisi = layout === "revisi";
  if (isRevisi && !userCanEditKind(kind)) {
    const base = kasMenuBasePath(kind);
    if (base) {
      window.location.replace(`${base}/history`);
      return;
    }
  }
  if (layout === "form" && !userCanSubmitKind(kind)) {
    const base = kasMenuBasePath(kind);
    if (base) {
      window.location.replace(`${base}/history`);
      return;
    }
  }
  const showForm = layout === "form";
  const showHistory = layout === "history" || isRevisi;
  const title = isBesar
    ? isRevisi
      ? "Bank — Revisi data"
      : layout === "history"
        ? "Bank — History data"
        : "Bank — Form"
    : isRevisi
      ? "Kas Kecil — Revisi data"
      : layout === "history"
        ? "Kas Kecil — History data"
        : "Kas Kecil — Form";
  const apiBase = isBesar ? "/api/kas-besar/transactions" : "/api/kas-kecil/transactions";
  const fo = state.formOptions?.[kind] || {};
  const cats = fo.categories?.length ? fo.categories : (isBesar ? state.categories.kasBesar : state.categories.kasKecil);
  const entities = fo.entities?.length ? fo.entities : state.entities;
  const sumberList = fo.sumberDana || [];
  const hubLink = isBesar
    ? state.links.kasBesarSheet || state.links.hubSpreadsheet
    : state.links.kasKecilSheet || state.links.hubSpreadsheet;
  const canSubmit = userCanSubmitKind(kind);
  const dis = canSubmit ? "" : "disabled";
  const picName = state.user?.display_name || state.user?.username || "";
  const formTitle = fo.title || (isBesar ? "Form Pengeluaran Bank" : "Form Pengeluaran Kas Kecil");
  const formSub = fo.subtitle || "";
  const namaHint = isBesar
    ? "Contoh: Pembelian ATK, pembayaran tagihan listrik, pembayaran ekspedisi."
    : "Contoh: Pembelian perlengkapan kantor, biaya parkir, kebutuhan operasional.";
  const uploadNote = buktiUploadNoteForForm();
  const buktiManualHint = buktiManualLinkHintForForm();

  root.innerHTML = `
    <div class="page-heading"><small>${isBesar ? "BANK" : "PETTY CASH"}</small><h1>${escapeHtml(title)}</h1>
      <p>${
        isRevisi
          ? "Perbaiki baris yang salah. Bukti ditampilkan sebagai gambar — klik × untuk hapus (file ikut dibuang dari Drive saat simpan)."
          : `${escapeHtml(formSub)} Pastikan data benar dan bukti dilampirkan. Data masuk tab <strong>${escapeHtml(isBesar ? (state.links.kasBesarTab || "Bank") : (state.links.kasKecilTab || "KAS KECIL"))}</strong>.`
      }</p>
    </div>
    <div class="kas-layout${showHistory && !showForm ? " kas-layout-single" : ""}">
      ${showForm ? `<article class="panel primary-shortcut" id="txFormPanel">
        <div class="form-title"><span class="feature-icon">＋</span><div><h3>${escapeHtml(formTitle)}</h3><p>GBC Expense Management — pertanyaan selaras formulir resmi.</p></div></div>
        ${canSubmit ? "" : '<div class="inline-message">Anda belum punya akses input halaman ini. Hubungi admin untuk mengaktifkan Kas Kecil dan/atau Bank.</div>'}
        ${
          canSubmit
            ? `<div class="form-mode-switch" role="tablist" aria-label="Mode input">
          <button type="button" class="btn btn-soft btn-sm form-mode-btn is-active" data-form-mode="single">Satu transaksi</button>
          <button type="button" class="btn btn-soft btn-sm form-mode-btn" data-form-mode="batch">Beberapa (maks. ${MAX_BATCH_TX})</button>
        </div>`
            : ""
        }
        <form class="form-grid" id="txForm" enctype="multipart/form-data" novalidate>
          <label>1. Tanggal Pengeluaran <span class="req">*</span>
            <input type="date" name="tanggal" required ${dis}>
          </label>
          <label>2. Entitas Pengeluaran <span class="req">*</span>
            <select name="entitas" required ${dis}>${formSelectOptions(entities, "— Pilih entitas —")}</select>
          </label>
          <label>3. Kategori Pengeluaran <span class="req">*</span>
            <div class="combo" id="categoryCombo">
              <input type="text" class="combo-input" placeholder="Ketik untuk mencari kategori…" autocomplete="off" ${dis} ${canSubmit ? "required" : ""}>
              <input type="hidden" class="combo-value" name="category">
              <ul class="combo-menu hidden" role="listbox"></ul>
            </div>
            <span class="form-hint">Ketik sebagian nama, lalu pilih dari daftar. Berlaku untuk Kas Kecil dan Bank.</span>
          </label>
          <label id="categoryOtherLabel" class="hidden">Beban apa? <span class="req">*</span>
            <input type="text" name="categoryOther" maxlength="120" placeholder="Contoh: sewa genset, iuran lingkungan" ${dis}>
            <span class="form-hint">Wajib diisi jika kategori yang dipilih adalah Beban lainnya.</span>
          </label>
          <label>4. Nama Transaksi <span class="req">*</span>
            <input type="text" name="namaTransaksi" required maxlength="200" ${dis}>
            <span class="form-hint">${escapeHtml(namaHint)}</span>
          </label>
          <label>5. Jumlah Pengeluaran (Rp) <span class="req">*</span>
            <input type="text" name="amount" inputmode="numeric" placeholder="500000" required ${dis}>
            <span class="form-hint">Nominal tanpa simbol Rp. Harus lebih dari 0.</span>
          </label>
          <label>6. Keterangan Pengeluaran
            <textarea name="keterangan" rows="3" ${dis}></textarea>
            <span class="form-hint">Detail atau tujuan pengeluaran (opsional).</span>
          </label>
          <label>7. Dibayarkan Kepada <span class="req">*</span>
            <input type="text" name="dibayarkan" required ${dis}>
            <span class="form-hint">Nama penerima, vendor, atau pihak terkait.</span>
          </label>
          <label>8. ${isBesar ? "Sumber Dana Bank" : "Sumber Dana Kas Kecil"} <span class="req">*</span>
            <select name="sumberDana" required ${dis}>${formSelectOptions(sumberList, "— Pilih sumber dana —")}</select>
          </label>
          ${
            state.driveUploadReady
              ? `<div class="bukti-field">
            <label for="buktiFilesInput">9. Bukti Transaksi <span class="req">*</span>
            <input type="file" id="buktiFilesInput" name="buktiFiles" accept="image/*,application/pdf,.pdf,.png,.jpg,.jpeg,.webp" multiple ${dis} ${canSubmit ? "required" : ""}>
            <span class="form-hint" id="buktiFilesHint">${escapeHtml(uploadNote)} Pilih banyak sekaligus di galeri, atau tambah foto satu per satu (maks. 5 × 10 MB).</span>
            </label>
            <ul class="bukti-files-list" id="buktiFilesList" aria-live="polite"></ul>
          </div>
          <label>Link bukti (opsional jika sudah upload)
            <input name="bukti" ${BUKTI_LINK_INPUT_ATTRS} placeholder="https://drive.google.com/..." ${dis}>
          </label>`
              : `<div class="bukti-link-panel inline-message">
            <b>9. Bukti Transaksi</b> — ${escapeHtml(uploadNote)}
            ${
              canSubmit && canConnectDriveOAuth() && state.driveUpload?.oauthConnectUrl
                ? `<p style="margin:12px 0 0"><a class="btn btn-primary" href="${state.driveUpload.oauthConnectUrl}">Hubungkan Google Drive (sekali, admin)</a></p>`
                : ""
            }
          </div>
          <label>Link bukti transaksi <span class="req">*</span>
            <input name="bukti" ${BUKTI_LINK_INPUT_ATTRS} placeholder="https://drive.google.com/file/d/…/view" required ${dis}>
            <span class="form-hint">${escapeHtml(buktiManualHint)}</span>
          </label>`
          }
          <label>10. Nama PIC <span class="req">*</span>
            <input type="text" name="pic" value="${escapeHtml(picName)}" readonly required class="input-locked">
            <span class="form-hint">Terisi otomatis dari akun yang login (${escapeHtml(picName)}).</span>
          </label>
          <div class="form-actions">
            ${canSubmit ? '<button class="btn btn-primary" type="submit" id="txSubmit">Simpan &amp; update rekap</button><button class="btn btn-soft" type="reset">Reset</button>' : ""}
          </div>
        </form>
        ${
          canSubmit
            ? `<form class="form-grid hidden" id="txBatchForm" enctype="multipart/form-data" novalidate>
          ${
            state.driveUploadReady
              ? ""
              : `<p class="inline-message batch-upload-off-notice">Upload foto langsung dari form sedang nonaktif di server. Untuk setiap transaksi: unggah bukti dulu di aplikasi <strong>Google Drive</strong>, salin link file (Share), lalu tempel di kolom <strong>Link bukti</strong> di bawah. Admin bisa mengaktifkan upload otomatis lagi lewat menu Hubungkan Drive.</p>`
          }
          <p class="form-hint batch-intro">Satu entitas untuk semua baris. Kategori dan sumber dana boleh berbeda tiap transaksi. Setiap baris punya bukti sendiri (rename file per transaksi).</p>
          <label>Entitas pengeluaran (sama untuk seluruh batch) <span class="req">*</span>
            <select name="entitas" required>${formSelectOptions(entities, "— Pilih entitas —")}</select>
          </label>
          <div id="batchLinesContainer" class="batch-lines"></div>
          <div class="batch-toolbar">
            <button type="button" class="btn btn-soft btn-sm" id="batchAddLineBtn">+ Tambah transaksi</button>
          </div>
          <label>Nama PIC
            <input type="text" value="${escapeHtml(picName)}" readonly class="input-locked" tabindex="-1">
            <span class="form-hint">Terisi otomatis dari akun yang login.</span>
          </label>
          <div class="form-actions">
            <button type="submit" class="btn btn-primary" id="txBatchSubmit">Simpan semua &amp; update rekap</button>
            <button type="reset" class="btn btn-soft">Reset batch</button>
          </div>
          <div id="txBatchMessage" class="inline-message hidden"></div>
        </form>`
            : ""
        }
        <div id="txFormMessage" class="inline-message hidden"></div>
      </article>` : ""}
      ${showHistory ? `<article class="panel shortcut-card">
        <div class="form-title"><span class="feature-icon">▤</span><div><h3>Spreadsheet hub</h3><p>Tab input, compiled table, entitas, laporan bulanan.</p></div></div>
        <button type="button" class="btn btn-soft btn-full" id="extSheet">Buka spreadsheet pusat ↗</button>
      </article>` : ""}
    </div>
    ${showHistory ? `<div id="sheetNotice" class="inline-message"></div>
    <div class="panel table-panel">
      <div class="panel-head"><div><h3>Tabel transaksi (dari Spreadsheet)</h3><p>Pagination, pencarian, filter kategori</p></div><span class="panel-mark">LIVE SHEET</span></div>
      <div class="sheet-filter">
        <div class="sheet-filter-head">
          <b>Filter &amp; pencarian</b>
          <span>Saring data dari spreadsheet tanpa mengubah file asli</span>
        </div>
        <div class="sheet-filter-grid">
          <label class="filter-field filter-span-2">
            <span>Kata kunci</span>
            <input type="search" id="tSearch" placeholder="Cari di semua kolom…">
          </label>
          <label class="filter-field">
            <span>Dari tanggal</span>
            <input type="date" id="tFrom">
          </label>
          <label class="filter-field">
            <span>Sampai tanggal</span>
            <input type="date" id="tTo">
          </label>
          <label class="filter-field">
            <span>Kategori</span>
            <div class="combo" id="tCategoryCombo">
              <input type="text" class="combo-input" id="tCategorySearch" placeholder="Semua kategori" autocomplete="off">
              <input type="hidden" class="combo-value" id="tCategory">
              <ul class="combo-menu hidden" role="listbox"></ul>
            </div>
          </label>
          <label class="filter-field">
            <span>Baris / halaman</span>
            <select id="tPerPage"><option>10</option><option selected>20</option><option>50</option></select>
          </label>
          <div class="filter-actions">
            ${isRevisi ? "" : '<button class="btn btn-soft" type="button" id="tExportPdf">Export PDF</button><button class="btn btn-soft" type="button" id="tExportWord">Export Word</button>'}
            <button class="btn btn-primary" type="button" id="tRefresh">↻ Refresh data</button>
          </div>
        </div>
      </div>
      <div id="tableMessage" class="inline-message">Memuat...</div>
      <div class="table-scroll"><table><thead id="txHead"></thead><tbody id="txBody"></tbody></table></div>
      <div class="pager" id="pager"></div>
    </div>` : ""}`;

  $("#extSheet")?.addEventListener("click", () => openExternal(hubLink));

  const txForm = $("#txForm");
  if (txForm) {
    const dateInput = txForm.querySelector('input[name="tanggal"]');
    if (dateInput && !dateInput.value) dateInput.value = todayIso();
    const otherLabel = txForm.querySelector("#categoryOtherLabel");
    const otherInput = txForm.querySelector('[name="categoryOther"]');
    function syncCategoryOther(value) {
      const on = value === OTHER_CATEGORY;
      otherLabel?.classList.toggle("hidden", !on);
      if (otherInput) {
        otherInput.required = on && canSubmit;
        if (!on) {
          otherInput.value = "";
          otherInput.setCustomValidity("");
        }
      }
    }
    const categoryCombo = bindSearchCombo(txForm.querySelector("#categoryCombo"), cats, {
      onCommit: syncCategoryOther
    });
    txForm.addEventListener("reset", () => {
      setTimeout(() => categoryCombo.clear(), 0);
    });
    const buktiInput = txForm.querySelector("#buktiFilesInput");
    const buktiList = txForm.querySelector("#buktiFilesList");
    const MAX_BUKTI_FILES = 5;
    /** Browser default: pilih file lagi = ganti semua. Kumpulkan di sini supaya bisa tambah bertahap. */
    const buktiHeld = [];
    function formatBuktiFileSize(bytes) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) return "";
      if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
      return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    }
    function syncBuktiInputFiles() {
      if (!buktiInput) return;
      const dt = new DataTransfer();
      buktiHeld.forEach(f => dt.items.add(f));
      buktiInput.files = dt.files;
      if (buktiHeld.length) buktiInput.removeAttribute("required");
      else if (canSubmit) buktiInput.setAttribute("required", "");
      if (buktiList) {
        buktiList.replaceChildren();
        buktiHeld.forEach((f, i) => {
          const li = document.createElement("li");
          li.className = "bukti-files-item";
          const meta = document.createElement("span");
          meta.className = "bukti-files-meta";
          const size = formatBuktiFileSize(f.size);
          meta.title = f.name;
          meta.textContent = size ? `${f.name} (${size})` : f.name;
          const rm = document.createElement("button");
          rm.type = "button";
          rm.className = "bukti-files-remove btn btn-soft";
          rm.dataset.index = String(i);
          rm.setAttribute("aria-label", `Hapus ${f.name} dari daftar bukti`);
          rm.textContent = "✕ Hapus file";
          li.append(meta, rm);
          buktiList.append(li);
        });
      }
    }
    if (buktiInput) {
      buktiInput.addEventListener("change", () => {
        const incoming = [...buktiInput.files];
        if (!incoming.length) return;
        for (const f of incoming) {
          if (buktiHeld.length >= MAX_BUKTI_FILES) {
            toast(`Maksimal ${MAX_BUKTI_FILES} file bukti per transaksi.`);
            break;
          }
          const dup = buktiHeld.some(
            h => h.name === f.name && h.size === f.size && h.lastModified === f.lastModified
          );
          if (!dup) buktiHeld.push(f);
        }
        buktiInput.value = "";
        syncBuktiInputFiles();
      });
      buktiList?.addEventListener("click", e => {
        const btn = e.target.closest(".bukti-files-remove");
        if (!btn) return;
        const idx = Number(btn.dataset.index);
        if (!Number.isFinite(idx) || idx < 0 || idx >= buktiHeld.length) return;
        buktiHeld.splice(idx, 1);
        syncBuktiInputFiles();
      });
      txForm.addEventListener("reset", () => {
        buktiHeld.length = 0;
        syncBuktiInputFiles();
      });
    }
    txForm.addEventListener("submit", async e => {
      e.preventDefault();
      const msg = $("#txFormMessage");
      const btn = $("#txSubmit");
      const tanggalInput = txForm.querySelector('[name="tanggal"]');
      if (tanggalInput && !String(tanggalInput.value || "").trim()) {
        tanggalInput.value = todayIso();
      }
      const categoryInput = txForm.querySelector("#categoryCombo .combo-input");
      const pickedCategory = fieldVal(txForm, "category");
      if (!cats.includes(pickedCategory)) {
        categoryInput?.setCustomValidity("Pilih kategori dari daftar pencarian.");
        categoryInput?.reportValidity();
        return;
      }
      categoryInput?.setCustomValidity("");
      if (pickedCategory === OTHER_CATEGORY && fieldVal(txForm, "categoryOther").length < 2) {
        otherInput?.setCustomValidity("Isi nama beban (minimal 2 karakter).");
        otherInput?.reportValidity();
        return;
      }
      otherInput?.setCustomValidity("");
      if (!state.driveUploadReady) {
        const linkEl = txForm.querySelector('[name="bukti"]');
        const link = normalizeBuktiLinkInput(fieldVal(txForm, "bukti"));
        if (!buktiLinkLooksValid(link)) {
          linkEl?.setCustomValidity(
            "Link bukti wajib. Tempel link lengkap Google Drive (https://drive.google.com/file/d/…)."
          );
          linkEl?.reportValidity();
          return;
        }
        linkEl?.setCustomValidity("");
        if (linkEl && link) linkEl.value = link;
      }
      if (!txForm.checkValidity()) {
        txForm.reportValidity();
        return;
      }
      const amountRaw = fieldVal(txForm, "amount");
      const amountNum = parseMoney(amountRaw);
      const buktiFileNames =
        buktiHeld.length > 0
          ? buktiHeld.map(f => {
              const sz =
                f.size >= 1024 * 1024
                  ? `${(f.size / (1024 * 1024)).toFixed(1)} MB`
                  : `${Math.round(f.size / 1024)} KB`;
              return `${f.name} (${sz})`;
            })
          : [];
      const confirmed = await showTxSubmitConfirmModal({
        kindLabel: isBesar ? "Bank (Kas Besar)" : "Kas Kecil",
        destinationTab: isBesar ? state.links.kasBesarTab || "Bank" : state.links.kasKecilTab || "KAS KECIL",
        tanggal: tanggalInput?.value || fieldVal(txForm, "tanggal"),
        entitas: fieldVal(txForm, "entitas"),
        category:
          pickedCategory === OTHER_CATEGORY
            ? `${OTHER_CATEGORY} — ${fieldVal(txForm, "categoryOther")}`
            : pickedCategory,
        namaTransaksi: fieldVal(txForm, "namaTransaksi"),
        amountLabel: amountNum != null && amountNum > 0 ? rupiah(amountNum) : amountRaw || "—",
        keterangan: fieldVal(txForm, "keterangan"),
        dibayarkan: fieldVal(txForm, "dibayarkan"),
        sumberDana: fieldVal(txForm, "sumberDana"),
        buktiFiles: buktiFileNames,
        buktiLink: fieldVal(txForm, "bukti") || (buktiFileNames.length ? "" : "—"),
        pic: fieldVal(txForm, "pic")
      });
      if (!confirmed) return;

      const fd = new FormData(txForm);
      if (tanggalInput?.value) fd.set("tanggal", tanggalInput.value);
      btn.disabled = true;
      msg.classList.remove("hidden", "error", "success");
      msg.textContent = "Menyimpan…";
      msg.className = "inline-message";
      try {
        const data = await api(apiBase, {
          method: "POST",
          body: fd,
          progressLabel: "Menyimpan transaksi & upload bukti…"
        });
        msg.className = "inline-message success";
        msg.textContent = data.message || "Tersimpan.";
        toast(data.message || "Transaksi tersimpan.");
        txForm.reset();
        if (dateInput) dateInput.value = todayIso();
        if (showHistory) {
          page = 1;
          await loadTable();
        }
      } catch (err) {
        msg.className = "inline-message error";
        msg.textContent = err.message;
        toast(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  }

  if (canSubmit && showForm) {
    const batchCtx = {
      apiBase,
      cats,
      isBesar,
      sumberList,
      dis,
      uploadReady: !!state.driveUploadReady,
      uploadNote,
      buktiManualHint,
      onSaved: null
    };
    initFormModeSwitch($("#txFormPanel"), batchCtx);
  }

  if (!showHistory) return;

  const notice = $("#sheetNotice");
  if (!state.sheetsReady) {
    notice.textContent = "Google Service Account belum dikonfigurasi di server (.env). Service account butuh akses Editor ke spreadsheet hub.";
    notice.className = "inline-message error";
  } else {
    notice.textContent = state.hubSheetMode
      ? `Data dari spreadsheet hub (tab ${isBesar ? state.links.kasBesarTab || "Bank" : state.links.kasKecilTab || "KAS KECIL"}). Gunakan Refresh setelah input dari Form.`
      : "Mode legacy: data dari sheet Form lama.";
    notice.className = "inline-message";
  }

  let onCategoryFilter = () => {};
  const historyCategoryCombo = bindSearchCombo($("#tCategoryCombo"), cats, {
    onCommit: () => onCategoryFilter()
  });

  function mergeCategoryOptions(rows) {
    const existing = new Set(cats);
    rows.forEach(row => {
      const cat = row._category || row["3. Kategori Pengeluaran"] || row["Kategori Pengeluaran"];
      const val = String(cat || "").trim();
      if (val) existing.add(val);
    });
    historyCategoryCombo.setOptions([...existing].sort((a, b) => a.localeCompare(b, "id")));
  }

  let page = 1;
  let sort = "transaction_date";
  let order = "desc";
  let displayHeaders = [];
  let forceSheetRefresh = false;

  if (canSubmit && showForm) {
    const panel = $("#txFormPanel");
    if (panel?._batchCtx) panel._batchCtx.onSaved = async () => {
      page = 1;
      await loadTable();
    };
  }

  async function loadTable() {
    const msg = $("#tableMessage");
    msg.textContent = "Memuat data dari spreadsheet...";
    msg.className = "inline-message";
    $("#txBody").innerHTML = '<tr><td class="table-empty">Loading...</td></tr>';
    try {
      const q = new URLSearchParams({ page, perPage: $("#tPerPage").value, sort, order });
      if (forceSheetRefresh) {
        q.set("refresh", "1");
        forceSheetRefresh = false;
      }
      const s = $("#tSearch").value.trim();
      if (s) q.set("search", s);
      if ($("#tFrom").value) q.set("dateFrom", $("#tFrom").value);
      if ($("#tTo").value) q.set("dateTo", $("#tTo").value);
      if ($("#tCategory").value) q.set("category", $("#tCategory").value);
      const data = await api(`${apiBase}?` + q.toString());
      renderSheetTable(data);
      msg.textContent = `${data.total} baris ditemukan · sinkron dengan spreadsheet.`;
      msg.className = "inline-message success";
    } catch (e) {
      msg.textContent = e.message;
      msg.className = "inline-message error";
      $("#txHead").replaceChildren();
      $("#txBody").innerHTML = `<tr><td class="table-empty">${escapeHtml(e.message)}</td></tr>`;
    }
  }

  function renderSheetTable(data) {
    displayHeaders = orderSheetHeaders(data.headers || []);
    const colSpan = Math.max(displayHeaders.length + 1 + (isRevisi ? 1 : 0), 2);
    const head = $("#txHead");
    head.replaceChildren();
    const trh = document.createElement("tr");
    const thNo = document.createElement("th");
    thNo.className = "sheet-th sheet-th-no";
    thNo.textContent = "No.";
    thNo.title = "Urutan tampilan (bukan nomor baris di spreadsheet)";
    trh.append(thNo);
    displayHeaders.forEach(h => {
      const th = document.createElement("th");
      th.className = "sheet-th";
      th.textContent = prettyHeader(h);
      th.title = h;
      trh.append(th);
    });
    if (isRevisi) {
      const thAct = document.createElement("th");
      thAct.className = "sheet-th";
      thAct.textContent = "Aksi";
      trh.append(thAct);
    }
    head.append(trh);

    const body = $("#txBody");
    body.replaceChildren();
    if (!data.rows.length) {
      body.innerHTML = `<tr><td colspan="${colSpan}" class="table-empty">Belum ada data. Isi form di menu Form atau klik Refresh.</td></tr>`;
    } else {
      const startNo = (data.page - 1) * data.perPage;
      data.rows.forEach((row, idx) => {
        const tr = document.createElement("tr");
        const tdNo = document.createElement("td");
        tdNo.className = "sheet-td-no";
        tdNo.textContent = String(startNo + idx + 1);
        tdNo.title = `Baris spreadsheet: ${row._rowNumber}`;
        tr.append(tdNo);
        displayHeaders.forEach(h => {
          const td = document.createElement("td");
          td.innerHTML = formatSheetCell(h, row[h]);
          td.title = String(row[h] ?? "").trim();
          tr.append(td);
        });
        if (isRevisi) {
          const tdAct = document.createElement("td");
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "btn btn-soft btn-sm";
          btn.textContent = "Revisi";
          btn.addEventListener("click", () =>
            openRevisiRowModal({
              kind,
              isBesar,
              apiBase,
              row,
              cats,
              entities,
              sumberList,
              onDone: loadTable
            })
          );
          tdAct.append(btn);
          tr.append(tdAct);
        }
        body.append(tr);
      });
    }

    mergeCategoryOptions(data.rows);

    const pager = $("#pager");
    pager.innerHTML = `<span>Hal ${data.page} / ${data.totalPages}</span>
      <button type="button" id="pgPrev" ${data.page <= 1 ? "disabled" : ""}>← Prev</button>
      <button type="button" id="pgNext" ${data.page >= data.totalPages ? "disabled" : ""}>Next →</button>`;
    $("#pgPrev")?.addEventListener("click", () => { page = Math.max(1, page - 1); loadTable(); });
    $("#pgNext")?.addEventListener("click", () => { page += 1; loadTable(); });
  }

  function applyFilters() {
    page = 1;
    loadTable();
  }

  function hardRefreshTable() {
    page = 1;
    forceSheetRefresh = true;
    loadTable();
  }

  let searchTimer;
  onCategoryFilter = applyFilters;
  if (!isRevisi) {
    $("#tExportPdf")?.addEventListener("click", () => exportFiltered("pdf"));
    $("#tExportWord")?.addEventListener("click", () => exportFiltered("word"));
  }
  $("#tRefresh").addEventListener("click", hardRefreshTable);

  async function exportFiltered(format) {
    const btn = format === "word" ? $("#tExportWord") : $("#tExportPdf");
    btn.disabled = true;
    try {
      const q = new URLSearchParams({ page: "1", perPage: "1000", all: "1", sort, order });
      const s = $("#tSearch").value.trim();
      if (s) q.set("search", s);
      if ($("#tFrom").value) q.set("dateFrom", $("#tFrom").value);
      if ($("#tTo").value) q.set("dateTo", $("#tTo").value);
      if ($("#tCategory").value) q.set("category", $("#tCategory").value);
      const data = await api(`${apiBase}?` + q.toString());
      const rows = data.rows || [];
      if (!rows.length) {
        toast("Tidak ada data pada filter ini untuk diexport.");
        return;
      }
      const groups = new Map();
      for (const row of rows) {
        const entity = sheetCell(row, /entitas/i) || "Tanpa entitas";
        const date = row._date || "";
        const key = `${entity}||${date}`;
        if (!groups.has(key)) groups.set(key, { entity, date, rows: [] });
        groups.get(key).rows.push(row);
      }
      const vouchers = [...groups.values()]
        .sort((a, b) => a.date.localeCompare(b.date) || a.entity.localeCompare(b.entity, "id"))
        .map(group => {
          const penerima = [];
          const notes = [];
          const sumberSet = [];
          const lines = group.rows.map(row => {
            const payee = sheetCell(row, /dibayarkan/i);
            const note = sheetCell(row, /keterangan/i) || sheetCell(row, /nama transaksi/i);
            const sumber = sheetCell(row, /sumber dana/i);
            const cat = row._category || sheetCell(row, /kategori/i) || "Bukti";
            if (payee && !penerima.includes(payee)) penerima.push(payee);
            if (note && !notes.includes(note)) notes.push(note);
            if (sumber && !sumberSet.includes(sumber)) sumberSet.push(sumber);
            return {
              name: cat,
              amount: Number(row._amount) || 0
            };
          });
          const coa = (sumberSet[0] || "").match(/(\d{5,6})\s*$/)?.[1] || (isBesar ? "BANK" : "KAS");
          const [year, month, day] = /^\d{4}-\d{2}-\d{2}$/.test(group.date) ? group.date.split("-") : ["0000", "00", "00"];
          return {
            entity: group.entity,
            date: group.date,
            penerima,
            notes,
            lines,
            sumber: sumberSet.length === 1 ? sumberSet[0] : sumberSet.length ? sumberSet.join(", ") : "—",
            total: lines.reduce((sum, line) => sum + line.amount, 0),
            nomor: `${coa}.${year}.${month}.${day}`
          };
        });
      if (typeof progressStart === "function") progressStart("Mengambil gambar bukti…");
      const buktiPages = await buildBuktiPagesFromRows(rows);
      if (typeof progressDone === "function") progressDone();
      const meta = {
        title: isBesar ? "Kas Keluar Bank" : "Kas Keluar Kas Kecil",
        kindLabel: isBesar ? "Bank" : "Kas Kecil"
      };
      const html = buildKasKeluarHtml(vouchers, buktiPages, meta);
      const stamp = ($("#tFrom").value || vouchers[0].date || "semua").replace(/[^\d-]/g, "");
      const baseName = `${isBesar ? "Kas-Keluar-Bank" : "Kas-Keluar-Kas-Kecil"}-${stamp || "filter"}`;
      if (format === "word") {
        const wordBody = buktiPages.length ? buildKasKeluarWordMhtml(vouchers, buktiPages, meta) : html;
        downloadKasKeluarFile(wordBody, `${baseName}.doc`, "application/msword");
        toast("File Word diunduh. Buka dengan Microsoft Word.");
      } else {
        const popup = window.open("", "_blank");
        if (!popup) {
          toast("Izinkan pop-up browser untuk mencetak PDF.");
          return;
        }
        popup.document.open();
        popup.document.write(html);
        popup.document.close();
        popup.focus();
        const waitImages = () => {
          const imgs = [...(popup.document?.images || [])];
          if (!imgs.length) {
            popup.print();
            return;
          }
          Promise.all(
            imgs.map(
              img =>
                img.complete
                  ? Promise.resolve()
                  : new Promise(resolve => {
                      img.onload = resolve;
                      img.onerror = resolve;
                    })
            )
          ).then(() => popup.print());
        };
        setTimeout(waitImages, 400);
      }
      if (data.truncated) toast("Export dibatasi 1.000 baris. Persempit filter bila data terpotong.");
      if (!buktiPages.length && rows.some(r => sheetCell(r, /bukti/i))) {
        toast("Bukti tidak tampil sebagai gambar. Pastikan OAuth Drive aktif di server.");
      } else if (buktiPages.length) {
        toast(`${buktiPages.length} halaman bukti ditambahkan (satu gambar per halaman).`);
      }
    } catch (err) {
      toast(err.message || "Gagal membuat file export.");
    } finally {
      btn.disabled = false;
    }
  }
  $("#tFrom").addEventListener("change", applyFilters);
  $("#tTo").addEventListener("change", applyFilters);
  $("#tPerPage").addEventListener("change", applyFilters);
  $("#tSearch").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyFilters();
    }
  });
  $("#tSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyFilters, 400);
  });

  loadTable();
}

const RECAP_CHART_PALETTE = [
  { main: "#4F6BF6", light: "#A5B8FF" },
  { main: "#0D9488", light: "#5EEAD4" },
  { main: "#E11D48", light: "#FDA4AF" },
  { main: "#D97706", light: "#FCD34D" },
  { main: "#7C3AED", light: "#C4B5FD" },
  { main: "#059669", light: "#6EE7B7" },
  { main: "#DB2777", light: "#F9A8D4" },
  { main: "#2563EB", light: "#93C5FD" }
];

function recapChartColor(i) {
  return RECAP_CHART_PALETTE[i % RECAP_CHART_PALETTE.length];
}

function formatMonthLabel(month) {
  const s = String(month || "");
  const m = s.match(/^(\d{4})-(\d{2})$/);
  if (!m) return s;
  const names = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  return `${names[Number(m[2]) - 1] || m[2]} ${m[1]}`;
}

function renderBreakdownList(container, items, emptyLabel) {
  container.replaceChildren();
  if (!items?.length) {
    container.innerHTML = `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
    return;
  }
  const max = Math.max(...items.map(x => x.amount), 1);
  items.forEach(item => {
    const row = document.createElement("div");
    row.className = "category-row";
    row.innerHTML = `<span>${escapeHtml(item.name)}</span><b>${rupiah(item.amount)} <small>(${item.count}x)</small></b>`;
    const track = document.createElement("div");
    track.className = "category-track";
    const fill = document.createElement("div");
    fill.className = "category-fill";
    fill.style.width = `${item.amount / max * 100}%`;
    track.append(fill);
    row.append(track);
    container.append(row);
  });
}

/** Bar chart horizontal — label panjang tetap terbaca, warna per baris */
function renderRecapBarChart(container, items, emptyLabel) {
  container.replaceChildren();
  container.className = "recap-hbar-panel";
  if (!items?.length) {
    container.innerHTML = `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
    return;
  }
  const isAvg = container.dataset.avgChart === "1";
  delete container.dataset.avgChart;
  const max = Math.max(...items.map(x => Number(x.amount) || 0), 1);
  const list = document.createElement("div");
  list.className = "recap-hbar-list";
  items.slice(0, 8).forEach((item, i) => {
    const pct = Math.max(6, ((Number(item.amount) || 0) / max) * 100);
    const c = recapChartColor(i);
    const row = document.createElement("div");
    row.className = "recap-hbar-row";
    row.title = `${item.name} · ${rupiah(item.amount)} · ${item.count} transaksi`;
    row.innerHTML = `
      <span class="recap-hbar-rank">${i + 1}</span>
      <div class="recap-hbar-body">
        <div class="recap-hbar-top">
          <span class="recap-hbar-name">${escapeHtml(item.name)}</span>
          <span class="recap-hbar-val">${escapeHtml(rupiah(item.amount))}</span>
        </div>
        <div class="recap-hbar-track"><div class="recap-hbar-fill"></div></div>
        <span class="recap-hbar-meta">${isAvg ? `rata-rata · ${item.count}× transaksi` : `${item.count}× transaksi`}</span>
      </div>`;
    const fill = row.querySelector(".recap-hbar-fill");
    fill.style.width = `${pct}%`;
    fill.style.background = `linear-gradient(90deg, ${c.main}, ${c.light})`;
    fill.style.boxShadow = `0 2px 8px ${c.main}40`;
    row.querySelector(".recap-hbar-rank").style.background = `${c.main}18`;
    row.querySelector(".recap-hbar-rank").style.color = c.main;
    list.append(row);
  });
  container.append(list);
}

/** Pie chart — recap entitas (proporsi nominal) */
function renderRecapPieChart(container, items, emptyLabel) {
  container.replaceChildren();
  container.className = "recap-pie-panel";
  if (!items?.length) {
    container.innerHTML = `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
    return;
  }
  const total = items.reduce((s, x) => s + (Number(x.amount) || 0), 0);
  if (total <= 0) {
    container.innerHTML = `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
    return;
  }
  let acc = 0;
  const stops = [];
  items.forEach((item, i) => {
    const pct = ((Number(item.amount) || 0) / total) * 100;
    if (pct <= 0) return;
    const start = acc;
    acc += pct;
    stops.push(`${recapChartColor(i).main} ${start.toFixed(2)}% ${acc.toFixed(2)}%`);
  });
  const wrap = document.createElement("div");
  wrap.className = "recap-pie-wrap";
  const pie = document.createElement("div");
  pie.className = "recap-pie";
  pie.style.background = stops.length
    ? `conic-gradient(from -90deg, ${stops.join(", ")})`
    : `conic-gradient(${recapChartColor(0).main} 0% 100%)`;
  pie.setAttribute("role", "img");
  pie.setAttribute("aria-label", "Diagram entitas pengeluaran");
  const center = document.createElement("div");
  center.className = "recap-pie-center";
  center.innerHTML = `<small>Total</small><strong>${compactRupiah(total)}</strong>`;
  pie.append(center);
  const legend = document.createElement("ul");
  legend.className = "recap-pie-legend";
  items.forEach((item, i) => {
    const pct = ((Number(item.amount) || 0) / total * 100).toFixed(1);
    const li = document.createElement("li");
    const c = recapChartColor(i);
    li.style.borderLeftColor = c.main;
    li.innerHTML = `<i style="background:linear-gradient(135deg,${c.main},${c.light})"></i>
      <span class="recap-pie-legend-label" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
      <b style="color:${c.main}">${pct}%</b><small>${escapeHtml(rupiah(item.amount))}</small>`;
    legend.append(li);
  });
  wrap.append(pie, legend);
  container.append(wrap);
}

function shortenChartLabel(text, maxLen) {
  const s = String(text || "").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1) + "…";
}

/** Volume (jumlah transaksi) per bulan — dual bar */
function renderRecapCountTrendDual(chart, labels, items) {
  const normalized = (items || []).map(it => ({
    month: it.month,
    kasBesar: Number(it.kasBesar) || 0,
    kasKecil: Number(it.kasKecil) || 0
  }));
  renderRecapKasTrendDual(chart, labels, normalized, { formatValue: n => String(n) });
}

function renderRecapAvgBarChart(container, items, emptyLabel) {
  const mapped = (items || []).map(it => ({
    name: it.name,
    amount: Number(it.amount) || 0,
    count: it.count
  }));
  container.dataset.avgChart = "1";
  renderRecapBarChart(container, mapped, emptyLabel);
}

/** Stacked horizontal: Kas Besar + Kas Kecil per entitas */
function renderEntityKasSplitChart(container, items, emptyLabel) {
  container.replaceChildren();
  container.className = "recap-entity-split-panel";
  if (!items?.length) {
    container.innerHTML = `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
    return;
  }
  const max = Math.max(...items.map(x => (Number(x.kasBesar) || 0) + (Number(x.kasKecil) || 0)), 1);
  const kbC = recapChartColor(0);
  const kkC = recapChartColor(1);
  const list = document.createElement("div");
  list.className = "recap-entity-split-list";
  items.forEach(row => {
    const kb = Number(row.kasBesar) || 0;
    const kk = Number(row.kasKecil) || 0;
    const total = kb + kk;
    const sharePct = total ? Math.max(4, (total / max) * 100) : 0;
    const kbPct = total ? (kb / total) * 100 : 0;
    const kkPct = total ? 100 - kbPct : 0;
    const el = document.createElement("div");
    el.className = "recap-entity-split-row";
    el.title = `${row.name}: Bank ${rupiah(kb)} · Kecil ${rupiah(kk)}`;
    el.innerHTML = `
      <span class="recap-entity-split-name" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</span>
      <div class="recap-entity-split-track" aria-hidden="true">
        <div class="recap-entity-split-fill" style="width:${sharePct}%">
          <span class="seg-kb" style="width:${kbPct}%"></span>
          <span class="seg-kk" style="width:${kkPct}%"></span>
        </div>
      </div>
      <span class="recap-entity-split-val">${escapeHtml(rupiah(total))}</span>`;
    const segKb = el.querySelector(".seg-kb");
    const segKk = el.querySelector(".seg-kk");
    segKb.style.background = `linear-gradient(90deg,${kbC.main},${kbC.light})`;
    segKk.style.background = `linear-gradient(90deg,${kkC.main},${kkC.light})`;
    list.append(el);
  });
  container.append(list);
}

function renderRecapKasTrendDual(chart, labels, items, opts) {
  const formatVal = opts?.formatValue || (n => compactRupiah(Number(n) || 0));
  chart.replaceChildren();
  labels.replaceChildren();
  chart.className = "recap-trend-chart recap-dual-trend";
  labels.className = "chart-labels recap-trend-labels";
  if (!items.length) {
    chart.innerHTML = '<div class="chart-empty">Belum ada data bulanan.</div>';
    return;
  }
  const max = Math.max(...items.map(x => (Number(x.kasBesar) || 0) + (Number(x.kasKecil) || 0)), 1);
  const n = items.length;
  chart.style.setProperty("--trend-cols", String(n));
  labels.style.setProperty("--trend-cols", String(n));
  const kbColor = recapChartColor(0);
  const kkColor = recapChartColor(1);
  items.forEach(item => {
    const col = document.createElement("div");
    col.className = "recap-dual-col";
    const pair = document.createElement("div");
    pair.className = "recap-dual-bars";
    const kb = Number(item.kasBesar) || 0;
    const kk = Number(item.kasKecil) || 0;
    [
      [kb, kbColor, "Kas Besar"],
      [kk, kkColor, "Kas Kecil"]
    ].forEach(([amt, c, label]) => {
      const bar = document.createElement("i");
      bar.className = "recap-trend-bar recap-dual-bar";
      bar.style.height = `${Math.max(amt ? 8 : 2, (amt / max) * 100)}%`;
      bar.style.background = `linear-gradient(180deg, ${c.light}, ${c.main})`;
      bar.title = `${label} · ${formatMonthLabel(item.month)}: ${formatVal(amt)}`;
      pair.append(bar);
    });
    col.append(pair);
    chart.append(col);
    const lab = document.createElement("span");
    lab.textContent = formatMonthLabel(item.month);
    lab.title = item.month;
    labels.append(lab);
  });
}

function renderRecapTrend(items) {
  const chart = $("#recapChart");
  const labels = $("#recapChartLabels");
  chart.replaceChildren();
  labels.replaceChildren();
  chart.className = "recap-trend-chart";
  labels.className = "chart-labels recap-trend-labels";
  if (!items.length) {
    chart.innerHTML = '<div class="chart-empty">Belum ada data bulanan.</div>';
    return;
  }
  const max = Math.max(...items.map(x => Number(x.amount) || 0), 1);
  const n = items.length;
  chart.style.setProperty("--trend-cols", String(n));
  labels.style.setProperty("--trend-cols", String(n));
  items.forEach((item, i) => {
    const c = recapChartColor(i);
    const col = document.createElement("div");
    col.className = "recap-trend-col";
    const val = document.createElement("span");
    val.className = "recap-trend-value";
    val.textContent = compactRupiah(Number(item.amount) || 0);
    val.title = `${formatMonthLabel(item.month)}: ${rupiah(item.amount)}`;
    const bar = document.createElement("i");
    bar.className = "recap-trend-bar";
    const h = Math.max(12, ((Number(item.amount) || 0) / max) * 100);
    bar.style.height = `${h}%`;
    bar.style.background = `linear-gradient(180deg, ${c.light} 0%, ${c.main} 100%)`;
    bar.style.boxShadow = `0 4px 14px ${c.main}35`;
    bar.title = val.title;
    col.append(val, bar);
    chart.append(col);
    const lab = document.createElement("span");
    lab.textContent = formatMonthLabel(item.month);
    lab.title = item.month;
    labels.append(lab);
  });
}

function kindLabel(kind) {
  return kind === "kas_besar" ? "Bank" : "Kas Kecil";
}

function renderKindDashboard(root, kind) {
  const label = kindLabel(kind);
  const sumberPanel = kind === "kas_besar" ? "Sumber dana bank" : "Sumber dana kas kecil";
  root.innerHTML = `
    <div class="page-heading"><small>${escapeHtml(label.toUpperCase())}</small><h1>Dashboard</h1>
      <p>Ringkasan pengeluaran ${escapeHtml(label)} dari spreadsheet — kategori, entitas, PIC, sumber dana, dan transaksi terbaru.</p></div>
    <div class="sheet-filter">
      <div class="sheet-filter-head"><b>Periode recap</b><span>Filter tanggal pengeluaran — kosong = semua data (selaras History)</span></div>
      <div class="sheet-filter-grid recap-filter-grid">
        <label class="filter-field"><span>Dari tanggal</span><input type="date" id="recapFrom"></label>
        <label class="filter-field"><span>Sampai tanggal</span><input type="date" id="recapTo"></label>
        <div class="filter-actions recap-filter-actions"><button type="button" class="btn btn-primary" id="recapRefresh">↻ Perbarui recap</button></div>
      </div>
    </div>
    <div id="recapMessage" class="inline-message">Memuat recap...</div>
    <div class="metric-grid recap-metrics">
      <div class="metric-card"><span>Total pengeluaran</span><strong id="recapTotal">—</strong><small>Jumlah uang (Rp) agregat</small></div>
      <div class="metric-card"><span>Jumlah transaksi</span><strong id="recapCount">—</strong><small>Baris valid dari form</small></div>
      <div class="metric-card accent-metric"><span>Rata-rata per transaksi</span><strong id="recapAvg">—</strong><small>Total ÷ jumlah transaksi</small></div>
    </div>
    <div class="panel recap-trend-panel"><div class="panel-head"><div><h3>Tren pengeluaran per bulan</h3><p>12 bulan terakhir dalam periode filter</p></div></div>
      <div id="recapChart"></div><div class="chart-labels" id="recapChartLabels"></div></div>
    <div class="recap-breakdown-grid">
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Kategori pengeluaran</h3><p>Top nominal per kategori</p></div></div><div id="recapCat"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Entitas</h3><p>Proporsi pengeluaran per entitas</p></div></div><div id="recapEntity"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Nama PIC</h3><p>Top nominal per PIC</p></div></div><div id="recapPic"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>${escapeHtml(sumberPanel)}</h3><p>Top nominal per sumber dana</p></div></div><div id="recapSumber"></div></div>
    </div>
    <div class="panel table-panel"><div class="panel-head"><div><h3>Transaksi terbaru</h3><p>Sesuai kolom form: tanggal, entitas, kategori, nama transaksi, nominal, keterangan, dibayarkan, sumber dana, bukti, PIC</p></div></div>
      <div class="table-scroll"><table class="recap-table"><thead><tr>
        <th>No.</th><th>Waktu submit</th><th>Tanggal</th><th>Entitas</th><th>Kategori</th><th>Nama transaksi</th>
        <th>Jumlah (Rp)</th><th>Keterangan</th><th>Dibayarkan kepada</th><th>Sumber dana</th><th>Bukti</th><th>PIC</th>
      </tr></thead><tbody id="recapRecent"></tbody></table></div>
    </div>`;

  $("#recapFrom").value = "";
  $("#recapTo").value = "";
  root.dataset.kasDashboardKind = kind;
  $("#recapRefresh").addEventListener("click", () => loadKindRecap(kind));
  $("#recapFrom").addEventListener("change", () => loadKindRecap(kind));
  $("#recapTo").addEventListener("change", () => loadKindRecap(kind));
  loadKindRecap(kind);
}

async function loadKindRecap(kind) {
  const msg = $("#recapMessage");
  msg.textContent = "Memuat data recap dari spreadsheet...";
  msg.className = "inline-message";
  const apiPath = kind === "kas_besar" ? "/api/kas-besar/recap" : "/api/kas-kecil/recap";
  try {
    const q = new URLSearchParams();
    if ($("#recapFrom").value) q.set("dateFrom", $("#recapFrom").value);
    if ($("#recapTo").value) q.set("dateTo", $("#recapTo").value);
    const data = await api(`${apiPath}?${q.toString()}`, { progressLabel: "Memuat dashboard…" });
    $("#recapTotal").textContent = rupiah(data.total);
    $("#recapCount").textContent = new Intl.NumberFormat("id-ID").format(data.count);
    $("#recapAvg").textContent = rupiah(data.average);
    msg.textContent = `${data.count} transaksi dalam periode · data live dari Google Sheet.`;
    msg.className = "inline-message success";
    renderRecapTrend(data.trend || []);
    renderRecapBarChart($("#recapCat"), data.byCategory, "Belum ada kategori.");
    renderRecapPieChart($("#recapEntity"), data.byEntity, "Belum ada entitas.");
    renderRecapBarChart($("#recapPic"), data.byPic, "Belum ada PIC.");
    renderRecapBarChart($("#recapSumber"), data.bySumberDana, "Belum ada sumber dana.");
    const body = $("#recapRecent");
    body.replaceChildren();
    if (!data.recent?.length) {
      body.innerHTML = '<tr><td colspan="12" class="table-empty">Belum ada transaksi.</td></tr>';
      return;
    }
    data.recent.forEach(r => {
      const tr = document.createElement("tr");
      const buktiCell = formatBuktiCellHtml(r.bukti);
      tr.innerHTML = `
        <td>${r.no}</td>
        <td>${escapeHtml(r.timestamp || "—")}</td>
        <td>${escapeHtml(r.tanggal || "—")}</td>
        <td>${escapeHtml(r.entitas || "—")}</td>
        <td>${escapeHtml(r.category || "—")}</td>
        <td>${escapeHtml(r.namaTransaksi || "—")}</td>
        <td class="cell-money">${escapeHtml(rupiah(r.amount))}</td>
        <td title="${escapeHtml(r.keterangan)}">${escapeHtml(r.keterangan || "—")}</td>
        <td>${escapeHtml(r.dibayarkan || "—")}</td>
        <td>${escapeHtml(r.sumberDana || "—")}</td>
        <td>${buktiCell}</td>
        <td>${escapeHtml(r.pic || "—")}</td>`;
      body.append(tr);
    });
  } catch (e) {
    msg.textContent = e.message;
    msg.className = "inline-message error";
  }
}

function renderSuperAdminRecap(root) {
  root.innerHTML = `
    <div class="page-heading"><small>SUPER ADMIN</small><h1>Recap Dashboard</h1>
      <p>Visualisasi gabungan Kas Besar (Bank) dan Kas Kecil — tren, kategori, entitas, PIC, dan sumber dana.</p></div>
    <div class="sheet-filter">
      <div class="sheet-filter-head"><b>Periode recap</b><span>Filter berdasarkan tanggal pengeluaran</span></div>
      <div class="sheet-filter-grid recap-filter-grid">
        <label class="filter-field"><span>Dari tanggal</span><input type="date" id="saRecapFrom"></label>
        <label class="filter-field"><span>Sampai tanggal</span><input type="date" id="saRecapTo"></label>
        <div class="filter-actions recap-filter-actions"><button type="button" class="btn btn-primary" id="saRecapRefresh">↻ Perbarui recap</button></div>
      </div>
    </div>
    <div id="saRecapMessage" class="inline-message">Memuat recap...</div>
    <div class="metric-grid sa-recap-metrics">
      <div class="metric-card"><span>Kas Besar (Bank)</span><strong id="saRecapKb">—</strong><small id="saRecapKbCount">—</small></div>
      <div class="metric-card"><span>Kas Kecil</span><strong id="saRecapKk">—</strong><small id="saRecapKkCount">—</small></div>
      <div class="metric-card accent-metric"><span>Total gabungan</span><strong id="saRecapTotal">—</strong><small id="saRecapCount">—</small></div>
    </div>
    <div class="panel recap-trend-panel"><div class="panel-head"><div><h3>Tren pengeluaran per bulan</h3><p>Kas Besar vs Kas Kecil (12 bulan terakhir)</p></div>
      <div class="recap-dual-legend"><span><i class="leg-kb"></i> Kas Besar</span><span><i class="leg-kk"></i> Kas Kecil</span></div></div>
      <div id="saRecapChart"></div><div class="chart-labels" id="saRecapChartLabels"></div></div>
    <div class="recap-breakdown-grid">
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Jenis kas</h3><p>Proporsi Bank vs Kas Kecil</p></div></div><div id="saRecapJenis"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Entitas</h3><p>Proporsi per entitas (gabungan)</p></div></div><div id="saRecapEntity"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Kategori pengeluaran</h3><p>Top nominal gabungan</p></div></div><div id="saRecapCat"></div></div>
      <div class="panel recap-chart-panel"><div class="panel-head"><div><h3>Nama PIC</h3><p>Top nominal gabungan</p></div></div><div id="saRecapPic"></div></div>
      <div class="panel recap-chart-panel recap-span-2"><div class="panel-head"><div><h3>Sumber dana</h3><p>Bank &amp; kas kecil — top nominal</p></div></div><div id="saRecapSumber"></div></div>
    </div>
    <div class="panel table-panel"><div class="panel-head"><div><h3>Transaksi terbaru</h3><p>Gabungan Kas Besar &amp; Kas Kecil</p></div></div>
      <div class="table-scroll"><table class="recap-table"><thead><tr>
        <th>No.</th><th>Jenis</th><th>Waktu submit</th><th>Tanggal</th><th>Entitas</th><th>Kategori</th><th>Nama transaksi</th>
        <th>Jumlah (Rp)</th><th>Keterangan</th><th>Dibayarkan</th><th>Sumber dana</th><th>Bukti</th><th>PIC</th>
      </tr></thead><tbody id="saRecapRecent"></tbody></table></div>
    </div>`;

  const now = new Date();
  $("#saRecapTo").value = todayIso();
  $("#saRecapFrom").value = new Date(now.getFullYear(), now.getMonth(), 1).toISOString().slice(0, 10);
  $("#saRecapRefresh").addEventListener("click", loadSuperAdminRecap);
  $("#saRecapFrom").addEventListener("change", loadSuperAdminRecap);
  $("#saRecapTo").addEventListener("change", loadSuperAdminRecap);
  loadSuperAdminRecap();
}

async function loadSuperAdminRecap() {
  const msg = $("#saRecapMessage");
  msg.textContent = "Memuat recap Kas Besar & Kas Kecil...";
  msg.className = "inline-message";
  try {
    const q = new URLSearchParams();
    if ($("#saRecapFrom").value) q.set("dateFrom", $("#saRecapFrom").value);
    if ($("#saRecapTo").value) q.set("dateTo", $("#saRecapTo").value);
    const data = await api("/api/super-admin/recap?" + q.toString());
    $("#saRecapKb").textContent = rupiah(data.kasBesar?.total);
    $("#saRecapKbCount").textContent = `${data.kasBesar?.count || 0} transaksi`;
    $("#saRecapKk").textContent = rupiah(data.kasKecil?.total);
    $("#saRecapKkCount").textContent = `${data.kasKecil?.count || 0} transaksi`;
    $("#saRecapTotal").textContent = rupiah(data.total);
    $("#saRecapCount").textContent = `${data.count} transaksi · rata-rata ${rupiah(data.average)}`;
    msg.textContent = `${data.count} transaksi dalam periode · data live dari kedua spreadsheet.`;
    msg.className = "inline-message success";
    renderRecapKasTrendDual($("#saRecapChart"), $("#saRecapChartLabels"), data.trend || []);
    renderRecapPieChart($("#saRecapJenis"), data.byJenis, "Belum ada data.");
    renderRecapPieChart($("#saRecapEntity"), data.byEntity, "Belum ada entitas.");
    renderRecapBarChart($("#saRecapCat"), data.byCategory, "Belum ada kategori.");
    renderRecapBarChart($("#saRecapPic"), data.byPic, "Belum ada PIC.");
    renderRecapBarChart($("#saRecapSumber"), data.bySumberDana, "Belum ada sumber dana.");
    const body = $("#saRecapRecent");
    body.replaceChildren();
    if (!data.recent?.length) {
      body.innerHTML = '<tr><td colspan="13" class="table-empty">Belum ada transaksi.</td></tr>';
      return;
    }
    data.recent.forEach(r => {
      const tr = document.createElement("tr");
      const buktiCell = formatBuktiCellHtml(r.bukti);
      tr.innerHTML = `
        <td>${r.no}</td>
        <td><span class="sa-jenis-badge" data-jenis="${escapeHtml(r.jenis)}">${escapeHtml(r.jenis || "—")}</span></td>
        <td>${escapeHtml(r.timestamp || "—")}</td>
        <td>${escapeHtml(r.tanggal || "—")}</td>
        <td>${escapeHtml(r.entitas || "—")}</td>
        <td>${escapeHtml(r.category || "—")}</td>
        <td>${escapeHtml(r.namaTransaksi || "—")}</td>
        <td class="cell-money">${escapeHtml(rupiah(r.amount))}</td>
        <td title="${escapeHtml(r.keterangan)}">${escapeHtml(r.keterangan || "—")}</td>
        <td>${escapeHtml(r.dibayarkan || "—")}</td>
        <td>${escapeHtml(r.sumberDana || "—")}</td>
        <td>${buktiCell}</td>
        <td>${escapeHtml(r.pic || "—")}</td>`;
      body.append(tr);
    });
  } catch (e) {
    msg.textContent = e.message;
    msg.className = "inline-message error";
  }
}

function renderMemberWelcome(root) {
  root.innerHTML = `
    <div class="page-heading"><small>MEMBER</small><h1>Selamat datang</h1>
      <p>Akun Anda sudah aktif, tetapi belum ada menu yang di-assign. Admin akan memberi akses <strong>Lihat</strong> (History + Dashboard) dan/atau <strong>Isi form</strong> untuk Kas Kecil / Bank di halaman User Access.</p>
    </div>
    <article class="panel"><p>Refresh halaman ini setelah admin memberi akses. Menu akan muncul di sidebar.</p></article>`;
}

function scopeCheckGroup(groupName, options, selected) {
  const sel = new Set(selected || []);
  const boxes = (options || [])
    .map(
      v =>
        `<label class="scope-check"><input type="checkbox" value="${escapeHtml(v)}"${
          sel.has(v) ? " checked" : ""
        } /> ${escapeHtml(v)}</label>`
    )
    .join("");
  return `<div class="scope-check-group" data-scope-group="${groupName}">${boxes}</div>`;
}

function readScopeGroup(root, groupName) {
  const el = root.querySelector(`[data-scope-group="${groupName}"]`);
  if (!el) return [];
  return [...el.querySelectorAll('input[type="checkbox"]:checked')].map(i => i.value);
}

function renderUserScopePanel(title, prefix, catalog, user) {
  const entities = catalog.entities || [];
  const sumberKey = prefix === "kk" ? "sumber_dana_kas_kecil" : "sumber_dana_kas_besar";
  const entityKey = prefix === "kk" ? "entities_kas_kecil" : "entities_kas_besar";
  const sumberList = catalog[sumberKey] || [];
  return `<section class="user-scope-panel" data-scope-panel="${prefix}">
    <h4>${escapeHtml(title)}</h4>
    <p class="scope-label">Entitas <span class="req">*</span> (wajib jika Lihat / Isi form)</p>
    ${scopeCheckGroup(`${prefix}-entities`, entities, user[entityKey])}
    <p class="scope-label">Sumber dana <span class="req">*</span> (wajib jika Isi form)</p>
    ${scopeCheckGroup(`${prefix}-sumber`, sumberList, user[sumberKey])}
  </section>`;
}

const FORM_OPTION_GROUP_LABELS = {
  entities: "Entitas pengeluaran",
  category_kas_besar: "Kategori — Bank",
  category_kas_kecil: "Kategori — Kas Kecil",
  sumber_dana_kas_besar: "Sumber dana — Bank",
  sumber_dana_kas_kecil: "Sumber dana — Kas Kecil"
};
const FORM_OPTION_GROUP_ORDER = Object.keys(FORM_OPTION_GROUP_LABELS);

function formOptionsRowHtml(row, index) {
  const id = `fo-${index}`;
  return `<li class="form-options-row" data-row-id="${id}">
    <label class="form-options-active"><input type="checkbox" data-fo-active ${row.active ? "checked" : ""}> Aktif</label>
    <input type="text" class="form-options-label" data-fo-label value="${escapeHtml(row.label)}" maxlength="200">
    <input type="hidden" data-fo-group value="${escapeHtml(row.group)}">
    <input type="number" class="form-options-sort" data-fo-sort value="${Number(row.sort) || 1}" min="1" title="Urutan">
    <button type="button" class="btn btn-soft btn-sm form-options-remove" data-fo-remove aria-label="Hapus baris">Hapus</button>
  </li>`;
}

function formOptionsGroupSection(group, rows) {
  const groupRows = rows
    .filter(r => r.group === group)
    .sort((a, b) => (a.sort || 0) - (b.sort || 0) || String(a.label).localeCompare(b.label, "id"));
  return `<section class="form-options-group panel-inset" data-fo-section="${escapeHtml(group)}">
    <h3 class="form-options-group-title">${escapeHtml(FORM_OPTION_GROUP_LABELS[group] || group)}</h3>
    <ul class="form-options-list">${groupRows.map((r, i) => formOptionsRowHtml(r, `${group}-${i}`)).join("")}</ul>
    <div class="form-options-add">
      <input type="text" class="form-options-add-input" data-fo-add-input="${escapeHtml(group)}" placeholder="Tambah opsi baru…" maxlength="200">
      <button type="button" class="btn btn-soft btn-sm" data-fo-add="${escapeHtml(group)}">+ Tambah</button>
    </div>
  </section>`;
}

function collectFormOptionsRowsFromDom() {
  const rows = [];
  document.querySelectorAll(".form-options-row").forEach(el => {
    const group = el.querySelector("[data-fo-group]")?.value;
    const label = String(el.querySelector("[data-fo-label]")?.value || "").trim();
    const sort = Number(el.querySelector("[data-fo-sort]")?.value) || 1;
    const active = !!el.querySelector("[data-fo-active]")?.checked;
    if (group && label) rows.push({ group, label, sort, active });
  });
  return rows;
}

async function renderFormOptions(root) {
  const role = state.user?.role;
  if (role !== "admin" && role !== "super_admin") {
    root.innerHTML = '<div class="inline-message error">Hanya admin yang dapat mengubah opsi form.</div>';
    return;
  }
  root.innerHTML = `
    <div class="page-heading"><small>ADMIN</small><h1>Opsi dropdown form</h1>
      <p>Ubah entitas, kategori, dan sumber dana untuk form Bank &amp; Kas Kecil. Data disimpan di tab spreadsheet hub <strong>Form Options</strong>. Opsi nonaktif tidak muncul di form baru; data lama tetap bisa direvisi.</p>
    </div>
    <article class="panel">
      <div id="formOptionsMsg" class="inline-message hidden" aria-live="polite"></div>
      <p id="formOptionsMeta" class="form-hint"></p>
      <div id="formOptionsGroups" class="form-options-groups">Memuat…</div>
      <div class="form-actions" style="margin-top:16px">
        <button type="button" class="btn btn-primary" id="formOptionsSave">Simpan ke spreadsheet</button>
        <button type="button" class="btn btn-soft" id="formOptionsReload">Muat ulang</button>
      </div>
      <p id="formOptionsHubLink" class="login-foot" style="margin-top:12px"></p>
    </article>`;
  const msg = $("#formOptionsMsg");
  const groupsEl = $("#formOptionsGroups");
  const meta = $("#formOptionsMeta");
  const link = $("#formOptionsHubLink");

  const showMsg = (text, ok) => {
    msg.textContent = text;
    msg.className = ok ? "inline-message success" : "inline-message error";
    msg.classList.remove("hidden");
  };

  const paint = data => {
    const rows = data.rows || [];
    meta.textContent = `Sumber: ${data.source || "—"} · Tab: ${data.tabName || "Form Options"}`;
    if (data.hubUrl) {
      link.innerHTML = `<a href="${escapeHtml(data.hubUrl)}" target="_blank" rel="noopener">Buka spreadsheet hub (edit manual tab Form Options) ↗</a>`;
    }
    groupsEl.innerHTML = FORM_OPTION_GROUP_ORDER.map(g => formOptionsGroupSection(g, rows)).join("");
  };

  const load = async (refresh = false) => {
    groupsEl.textContent = "Memuat…";
    msg.classList.add("hidden");
    const q = refresh ? "?refresh=1" : "";
    const data = await api(`/api/admin/form-options${q}`);
    paint(data);
  };

  groupsEl.addEventListener("click", e => {
    const addBtn = e.target.closest("[data-fo-add]");
    if (addBtn) {
      const group = addBtn.getAttribute("data-fo-add");
      const input = groupsEl.querySelector(`[data-fo-add-input="${group}"]`);
      const label = String(input?.value || "").trim();
      if (!label) return;
      const section = groupsEl.querySelector(`[data-fo-section="${group}"] .form-options-list`);
      const rows = collectFormOptionsRowsFromDom().filter(r => r.group === group);
      const sort = rows.length + 1;
      section?.insertAdjacentHTML(
        "beforeend",
        formOptionsRowHtml({ group, label, sort, active: true }, `${group}-new-${Date.now()}`)
      );
      if (input) input.value = "";
      return;
    }
    const rm = e.target.closest("[data-fo-remove]");
    if (rm) rm.closest(".form-options-row")?.remove();
  });

  $("#formOptionsReload").addEventListener("click", () => load(true).catch(err => showMsg(err.message, false)));
  $("#formOptionsSave").addEventListener("click", async () => {
    const rows = collectFormOptionsRowsFromDom();
    $("#formOptionsSave").disabled = true;
    try {
      const data = await api("/api/admin/form-options", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows })
      });
      showMsg(data.message || "Tersimpan.", true);
      toast("Opsi form diperbarui.");
      paint(data);
      if (data.catalog) {
        state.entities = data.catalog.entities || state.entities;
        state.categories = {
          kasBesar: data.catalog.categories?.kasBesar || state.categories.kasBesar,
          kasKecil: data.catalog.categories?.kasKecil || state.categories.kasKecil
        };
        if (state.formOptions?.kas_besar) {
          state.formOptions.kas_besar.entities = data.catalog.entities;
          state.formOptions.kas_besar.categories = data.catalog.categories?.kasBesar;
          state.formOptions.kas_besar.sumberDana = data.catalog.sumberDana?.kasBesar;
        }
        if (state.formOptions?.kas_kecil) {
          state.formOptions.kas_kecil.entities = data.catalog.entities;
          state.formOptions.kas_kecil.categories = data.catalog.categories?.kasKecil;
          state.formOptions.kas_kecil.sumberDana = data.catalog.sumberDana?.kasKecil;
        }
      }
    } catch (err) {
      showMsg(err.message, false);
      toast(err.message);
    } finally {
      $("#formOptionsSave").disabled = false;
    }
  });

  try {
    await load(false);
  } catch (err) {
    groupsEl.innerHTML = "";
    showMsg(err.message, false);
  }
}

async function renderUserAccess(root) {
  root.innerHTML = `
    <div class="page-heading"><small>ADMIN</small><h1>User Access</h1>
      <p><strong>Lihat</strong> = History + Dashboard. <strong>Isi form</strong> = input baru. <strong>Revisi</strong> = ubah baris + rename bukti Drive (wajib entitas + sumber dana untuk modul itu). Kas Kecil dan Bank diatur terpisah.</p>
    </div>
    <article class="panel">
      <div id="userAccessMsg" class="inline-message" aria-live="polite"></div>
      <div class="table-wrap"><table class="data-table user-access-table"><thead>
        <tr><th rowspan="2">Nama</th><th rowspan="2">Username</th><th rowspan="2">Email</th><th rowspan="2">Telepon</th>
          <th colspan="3">Kas Kecil</th><th colspan="3">Bank</th><th rowspan="2"></th></tr>
        <tr><th>Lihat</th><th>Isi form</th><th>Revisi</th><th>Lihat</th><th>Isi form</th><th>Revisi</th></tr>
      </thead><tbody id="userAccessBody"><tr><td colspan="11">Memuat…</td></tr></tbody></table></div>
      <p id="userAccessLink" class="login-foot" style="margin-top:12px"></p>
    </article>`;
  const msg = $("#userAccessMsg");
  const body = $("#userAccessBody");
  try {
    const data = await api("/api/admin/users");
    const catalog = {
      entities: data.catalog?.entities || state.entities || [],
      sumber_dana_kas_kecil: data.catalog?.sumber_dana_kas_kecil || state.formOptions?.kas_kecil?.sumberDana || [],
      sumber_dana_kas_besar: data.catalog?.sumber_dana_kas_besar || state.formOptions?.kas_besar?.sumberDana || []
    };
    if (data.registryUrl) {
      $("#userAccessLink").innerHTML = `<a href="${escapeHtml(data.registryUrl)}" target="_blank" rel="noopener">Buka spreadsheet registry ↗</a>`;
    }
    body.replaceChildren();
    if (!data.users?.length) {
      body.innerHTML = '<tr><td colspan="11">Belum ada user terdaftar.</td></tr>';
      return;
    }
    for (const u of data.users) {
      const tr = document.createElement("tr");
      tr.className = "user-access-row";
      tr.innerHTML = `
        <td>${escapeHtml(u.name)}</td>
        <td><code>${escapeHtml(u.username || "—")}</code></td>
        <td>${escapeHtml(u.email)}</td>
        <td>${escapeHtml(u.phone || "—")}</td>
        <td><input type="checkbox" data-field="access_kas_kecil" ${u.access_kas_kecil ? "checked" : ""} title="History & Dashboard"></td>
        <td><input type="checkbox" data-field="input_kas_kecil" ${u.input_kas_kecil ? "checked" : ""} title="Form input"></td>
        <td><input type="checkbox" data-field="edit_kas_kecil" ${u.edit_kas_kecil ? "checked" : ""} title="Revisi data"></td>
        <td><input type="checkbox" data-field="access_kas_besar" ${u.access_kas_besar ? "checked" : ""} title="History & Dashboard"></td>
        <td><input type="checkbox" data-field="input_kas_besar" ${u.input_kas_besar ? "checked" : ""} title="Form input"></td>
        <td><input type="checkbox" data-field="edit_kas_besar" ${u.edit_kas_besar ? "checked" : ""} title="Revisi data"></td>
        <td class="user-access-actions">
          <button type="button" class="btn btn-ghost btn-sm" data-toggle-scope>Entitas &amp; sumber</button>
          <button type="button" class="btn btn-primary btn-sm" data-save>Simpan</button>
          <button type="button" class="btn btn-danger btn-sm" data-delete>Hapus</button>
        </td>`;
      const scopeTr = document.createElement("tr");
      scopeTr.className = "user-access-scopes hidden";
      scopeTr.innerHTML = `<td colspan="11"><div class="user-scope-grid">
        ${renderUserScopePanel("Kas Kecil", "kk", catalog, u)}
        ${renderUserScopePanel("Bank", "kb", catalog, u)}
      </div></td>`;

      tr.dataset.userBlock = "1";
      scopeTr.dataset.userBlock = "1";

      const inputKk = tr.querySelector('[data-field="input_kas_kecil"]');
      const inputKb = tr.querySelector('[data-field="input_kas_besar"]');
      const editKk = tr.querySelector('[data-field="edit_kas_kecil"]');
      const editKb = tr.querySelector('[data-field="edit_kas_besar"]');
      const viewKk = tr.querySelector('[data-field="access_kas_kecil"]');
      const viewKb = tr.querySelector('[data-field="access_kas_besar"]');
      inputKk.addEventListener("change", () => {
        if (inputKk.checked) viewKk.checked = true;
      });
      inputKb.addEventListener("change", () => {
        if (inputKb.checked) viewKb.checked = true;
      });
      editKk.addEventListener("change", () => {
        if (editKk.checked) viewKk.checked = true;
      });
      editKb.addEventListener("change", () => {
        if (editKb.checked) viewKb.checked = true;
      });
      tr.querySelector("[data-toggle-scope]").addEventListener("click", () => {
        scopeTr.classList.toggle("hidden");
      });
      tr.querySelector("[data-delete]").addEventListener("click", async () => {
        const label = `${u.name} (${u.email})`;
        if (!window.confirm(`Hapus akun ${label}? Tindakan ini tidak bisa dibatalkan.`)) return;
        try {
          msg.textContent = "";
          msg.className = "inline-message";
          const del = await api(`/api/admin/users/${encodeURIComponent(u.user_id)}`, {
            method: "DELETE",
            progressLabel: "Menghapus akun…"
          });
          tr.remove();
          scopeTr.remove();
          toast(del.message || "Akun dihapus.");
          if (!body.querySelector('[data-user-block="1"]')) {
            body.innerHTML = '<tr><td colspan="11">Belum ada user terdaftar.</td></tr>';
          }
        } catch (e) {
          msg.textContent = e.message;
          msg.className = "inline-message error";
        }
      });
      tr.querySelector("[data-save]").addEventListener("click", async () => {
        const access_kas_kecil = viewKk.checked;
        const input_kas_kecil = inputKk.checked;
        const access_kas_besar = viewKb.checked;
        const input_kas_besar = inputKb.checked;
        const edit_kas_kecil = editKk.checked;
        const edit_kas_besar = editKb.checked;
        const scopeRoot = scopeTr;
        try {
          msg.textContent = "";
          msg.className = "inline-message";
          const savedResp = await api(`/api/admin/users/${encodeURIComponent(u.user_id)}/access`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              access_kas_kecil,
              access_kas_besar,
              input_kas_kecil,
              input_kas_besar,
              edit_kas_kecil,
              edit_kas_besar,
              entities_kas_kecil: readScopeGroup(scopeRoot, "kk-entities"),
              sumber_dana_kas_kecil: readScopeGroup(scopeRoot, "kk-sumber"),
              entities_kas_besar: readScopeGroup(scopeRoot, "kb-entities"),
              sumber_dana_kas_besar: readScopeGroup(scopeRoot, "kb-sumber")
            })
          });
          const saved = savedResp.access || {};
          viewKk.checked = !!saved.access_kas_kecil;
          inputKk.checked = !!saved.input_kas_kecil;
          viewKb.checked = !!saved.access_kas_besar;
          inputKb.checked = !!saved.input_kas_besar;
          editKk.checked = !!saved.edit_kas_kecil;
          editKb.checked = !!saved.edit_kas_besar;
          toast(savedResp.message || "Akses disimpan.");
        } catch (e) {
          msg.textContent = e.message;
          msg.className = "inline-message error";
        }
      });
      body.append(tr, scopeTr);
    }
  } catch (e) {
    body.innerHTML = `<tr><td colspan="11">${escapeHtml(e.message)}</td></tr>`;
  }
}

function renderApp() {
  const info = routeInfo();
  $("#crumbCurrent").textContent = info.title;
  renderNav();
  const root = $("#appRoot");
  root.replaceChildren();
  if (info.view === "dashboard") renderDashboard(root);
  else if (info.view === "ownerBu") renderOwnerBusinessUnits(root);
  else if (info.view === "memberWelcome") renderMemberWelcome(root);
  else if (info.view === "userAccess") renderUserAccess(root);
  else if (info.view === "formOptions") renderFormOptions(root);
  else if (info.view === "kasDashboard") renderKindDashboard(root, info.kind);
  else if (info.view === "kas") renderKasPage(root, info.kind, info.layout || "form");
  else root.innerHTML = '<div class="inline-message error">Halaman tidak dikenali.</div>';
}

async function bootstrap() {
  $("#todayLabel").textContent = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" }).format(new Date());
  try {
    const data = await api("/api/me");
    if (!data.authenticated) {
      window.location.href = "/login";
      return;
    }
    state.user = data.user;
    state.csrf = data.csrf;
    state.permissions = data.permissions;
    state.links = data.links || {};
    state.categories = data.categories || state.categories;
    state.entities = data.entities || state.entities;
    state.formOptions = data.formOptions || state.formOptions;
    state.driveUploadReady = !!data.driveUploadReady;
    state.driveUploadHint = data.driveUploadHint || data.driveUpload?.hint || "";
    state.driveUpload = data.driveUpload || null;
    state.hubSheetMode = data.hubSheetMode !== false;
    state.sheetsReady = !!data.sheetsReady;
    state.geminiReady = !!data.geminiReady;
    setUserChip();
    renderApp();
  } catch {
    window.location.href = "/login";
  } finally {
    if (typeof progressDone === "function") progressDone();
  }
}

$("#logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      progressLabel: "Keluar…"
    });
  } catch { /* ignore */ }
  window.location.href = "/login";
});

$("#mobileMenu").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
document.addEventListener("click", e => {
  if (window.innerWidth <= 820 && $("#sidebar").classList.contains("open") && !$("#sidebar").contains(e.target) && !$("#mobileMenu").contains(e.target)) {
    $("#sidebar").classList.remove("open");
  }
});

bootstrap();
