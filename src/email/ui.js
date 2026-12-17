import {
  buildCustomSelection,
  buildGroupSelection,
  detectDistributionSuggestions,
  hasRequisitionChangedSinceSend,
  isValidEmail,
  makeClientOperationId,
  normalizeCustomNote,
  recipientRoleLabel,
  setRecipientDeliveryType,
  setRecipientSelected,
  splitItemsByDistribution,
  validateDistribution
} from "./distribution.js?v=2.0.0-rc.23";
import { buildEmailPreview, escapeHtml } from "./preview.js?v=2.0.0-rc.23";
import { dedupeRequisitionItemsById } from "../requisitions.js?v=2.0.0-rc.23";
import {
  canRetryRejectedEmail,
  emailErrorMessage,
  loadEmailConfiguration,
  loadEmailSendHistory,
  saveDistributionGroup,
  saveDistributionRule,
  saveEmailRecipient,
  saveEmailSettings,
  saveGroupRecipients,
  sendRequisitionEmail,
  unsendableStatusMessage
} from "./api.js?v=2.0.0-rc.23";
import {
  EMAIL_PERMISSIONS,
  canManageEmailDistribution,
  hasEmailPermission
} from "./permissions.js?v=2.0.0-rc.23";

export function getEmailButtonState({ permitted, status = "draft", online = true, syncStatus = "pending" }) {
  const awaitingSubmission = ["draft", "review"].includes(status);
  const blockedStatus = ["voided", "rejected"].includes(status);
  const emailUnavailable = !awaitingSubmission && (!online || syncStatus !== "synced");

  return {
    hidden: !permitted || awaitingSubmission,
    label: "Enviar por correo",
    disabled: blockedStatus || emailUnavailable,
    title: blockedStatus
      ? unsendableStatusMessage(status)
      : !online && !awaitingSubmission
        ? "El envío por correo necesita conexión."
        : emailUnavailable ? "Sincronice el pedido antes de enviarlo por correo." : ""
  };
}

export function getNamedFormControl(form, name) {
  const control = form?.elements?.namedItem?.(name)
    || form?.querySelector?.(`[name="${name}"]`);
  if (!control) throw new Error(`No se encontro el campo ${name}.`);
  return control;
}

export async function prepareRequisitionForEmail({
  requisitionId,
  isPendingSync,
  resolvePendingSync,
  refreshRequisition
}) {
  if (isPendingSync?.(requisitionId)) await resolvePendingSync?.(requisitionId);
  if (isPendingSync?.(requisitionId)) {
    const error = new Error("Este pedido todavía está pendiente de sincronización. Espere a que termine antes de enviarlo por correo.");
    error.code = "sync_pending";
    throw error;
  }
  return refreshRequisition(requisitionId);
}

