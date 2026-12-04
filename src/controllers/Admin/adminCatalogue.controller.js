import mongoose from "mongoose";
import Category from "../../models/Category.js";
import Service from "../../models/Service.js";
import SubService from "../../models/SubService.js";
import ExcelJS from "exceljs";

import {
  readCsvFile,
  readExcelFile,
  normalizeText,
  normalizeKey,
} from "../../utils/importExport.utils.js";

/* =========================================
   IMPORT HELPERS
========================================= */

const MAX_IMPORT_ROWS = 5000;
const CASE_INSENSITIVE_COLLATION = { locale: "en", strength: 2 };

const generateSlug = (value) =>
  String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

const rupeesToPaise = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }

  const rupees = Number(value);
  if (!Number.isFinite(rupees) || rupees <= 0) return null;

  const paise = Math.round(rupees * 100);
  if (!Number.isSafeInteger(paise)) return null;
  if (Math.abs(rupees * 100 - paise) > 0.000001) return null;

  return paise;
};

const parseDuration = (value) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return null;
  }

  const duration = Number(value);
  return Number.isInteger(duration) && duration > 0 ? duration : null;
};

const parseSortOrder = (value, fallback = 0) => {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback;
  }

  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 10000
    ? number
    : null;
};

const createUniqueSlug = (value, usedSlugs) => {
  const base = generateSlug(value) || "item";
  let candidate = base;
  let counter = 1;

  while (usedSlugs.has(candidate)) {
    candidate = `${base}-${counter++}`;
  }

  usedSlugs.add(candidate);
  return candidate;
};

const uniqueNonEmpty = (values) => [
  ...new Set(values.map((value) => normalizeText(value)).filter(Boolean)),
];

const makeServiceKey = (categoryId, serviceName) =>
  `${String(categoryId)}::${normalizeKey(serviceName)}`;

const makeSubServiceKey = (serviceId, subServiceName) =>
  `${String(serviceId)}::${normalizeKey(subServiceName)}`;

const makeCategoryKey = (name) => normalizeKey(name);

/* =========================================
   IMPORT CATALOGUE
========================================= */

