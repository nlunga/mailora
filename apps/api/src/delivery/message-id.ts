/** Message ids are compared without the angle brackets the Message-ID header has. */
export function normaliseMessageId(id: string | undefined | null): string | null {
  const bare = (id ?? '').trim().replace(/^<(.*)>$/, '$1');
  return bare.length > 0 && bare.length <= 255 ? bare : null;
}
