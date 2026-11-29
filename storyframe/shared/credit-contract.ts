/** Phase 14 remainder: customer and promotional credits kept separate from spend. */

export interface ProjectCreditSummary {
  projectId: string;
  currency: "USD";
  customerCreditUsd: number;
  customerPendingUsd: number;
  promotionalCreditUsd: number;
  providerCreditUnits: number;
  adjustmentUsd: number;
  unreconciledEvents: number;
  reconciledEvents: number;
}

export interface ProjectCreditResponse {
  ok: true;
  credits: ProjectCreditSummary;
}
