import raptorQWasmUrl from "@raptorqr/raptorq-wasm/wasm/raptorqr_raptorq_wasm_bg.wasm?url";
import { setBrowserWasmUrlProvider } from "../transport/raptorq.js";

setBrowserWasmUrlProvider(async () => raptorQWasmUrl);