export function createEmailDistributionController(options) {
  const elements = collectElements();
  const model = {
    configuration: null,
    requisition: null,
    selections: new Map(),
    suggestions: { groups: [], mixed: false },
    externalRecipients: [],
    previews: [],
    sends: [],
    sending: false,
    adminNotice: null,
    operationIds: new Map()
  };

  bindEvents();

  return {
    open,
    renderCurrent,
    renderAdmin,
    canOffer: (requisition) => canOfferEmail(options.getContext(), requisition)
  };

  function bindEvents() {
    elements.emailButton.addEventListener("click", handlePrimaryAction);
    const closeWhenIdle = () => { if (!model.sending) closeDialog(); };
    elements.closeButton.addEventListener("click", closeWhenIdle);
    elements.cancelButton.addEventListener("click", closeWhenIdle);
    elements.dialog.addEventListener("cancel", (event) => { if (model.sending) event.preventDefault(); });
    elements.backButton.addEventListener("click", showComposeStep);
    elements.previewButton.addEventListener("click", showPreviewStep);
    elements.sendButton.addEventListener("click", sendAll);
    elements.groupSelect.addEventListener("change", () => {
      const context = options.getContext();
      model.selections.clear();
      if (elements.groupSelect.value === "custom") {
        model.selections.set("custom", buildCustomSelection(model.configuration));
      } else {
        model.selections.set(elements.groupSelect.value, buildGroupSelection(model.configuration, elements.groupSelect.value));
      }
      model.operationIds.clear();
      renderCompose(context);
    });
    elements.recipientList.addEventListener("change", handleRecipientChange);
    elements.addExternalButton.addEventListener("click", addExternalRecipient);
    elements.externalList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-remove-external]");
      if (!button) return;
      model.externalRecipients.splice(Number(button.dataset.removeExternal), 1);
      renderExternalRecipients();
    });
    elements.mixedOptions.addEventListener("change", () => {
      model.selections.clear();
      model.operationIds.clear();
      ensureSelectionsForMode();
      renderCompose(options.getContext());
    });
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-email-requisition-id]");
      if (!button) return;
      const requisition = options.getRequisition(button.dataset.emailRequisitionId);
      if (requisition) open(requisition);
    });
    elements.adminRoot.addEventListener("submit", handleAdminSubmit);
    elements.adminRoot.addEventListener("click", handleAdminClick);
    elements.adminRoot.addEventListener("change", handleAdminChange);
  }

  function renderCurrent(requisition) {
    const context = options.getContext();
    const permitted = hasEmailPermission(context, EMAIL_PERMISSIONS.send) && Boolean(context?.organizationId);
    const status = requisition?.status || "draft";
    const buttonState = getEmailButtonState({
      permitted,
      status,
      online: navigator.onLine,
      syncStatus: requisition?.syncStatus
    });
    elements.emailButton.hidden = buttonState.hidden;
    elements.emailButton.textContent = buttonState.label;
    elements.emailButton.disabled = buttonState.disabled;
    elements.emailButton.title = buttonState.title;
  }

  async function handlePrimaryAction() {
    const requisition = options.getCurrentRequisition();
    if (requisition?.status === "draft") return options.submitRequisition?.();
    if (requisition?.status === "review") {
      options.toast(unsendableStatusMessage("review"));
      return options.reviewRequisition?.();
    }
    return open(requisition);
  }

  async function open(requisition) {
    if (model.sending) return;
    const context = options.getContext();
    if (!hasEmailPermission(context, EMAIL_PERMISSIONS.send) || !context?.organizationId) {
      return options.toast("No tiene permiso para enviar correos.");
    }
    if (!navigator.onLine) return options.toast("El envio por correo necesita conexion.");
    let refreshed;
    try {
      refreshed = await prepareRequisitionForEmail({
        requisitionId: requisition.id,
        isPendingSync: options.isPendingSync,
        resolvePendingSync: options.resolvePendingSync,
        refreshRequisition: options.refreshRequisition
      });
    } catch (error) {
      return options.toast(friendlyError(error, "No se pudo actualizar el pedido antes de preparar el correo."));
    }
    if (["draft", "review", "voided", "rejected"].includes(refreshed.status)) {
      return options.toast(unsendableStatusMessage(refreshed.status));
    }
    if (!canOfferEmail(context, refreshed)) return options.toast("Este pedido no está listo para enviarse por correo.");
    model.requisition = enrichRequisition(refreshed, options.getCatalog());
    model.externalRecipients = [];
    model.previews = [];
    model.operationIds.clear();
    elements.featureNotice.hidden = true;
    elements.featureNotice.textContent = "";
    elements.composeStep.hidden = false;
    elements.previewStep.hidden = true;
    elements.previewButton.hidden = false;
    elements.sendButton.hidden = true;
    elements.backButton.hidden = true;
    elements.validationList.classList.remove("visible");
    elements.validationList.innerHTML = "";
    renderOrderSummary();
    openDialog(elements.dialog);
    try {
      [model.configuration, model.sends] = await Promise.all([
        loadEmailConfiguration(context.organizationId),
        loadEmailSendHistory(refreshed.id)
      ]);
      renderHistory();
      if (!model.configuration.settings.enabled) {
        elements.featureNotice.textContent = "Envío por correo todavía no configurado.";
        elements.featureNotice.hidden = false;
        elements.composeStep.hidden = true;
        elements.previewButton.hidden = true;
        return;
      }
      configureGroups();
      configureSuggestions();
      ensureSelectionsForMode();
      renderCompose(context);
    } catch (error) {
      elements.featureNotice.textContent = friendlyError(error, "No se pudo cargar la distribucion por correo.");
      elements.featureNotice.hidden = false;
      elements.composeStep.hidden = true;
      elements.previewButton.hidden = true;
    }
  }

  function configureGroups() {
    const groups = model.configuration.groups;
    elements.groupSelect.innerHTML = [
      ...groups.map((group) => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`),
      '<option value="custom">Personalizado</option>'
    ].join("");
    const suggested = model.suggestions.groups?.[0];
    elements.groupSelect.value = suggested?.id || groups[0]?.id || "custom";
  }

  function configureSuggestions() {
    model.suggestions = detectDistributionSuggestions(
      model.requisition.items,
      model.configuration.rules,
      model.configuration.groups
    );
    elements.mixedOptions.hidden = !model.suggestions.mixed;
    if (model.suggestions.groups[0]) elements.groupSelect.value = model.suggestions.groups[0].id;
  }

  function ensureSelectionsForMode() {
    const split = selectedMixedMode() === "split" && model.suggestions.mixed;
    if (split) {
      for (const group of model.suggestions.groups) {
        model.selections.set(group.id, buildGroupSelection(model.configuration, group.id));
      }
      return;
    }
    const groupId = elements.groupSelect.value;
    model.selections.set(groupId, groupId === "custom"
      ? buildCustomSelection(model.configuration)
      : buildGroupSelection(model.configuration, groupId));
  }

  function renderCompose(context) {
    renderRecipients();
    renderExternalRecipients();
    const single = [...model.selections.values()][0];
    elements.eventLabel.hidden = single?.group?.code !== "SPECIAL_EVENT";
    elements.externalBlock.hidden = !(
      model.selections.size === 1
      && model.configuration.settings.allow_external
      && hasEmailPermission(context, EMAIL_PERMISSIONS.sendExternal)
    );
  }

  function renderRecipients() {
    let count = 0;
    elements.recipientList.innerHTML = [...model.selections.entries()].map(([selectionKey, selection]) => {
      const rows = selection.recipients.map((recipient) => {
        if (recipient.selected) count += 1;
        return `<div class="email-recipient-row">
          <label>
            <input type="checkbox" data-email-selection="${escapeHtml(selectionKey)}" data-email-recipient="${escapeHtml(recipient.id)}" ${recipient.selected ? "checked" : ""} ${recipient.required ? "disabled" : ""} />
            <span><strong>${escapeHtml(recipient.name)}</strong><small>${escapeHtml(recipient.department_label || recipientRoleLabel(recipient.recipient_type))}${recipient.suggested ? " · Sugerido" : " · Otro disponible"}</small></span>
          </label>
          <select data-email-delivery="${escapeHtml(selectionKey)}" data-email-recipient="${escapeHtml(recipient.id)}" aria-label="Tipo de entrega para ${escapeHtml(recipient.name)}">
            ${["to", "cc", "bcc"].map((type) => `<option value="${type}" ${recipient.deliveryType === type ? "selected" : ""}>${type.toUpperCase()}</option>`).join("")}
          </select>
          ${recipient.required ? '<span class="email-lock" title="Destinatario requerido por la regla de distribucion">Requerido</span>' : ""}
        </div>`;
      }).join("");
      return `<section><h4>${escapeHtml(selection.group?.name || "Personalizado")}</h4>${rows || '<p class="hint">No hay destinatarios configurados para este grupo.</p>'}</section>`;
    }).join("");
    elements.recipientCount.textContent = String(count);
    elements.recipientHint.textContent = count
      ? "Revise los destinatarios y el tipo TO, CC o BCC."
      : "Faltan destinatarios configurados para esta distribucion.";
  }

  function handleRecipientChange(event) {
    const input = event.target;
    const recipientId = input.dataset.emailRecipient;
    if (!recipientId) return;
    const selectionKey = input.dataset.emailSelection || input.dataset.emailDelivery;
    const selection = model.selections.get(selectionKey);
    if (!selection) return;
    if (input.matches("[data-email-selection]")) {
      selection.recipients = setRecipientSelected(selection.recipients, recipientId, input.checked);
    } else {
      selection.recipients = setRecipientDeliveryType(selection.recipients, recipientId, input.value);
    }
    model.operationIds.delete(selectionKey);
    renderRecipients();
  }

  function addExternalRecipient() {
    const email = elements.externalAddress.value.trim().toLowerCase();
    if (!isValidEmail(email)) return options.toast("Ingrese un correo valido.");
    if (model.externalRecipients.some((entry) => entry.email === email)) return options.toast("Ese correo ya fue agregado.");
    model.externalRecipients.push({ name: email, email, deliveryType: "to" });
    elements.externalAddress.value = "";
    renderExternalRecipients();
  }

  function renderExternalRecipients() {
    elements.externalList.innerHTML = model.externalRecipients.map((recipient, index) => `
      <div class="email-recipient-row"><span><strong>${escapeHtml(recipient.email)}</strong><small>Correo externo</small></span><button class="danger" data-remove-external="${index}" type="button">Quitar</button></div>
    `).join("");
  }

  function showPreviewStep() {
    const context = options.getContext();
    const distributions = activeDistributions();
    const errors = [];
    const previews = [];
    for (const distribution of distributions) {
      const validation = validateDistribution({
        requisition: model.requisition,
        recipients: distribution.selection.recipients,
        externalRecipients: distributions.length === 1 ? model.externalRecipients : [],
        missingRequired: distribution.selection.missingRequired,
        permissions: context.permissions,
        allowExternal: model.configuration.settings.allow_external,
        maxRecipients: model.configuration.settings.max_recipients
      });
      errors.push(...validation.errors.map((message) => `${distribution.selection.group.name}: ${message}`));
      if (!validation.ok) continue;
      const key = distribution.selection.group.id || "custom";
      if (!model.operationIds.has(key)) model.operationIds.set(key, makeClientOperationId());
      const requisition = { ...model.requisition, items: distribution.items };
      previews.push({
        key,
        groupId: distribution.selection.group.id || null,
        selection: distribution.selection,
        requisition,
        recipients: validation.recipients,
        externalRecipients: distributions.length === 1 ? model.externalRecipients : [],
        preview: buildEmailPreview({
          requisition,
          distributionName: distribution.selection.group.name,
          originName: departmentName(model.requisition.departmentId),
          destinationName: departmentName(model.requisition.destinationDepartmentId),
          requestedBy: model.requisition.requestedByName || model.requisition.requestedBy,
          recipients: validation.recipients,
          customNote: normalizeCustomNote(elements.customNote.value),
          eventName: elements.eventName.value.trim(),
          isUpdate: hasRequisitionChangedSinceSend(model.requisition, model.sends)
        })
      });
    }
    const split = selectedMixedMode() === "split" && model.suggestions.mixed;
    if (split) {
      const splitResult = splitItemsByDistribution(model.requisition.items, model.configuration.rules, model.configuration.groups);
      if (splitResult.unassigned.length) errors.push("Hay productos sin una regla de distribucion. Use Enviar pedido completo.");
    }
    if (errors.length) return showErrors(errors);
    model.previews = previews;
    renderPreviews();
    elements.composeStep.hidden = true;
    elements.previewStep.hidden = false;
    elements.backButton.hidden = false;
    elements.previewButton.hidden = true;
    elements.sendButton.hidden = false;
    elements.validationList.classList.remove("visible");
  }

  function activeDistributions() {
    const split = selectedMixedMode() === "split" && model.suggestions.mixed;
    if (!split) {
      const selection = [...model.selections.values()][0];
      return selection ? [{ selection, items: model.requisition.items }] : [];
    }
    const splitResult = splitItemsByDistribution(model.requisition.items, model.configuration.rules, model.configuration.groups);
    return splitResult.distributions.map((entry) => ({
      selection: model.selections.get(entry.group.id) || buildGroupSelection(model.configuration, entry.group.id),
      items: entry.items
    }));
  }

  function renderPreviews() {
    elements.previewList.innerHTML = model.previews.map(({ preview }) => `
      <article class="email-preview">
        <h3>${escapeHtml(preview.subject)}</h3>
        <div class="email-preview-meta">
          <span><strong>Para:</strong> ${escapeHtml(preview.to.map((entry) => entry.name).join(", ") || "Ninguno")}</span>
          <span><strong>CC:</strong> ${escapeHtml(preview.cc.map((entry) => entry.name).join(", ") || "Ninguno")}</span>
          <span><strong>BCC:</strong> ${escapeHtml(preview.bcc.map((entry) => entry.name).join(", ") || "Ninguno")}</span>
        </div>
        <table class="email-preview-products"><thead><tr><th>Producto</th><th>Cantidad</th><th>Unidad</th></tr></thead><tbody>
          ${preview.rows.map((row) => `<tr><td>${escapeHtml(row.product)}</td><td>${escapeHtml(row.quantity)}</td><td>${escapeHtml(row.unit)}</td></tr>`).join("")}
        </tbody></table>
        ${preview.customNote ? `<p><strong>Observacion:</strong> ${escapeHtml(preview.customNote)}</p>` : ""}
      </article>
    `).join("");
  }

  async function sendAll() {
    if (model.sending || !model.previews.length) return;
    const duplicates = new Set(model.previews.filter(({ groupId, sendResult }) => !sendResult && model.sends.some((send) =>
      send.status === "sent"
      && Number(send.requisition_revision) === Number(model.requisition.revisionNumber)
      && (send.distribution_group_id || null) === groupId
    )));
    if (duplicates.size && !window.confirm("Esta revisión ya se envió a uno de los grupos. ¿Desea reenviarla y guardar un nuevo registro?")) return;
    if (!acquireEmailSendLock(model)) return;
    let activeEntry = null;
    elements.validationList.classList.remove("visible");
    elements.backButton.disabled = true;
    elements.sendButton.disabled = true;
    elements.sendButton.textContent = "Enviando correo…";
    try {
      const refreshed = await options.refreshRequisition(model.requisition.id);
      const previewIsStale = Number(refreshed.revisionNumber) !== Number(model.requisition.revisionNumber)
        || refreshed.requisitionNumber !== model.requisition.requisitionNumber
        || refreshed.status !== model.requisition.status;
      model.requisition = enrichRequisition(refreshed, options.getCatalog());
      if (["draft", "review", "voided", "rejected"].includes(refreshed.status)) {
        model.previews = [];
        showComposeStep();
        return showErrors([unsendableStatusMessage(refreshed.status)]);
      }
      if (previewIsStale) {
        model.previews = [];
        showComposeStep();
        return showErrors([emailErrorMessage("revision_changed")]);
      }
      for (const entry of model.previews) {
        if (entry.sendResult) continue;
        activeEntry = entry;
        const configuredIds = new Set(entry.selection.recipients.map((recipient) => recipient.id));
        entry.sendResult = await sendRequisitionEmail({
          requisitionId: model.requisition.id,
          distributionGroupId: entry.groupId,
          recipientIds: entry.recipients.map((recipient) => recipient.id).filter((id) => id && configuredIds.has(id)),
          recipientSelections: entry.recipients
            .filter((recipient) => recipient.id && configuredIds.has(recipient.id))
            .map((recipient) => ({ id: recipient.id, deliveryType: recipient.deliveryType })),
          itemIds: entry.requisition.items.map((item) => item.id),
          externalRecipients: entry.externalRecipients,
          customNote: normalizeCustomNote(elements.customNote.value),
          eventName: elements.eventName.value.trim(),
          clientOperationId: model.operationIds.get(entry.key),
          expectedRevision: model.requisition.revisionNumber,
          forceResend: duplicates.has(entry)
        });
      }
      const recipientCount = model.previews.reduce((total, entry) => total + Number(entry.sendResult.recipientCount || 0), 0);
      options.toast(`El proveedor aceptó el correo para ${recipientCount} destinatario(s).`);
      closeDialog();
    } catch (error) {
      if (activeEntry && canRetryRejectedEmail(error?.code)) {
        model.operationIds.set(activeEntry.key, makeClientOperationId());
      }
      const sentCount = model.previews.filter((entry) => entry.sendResult).length;
      let message = friendlyError(error, "No se pudo enviar el correo.");
      if (["revision_changed", "requisition_not_sendable"].includes(error?.code)) {
        try {
          const refreshed = await options.refreshRequisition(model.requisition.id);
          model.requisition = enrichRequisition(refreshed, options.getCatalog());
          if (["draft", "review", "voided", "rejected"].includes(refreshed.status)) {
            message = unsendableStatusMessage(refreshed.status);
          }
        } catch (refreshError) {
          console.error("No se pudo refrescar el pedido después del rechazo del correo.", refreshError);
        }
        model.previews = [];
        showComposeStep();
      }
      showErrors(sentCount ? [`Correos confirmados: ${sentCount}.`, message] : [message]);
      if (activeEntry) {
        try {
          model.sends = await loadEmailSendHistory(model.requisition.id);
          renderHistory();
        } catch (historyError) {
          console.warn("No se pudo actualizar el historial de correo.", historyError);
        }
      }
    } finally {
      releaseEmailSendLock(model);
      elements.backButton.disabled = false;
      elements.sendButton.disabled = false;
      elements.sendButton.textContent = model.previews.length > 1 ? "Enviar correos" : "Enviar correo";
    }
  }

  function showComposeStep() {
    elements.composeStep.hidden = false;
    elements.previewStep.hidden = true;
    elements.backButton.hidden = true;
    elements.previewButton.hidden = false;
    elements.sendButton.hidden = true;
  }

  function renderOrderSummary() {
    const req = model.requisition;
    elements.dialogTitle.textContent = req.requisitionNumber;
    elements.orderSummary.innerHTML = [
      ["Origen", departmentName(req.departmentId)],
      ["Destino operativo", departmentName(req.destinationDepartmentId)],
      ["Solicitado por", req.requestedByName || req.requestedBy],
      ["Fecha requerida", formatDate(req.requiredAt)],
      ["Prioridad", priorityLabel(req.priority)]
    ].map(([label, value]) => `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value || "No indicado")}</strong></div>`).join("");
  }

  function renderHistory() {
    if (!model.sends.length) {
      elements.sendHistory.innerHTML = "";
      return;
    }
    elements.sendHistory.innerHTML = `<h3>Distribuciones</h3>${model.sends.slice(0, 10).map((send) => `
      <div class="email-admin-row"><span><strong>${escapeHtml(send.distribution_group_name_snapshot || "Personalizado")}</strong><small>${escapeHtml(formatDate(send.sent_at || send.created_at))} · ${escapeHtml(statusLabel(send.status))}</small></span><span>${send.requisition_email_send_recipients?.length || 0} destinatarios</span></div>
    `).join("")}`;
  }

  async function renderAdmin() {
    const context = options.getContext();
    if (!canManageEmailDistribution(context)) return;
    elements.adminRoot.innerHTML = '<p class="hint">Cargando configuracion...</p>';
    try {
      model.configuration = await loadEmailConfiguration(context.organizationId, { activeOnly: false });
      elements.adminRoot.innerHTML = adminMarkup(context, model.configuration);
      renderAdminGroupMembers();
    } catch (error) {
      elements.adminRoot.textContent = friendlyError(error, "No se pudo cargar la configuracion de correo.");
    }
  }

  async function handleAdminSubmit(event) {
    event.preventDefault();
    const context = options.getContext();
    const form = event.target;
    const submitButton = form.querySelector('button[type="submit"]');
    model.adminNotice = null;
    setAdminFormStatus(form, "Guardando...");
    if (submitButton) submitButton.disabled = true;
    try {
      if (form.id === "emailSettingsForm") {
        await saveEmailSettings(context.organizationId, {
          enabled: getNamedFormControl(form, "enabled").checked,
          allowExternal: getNamedFormControl(form, "allowExternal").checked,
          maxRecipients: getNamedFormControl(form, "maxRecipients").value
        });
        options.toast("Configuracion de correo guardada.");
      }
      if (form.id === "emailRecipientForm") {
        await saveEmailRecipient(context.organizationId, context.userId, {
          id: getNamedFormControl(form, "id").value,
          name: getNamedFormControl(form, "name").value,
          departmentLabel: getNamedFormControl(form, "departmentLabel").value,
          email: getNamedFormControl(form, "email").value,
          recipientType: getNamedFormControl(form, "recipientType").value,
          active: getNamedFormControl(form, "active").checked
        });
        model.adminNotice = {
          formId: form.id,
          message: "Destinatario guardado correctamente.",
          type: "success"
        };
        options.toast("Destinatario guardado.");
      }
      if (form.id === "emailGroupForm") {
        await saveDistributionGroup(context.organizationId, context.userId, {
          id: getNamedFormControl(form, "id").value,
          name: getNamedFormControl(form, "name").value,
          code: getNamedFormControl(form, "code").value,
          description: getNamedFormControl(form, "description").value,
          active: getNamedFormControl(form, "active").checked
        });
        options.toast("Grupo guardado.");
      }
      if (form.id === "emailRuleForm") {
        await saveDistributionRule(context.organizationId, context.userId, {
          name: getNamedFormControl(form, "name").value,
          ruleType: getNamedFormControl(form, "ruleType").value,
          matchValue: getNamedFormControl(form, "matchValue").value,
          groupId: getNamedFormControl(form, "groupId").value,
          priority: getNamedFormControl(form, "priority").value,
          active: true
        });
        options.toast("Regla guardada.");
      }
      if (form.id === "emailGroupMembersForm") {
        const groupId = getNamedFormControl(form, "groupId").value;
        const desired = [...form.querySelectorAll("[data-admin-recipient]")]
          .filter((row) => row.querySelector('[name="included"]').checked)
          .map((row, index) => ({
            recipientId: row.dataset.adminRecipient,
            deliveryType: row.querySelector('[name="deliveryType"]').value,
            defaultSelected: row.querySelector('[name="defaultSelected"]').checked,
            required: row.querySelector('[name="required"]').checked,
            sortOrder: (index + 1) * 10
          }));
        const current = model.configuration.groupRecipients.filter((entry) => entry.group_id === groupId);
        await saveGroupRecipients(context.organizationId, groupId, desired, current);
        options.toast("Miembros del grupo guardados.");
      }
      await renderAdmin();
    } catch (error) {
      const message = adminSaveError(error);
      setAdminFormStatus(form, message, "error");
      options.toast(message);
    } finally {
      if (submitButton?.isConnected) submitButton.disabled = false;
    }
  }

  async function handleAdminClick(event) {
    const context = options.getContext();
    const editRecipient = event.target.closest("[data-edit-email-recipient]");
    const editGroup = event.target.closest("[data-edit-email-group]");
    const toggleRecipient = event.target.closest("[data-toggle-email-recipient]");
    const toggleRule = event.target.closest("[data-toggle-email-rule]");
    if (editRecipient) {
      const recipient = model.configuration.recipients.find((entry) => entry.id === editRecipient.dataset.editEmailRecipient);
      populateRecipientForm(recipient);
      return;
    }
    if (editGroup) {
      const group = model.configuration.groups.find((entry) => entry.id === editGroup.dataset.editEmailGroup);
      populateGroupForm(group);
      return;
    }
    try {
      if (toggleRecipient) {
        const recipient = model.configuration.recipients.find((entry) => entry.id === toggleRecipient.dataset.toggleEmailRecipient);
        await saveEmailRecipient(context.organizationId, context.userId, {
          id: recipient.id,
          name: recipient.name,
          departmentLabel: recipient.department_label,
          email: recipient.email,
          recipientType: recipient.recipient_type,
          active: !recipient.active,
          createdBy: recipient.created_by
        });
        await renderAdmin();
      }
      if (toggleRule) {
        const rule = model.configuration.rules.find((entry) => entry.id === toggleRule.dataset.toggleEmailRule);
        await saveDistributionRule(context.organizationId, context.userId, {
          id: rule.id,
          name: rule.name,
          ruleType: rule.rule_type,
          matchValue: rule.match_value,
          groupId: rule.group_id,
          priority: rule.priority,
          active: !rule.active,
          createdBy: rule.created_by
        });
        await renderAdmin();
      }
    } catch (error) {
      options.toast(friendlyError(error, "No se pudo actualizar el registro."));
    }
  }

  function handleAdminChange(event) {
    if (event.target.id === "emailAdminGroupSelect") renderAdminGroupMembers();
  }

  function renderAdminGroupMembers() {
    const form = elements.adminRoot.querySelector("#emailGroupMembersForm");
    if (!form) return;
    const groupId = elements.adminRoot.querySelector("#emailAdminGroupSelect")?.value;
    getNamedFormControl(form, "groupId").value = groupId || "";
    const links = model.configuration.groupRecipients.filter((entry) => entry.group_id === groupId);
    form.querySelector("[data-group-member-list]").innerHTML = model.configuration.recipients
      .filter((entry) => entry.active)
      .map((recipient) => {
        const link = links.find((entry) => entry.recipient_id === recipient.id);
        return `<div class="email-admin-row" data-admin-recipient="${escapeHtml(recipient.id)}">
          <label><input name="included" type="checkbox" ${link ? "checked" : ""} /> <span><strong>${escapeHtml(recipient.name)}</strong><small>${escapeHtml(recipient.email)}</small></span></label>
          <select name="deliveryType" aria-label="Entrega"><option value="to" ${link?.delivery_type === "to" ? "selected" : ""}>TO</option><option value="cc" ${link?.delivery_type === "cc" ? "selected" : ""}>CC</option><option value="bcc" ${link?.delivery_type === "bcc" ? "selected" : ""}>BCC</option></select>
          <label><input name="defaultSelected" type="checkbox" ${link?.default_selected !== false ? "checked" : ""} /> Predeterminado</label>
          <label><input name="required" type="checkbox" ${link?.required ? "checked" : ""} /> Requerido</label>
        </div>`;
      }).join("") || '<p class="hint">Configure destinatarios antes de asignar miembros.</p>';
  }

  function populateRecipientForm(recipient) {
    const form = elements.adminRoot.querySelector("#emailRecipientForm");
    if (!form || !recipient) return;
    getNamedFormControl(form, "id").value = recipient.id;
    getNamedFormControl(form, "name").value = recipient.name;
    getNamedFormControl(form, "departmentLabel").value = recipient.department_label;
    getNamedFormControl(form, "email").value = recipient.email;
    getNamedFormControl(form, "recipientType").value = recipient.recipient_type;
    getNamedFormControl(form, "active").checked = recipient.active;
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function populateGroupForm(group) {
    const form = elements.adminRoot.querySelector("#emailGroupForm");
    if (!form || !group) return;
    getNamedFormControl(form, "id").value = group.id;
    getNamedFormControl(form, "name").value = group.name;
    getNamedFormControl(form, "code").value = group.code;
    getNamedFormControl(form, "description").value = group.description;
    getNamedFormControl(form, "active").checked = group.active;
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function adminMarkup(context, configuration) {
    const canRecipients = hasEmailPermission(context, EMAIL_PERMISSIONS.manageRecipients);
    const canGroups = hasEmailPermission(context, EMAIL_PERMISSIONS.manageGroups);
    const settings = configuration.settings;
    return `
      ${canRecipients ? `<form class="settings-card" id="emailSettingsForm"><h3>Estado del modulo</h3>
        <label class="check-row"><input name="enabled" type="checkbox" ${settings.enabled ? "checked" : ""} /><span>Activar envio por correo</span></label>
        <label class="check-row"><input name="allowExternal" type="checkbox" ${settings.allow_external ? "checked" : ""} /><span>Permitir correos externos autorizados</span></label>
        <label>Maximo de destinatarios<input name="maxRecipients" type="number" min="1" max="50" value="${Number(settings.max_recipients) || 25}" /></label>
        <button type="submit">Guardar configuracion</button>
      </form>` : ""}
      ${canRecipients ? `<form class="settings-card" id="emailRecipientForm"><h3>Destinatarios</h3>
        <input name="id" type="hidden" />
        <div class="form-grid"><label>Nombre<input name="name" required maxlength="120" /></label><label>Departamento o funcion<input name="departmentLabel" maxlength="120" /></label><label>Correo<input name="email" type="email" required maxlength="254" /></label><label>Tipo<select name="recipientType">${recipientTypeOptions()}</select></label></div>
        <label class="check-row"><input name="active" type="checkbox" checked /><span>Activo</span></label>
        <button type="submit">Guardar destinatario</button>
        ${adminNoticeMarkup("emailRecipientForm")}
        <div class="email-admin-list">${configuration.recipients.map((recipient) => `<div class="email-admin-row"><span><strong>${escapeHtml(recipient.name)}</strong><small>${escapeHtml(recipient.email)} · ${escapeHtml(recipientRoleLabel(recipient.recipient_type))}</small></span><div class="card-actions"><button class="secondary" data-edit-email-recipient="${escapeHtml(recipient.id)}" type="button">Editar</button><button class="${recipient.active ? "danger" : "secondary"}" data-toggle-email-recipient="${escapeHtml(recipient.id)}" type="button">${recipient.active ? "Desactivar" : "Activar"}</button></div></div>`).join("") || '<p class="hint">No hay destinatarios configurados.</p>'}</div>
      </form>` : ""}
      ${canGroups ? `<form class="settings-card" id="emailGroupForm"><h3>Grupos</h3><input name="id" type="hidden" /><div class="form-grid"><label>Nombre<input name="name" required maxlength="120" /></label><label>Codigo<input name="code" required maxlength="40" pattern="[A-Z0-9_-]+" /></label><label>Descripcion<input name="description" maxlength="500" /></label></div><label class="check-row"><input name="active" type="checkbox" checked /><span>Activo</span></label><button type="submit">Guardar grupo</button><div class="email-admin-list">${configuration.groups.map((group) => `<div class="email-admin-row"><span><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(group.code)} · ${group.active ? "Activo" : "Inactivo"}</small></span><button class="secondary" data-edit-email-group="${escapeHtml(group.id)}" type="button">Editar</button></div>`).join("")}</div></form>
      <section class="settings-card"><h3>Miembros por grupo</h3><label>Grupo<select id="emailAdminGroupSelect">${configuration.groups.filter((group) => group.active).map((group) => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`).join("")}</select></label><form id="emailGroupMembersForm" class="email-admin-group-editor"><input name="groupId" type="hidden" /><div data-group-member-list></div><button type="submit">Guardar miembros</button></form></section>
      <form class="settings-card" id="emailRuleForm"><h3>Reglas</h3><div class="form-grid"><label>Nombre<input name="name" required maxlength="120" /></label><label>Tipo<select name="ruleType"><option value="category">Categoria</option><option value="explicit_event">Evento explicito</option><option value="custom">Personalizada</option></select></label><label>Coincidencia<input name="matchValue" maxlength="160" /></label><label>Grupo<select name="groupId">${configuration.groups.filter((group) => group.active).map((group) => `<option value="${escapeHtml(group.id)}">${escapeHtml(group.name)}</option>`).join("")}</select></label><label>Prioridad<input name="priority" type="number" min="0" max="10000" value="100" /></label></div><button type="submit">Agregar regla</button><div class="email-admin-list">${configuration.rules.map((rule) => `<div class="email-admin-row"><span><strong>${escapeHtml(rule.name)}</strong><small>${escapeHtml(rule.rule_type)} · ${escapeHtml(rule.match_value)}</small></span><button class="${rule.active ? "danger" : "secondary"}" data-toggle-email-rule="${escapeHtml(rule.id)}" type="button">${rule.active ? "Desactivar" : "Activar"}</button></div>`).join("")}</div></form>` : ""}`;
  }

  function adminNoticeMarkup(formId) {
    const notice = model.adminNotice?.formId === formId ? model.adminNotice : null;
    const type = notice?.type === "error" ? " error" : notice ? " success" : "";
    return `<p class="admin-form-status${type}" data-admin-form-status role="status" aria-live="polite">${escapeHtml(notice?.message || "")}</p>`;
  }

  function showErrors(errors) {
    elements.validationList.innerHTML = [...new Set(errors)].map((message) => `<p>${escapeHtml(message)}</p>`).join("");
    elements.validationList.classList.add("visible");
  }

  function selectedMixedMode() {
    return elements.mixedOptions.querySelector('input[name="emailMixedMode"]:checked')?.value || "full";
  }

  function departmentName(id) {
    return options.getDepartments().find((entry) => entry.id === id)?.name || "No indicado";
  }

  function formatDate(value) {
    if (!value) return "No indicada";
    const parts = options.formatDate(value);
    return `${parts.date} ${parts.time}`;
  }
}

