import "./styles.css";
import "./raptorq-web.js";
import { SenderView } from "./sender.js";
import { ReceiverView } from "./receiver.js";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Application root not found");

const route = window.location.pathname.endsWith("/receive") || window.location.pathname.endsWith("/receive/")
  ? "receive"
  : "send";

app.innerHTML = `
  <main class="shell">
    <header class="topbar">
      <div>
        <p class="eyebrow">Optical transfer lab · Phase 4</p>
        <h1>Light is the cable.</h1>
        <p class="lede">Move a file across an air gap with nothing but a display and a camera. No pairing. No radio. No hidden path.</p>
      </div>
      <nav class="nav" aria-label="Transfer mode">
        <a href="/send/">Send</a>
        <a href="/receive/">Receive</a>
      </nav>
    </header>
    <div id="view"></div>
  </main>`;

const view = document.querySelector<HTMLDivElement>("#view");
if (!view) throw new Error("View root not found");
if (route === "send") new SenderView(view).mount();
else new ReceiverView(view).mount();
