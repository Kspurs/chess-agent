import type { RequestContext } from "../context/request-context.js";
import type { AuditRepository, AuditRecord } from "../storage/ports.js";

export class AuditService {
  constructor(private readonly repository: AuditRepository) {}

  async record(
    context: RequestContext,
    value: Omit<AuditRecord, "requestId" | "userId" | "occurredAt">
  ): Promise<void> {
    // Audit records intentionally contain identifiers and outcomes only. Awaiting the
    // append makes audited operations fail closed when the durable audit sink is down.
    await this.repository.append({
      ...value,
      requestId: context.requestId,
      userId: context.principal.userId,
      occurredAt: new Date()
    });
  }
}
