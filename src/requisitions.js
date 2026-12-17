import { normalizeText, normalizeUnit, productAllowsUnit } from "./catalog.js?v=2.0.0-rc.23";
import {
  WORKFLOW_STATUS,
  normalizeFulfillmentFields,
  normalizeWorkflowFields,
  transitionRequisition
} from "./workflow.js?v=2.0.0-rc.23";

export const STATUS = WORKFLOW_STATUS;

export const COSTA_RICA_TIME_ZONE = "America/Costa_Rica";

export function createRequisition(existing = [], now = new Date()) {
  const iso = now.toISOString();
  return {
    id: createId("req"),
    requisitionNumber: generateRequisitionNumber(existing, now),
    requestedBy: "",
    requestedByName: "",
    requestedByUserId: "",
    organizationId: "",
    locationId: "",
    departmentId: "",
    destinationDepartmentId: "",
    localOwnerUserId: "",
    revisionNumber: 1,
    priority: "normal",
    requiredAt: "",
    submittedAt: "",
    receivedAt: "",
    preparingAt: "",
    deliveredAt: "",
    acceptedAt: "",
    closedAt: "",
    rejectedAt: "",
    status: "draft",
    originalTranscript: "",
    items: [],
    changes: [],
    createdAt: iso,
    updatedAt: iso,
    confirmedAt: "",
    exportedAt: "",
    syncStatus: "local",
    deviceInfo: getDeviceInfo()
  };
}

export function generateRequisitionNumber(existing = [], now = new Date()) {
  const day = formatDateParts(now).compact;
  const prefix = `REQ-${day}-`;
  const maxForDay = existing
    .map((req) => String(req.requisitionNumber || ""))
    .filter((number) => number.startsWith(prefix))
    .map((number) => Number(number.slice(prefix.length)))
    .filter(Number.isFinite)
    .reduce((max, value) => Math.max(max, value), 0);
  return `${prefix}${String(maxForDay + 1).padStart(4, "0")}`;
}

export function normalizeRequisition(requisition) {
  const now = new Date().toISOString();
  const requestedBy = String(requisition.requestedBy || requisition.requested_by || requisition.requestedByName || requisition.requested_by_name || "").trim();
  return {
    id: requisition.id || createId("req"),
    requisitionNumber: requisition.requisitionNumber || requisition.requisition_number || "REQ",
    requestedBy,
    requestedByName: String(requisition.requestedByName || requisition.requested_by_name || requestedBy).trim(),
    requestedByUserId: requisition.requestedByUserId || requisition.requested_by_user_id || "",
    organizationId: requisition.organizationId || requisition.organization_id || "",
    locationId: requisition.locationId || requisition.location_id || "",
    departmentId: requisition.departmentId || requisition.department_id || "",
    destinationDepartmentId:
      requisition.destinationDepartmentId || requisition.destination_department_id || "",
    localOwnerUserId: requisition.localOwnerUserId || "",
    revisionNumber: Math.max(1, Number(requisition.revisionNumber || requisition.revision_number) || 1),
    lastSyncedRevision: Math.max(0, Number(requisition.lastSyncedRevision || requisition.last_synced_revision) || 0),
    lastSyncedAt: requisition.lastSyncedAt || requisition.last_synced_at || "",
    ...normalizeWorkflowFields(requisition),
    status: requisition.status || "draft",
    originalTranscript: requisition.originalTranscript || requisition.original_transcript || "",
    items: dedupeRequisitionItemsById((requisition.items || []).map(normalizeItem)),
    changes: normalizeChanges(requisition.changes || []),
    createdAt: requisition.createdAt || requisition.created_at || now,
    updatedAt: requisition.updatedAt || requisition.updated_at || now,
    confirmedAt: requisition.confirmedAt || requisition.confirmed_at || "",
    exportedAt: requisition.exportedAt || requisition.exported_at || "",
    syncStatus: requisition.syncStatus || "local",
    serverNumberReserved: Boolean(requisition.serverNumberReserved || requisition.server_number_reserved),
    deviceInfo: requisition.deviceInfo || requisition.device_info || getDeviceInfo()
  };
}

