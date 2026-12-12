import { HttpError } from "./validation.ts";

/**
 * Envío seguro de requisiciones.
 * No expone secretos, cuerpos devueltos por Resend ni direcciones de destinatarios.
 * El código de error permite guiar al administrador sin diagnosticar falsamente.
 */
export class ResendEmailProvider {
  private apiKey = String(Deno.env.get("RESEND_API_KEY") || "");
  private from = String(Deno.env.get("REQUISITION_EMAIL_FROM") || "");
  private replyTo = String(Deno.env.get("REQUISITION_EMAIL_REPLY_TO") || "");

  configured() {
    return Boolean(this.apiKey && this.from);
  }

  async sendEmail(message: { to: string[]; cc: string[]; bcc: string[]; subject: string; html: string; idempotencyKey: string }) {
    if (!this.configured()) {
      throw new HttpError(503, "provider_not_configured", "El administrador debe configurar el remitente del servicio de correo.");
    }
    const payload: Record<string, unknown> = {
      from: this.from, to: message.to, subject: message.subject, html: message.html
    };
    if (message.cc.length) payload.cc = message.cc;
    if (message.bcc.length) payload.bcc = message.bcc;
    if (this.replyTo) payload.reply_to = this.replyTo;

    let response: Response;
    try {
      response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": message.idempotencyKey
        },
        body: JSON.stringify(payload)
      });
    } catch {
      // El resultado puede ser incierto; no reintentar automáticamente con un ID distinto.
      throw new HttpError(503, "provider_transport_uncertain", "No se pudo confirmar el envío. Revise el historial del proveedor antes de volver a intentar.");
    }

    if (!response.ok) {
      let providerMessage = "";
      try {
        const data = await response.json();
        providerMessage = String(data?.message || data?.error || "").toLowerCase();
      } catch {
        // Un error HTML no debe filtrarse al usuario final.
      }
      if (response.status === 403 && /testing emails|testing address|resend\.dev|test emails/.test(providerMessage)) {
        throw new HttpError(503, "provider_testing_only", "El proveedor está en modo de prueba. Verifique un dominio de envío para enviar a otros destinatarios.");
      }
      if (response.status === 403 && /not verified|unverified domain|domain verification/.test(providerMessage)) {
        throw new HttpError(503, "sender_domain_unverified", "El dominio del remitente no está verificado en el proveedor de correo.");
      }
      if (response.status === 403) {
        throw new HttpError(503, "provider_403", "El proveedor rechazó el envío (403). Revise la verificación del remitente y los permisos de la cuenta.");
      }
      if (response.status === 401) {
        throw new HttpError(503, "provider_auth_invalid", "La credencial del proveedor de correo no es válida o ya no está activa.");
      }
      if (response.status === 429) {
        throw new HttpError(429, "provider_rate_limit", "El proveedor limitó temporalmente los envíos. Revise la cuota y vuelva a intentar más tarde.");
      }
      throw new HttpError(502, `provider_${response.status}`, "El proveedor no aceptó el correo. Consulte el registro de envíos.");
    }

    let data: { id?: string } = {};
    try {
      data = await response.json();
    } catch {
      throw new HttpError(502, "provider_acceptance_uncertain", "El proveedor respondió, pero no confirmó el identificador del mensaje. Revise el historial antes de reenviar.");
    }
    if (!data?.id) {
      throw new HttpError(502, "provider_acceptance_uncertain", "El proveedor no confirmó el identificador del mensaje. Revise el historial antes de reenviar.");
    }
    return { messageId: String(data.id) };
  }
}
