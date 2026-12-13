const {
  ENTITIES,
  EXPENSE_CATEGORIES,
  KAS_BESAR_ONLY_CATEGORIES,
  SUMBER_DANA_BANK,
  SUMBER_DANA_KAS_KECIL,
  formOptionsForKind,
  OTHER_CATEGORY
} = require("../config/formDefinitions");
const {
  sheetsConfigured,
  fetchRowsFromTab,
  ensureHubTab,
  getHubSpreadsheetId,
  hubSheetMode
} = require("./sheets");
const { google } = require("googleapis");
const { createGoogleAuth } = require("./googleCredentials");

const FORM_OPTIONS_TAB = process.env.HUB_FORM_OPTIONS_TAB || "Form Options";
const CACHE_MS = Number(process.env.FORM_OPTIONS_CACHE_MS || 60_000);

const GROUPS = new Set([
  "entities",
  "category_kas_besar",
  "category_kas_kecil",
  "sumber_dana_kas_besar",
  "sumber_dana_kas_kecil"
]);

const HEADER = ["group", "label", "sort", "active"];

let sheetsApi = null;
let cache = { at: 0, catalog: null, rows: null, source: "default" };

async function getSheetsClient() {
  if (sheetsApi) return sheetsApi;
  const auth = createGoogleAuth(["https://www.googleapis.com/auth/spreadsheets"]);
  sheetsApi = google.sheets({ version: "v4", auth });
  return sheetsApi;
}

function defaultRowsFromCode() {
  const rows = [];
  const push = (group, labels) => {
    labels.forEach((label, i) => {
      rows.push({ group, label: String(label).trim(), sort: i + 1, active: true });
    });
  };
  push("entities", ENTITIES);
  push(
    "category_kas_besar",
    EXPENSE_CATEGORIES.filter(Boolean)
  );
  push(
    "category_kas_kecil",
    EXPENSE_CATEGORIES.filter(c => !KAS_BESAR_ONLY_CATEGORIES.includes(c))
  );
  push("sumber_dana_kas_besar", SUMBER_DANA_BANK);
  push("sumber_dana_kas_kecil", SUMBER_DANA_KAS_KECIL);
  return rows;
}

function catalogFromRows(rows) {
  const byGroup = name => {
    return rows
      .filter(r => r.group === name && r.active)
      .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, "id"))
      .map(r => r.label);
  };
  const allByGroup = name => {
    return rows
      .filter(r => r.group === name)
      .sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label, "id"))
      .map(r => r.label);
  };
  return {
    entities: byGroup("entities"),
    entitiesAll: allByGroup("entities"),
    categories: {
      kasBesar: byGroup("category_kas_besar"),
      kasKecil: byGroup("category_kas_kecil")
    },
    categoriesAll: {
      kasBesar: allByGroup("category_kas_besar"),
      kasKecil: allByGroup("category_kas_kecil")
    },
    sumberDana: {
      kasBesar: byGroup("sumber_dana_kas_besar"),
      kasKecil: byGroup("sumber_dana_kas_kecil")
    },
    sumberDanaAll: {
      kasBesar: allByGroup("sumber_dana_kas_besar"),
      kasKecil: allByGroup("sumber_dana_kas_kecil")
    },
    otherCategory: OTHER_CATEGORY
  };
}

function defaultCatalog() {
  return catalogFromRows(defaultRowsFromCode());
}

function parseSheetRows(rawValues) {
  if (!rawValues?.length) return null;
  const [head, ...body] = rawValues;
  const col = name => {
    const i = (head || []).findIndex(h => String(h || "").trim().toLowerCase() === name);
    return i >= 0 ? i : -1;
  };
  const iGroup = col("group");
  const iLabel = col("label");
  const iSort = col("sort");
  const iActive = col("active");
  if (iGroup < 0 || iLabel < 0) return null;

  const rows = [];
  for (const line of body) {
    const group = String(line[iGroup] || "").trim();
    const label = String(line[iLabel] || "").trim();
    if (!group || !label || !GROUPS.has(group)) continue;
    const sort = Number(String(line[iSort] ?? "").trim()) || rows.length + 1;
    const activeRaw = String(line[iActive] ?? "Y")
      .trim()
      .toLowerCase();
    const active = !["n", "no", "0", "false", "tidak"].includes(activeRaw);
    rows.push({ group, label, sort, active });
  }
  return rows.length ? rows : null;
}

