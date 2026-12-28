import { customFieldKeySchema } from '@mailora/shared';

/** A merge-tag key suggested from the label: "Company name" → company_name. */
export function suggestKey(label: string): string {
  const key = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+|_+$/g, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  return key;
}

/** The same, made unique among `taken` and never one that every contact already has. */
export function freeKey(label: string, taken: readonly string[]): string {
  const base = suggestKey(label) || 'field';
  const free = (k: string) => !taken.includes(k) && customFieldKeySchema.safeParse(k).success;
  if (free(base)) return base;
  let n = 2;
  while (!free(`${base.slice(0, 36)}_${n}`)) n += 1;
  return `${base.slice(0, 36)}_${n}`;
}
