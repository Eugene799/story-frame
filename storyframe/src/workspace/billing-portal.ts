/**
 * Navigate to a hosted payment-provider portal in the same tab. The portal URL
 * is created by an async request, so opening a new window after the await can
 * be blocked by popup heuristics. Same-tab navigation is not.
 */
export function navigateToBillingPortal(url: string): void {
  window.location.assign(url);
}
