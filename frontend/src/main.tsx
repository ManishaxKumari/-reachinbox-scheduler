import "@fontsource-variable/manrope"; // self-hosted fonts: no request to Google Fonts
import "@fontsource/caveat/latin-600.css"; // wordmark only: one weight, Latin letters only
import "./index.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing <div id=\"root\">");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
