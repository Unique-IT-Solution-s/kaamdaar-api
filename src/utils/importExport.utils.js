import ExcelJS from "exceljs";
import { parse } from "csv-parse/sync";

/* =========================================
   NORMALIZATION HELPERS
========================================= */

// Normalize text.
export const normalizeText = (value) => {
  if (value === undefined || value === null) return "";

  // ExcelJS rich-text cell.
  if (typeof value === "object" && Array.isArray(value.richText)) {
    return value.richText
      .map((part) => part.text || "")
      .join("")
      .trim();
  }

  // ExcelJS formula cell.
  if (typeof value === "object" && "result" in value) {
    return normalizeText(value.result);
  }

  // ExcelJS hyperlink cell.
  if (typeof value === "object" && "text" in value) {
    return normalizeText(value.text);
  }

  // ExcelJS date cell.
  if (value instanceof Date) {
    return value.toISOString();
  }

  return String(value).trim();
};

// Normalize keys for duplicate checking.
export const normalizeKey = (value) => normalizeText(value).toLowerCase();

// Parse boolean values.
export const parseBoolean = (value, defaultValue = true) => {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }

  const normalized = String(value).trim().toLowerCase();

  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;

  return null;
};

// Parse numbers.
export const parseNumber = (value, defaultValue = 0) => {
  if (value === undefined || value === null || value === "") {
    return defaultValue;
  }

  const number = Number(value);

  return Number.isFinite(number) ? number : null;
};

// Escape regular expressions.
export const escapeRegex = (value) =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/* =========================================
   EXCEL CELL VALUE CONVERSION
========================================= */

const getExcelCellValue = (cell) => {
  const value = cell.value;

  if (value === null || value === undefined) return "";

  if (value instanceof Date) return value;

  if (typeof value === "object") {
    // Rich text.
    if (Array.isArray(value.richText)) {
      return value.richText
        .map((part) => part.text || "")
        .join("")
        .trim();
    }

    // Formula result.
    if ("result" in value) {
      return value.result ?? "";
    }

    // Hyperlink.
    if ("text" in value) {
      return value.text ?? "";
    }

    // Ignore unsupported Excel object values.
    return "";
  }

  return value;
};

// Check whether an Excel row is completely empty.
const isEmptyRow = (rowData) =>
  Object.values(rowData).every(
    (value) => value === "" || value === null || value === undefined,
  );

/* =========================================
   READ EXCEL FILE
========================================= */

export const readExcelFile = async (buffer) => {
  if (!buffer || !Buffer.isBuffer(buffer)) {
    throw new Error("Invalid Excel file buffer.");
  }

  const workbook = new ExcelJS.Workbook();

  await workbook.xlsx.load(buffer);

  const worksheet = workbook.worksheets[0];

  if (!worksheet) {
    throw new Error("Excel file does not contain a worksheet.");
  }

  // STEP 1: Read headers.
  const headerRow = worksheet.getRow(1);

  const headers = [];
  const seenHeaders = new Set();

  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    const header = normalizeText(getExcelCellValue(cell)).toLowerCase();

    if (!header) return;

    if (seenHeaders.has(header)) {
      throw new Error(`Duplicate Excel column header: "${header}".`);
    }

    seenHeaders.add(header);
    headers[colNumber] = header;
  });

  // STEP 2: Validate required headers.
  const requiredHeaders = [
    "category_name_en",
    "service_name_en",
    "service_price",
    "service_duration_minutes",
    "sub_service_name_en",
  ];

  const missingHeaders = requiredHeaders.filter(
    (header) => !seenHeaders.has(header),
  );

  if (missingHeaders.length) {
    throw new Error(
      `Excel file is missing required columns: ${missingHeaders.join(", ")}.`,
    );
  }

  // STEP 3: Read worksheet rows.
  const rows = [];

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;

    const rowData = {};

    for (let colNumber = 1; colNumber < headers.length; colNumber++) {
      const header = headers[colNumber];

      if (!header) continue;

      rowData[header] = getExcelCellValue(row.getCell(colNumber));
    }

    // Ignore completely empty rows.
    if (!isEmptyRow(rowData)) {
      rows.push(rowData);
    }
  });

  return rows;
};

/* =========================================
   READ CSV FILE
========================================= */

export const readCsvFile = (buffer) => {
  if (!buffer || !Buffer.isBuffer(buffer)) {
    throw new Error("Invalid CSV file buffer.");
  }

  const records = parse(buffer, {
    columns: (headers) =>
      headers.map((header) => String(header).trim().toLowerCase()),

    skip_empty_lines: true,
    trim: true,
    bom: true,
    skip_records_with_empty_values: false,
  });

  const requiredHeaders = [
    "category_name_en",
    "service_name_en",
    "service_price",
    "service_duration_minutes",
    "sub_service_name_en",
  ];

  if (!records.length) return [];

  const actualHeaders = Object.keys(records[0]);

  const missingHeaders = requiredHeaders.filter(
    (header) => !actualHeaders.includes(header),
  );

  if (missingHeaders.length) {
    throw new Error(
      `CSV file is missing required columns: ${missingHeaders.join(", ")}.`,
    );
  }

  // Ignore completely empty rows.
  return records.filter((row) =>
    Object.values(row).some(
      (value) => value !== "" && value !== null && value !== undefined,
    ),
  );
};
