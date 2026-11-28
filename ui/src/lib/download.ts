/** A one-off download from a blob; the object URL is released after the click. */
export function download(filename: string, data: Uint8Array | string, type: string): void {
  // `new Uint8Array(data)` copies into an ArrayBuffer-backed view, which BlobPart accepts.
  const bytes = typeof data === 'string' ? data : new Uint8Array(data);
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
