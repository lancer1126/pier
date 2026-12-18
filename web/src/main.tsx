import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/index.css";
import App from "./App";
import { HttpWsTransport } from "./transport/httpWsTransport";
import { initializeTheme } from "./state/themeStore";
import { useWorkbenchStore } from "./state/workbenchStore";

initializeTheme();
const transport = new HttpWsTransport();
void useWorkbenchStore.getState().init(transport);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