export const importCatalogue = async (req, res) => {
  let session;

  try {
    const startedAt = Date.now();

    // STEP 1: Validate uploaded file.
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "Please upload a CSV or Excel file.",
      });
    }

    const extension = String(req.file.originalname || "")
      .split(".")
      .pop()
      .toLowerCase();

    if (!["csv", "xlsx"].includes(extension)) {
      return res.status(400).json({
        success: false,
        message: "Only CSV and XLSX files are allowed.",
      });
    }

    const adminId = req.user?.id;

    if (!adminId || !mongoose.Types.ObjectId.isValid(adminId)) {
      return res.status(401).json({
        success: false,
        message: "Valid admin authentication is required.",
      });
    }

    // STEP 2: Parse the file OUTSIDE the transaction.
    const parseStartedAt = Date.now();

    let rows;

    try {
      rows =
        extension === "csv"
          ? readCsvFile(req.file.buffer)
          : await readExcelFile(req.file.buffer);
    } catch (parseError) {
      console.error("Catalogue file parsing error:", parseError.message);

      return res.status(400).json({
        success: false,
        message: parseError.message || "Unable to read the uploaded file.",
      });
    }

    const parseTimeMs = Date.now() - parseStartedAt;

    if (!rows?.length) {
      return res.status(400).json({
        success: false,
        message: "The uploaded file is empty.",
      });
    }

    if (rows.length > MAX_IMPORT_ROWS) {
      return res.status(400).json({
        success: false,
        message: `Maximum ${MAX_IMPORT_ROWS} data rows are allowed per import.`,
      });
    }

    // STEP 3: Initialize counters and validate all rows OUTSIDE transaction.
    const baseSummary = {
      total_rows: rows.length,
      categories_created: 0,
      categories_reused: 0,
      services_created: 0,
      services_reused: 0,
      subservices_created: 0,
      duplicate_subservices: 0,
      invalid_rows: 0,
      skipped_rows: 0,
    };

    const invalidRows = [];
    const validRows = [];
    const processedSubServiceKeys = new Set();

    for (let index = 0; index < rows.length; index++) {
      const row = rows[index] || {};
      const rowNumber = index + 2;
      const errors = [];

      const categoryName = normalizeText(row.category_name_en);
      const serviceName = normalizeText(row.service_name_en);
      const subServiceName = normalizeText(row.sub_service_name_en);

      const categoryOrder = parseSortOrder(row.category_order, 0);
      const serviceOrder = parseSortOrder(row.service_order, 0);

      const servicePrice = rupeesToPaise(row.service_price);
      const serviceDuration = parseDuration(row.service_duration_minutes);

      const subServicePrice = rupeesToPaise(row.sub_service_price);
      const subServiceDuration = parseDuration(
        row.sub_service_duration_minutes,
      );

      if (!categoryName || categoryName.length < 2) {
        errors.push("category_name_en is required.");
      } else if (categoryName.length > 100) {
        errors.push("category_name_en cannot exceed 100 characters.");
      }

      if (!serviceName || serviceName.length < 2) {
        errors.push("service_name_en is required.");
      } else if (serviceName.length > 150) {
        errors.push("service_name_en cannot exceed 150 characters.");
      }

      if (!subServiceName || subServiceName.length < 2) {
        errors.push("sub_service_name_en is required.");
      } else if (subServiceName.length > 150) {
        errors.push("sub_service_name_en cannot exceed 150 characters.");
      }

      if (servicePrice === null) {
        errors.push("service_price must be a valid positive rupee amount.");
      }

      if (
        serviceDuration === null ||
        serviceDuration < 5 ||
        serviceDuration > 1440
      ) {
        errors.push("service_duration_minutes must be between 5 and 1440.");
      }

      if (categoryOrder === null) {
        errors.push("category_order must be between 0 and 10000.");
      }

      if (serviceOrder === null) {
        errors.push("service_order must be between 0 and 10000.");
      }

      if (normalizeText(row.sub_service_price) && subServicePrice === null) {
        errors.push("sub_service_price must be a valid positive rupee amount.");
      }

      if (
        normalizeText(row.sub_service_duration_minutes) &&
        subServiceDuration === null
      ) {
        errors.push(
          "sub_service_duration_minutes must be a positive whole number.",
        );
      }

      const duplicateKey = [
        makeCategoryKey(categoryName),
        normalizeKey(serviceName),
        normalizeKey(subServiceName),
      ].join("::");

      if (processedSubServiceKeys.has(duplicateKey)) {
        errors.push("Duplicate SubService found within the uploaded file.");
      }

      if (errors.length) {
        baseSummary.invalid_rows++;

        invalidRows.push({
          row_number: rowNumber,
          category_name: categoryName,
          service_name: serviceName,
          subservice_name: subServiceName,
          errors,
        });

        continue;
      }

      processedSubServiceKeys.add(duplicateKey);

      validRows.push({
        row_number: rowNumber,

        category_name: categoryName,
        category_key: makeCategoryKey(categoryName),
        category_slug_base: generateSlug(categoryName),
        category_order: categoryOrder,

        service_name: serviceName,
        service_key: normalizeKey(serviceName),
        service_slug_base: generateSlug(serviceName),
        service_price: servicePrice,
        service_duration: serviceDuration,
        service_unit: normalizeText(row.service_unit) || "per task",
        service_tagline: normalizeText(row.service_tagline),
        service_description: normalizeText(row.service_description_en),
        service_order: serviceOrder,

        subservice_name: subServiceName,
        subservice_key: normalizeKey(subServiceName),
        subservice_slug_base: generateSlug(subServiceName),
        subservice_price: subServicePrice,
        subservice_duration: subServiceDuration,
        subservice_unit: normalizeText(row.sub_service_unit) || "per task",
        subservice_tagline: normalizeText(row.sub_service_tagline),
        subservice_description: normalizeText(row.sub_service_description_en),
      });
    }

    if (!validRows.length) {
      return res.status(200).json({
        success: true,
        message: "No valid catalogue rows found.",
        data: {
          ...baseSummary,
          skipped_rows: baseSummary.invalid_rows,
          invalid_rows_details: invalidRows,
          duplicate_rows_details: [],
        },
      });
    }

    // STEP 4: Prepare distinct names before opening the transaction.
    const categoryNames = uniqueNonEmpty(
      validRows.map((row) => row.category_name),
    );

    const serviceNames = uniqueNonEmpty(
      validRows.map((row) => row.service_name),
    );

    const subServiceNames = uniqueNonEmpty(
      validRows.map((row) => row.subservice_name),
    );

    const adminObjectId = new mongoose.Types.ObjectId(adminId);

    // STEP 5: Execute database operations inside the transaction.
    session = await mongoose.startSession();

    let transactionResult = null;

    await session.withTransaction(async () => {
      // Counters are recreated if MongoDB retries the transaction.
      const summary = { ...baseSummary };
      const duplicateRows = [];

      /* -----------------------------------------
         A. LOAD EXISTING CATEGORIES
      ----------------------------------------- */

      const existingCategories = await Category.find(
        { category_name: { $in: categoryNames } },
        { category_name: 1, slug: 1, sort_order: 1 },
      )
        .collation(CASE_INSENSITIVE_COLLATION)
        .session(session)
        .lean();

      const categorySlugDocuments = await Category.find({}, { slug: 1 })
        .session(session)
        .lean();

      const categoryMap = new Map();

      for (const category of existingCategories) {
        categoryMap.set(makeCategoryKey(category.category_name), category);
      }

      const usedCategorySlugs = new Set(
        categorySlugDocuments.map((item) => item.slug).filter(Boolean),
      );

      /* -----------------------------------------
         B. INSERT MISSING CATEGORIES IN BULK
      ----------------------------------------- */

      const categoriesToCreate = [];
      const pendingCategoryKeys = new Set();

      for (const row of validRows) {
        if (
          categoryMap.has(row.category_key) ||
          pendingCategoryKeys.has(row.category_key)
        ) {
          continue;
        }

        pendingCategoryKeys.add(row.category_key);

        categoriesToCreate.push({
          category_name: row.category_name,
          slug: createUniqueSlug(row.category_slug_base, usedCategorySlugs),
          sort_order: row.category_order,
          created_by: adminObjectId,
        });
      }

      let insertedCategories = [];

      if (categoriesToCreate.length) {
        insertedCategories = await Category.insertMany(categoriesToCreate, {
          session,
          ordered: true,
        });
      }

      for (const category of insertedCategories) {
        categoryMap.set(makeCategoryKey(category.category_name), category);

        summary.categories_created++;
      }

      // Count distinct reused categories.
      const allCategoryKeys = new Set(validRows.map((row) => row.category_key));

      for (const key of allCategoryKeys) {
        if (
          !categoriesToCreate.some(
            (item) => makeCategoryKey(item.category_name) === key,
          )
        ) {
          summary.categories_reused++;
        }
      }

      /* -----------------------------------------
         C. LOAD EXISTING SERVICES
      ----------------------------------------- */

      const categoryIds = [
        ...new Set(
          validRows
            .map((row) => categoryMap.get(row.category_key)?._id)
            .filter(Boolean)
            .map(String),
        ),
      ].map((id) => new mongoose.Types.ObjectId(id));

      const existingServices = await Service.find(
        {
          category_id: { $in: categoryIds },
          service_name: { $in: serviceNames },
        },
        {
          category_id: 1,
          service_name: 1,
          slug: 1,
        },
      )
        .collation(CASE_INSENSITIVE_COLLATION)
        .session(session)
        .lean();

      const serviceSlugDocuments = await Service.find({}, { slug: 1 })
        .session(session)
        .lean();

      const serviceMap = new Map();

      for (const service of existingServices) {
        serviceMap.set(
          makeServiceKey(service.category_id, service.service_name),
          service,
        );
      }

      const usedServiceSlugs = new Set(
        serviceSlugDocuments.map((item) => item.slug).filter(Boolean),
      );

      /* -----------------------------------------
         D. INSERT MISSING SERVICES IN BULK
      ----------------------------------------- */

      const servicesToCreate = [];
      const pendingServiceKeys = new Set();

      for (const row of validRows) {
        const category = categoryMap.get(row.category_key);

        if (!category) {
          throw new Error(
            `Category mapping failed for "${row.category_name}".`,
          );
        }

        const serviceKey = makeServiceKey(category._id, row.service_name);

        if (serviceMap.has(serviceKey) || pendingServiceKeys.has(serviceKey)) {
          continue;
        }

        pendingServiceKeys.add(serviceKey);

        servicesToCreate.push({
          category_id: category._id,
          service_name: row.service_name,
          slug: createUniqueSlug(row.service_slug_base, usedServiceSlugs),
          pricing: {
            base_price: row.service_price,
            currency: "INR",
          },
          estimated_duration_minutes: row.service_duration,
          service_unit: row.service_unit,
          service_tagline: row.service_tagline || null,
          description: row.service_description || null,
          sort_order: row.service_order,
          created_by: adminObjectId,
        });
      }

      let insertedServices = [];

      if (servicesToCreate.length) {
        insertedServices = await Service.insertMany(servicesToCreate, {
          session,
          ordered: true,
        });
      }

      for (const service of insertedServices) {
        serviceMap.set(
          makeServiceKey(service.category_id, service.service_name),
          service,
        );

        summary.services_created++;
      }

      // Count distinct reused services.
      const distinctServiceKeys = new Set();

      for (const row of validRows) {
        const category = categoryMap.get(row.category_key);

        distinctServiceKeys.add(makeServiceKey(category._id, row.service_name));
      }

      for (const key of distinctServiceKeys) {
        if (!pendingServiceKeys.has(key) && serviceMap.has(key)) {
          summary.services_reused++;
        }
      }

      /* -----------------------------------------
         E. LOAD EXISTING SUBSERVICES
      ----------------------------------------- */

      const allServiceIds = [
        ...new Set(
          [...serviceMap.values()].map((service) => String(service._id)),
        ),
      ].map((id) => new mongoose.Types.ObjectId(id));

      const existingSubServices = await SubService.find(
        {
          service_id: { $in: allServiceIds },
          subservice_name: { $in: subServiceNames },
        },
        {
          service_id: 1,
          subservice_name: 1,
          slug: 1,
        },
      )
        .collation(CASE_INSENSITIVE_COLLATION)
        .session(session)
        .lean();

      const subServiceSlugDocuments = await SubService.find(
        { service_id: { $in: allServiceIds } },
        { service_id: 1, slug: 1 },
      )
        .session(session)
        .lean();

      const existingSubServiceMap = new Map();

      for (const subService of existingSubServices) {
        existingSubServiceMap.set(
          makeSubServiceKey(subService.service_id, subService.subservice_name),
          subService,
        );
      }

      const usedSubServiceSlugsByService = new Map();

      for (const item of subServiceSlugDocuments) {
        const serviceId = String(item.service_id);

        if (!usedSubServiceSlugsByService.has(serviceId)) {
          usedSubServiceSlugsByService.set(serviceId, new Set());
        }

        if (item.slug) {
          usedSubServiceSlugsByService.get(serviceId).add(item.slug);
        }
      }

      /* -----------------------------------------
         F. INSERT NEW SUBSERVICES IN BULK
      ----------------------------------------- */

      const subServicesToCreate = [];
      const pendingSubServiceKeys = new Set();

      for (const row of validRows) {
        const category = categoryMap.get(row.category_key);

        const service = serviceMap.get(
          makeServiceKey(category._id, row.service_name),
        );

        if (!service) {
          throw new Error(`Service mapping failed for "${row.service_name}".`);
        }

        const subServiceKey = makeSubServiceKey(
          service._id,
          row.subservice_name,
        );

        if (
          existingSubServiceMap.has(subServiceKey) ||
          pendingSubServiceKeys.has(subServiceKey)
        ) {
          summary.duplicate_subservices++;

          duplicateRows.push({
            row_number: row.row_number,
            subservice_name: row.subservice_name,
            reason: existingSubServiceMap.has(subServiceKey)
              ? "SubService already exists under this Service."
              : "Duplicate SubService found within the uploaded file.",
          });

          continue;
        }

        pendingSubServiceKeys.add(subServiceKey);

        const serviceId = String(service._id);

        if (!usedSubServiceSlugsByService.has(serviceId)) {
          usedSubServiceSlugsByService.set(serviceId, new Set());
        }

        const usedSlugs = usedSubServiceSlugsByService.get(serviceId);

        subServicesToCreate.push({
          service_id: service._id,
          subservice_name: row.subservice_name,
          slug: createUniqueSlug(row.subservice_slug_base, usedSlugs),
          description: row.subservice_description || null,
          pricing: {
            pricing_type: "PER_TASK",
            base_price: row.subservice_price,
            currency: "INR",
            min_quantity: 1,
            max_quantity: 1,
          },
          estimated_duration_minutes: row.subservice_duration,
          unit: row.subservice_unit,
          tagline: row.subservice_tagline || null,
          created_by: adminObjectId,
        });
      }

      if (subServicesToCreate.length) {
        const insertedSubServices = await SubService.insertMany(
          subServicesToCreate,
          {
            session,
            ordered: true,
          },
        );

        summary.subservices_created = insertedSubServices.length;
      }

      summary.skipped_rows =
        summary.invalid_rows + summary.duplicate_subservices;

      // Store the final result. This is overwritten on transaction retry.
      transactionResult = {
        summary,
        invalid_rows_details: invalidRows,
        duplicate_rows_details: duplicateRows,
      };
    });

    await session.endSession();
    session = null;

    const totalTimeMs = Date.now() - startedAt;

    console.info("Catalogue import performance:", {
      file_name: req.file.originalname,
      file_size_bytes: req.file.size ?? req.file.buffer?.length,
      total_rows: rows.length,
      valid_rows: validRows.length,
      parse_time_ms: parseTimeMs,
      total_time_ms: totalTimeMs,
    });

    return res.status(200).json({
      success: true,
      message: "Catalogue import completed successfully.",
      data: {
        ...transactionResult.summary,
        invalid_rows_details: transactionResult.invalid_rows_details,
        duplicate_rows_details: transactionResult.duplicate_rows_details,
        performance: {
          parse_time_ms: parseTimeMs,
          total_time_ms: totalTimeMs,
        },
      },
    });
  } catch (error) {
    console.error("Catalogue Import Error:", {
      message: error.message,
      code: error.code,
      codeName: error.codeName,
      errorLabels: error.errorLabels,
      stack: error.stack,
    });

    if (session) {
      await session.endSession().catch(() => {});
    }

    const isDuplicateKey = error.code === 11000;

    return res.status(isDuplicateKey ? 409 : 500).json({
      success: false,
      message: isDuplicateKey
        ? "A catalogue record conflicts with an existing unique database value. No records were imported."
        : "Something went wrong while importing the catalogue. No records were committed.",
      error: error.message,
    });
  }
};

