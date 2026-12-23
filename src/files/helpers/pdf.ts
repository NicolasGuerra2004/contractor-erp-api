export function hasPdfSignature(bytes: Buffer) {
  return (
    bytes.subarray(0, 5).toString('ascii') === '%PDF-' &&
    bytes.subarray(-2048).includes('%%EOF')
  );
}
