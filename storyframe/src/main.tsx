import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { LandingPage } from "./components/LandingPage";
import { resolveEntryView } from "./entry-route";
import "./styles.css";

const container = document.getElementById("root");
if (!container) throw new Error("Root element not found");

// `/app` is the signed-in workspace. The root is a public landing page so the
// app can be reviewed, linked, and crawled without exposing a session screen.
// `/privacy` and `/terms` are rendered by the server before this client boots.
const inWorkspace = resolveEntryView(window.location) === "workspace";

createRoot(container).render(
  <StrictMode>{inWorkspace ? <App /> : <LandingPage />}</StrictMode>,
);