export function dedupeRequisitionItemsById(items = []) {
  const seen = new Set();
  return items.filter((item) => {
    const id = String(item?.id || "");
    if (!id || !seen.has(id)) {
      if (id) seen.add(id);
      return true;
    }
    return false;
  });
}

export function isMeaningfulRequisition(requisition) {
  return Boolean(
    String(requisition?.requestedBy || "").trim() ||
      String(requisition?.originalTranscript || "").trim() ||
      requisition?.items?.length
  );
}

export function mergeRequisitionHistories(local = [], remote = [], preferLocalIds = []) {
  const preferred = new Set(preferLocalIds);
  const merged = new Map();

  for (const requisition of remote) {
    const normalized = normalizeRequisition({ ...requisition, syncStatus: "synced" });
    merged.set(normalized.id, normalized);
  }

  for (const requisition of local) {
    const normalized = normalizeRequisition(requisition);
    const cloudVersion = merged.get(normalized.id);
    const localIsNewer =
      !cloudVersion ||
      new Date(normalized.updatedAt).getTime() >= new Date(cloudVersion.updatedAt).getTime();
    if (preferred.has(normalized.id) || localIsNewer) merged.set(normalized.id, normalized);
  }

  return [...merged.values()].sort(
    (left, right) => new Date(right.updatedAt).getTime() - new Date(left.updatedAt).getTime()
  );
}

export function normalizeItem(item) {
  return {
    id: item.id || createId("item"),
    productId: item.productId || item.product_id || "",
    productCode: item.productCode || item.product_code || "",
    productName: String(item.productName || item.product_name || "").trim(),
    rawProductName: item.rawProductName || "",
    quantity: Number.isFinite(Number(item.quantity)) ? Number(item.quantity) : null,
    ...normalizeFulfillmentFields(item),
    unit: item.unit || "",
    notes: item.notes || "",
    originalText: item.originalText || item.original_text || "",
    confidence: Number.isFinite(Number(item.confidence)) ? Number(item.confidence) : 0,
    confidenceBand: item.confidenceBand || item.confidence_band || "review",
    needsReview: Boolean(item.needsReview || item.needs_review),
    unitAllowed: item.unitAllowed !== false,
    unitOverride: Boolean(item.unitOverride || item.unit_override),
    unitExplicit: Boolean(item.unitExplicit || item.unit_explicit),
    unitInferred: Boolean(item.unitInferred || item.unit_inferred),
    ambiguous: Boolean(item.ambiguous),
    suggestions: Array.isArray(item.suggestions) ? item.suggestions.slice(0, 3) : []
  };
}

export function addChange(requisition, action, previousValue, newValue) {
  requisition.changes = requisition.changes || [];
  requisition.changes.unshift({
    id: createId("chg"),
    action,
    previousValue: compactChangeValue(previousValue),
    newValue: compactChangeValue(newValue),
    changedAt: new Date().toISOString(),
    changedBy: requisition.requestedBy || "",
    changedByUserId: requisition.requestedByUserId || "",
    deviceInfo: requisition.deviceInfo || getDeviceInfo(),
    source: "web-app"
  });
  requisition.changes = requisition.changes.slice(0, 100);
  requisition.updatedAt = new Date().toISOString();
  return requisition;
}