export function acquireEmailSendLock(model) {
  if (model?.sending) return false;
  model.sending = true;
  return true;
}

export function releaseEmailSendLock(model) {
  if (model) model.sending = false;
}

function canOfferEmail(context, requisition) {
  return Boolean(
    hasEmailPermission(context, EMAIL_PERMISSIONS.send)
    && requisition?.id
    && !["draft", "review", "voided", "rejected"].includes(requisition.status)
  );
}

function enrichRequisition(requisition, catalog) {
  const products = catalog || [];
  return {
    ...requisition,
    items: dedupeRequisitionItemsById(requisition.items || []).map((item) => {
      const product = products.find((entry) =>
        (item.productId && entry.id === item.productId) || (item.productCode && entry.code === item.productCode)
      );
      return { ...item, category: product?.category || "" };
    })
  };
}

function collectElements() {
  return {
    emailButton: document.querySelector("#emailButton"),
    dialog: document.querySelector("#emailDistributionDialog"),
    dialogTitle: document.querySelector("#emailDialogTitle"),
    closeButton: document.querySelector("#emailCloseButton"),
    cancelButton: document.querySelector("#emailCancelButton"),
    backButton: document.querySelector("#emailBackButton"),
    previewButton: document.querySelector("#emailPreviewButton"),
    sendButton: document.querySelector("#emailSendButton"),
    orderSummary: document.querySelector("#emailOrderSummary"),
    featureNotice: document.querySelector("#emailFeatureNotice"),
    composeStep: document.querySelector("#emailComposeStep"),
    previewStep: document.querySelector("#emailPreviewStep"),
    groupSelect: document.querySelector("#emailDistributionGroup"),
    mixedOptions: document.querySelector("#emailMixedOptions"),
    recipientList: document.querySelector("#emailRecipientList"),
    recipientCount: document.querySelector("#emailRecipientCount"),
    recipientHint: document.querySelector("#emailRecipientHint"),
    externalBlock: document.querySelector("#emailExternalBlock"),
    externalAddress: document.querySelector("#emailExternalAddress"),
    addExternalButton: document.querySelector("#emailAddExternalButton"),
    externalList: document.querySelector("#emailExternalList"),
    eventLabel: document.querySelector("#emailEventLabel"),
    eventName: document.querySelector("#emailEventName"),
    customNote: document.querySelector("#emailCustomNote"),
    validationList: document.querySelector("#emailValidationList"),
    previewList: document.querySelector("#emailPreviewList"),
    sendHistory: document.querySelector("#emailSendHistory"),
    adminRoot: document.querySelector("#emailAdminRoot")
  };
}

