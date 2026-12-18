import { type UnavailableReceiptRef, unavailableReceiptRef } from "../transfer/http";

export const newest = "kvitbit.capture-newest-at";
export const lost = "kvitbit.capture-lost-at";
export const prefix = "expense-capture:v1:";

// Unowned legacy paths must never reach the filesystem or uploader.
export const unavailableRef = (key: string): UnavailableReceiptRef => unavailableReceiptRef(key);
