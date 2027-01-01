import { setTimeout as wait } from 'node:timers/promises';
import type { Journal, Submission } from './journal.ts';

export interface PrivateDelivery {
  maxGapMs: number;
  authorizedForBoundRecipient(): boolean;
  uploadImage(png: Uint8Array, options: {
    file_type: 1; srv_send_msg: false; signal?: AbortSignal; stillCurrent?: () => boolean;
  }): Promise<{ file_info: string }>;
  postMessage(message: { msg_type: 7; media: { file_info: string } }, stillCurrent: () => boolean,
              signal?: AbortSignal): Promise<Submission>;
}

interface DeliveryWindow {
  signal: AbortSignal;
  canSend(): boolean;
  nextUploadAt: number;
}

export async function submitNext(journal: Journal, day: string, delivery: PrivateDelivery, window: DeliveryWindow):
  Promise<'accepted' | 'empty' | 'stopped'> {
  if (window.signal.aborted || !window.canSend()) return 'stopped';
  const image = journal.nextImage(day, Date.now(), delivery.maxGapMs);
  if (!image) return 'empty';
  const remaining = image.validUntil - Date.now();
  if (remaining <= 0) return 'stopped';
  const signal = AbortSignal.any([
    window.signal, AbortSignal.timeout(Math.min(remaining, 2 ** 31 - 1)),
  ]);
  const stillCurrent = () => !signal.aborted && Date.now() < image.validUntil && window.canSend();
  const throttle = Math.ceil(window.nextUploadAt - performance.now());
  if (throttle > 0) await wait(throttle, undefined, { signal }).catch(() => {});
  if (!stillCurrent()) return 'stopped';

  let fileInfo: string;
  try {
    const upload = await delivery.uploadImage(image.png, { file_type: 1, srv_send_msg: false, signal, stillCurrent });
    if (!upload.file_info?.trim()) throw new Error('Missing media reference');
    fileInfo = upload.file_info;
  } catch {
    journal.recordUpload(image.task, Date.now(), 'upload-failed');
    return 'stopped';
  }

  const now = Date.now();
  const enabled = stillCurrent();
  journal.recordUpload(image.task, now, enabled ? null : 'disabled');
  if (!enabled || !journal.beginSubmission(day, image.task, now, delivery.maxGapMs)) return 'stopped';

  let result: Submission = 'unknown';
  try {
    if (stillCurrent()) result = await delivery.postMessage({ msg_type: 7, media: { file_info: fileInfo } }, stillCurrent, signal);
  } catch {
    result = 'unknown';
  }
  journal.recordResult(image.task, result, Date.now());
  return result === 'accepted' ? 'accepted' : 'stopped';
}