/* =========================================
   DOWNLOAD CATALOGUE IMPORT TEMPLATE
========================================= */

export const downloadCatalogueImportTemplate = async (req, res) => {
  try {
    const format = String(req.query.format || "xlsx")
      .trim()
      .toLowerCase();

    if (!["xlsx", "csv"].includes(format)) {
      return res.status(400).json({
        success: false,
        message: "Invalid format. Supported formats are xlsx and csv.",
      });
    }

    const columns = [
      "category_name_en",
      "category_order",
      "service_name_en",
      "service_price",
      "service_duration_minutes",
      "service_unit",
      "service_tagline",
      "service_description_en",
      "service_order",
      "sub_service_name_en",
      "sub_service_price",
      "sub_service_duration_minutes",
      "sub_service_unit",
      "sub_service_tagline",
      "sub_service_description_en",
    ];

    if (format === "csv") {
      const csvContent = columns.join(",") + "\n";

      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="Catalogue_Import_Template.csv"',
      );

      return res.status(200).send(csvContent);
    }

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet("Catalogue");

    worksheet.columns = [
      { header: "category_name_en", key: "category_name_en", width: 25 },
      { header: "category_order", key: "category_order", width: 15 },
      { header: "service_name_en", key: "service_name_en", width: 25 },
      { header: "service_price", key: "service_price", width: 15 },
      {
        header: "service_duration_minutes",
        key: "service_duration_minutes",
        width: 25,
      },
      { header: "service_unit", key: "service_unit", width: 18 },
      { header: "service_tagline", key: "service_tagline", width: 30 },
      {
        header: "service_description_en",
        key: "service_description_en",
        width: 40,
      },
      { header: "service_order", key: "service_order", width: 15 },
      {
        header: "sub_service_name_en",
        key: "sub_service_name_en",
        width: 25,
      },
      { header: "sub_service_price", key: "sub_service_price", width: 18 },
      {
        header: "sub_service_duration_minutes",
        key: "sub_service_duration_minutes",
        width: 30,
      },
      { header: "sub_service_unit", key: "sub_service_unit", width: 20 },
      { header: "sub_service_tagline", key: "sub_service_tagline", width: 30 },
      {
        header: "sub_service_description_en",
        key: "sub_service_description_en",
        width: 40,
      },
    ];

    const headerRow = worksheet.getRow(1);

    headerRow.font = {
      bold: true,
      color: { argb: "FFFFFFFF" },
    };

    headerRow.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1F4E78" },
    };

    headerRow.alignment = {
      vertical: "middle",
      horizontal: "center",
      wrapText: true,
    };

    headerRow.height = 35;

    worksheet.autoFilter = {
      from: "A1",
      to: "O1",
    };

    worksheet.views = [
      {
        state: "frozen",
        ySplit: 1,
      },
    ];

    const buffer = await workbook.xlsx.writeBuffer();

    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );

    res.setHeader(
      "Content-Disposition",
      'attachment; filename="Catalogue_Import_Template.xlsx"',
    );

    return res.status(200).send(Buffer.from(buffer));
  } catch (error) {
    console.error("Download Catalogue Template Error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to download catalogue import template.",
    });
  }
};
