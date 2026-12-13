# Opsi dropdown form (admin)

Dropdown form (entitas, kategori, sumber dana) dibaca dari tab **Form Options** di spreadsheet hub (`HUB_SPREADSHEET_ID`).

## Web admin

1. Login **admin** / **super_admin**
2. Sidebar → **Opsi Form** (`/admin/form-options`)
3. Tambah / nonaktifkan / ubah urutan → **Simpan ke spreadsheet**

## Spreadsheet manual

Tab: **Form Options** (atau `HUB_FORM_OPTIONS_TAB` di env)

| group | label | sort | active |
|-------|-------|------|--------|
| entities | GBC | 1 | Y |
| category_kas_besar | Tarik Tunai | 40 | Y |
| sumber_dana_kas_besar | Bank MJL — 110117 | 10 | Y |

- **active**: `Y` / `N` — opsi `N` tidak muncul di form baru; revisi data lama tetap boleh pakai nilai lama.
- Saat tab kosong, server mengisi sekali dari `config/formDefinitions.js`.

## Group yang valid

- `entities`
- `category_kas_besar` / `category_kas_kecil`
- `sumber_dana_kas_besar` / `sumber_dana_kas_kecil`