// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LandingPage } from "../src/components/LandingPage";

afterEach(cleanup);

describe("public landing page", () => {
  it("links to the workspace, privacy policy, and terms", () => {
    render(<LandingPage />);
    expect(
      screen.getByRole("heading", { name: /One workspace from the first idea to the final cut/i }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /open workspace/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /^privacy$/i })).toHaveAttribute("href", "/privacy");
    expect(screen.getByRole("link", { name: /^terms$/i })).toHaveAttribute("href", "/terms");
    expect(screen.getByRole("link", { name: /start a project/i })).toHaveAttribute("href", "/app");
  });

  it("describes the production workflow and account controls", () => {
    render(<LandingPage />);
    expect(screen.getByRole("heading", { name: /Four steps\. One saved source of truth/i })).toBeInTheDocument();
    expect(screen.getByText(/Account export and deletion are built in/i)).toBeInTheDocument();
    expect(screen.getByText(/demo-labeled until their credentials are connected/i)).toBeInTheDocument();
  });
});
