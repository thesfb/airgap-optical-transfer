/// <reference types="vite/client" />

declare module "zxing-wasm/reader/zxing_reader.wasm?url" {
  const url: string;
  export default url;
}

declare module "@raptorqr/raptorq-wasm/wasm/raptorqr_raptorq_wasm_bg.wasm?url" {
  const url: string;
  export default url;
}