function rowsToSheetValues(rows) {
  return [
    HEADER,
    ...rows.map(r => [r.group, r.label, String(r.sort), r.active ? "Y" : "N"])
  ];
}

async function writeFormOptionsSheet(rows) {
  await ensureHubTab(FORM_OPTIONS_TAB);
  const sheets = await getSheetsClient();
  const spreadsheetId = getHubSpreadsheetId();
  const values = rowsToSheetValues(rows);
  const range = `'${FORM_OPTIONS_TAB.replace(/'/g, "''")}'!A1:D${Math.max(values.length, 1)}`;
  await sheets.spreadsheets.values.clear({
    spreadsheetId,
    range: `'${FORM_OPTIONS_TAB.replace(/'/g, "''")}'!A:D`
  });
  await sheets.spreadsheets.values.update({
    spreadsheetId,
    range,
    valueInputOption: "USER_ENTERED",
    requestBody: { values }
  });
}

function invalidateFormOptionsCatalogCache() {
  cache = { at: 0, catalog: null, rows: null, source: "default" };
}

function peekFormOptionsCatalog() {
  return cache.catalog || defaultCatalog();
}

async function loadFormOptionsCatalog({ force = false, seedIfEmpty = true } = {}) {
  if (!force && cache.catalog && Date.now() - cache.at < CACHE_MS) {
    return { catalog: cache.catalog, rows: cache.rows, source: cache.source };
  }

  if (!hubSheetMode() || !sheetsConfigured()) {
    const rows = defaultRowsFromCode();
    const catalog = catalogFromRows(rows);
    cache = { at: Date.now(), catalog, rows, source: "code" };
    return { catalog, rows, source: "code" };
  }

  try {
    const { rawValues } = await fetchRowsFromTab(getHubSpreadsheetId(), FORM_OPTIONS_TAB, {
      createIfMissing: true
    });
    let parsed = parseSheetRows(rawValues);
    if (!parsed && seedIfEmpty) {
      parsed = defaultRowsFromCode();
      await writeFormOptionsSheet(parsed);
    }
    if (!parsed) {
      parsed = defaultRowsFromCode();
    }
    const catalog = catalogFromRows(parsed);
    cache = { at: Date.now(), catalog, rows: parsed, source: "sheet" };
    return { catalog, rows: parsed, source: "sheet" };
  } catch (e) {
    console.error("form options catalog:", e.message);
    const rows = defaultRowsFromCode();
    const catalog = catalogFromRows(rows);
    cache = { at: Date.now(), catalog, rows, source: "code_fallback" };
    return { catalog, rows, source: "code_fallback" };
  }
}

function formMetaForKind(kind) {
  const fo = formOptionsForKind(kind);
  return {
    title: fo.title,
    subtitle: fo.subtitle,
    sumberDanaLabel: fo.sumberDanaLabel,
    maxBuktiFiles: fo.maxBuktiFiles,
    maxBuktiBytes: fo.maxBuktiBytes
  };
}

function buildFormOptionsForKind(kind, catalog) {
  const c = catalog || peekFormOptionsCatalog();
  const meta = formMetaForKind(kind);
  const isBesar = kind === "kas_besar";
  return {
    kind,
    ...meta,
    entities: c.entities,
    categories: isBesar ? c.categories.kasBesar : c.categories.kasKecil,
    sumberDana: isBesar ? c.sumberDana.kasBesar : c.sumberDana.kasKecil
  };
}

