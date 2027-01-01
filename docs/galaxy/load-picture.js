export const FIREFOX = navigator.userAgent.includes('Firefox');

/* Firefox decodes createImageBitmap's blobs on the main thread, even for a worker, which blocks it for 90 ms at 2048 px */
export async function loadPicture(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(url + ' ' + res.status);
  if (!FIREFOX || !('ImageDecoder' in globalThis)) return createImageBitmap(await res.blob());
  const decoder = new ImageDecoder({ data: await res.arrayBuffer(), type: 'image/webp' });
  let image = null;
  try {
    ({ image } = await decoder.decode());
    return await createImageBitmap(image);
  } finally {
    image?.close();
    decoder.close();
  }
}
