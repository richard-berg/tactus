import { SyntheticAddress, withPreviewMail, type Preview } from './storage.ts';

export { registerDevMail } from './page.ts';
export { createDevMailProvider } from './provider.ts';

/** Check both guards using the API's app connection before opening a listener. */
export async function checkDevMail(
  preview: Preview,
  sender: string,
): Promise<void> {
  SyntheticAddress.parse(sender);
  await withPreviewMail(preview, 'read', () => Promise.resolve());
}
