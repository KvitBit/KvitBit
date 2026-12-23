import { createContext, useContext } from "react";
import { currentCaptureSession } from "../../platform/capture/capture-session";
import { captureStorage } from "../../platform/capture/capture-storage";
import type { CaptureStorage } from "../../platform/capture/capture-storage-port";
import { removeReceiptBytes, saveReceiptBytes } from "../../platform/capture/receipt-files";
import { makeCaptureQueue } from "./capture-queue";

export const makeDefaultCaptureQueue = (storage: CaptureStorage) =>
  makeCaptureQueue({
    storage,
    saveBytes: saveReceiptBytes,
    removeBytes: removeReceiptBytes,
    session: currentCaptureSession,
  });

export const captureQueue = makeDefaultCaptureQueue(captureStorage);

export type CaptureQueueInstance = typeof captureQueue;

export const CaptureQueueContext = createContext<CaptureQueueInstance>(captureQueue);

export const useCaptureQueue = (): CaptureQueueInstance => useContext(CaptureQueueContext);