export function validateRequisition(requisition, catalog = [], mode = "confirm") {
  const errors = [];
  const fieldErrors = {};
  const requestedBy = String(requisition.requestedBy || "").trim();

  if (!requestedBy) {
    fieldErrors.requestedBy =
      "Ingrese el nombre de la persona responsable del pedido para continuar.";
    errors.push(fieldErrors.requestedBy);
  }

  if (!requisition.items?.length) {
    errors.push("Agregue al menos un producto.");
  }

  if (mode !== "draft" && requisition.organizationId && !requisition.destinationDepartmentId) {
    errors.push("Seleccione el departamento destino.");
  }

  if (mode !== "draft" && requisition.organizationId && !requisition.requiredAt) {
    errors.push("Seleccione cuándo se necesita el pedido.");
  }

  requisition.items?.forEach((item, index) => {
    const label = item.productName || `Linea ${index + 1}`;
    errors.push(...validateRequisitionItem(item, index));
    if (item.needsReview && mode !== "draft") {
      errors.push(`${label}: necesita revisión antes de confirmar o exportar.`);
    }
    const catalogProduct = catalog.find((product) => product.code && product.code === item.productCode);
    if (catalogProduct && !productAllowsUnit(catalogProduct, item.unit) && !item.unitOverride) {
      errors.push(`${label}: la unidad no es habitual. Marque autorización explícita.`);
    }
  });

  return { ok: errors.length === 0, errors, fieldErrors };
}

export function validateRequisitionItem(item, index = 0) {
  const errors = [];
  const label = String(item?.productName || "").trim() || `Linea ${index + 1}`;
  if (!String(item?.productName || "").trim()) errors.push(`${label}: falta el producto.`);
  if (!Number.isFinite(Number(item?.quantity)) || Number(item.quantity) <= 0) {
    errors.push(`${label}: la cantidad debe ser mayor que cero.`);
  }
  if (!String(item?.unit || "").trim()) errors.push(`${label}: falta la unidad.`);
  return errors;
}

export function findDuplicateGroups(items) {
  const groups = [];
  for (const item of items || []) {
    const group = groups.find((entries) => entries.every((entry) => sameRequestedItem(entry, item)));
    if (group) group.push(item);
    else groups.push([item]);
  }
  return groups.filter((group) => group.length > 1);
}

export function sameRequestedItem(first, second) {
  const eligible = (item) => !item.ambiguous
    && (!item.fulfillmentStatus || item.fulfillmentStatus === "requested")
    && !Number(item.deliveredQuantity || 0) && !item.substitutionProductId && !item.unavailableReason
    && Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0;
  const unit = (item) => normalizeUnit(item.unit) || normalizeText(item.unit);
  const name = normalizeText(first.productName);
  const firstCode = normalizeText(first.productCode);
  const secondCode = normalizeText(second.productCode);
  return eligible(first) && eligible(second) && Boolean(unit(first)) && unit(first) === unit(second)
    && Boolean(name) && name === normalizeText(second.productName)
    && (!firstCode || !secondCode || firstCode === secondCode);
}

export function addRequisitionItem(items, incoming) {
  const index = items.findIndex((item) => sameRequestedItem(item, incoming));
  if (index < 0) {
    items.push(incoming);
    return incoming;
  }
  const original = items[index];
  const quantity = roundQuantity(Number(original.quantity) + Number(incoming.quantity));
  const notes = [...new Set([original.notes, incoming.notes].flatMap((value) => String(value || "").split("; ")).filter(Boolean))];
  const merged = {
    ...original,
    productCode: original.productCode || incoming.productCode,
    productId: original.productCode ? original.productId : incoming.productCode ? incoming.productId : original.productId,
    quantity,
    requestedQuantity: quantity,
    notes: notes.join("; "),
    originalText: [original.originalText, incoming.originalText].filter(Boolean).join(" | "),
    needsReview: Boolean(original.needsReview || incoming.needsReview),
    unitAllowed: original.unitAllowed !== false && incoming.unitAllowed !== false,
    unitOverride: Boolean(original.unitOverride || incoming.unitOverride)
  };
  items[index] = merged;
  return merged;
}

