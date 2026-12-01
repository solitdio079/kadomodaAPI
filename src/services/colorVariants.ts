import { z } from 'zod';
const nameKey = (v: string) => v.toLocaleLowerCase('tr-TR');
export const colorVariantsSchema = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  color: z.string().trim().min(1).max(100),
  images: z.array(z.string().min(1).max(2048)).max(30).optional(),
  sharedStock: z.number().int().min(0).max(1000000).optional(),
  sizes: z.array(z.object({ size: z.string().trim().min(1).max(20), quantity: z.number().int().min(0).max(1000000) }).strict()).min(1).max(20)
    .refine(rows => new Set(rows.map(r => nameKey(r.size))).size === rows.length, 'Bedenler tekrarlanamaz.'),
}).strict().refine(v => v.sharedStock === undefined || v.sizes.every(s => s.quantity === 0), 'Paylaşılan stok ile beden stokları birlikte kullanılamaz.')).min(1).max(30).refine(rows => new Set(rows.map(r => r.id)).size === rows.length && new Set(rows.map(r => nameKey(r.color))).size === rows.length, 'Renkler tekrarlanamaz.');
export type ColorVariant = z.infer<typeof colorVariantsSchema>[number];
export function readColorVariants(value: unknown): ColorVariant[] {
  if (value == null || (Array.isArray(value) && value.length === 0)) return [];
  return colorVariantsSchema.parse(value);
}
export function variantSummary(variants: ColorVariant[]) {
  return { total_qty: variants.reduce((sum, v) => sum + (v.sharedStock ?? v.sizes.reduce((n, s) => n + s.quantity, 0)), 0),
    sizes: [...new Set(variants.flatMap(v => v.sizes.map(s => s.size)))], variant: variants.map(v => v.color).join(', ') };
}
