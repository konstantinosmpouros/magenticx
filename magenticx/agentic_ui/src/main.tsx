import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import App from "./App.tsx";
import RootErrorBoundary from "./error_boundary";
import { initI18n } from "@/shared/lib/i18n";
import "./index.css";

function render() {
  createRoot(document.getElementById("root")!).render(
    <BrowserRouter>
      <RootErrorBoundary>
        <App />
      </RootErrorBoundary>
    </BrowserRouter>,
  );
}

// The interface language loads before the first frame (plan 54), so nothing
// paints in the wrong language or as raw keys. If its catalogues cannot load
// (offline on a cold cache), render anyway: i18next falls back to English.
initI18n().then(render, render);