function normalizeIncomingRows(bodyRows) {
  if (!Array.isArray(bodyRows)) return { error: "Data opsi harus berupa array." };
  const out = [];
  const seen = new Set();
  for (const raw of bodyRows) {
    const group = String(raw?.group || "").trim();
    const label = String(raw?.label || "").trim();
    if (!GROUPS.has(group)) return { error: `Group tidak dikenal: ${group || "(kosong)"}` };
    if (!label) return { error: "Label tidak boleh kosong." };
    if (label.length > 200) return { error: `Label terlalu panjang: ${label.slice(0, 40)}…` };
    const key = `${group}\0${label}`;
    if (seen.has(key)) return { error: `Duplikat: ${label} (${group})` };
    seen.add(key);
    const sort = Number(raw?.sort) || out.filter(r => r.group === group).length + 1;
    const active = raw?.active !== false && raw?.active !== "N" && raw?.active !== "n";
    out.push({ group, label, sort, active });
  }
  const required = ["entities", "category_kas_besar", "category_kas_kecil"];
  for (const g of required) {
    if (!out.some(r => r.group === g && r.active)) {
      return { error: `Minimal 1 opsi aktif untuk ${g}.` };
    }
  }
  return { rows: out };
}

async function saveFormOptionsCatalog(bodyRows) {
  const normalized = normalizeIncomingRows(bodyRows);
  if (normalized.error) {
    const err = new Error(normalized.error);
    err.status = 400;
    throw err;
  }
  if (!hubSheetMode() || !sheetsConfigured()) {
    const err = new Error("Spreadsheet hub belum dikonfigurasi — tidak bisa menyimpan opsi form.");
    err.status = 503;
    throw err;
  }
  await writeFormOptionsSheet(normalized.rows);
  invalidateFormOptionsCatalogCache();
  const catalog = catalogFromRows(normalized.rows);
  cache = { at: Date.now(), catalog, rows: normalized.rows, source: "sheet" };
  return { catalog, rows: normalized.rows };
}

function hubFormOptionsTabUrl() {
  const id = getHubSpreadsheetId();
  if (!id) return "";
  return `https://docs.google.com/spreadsheets/d/${id}/edit`;
}

function categoryAllowedForSubmit(kind, category, catalog) {
  return categoryValid(kind, category, catalog, { allowInactive: false });
}

function categoryValid(kind, category, catalog, { allowInactive = false } = {}) {
  const c = catalog || peekFormOptionsCatalog();
  const active = kind === "kas_besar" ? c.categories.kasBesar : c.categories.kasKecil;
  const all = kind === "kas_besar" ? c.categoriesAll.kasBesar : c.categoriesAll.kasKecil;
  const cat = String(category || "").trim();
  if (!cat) return false;
  if (cat === OTHER_CATEGORY) {
    return (allowInactive ? all : active).includes(OTHER_CATEGORY);
  }
  if (cat.startsWith(`${OTHER_CATEGORY} —`)) {
    return all.includes(OTHER_CATEGORY) || active.includes(OTHER_CATEGORY);
  }
  if (active.includes(cat)) return true;
  return allowInactive && all.includes(cat);
}

function listValid(kind, listName, value, catalog, { allowInactive = false } = {}) {
  const c = catalog || peekFormOptionsCatalog();
  const v = String(value || "").trim();
  if (!v) return false;
  if (listName === "entities") {
    const list = allowInactive ? c.entitiesAll : c.entities;
    return list.includes(v);
  }
  const active =
    listName === "sumber_kas_besar" ? c.sumberDana.kasBesar : c.sumberDana.kasKecil;
  const all =
    listName === "sumber_kas_besar" ? c.sumberDanaAll.kasBesar : c.sumberDanaAll.kasKecil;
  if (active.includes(v)) return true;
  return allowInactive && all.includes(v);
}

module.exports = {
  FORM_OPTIONS_TAB,
  GROUPS,
  defaultCatalog,
  defaultRowsFromCode,
  loadFormOptionsCatalog,
  peekFormOptionsCatalog,
  invalidateFormOptionsCatalogCache,
  buildFormOptionsForKind,
  saveFormOptionsCatalog,
  hubFormOptionsTabUrl,
  catalogFromRows,
  categoryAllowedForSubmit,
  categoryValid,
  listValid,
  normalizeIncomingRows
};