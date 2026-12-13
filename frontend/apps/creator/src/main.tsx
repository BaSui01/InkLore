import React from "react";
import ReactDOM from "react-dom/client";
import { CreatorApp } from "./App";
import "./styles.css";

const BRAND_SERIF_FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@500;600;700&display=swap";

function ensureBrandSerifStylesheet(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById("inklore-brand-serif-font")) return;
  const link = document.createElement("link");
  link.id = "inklore-brand-serif-font";
  link.rel = "stylesheet";
  link.href = BRAND_SERIF_FONT_HREF;
  document.head.appendChild(link);
}

ensureBrandSerifStylesheet();

const rootElement = document.getElementById("root");
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <CreatorApp />
    </React.StrictMode>
  );
}
