/**
 * Payment QR payloads (core-ports 5.3): Czech QR Platba (SPAYD) for CZK, EPC QR for EUR, the
 * rule D12 picker, and deterministic SVG output.
 */
export type { PaymentQrPayload, QrSource } from "./document";
export { forDocument } from "./document";
export { epc } from "./epc";
export { isValidIban } from "./fields";
export { spayd } from "./spayd";
export { toSvg } from "./svg";
