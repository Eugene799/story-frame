/**
 * Account lifecycle contract shared by the server and the browser.
 *
 * Account deletion is irreversible, so the request must repeat the exact phrase
 * below. A typo or an empty body is refused instead of being guessed at.
 */
export const ACCOUNT_DELETE_CONFIRMATION = "DELETE MY ACCOUNT";

export interface AccountDeleteRequest {
  confirmation: string;
}

export interface AccountDeleteResponse {
  ok: true;
  deleted: true;
}
