import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "../src/App.tsx";
import "../src/index.css";

function isFramed() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

// The homepage already counts the visit when it embeds the demo.
if (import.meta.env.PROD && !isFramed()) {
  const script = document.createElement("script");
  script.type = "module";
  script.src = "/telemetry.js";
  script.dataset.telemetryPage = "/demo";
  document.head.append(script);
}

if (new URLSearchParams(location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

// No provider and no Clerk: `convex/react` is aliased to the fixture stub for
// this build, so the shell mounts straight into the app it would render for a
// signed-in owner. The real entry point is src/main.tsx.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
