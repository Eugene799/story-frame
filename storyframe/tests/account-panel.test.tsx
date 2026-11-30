// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_DELETE_CONFIRMATION } from "../shared/account-contract";
import { AccountPanel } from "../src/components/AccountPanel";

function jsonResponse(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => payload,
  } as unknown as Response;
}

beforeEach(() => {
  vi.stubGlobal("URL", {
    ...URL,
    createObjectURL: vi.fn(() => "blob:account-export"),
    revokeObjectURL: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AccountPanel", () => {
  it("downloads a portable export without leaving the panel busy", async () => {
    const fetchMock = vi.fn(async () => {
      const response = jsonResponse({});
      Object.defineProperty(response, "blob", {
        value: async () => new Blob(['{"ok":true}'], { type: "application/json" }),
      });
      Object.defineProperty(response, "headers", {
        value: new Headers({ "Content-Disposition": 'attachment; filename="storyframe-account-2026-11-30.json"' }),
      });
      return response;
    });
    vi.stubGlobal("fetch", fetchMock);
    const onBusy = vi.fn();

    render(<AccountPanel getAccessToken={async () => "token"} onDeleted={vi.fn()} onBusyChange={onBusy} />);
    fireEvent.click(screen.getByRole("button", { name: /download my data/i }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/account export is downloading/i);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/account/export",
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
    );
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it("requires the exact phrase before deleting and reports success", async () => {
    const fetchMock = vi.fn(async () => jsonResponse({ ok: true, deleted: true }));
    vi.stubGlobal("fetch", fetchMock);
    const onDeleted = vi.fn();

    render(<AccountPanel getAccessToken={async () => "token"} onDeleted={onDeleted} />);
    fireEvent.click(screen.getByRole("button", { name: /delete my account/i }));

    const confirm = screen.getByRole("button", { name: /permanently delete account/i });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: "delete my account" } });
    expect(confirm).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox"), { target: { value: ACCOUNT_DELETE_CONFIRMATION } });
    await waitFor(() => expect(confirm).toBeEnabled());
    fireEvent.click(confirm);

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/account/delete",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ confirmation: ACCOUNT_DELETE_CONFIRMATION }),
      }),
    );
  });
});