function openDialog(dialog) {
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
}

function closeDialog() {
  const dialog = document.querySelector("#emailDistributionDialog");
  if (typeof dialog.close === "function") dialog.close();
  else dialog.removeAttribute("open");
}

function priorityLabel(value) {
  return { normal: "Normal", urgent: "Urgente", emergency: "Emergencia" }[value] || "Normal";
}

function statusLabel(value) {
  return {
    pending: "Pendiente",
    sending: "Enviando",
    sent: "Correo enviado",
    failed: "Error al enviar",
    delivered: "Entregado",
    bounced: "Rebotado",
    complained: "Queja"
  }[value] || value;
}

function recipientTypeOptions() {
  return ["warehouse", "purchasing", "security", "controller", "costs", "management", "other"]
    .map((type) => `<option value="${type}">${escapeHtml(recipientRoleLabel(type))}</option>`)
    .join("");
}

function friendlyError(error, fallback) {
  const message = String(error?.message || "");
  if (error?.isSafeForUser || ["sync_pending", "requisition_not_found"].includes(error?.code)) return message;
  if (message.includes("Failed to fetch")) return "No hay conexion con el servicio de correo.";
  return fallback;
}

export function adminSaveError(error) {
  const code = String(error?.code || "");
  const message = String(error?.message || "").toLowerCase();
  if (code === "23505" || message.includes("duplicate key")) {
    return "Ese correo ya existe en esta organización. Use Editar para actualizarlo.";
  }
  if (code === "42501" || message.includes("permission denied") || message.includes("row-level security")) {
    return "Su sesión no tiene permiso para administrar destinatarios. Vuelva a iniciar sesión.";
  }
  if (message.includes("failed to fetch")) {
    return "No se pudo conectar con Supabase. Revise la conexión e inténtelo nuevamente.";
  }
  return "No se pudo guardar el destinatario. Revise los datos e inténtelo nuevamente.";
}

function setAdminFormStatus(form, message, type = "") {
  const status = form?.querySelector?.("[data-admin-form-status]");
  if (!status) return;
  status.textContent = message;
  status.classList.toggle("error", type === "error");
  status.classList.toggle("success", type === "success");
}
