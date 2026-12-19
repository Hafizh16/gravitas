/// <reference lib="webworker" />
/** Web Worker entry: wires SimHost to postMessage. All logic lives in host.ts. */
import { SimHost, type ToWorker } from './host';

declare const self: DedicatedWorkerGlobalScope;

const host = new SimHost((msg, transfer) => self.postMessage(msg, transfer));
self.onmessage = (e: MessageEvent<ToWorker>) => host.handle(e.data);
