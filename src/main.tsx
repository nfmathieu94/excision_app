import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "@/ui/App";
import "@/index.css";

// Theme and light/dark mode are applied before first paint by the boot script in index.html (vite.config.ts) and
// kept up to date by src/ui/themeStore.ts.

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
