// A fake spreadsheet for the harness: tabs, ranges, number formats, protection and developer metadata.
//
// It copies how Sheets treats a string written with setValues, because the backend's input rules (BE-11) depend on
// it. Checked against real Sheets on 2026-12-06 (M3 step B): a string starting with "=" becomes a formula even in a
// cell formatted as plain text ("@"); a leading apostrophe keeps the rest as text and is not part of the value; only
// outside "@" does a string that looks like a number become a number ("010" → 10). Real Sheets converts more
// outside "@" (dates, percentages, currency); the backend writes every cell as "@".

const NUMERIC = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

class Cell {
  constructor() {
    this.value = "";
    this.formula = "";
    this.format = "";
  }
  write(v) {
    this.formula = "";
    if (typeof v !== "string") {
      this.value = v instanceof Date ? new Date(v.getTime()) : v;
      return;
    }
    if (v.startsWith("'")) this.value = v.slice(1);
    else if (v.startsWith("=") && v.length > 1) {
      this.formula = v;
      this.value = "#FORMULA";
    } else if (this.format !== "@" && NUMERIC.test(v.trim())) this.value = Number(v);
    else this.value = v;
  }
}

class FakeRange {
  constructor(sheet, row, col, rows, cols) {
    if (row < 1 || col < 1 || rows < 1 || cols < 1) throw new Error("The coordinates of the range are outside the dimensions of the sheet.");
    Object.assign(this, { sheet, row, col, rows, cols });
  }
  each(fn) {
    return Array.from({ length: this.rows }, (_, i) => Array.from({ length: this.cols }, (_, j) => fn(this.sheet.cell(this.row + i, this.col + j), i, j)));
  }
  getValues() {
    return this.each((c) => c.value);
  }
  getValue() {
    return this.getValues()[0][0];
  }
  getFormulas() {
    return this.each((c) => c.formula);
  }
  getDisplayValues() {
    return this.each((c) => String(c.value));
  }
  setValues(values) {
    if (values.length !== this.rows || values.some((r) => r.length !== this.cols)) throw new Error(`The number of rows or columns in the data does not match the range (${this.rows}×${this.cols}).`);
    this.each((c, i, j) => c.write(values[i][j]));
    return this;
  }
  setValue(v) {
    return this.setValues(Array.from({ length: this.rows }, () => Array.from({ length: this.cols }, () => v)));
  }
  setNumberFormat(f) {
    this.each((c) => (c.format = f));
    return this;
  }
  setNumberFormats(fs) {
    this.each((c, i, j) => (c.format = fs[i][j]));
    return this;
  }
  getNumberFormats() {
    return this.each((c) => c.format);
  }
  clearContent() {
    this.each((c) => c.write(""));
    return this;
  }
  getRow() {
    return this.row;
  }
  getNumRows() {
    return this.rows;
  }
}

class FakeProtection {
  constructor(owner) {
    this.editors = [owner];
    this.warningOnly = false;
    this.description = "";
    this.domainEdit = true;
  }
  setDescription(d) {
    this.description = d;
    return this;
  }
  setWarningOnly(w) {
    this.warningOnly = w;
    return this;
  }
  isWarningOnly() {
    return this.warningOnly;
  }
  removeEditors(list) {
    const gone = list.map((e) => (typeof e === "string" ? e : e.getEmail()));
    this.editors = this.editors.filter((e) => !gone.includes(e));
    return this;
  }
  addEditor(e) {
    this.editors.push(e);
    return this;
  }
  getEditors() {
    return this.editors.map((e) => ({ getEmail: () => e }));
  }
  canDomainEdit() {
    return this.domainEdit;
  }
  setDomainEdit(v) {
    this.domainEdit = v;
    return this;
  }
}

export class FakeSheet {
  constructor(name, owner) {
    this.name = name;
    this.owner = owner;
    this.rows = [];
    this.frozen = 0;
    this.hidden = false;
    this.protection = null;
  }
  cell(r, c) {
    const row = (this.rows[r - 1] ??= []);
    return (row[c - 1] ??= new Cell());
  }
  /** The values as a plain table, for tests. */
  get cells() {
    return this.rows.slice(0, this.getLastRow()).map((r) => Array.from({ length: this.getLastColumn() }, (_, j) => r?.[j]?.value ?? ""));
  }
  getName() {
    return this.name;
  }
  getLastRow() {
    let n = 0;
    this.rows.forEach((r, i) => {
      if (r?.some((c) => c && (c.value !== "" || c.formula))) n = i + 1;
    });
    return n;
  }
  getLastColumn() {
    return this.rows.reduce((m, r) => Math.max(m, r ? r.reduce((k, c, j) => (c && (c.value !== "" || c.formula) ? j + 1 : k), 0) : 0), 0);
  }
  getRange(row, col, rows = 1, cols = 1) {
    return new FakeRange(this, row, col, rows, cols);
  }
  getDataRange() {
    return new FakeRange(this, 1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
  }
  appendRow(values) {
    new FakeRange(this, this.getLastRow() + 1, 1, 1, values.length).setValues([values]);
    return this;
  }
  deleteRow(r) {
    this.rows.splice(r - 1, 1);
    return this;
  }
  setFrozenRows(n) {
    this.frozen = n;
  }
  hideSheet() {
    this.hidden = true;
    return this;
  }
  isSheetHidden() {
    return this.hidden;
  }
  protect() {
    this.protection ??= new FakeProtection(this.owner);
    return this.protection;
  }
  getProtections() {
    return this.protection ? [this.protection] : [];
  }
}

export class FakeSpreadsheet {
  constructor(id, owner = "owner@example.com") {
    this.id = id;
    this.owner = owner;
    this.sheets = new Map();
    this.metadata = [];
  }
  getId() {
    return this.id;
  }
  getName() {
    return "Test event";
  }
  getUrl() {
    return `https://docs.google.com/spreadsheets/d/${this.id}/edit`;
  }
  getSheetByName(name) {
    return this.sheets.get(name) ?? null;
  }
  getSheets() {
    return [...this.sheets.values()];
  }
  insertSheet(name) {
    if (this.sheets.has(name)) throw new Error(`A sheet with the name "${name}" already exists.`);
    const sheet = new FakeSheet(name, this.owner);
    this.sheets.set(name, sheet);
    return sheet;
  }
  addDeveloperMetadata(key, value) {
    this.metadata.push({ key, value });
    return this;
  }
  getDeveloperMetadata() {
    return this.metadata.map((m) => ({
      getKey: () => m.key,
      getValue: () => m.value,
      setValue: (v) => {
        m.value = v;
      },
      remove: () => {
        this.metadata = this.metadata.filter((x) => x !== m);
      },
    }));
  }
}
