import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { toast } from "./dialogs";

// Los alert() del navegador se ven como "JavaScript - localhost": los pasamos a avisos propios
window.alert = (msg?: any) => {
  const t = String(msg ?? "");
  toast(t, /error|no se pudo|fall|inválid|⚠/i.test(t) ? "error" : "info");
};

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