export function combineDuplicateItems(requisition) {
  const groups = findDuplicateGroups(requisition.items);
  if (!groups.length) return requisition;
  const replacements = new Map();
  const mergedItems = new Set();
  const combined = groups.map((group) => {
    const merged = [];
    for (const item of group) addRequisitionItem(merged, item);
    replacements.set(group[0], merged[0]);
    group.slice(1).forEach((item) => mergedItems.add(item));
    return merged[0];
  });
  requisition.items = requisition.items.filter((item) => !mergedItems.has(item)).map((item) => replacements.get(item) || item);
  addChange(requisition, "combinar_duplicados", groups, combined);
  return requisition;
}

export function markConfirmed(requisition) {
  const iso = new Date().toISOString();
  const previous = clone(requisition);
  transitionRequisition(requisition, "submitted", { now: iso });
  requisition.confirmedAt = requisition.confirmedAt || iso;
  requisition.confirmedSnapshot = clone(requisition.items);
  return addChange(requisition, "enviar", previous, requisition);
}

export function markExported(requisition) {
  const previous = clone(requisition);
  requisition.exportedAt = new Date().toISOString();
  requisition.updatedAt = requisition.exportedAt;
  return addChange(requisition, "exportar", previous, requisition);
}

export function markVoided(requisition) {
  const previous = clone(requisition);
  transitionRequisition(requisition, "voided");
  return addChange(requisition, "anular", previous, requisition);
}

export function formatDateParts(dateInput, hourFormat = "24") {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  const parts = new Intl.DateTimeFormat("es-CR", {
    timeZone: COSTA_RICA_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: hourFormat === "12"
  }).formatToParts(date);
  const value = (type) => parts.find((part) => part.type === type)?.value || "";
  return {
    date: `${value("day")}/${value("month")}/${value("year")}`,
    time: `${value("hour")}:${value("minute")}${hourFormat === "12" ? ` ${value("dayPeriod") || ""}` : ""}`.trim(),
    compact: `${value("year")}${value("month")}${value("day")}`
  };
}

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function normalizeChanges(changes) {
  return (changes || []).slice(0, 100).map((change) => ({
    id: change.id || createId("chg"),
    action: change.action || "cambio",
    previousValue: compactChangeValue(change.previousValue ?? change.previous_value),
    newValue: compactChangeValue(change.newValue ?? change.new_value),
    changedAt: change.changedAt || change.changed_at || new Date().toISOString(),
    changedBy: change.changedBy || change.changed_by || "",
    changedByUserId: change.changedByUserId || change.changed_by_user_id || "",
    deviceInfo: change.deviceInfo || change.device_info || "",
    source: change.source || "web-app"
  }));
}

function compactChangeValue(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.slice(0, 120).map(compactChangeValue);
  if (typeof value !== "object") return value;

  if ("productName" in value || "product_name" in value || "quantity" in value) {
    return compactItemSnapshot(value);
  }

  if ("requisitionNumber" in value || "requisition_number" in value || "items" in value) {
    return {
      id: value.id || "",
      requisitionNumber: value.requisitionNumber || value.requisition_number || "",
      requestedBy: value.requestedBy || value.requested_by || "",
      status: value.status || "",
      itemCount: Array.isArray(value.items) ? value.items.length : 0,
      items: Array.isArray(value.items) ? value.items.slice(0, 120).map(compactItemSnapshot) : []
    };
  }

  const compact = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key === "changes" || key === "previousValue" || key === "newValue") continue;
    compact[key] = compactChangeValue(entry);
  }
  return compact;
}

function compactItemSnapshot(item) {
  return {
    id: item.id || "",
    productCode: item.productCode || item.product_code || "",
    productName: item.productName || item.product_name || "",
    quantity: item.quantity ?? null,
    unit: item.unit || "",
    notes: item.notes || "",
    needsReview: Boolean(item.needsReview || item.needs_review)
  };
}

export function roundQuantity(value) {
  return Math.round(Number(value || 0) * 1000) / 1000;
}

export function createId(prefix) {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getDeviceInfo() {
  if (typeof navigator === "undefined") return "node";
  return navigator.userAgent || "browser";
}
