import type { Journal, Submission } from './journal.ts';

export interface PrivateDelivery {
  maxGapMs: number;
  authorizedForBoundRecipient(): boolean;
  uploadImage(png: Uint8Array, options: { file_type: 1; srv_send_msg: false }): Promise<{ file_info: string }>;
  postMessage(message: { msg_type: 7; media: { file_info: string } }, stillCurrent: () => boolean): Promise<Submission>;
}

export async function submitNext(journal: Journal, day: string, delivery: PrivateDelivery,
                                 canSend: () => boolean): Promise<void> {
  if (!canSend()) return;
  const image = journal.nextImage(day, Date.now(), delivery.maxGapMs);
  if (!image) return;

  let fileInfo: string;
  try {
    const upload = await delivery.uploadImage(image.png, { file_type: 1, srv_send_msg: false });
    if (!upload.file_info?.trim()) throw new Error('Missing media reference');
    fileInfo = upload.file_info;
  } catch {
    journal.recordUpload(image.task, Date.now(), 'upload-failed');
    return;
  }

  const now = Date.now();
  const enabled = canSend();
  journal.recordUpload(image.task, now, enabled ? null : 'disabled');
  if (!enabled || !journal.beginSubmission(day, image.task, now, delivery.maxGapMs)) return;

  let result: Submission;
  try {
    result = await delivery.postMessage({ msg_type: 7, media: { file_info: fileInfo } },
      () => canSend() && Date.now() <= image.validUntil);
  } catch {
    result = 'unknown';
  }
  journal.recordResult(image.task, result, Date.now());
}
