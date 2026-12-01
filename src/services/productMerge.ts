import { createHash } from 'node:crypto';
import { Prisma, type Product } from '../generated/prisma/index.js';
import { HttpError } from '../middleware/http.js';
import { colorVariantsSchema, readColorVariants, variantSummary } from './colorVariants.js';
export const productNameKey = (value: string) => value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
export function mergePlan(products: Product[], primaryId?: number) {
  const rows = [...products].sort((a, b) => a.id - b.id);
  if (rows.length < 2 || rows.length > 30) throw new HttpError(400, 'MERGE_SELECTION', 'En az iki ve en fazla 30 ürün seçin.');
  const primary = rows.find(p => p.id === (primaryId ?? rows[0].id));
  if (!primary || rows.some(p => p.mergedIntoId)) throw new HttpError(409, 'MERGE_CHANGED', 'Ürün listesi değişti. Ön izlemeyi yenileyin.');
  const incompatible = rows.some(p => productNameKey(p.name) !== productNameKey(primary.name) || !new Prisma.Decimal(p.price).equals(primary.price) || p.categoryId !== primary.categoryId || p.campaignId !== primary.campaignId || p.isDemo !== primary.isDemo);
  if (incompatible) throw new HttpError(409, 'MERGE_CONFLICT', 'Ad, fiyat, kategori ve kampanya aynı olmalıdır.');
  const colors = colorVariantsSchema.safeParse(rows.flatMap(p => {
    const variants = readColorVariants(p.colorVariants);
    return variants.length ? variants.map(v => ({ ...v, images: v.images ?? p.images })) : [{
      id: `p${p.id}`, color: p.variant, images: p.images,
      ...(p.sizes.length > 1 ? { sharedStock: p.total_qty } : {}),
      sizes: p.sizes.map(size => ({ size, quantity: p.sizes.length === 1 ? p.total_qty : 0 })),
    }];
  }));
  if (!colors.success) throw new HttpError(409, 'MERGE_COLORS', 'Renkler veya bedenler çakışıyor. Renk adlarını ve stokları kontrol edin.');
  // Keep common wording while removing the primary color from shared copy.
  const escapedColor = primary.variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const neutral = primary.details.replace(new RegExp('(?<![\\p{L}\\p{N}])' + escapedColor + '(?:\\s+renkli)?(?![\\p{L}\\p{N}])', 'giu'), '').replace(/\s+/g, ' ').trim();
  const sharedDetails = neutral.length >= 10 ? neutral[0].toLocaleUpperCase('tr-TR') + neutral.slice(1) : primary.details;
  const fingerprint = createHash('sha256').update(JSON.stringify(rows.map(p => ({ id: p.id, name: p.name, details: p.details, sizes: p.sizes, total_qty: p.total_qty, price: new Prisma.Decimal(p.price).toFixed(2), variant: p.variant, images: p.images, categoryId: p.categoryId, campaignId: p.campaignId, isDemo: p.isDemo, seedKey: p.seedKey ?? null, colorVariants: p.colorVariants ?? [], mergedIntoId: p.mergedIntoId ?? null })))).digest('hex');
  return { primaryId: primary.id, productIds: rows.map(p => p.id), name: primary.name, fingerprint,
    sharedDetails, descriptionDiffers: rows.some(p => p.details !== primary.details),
    colors: colors.data, ...variantSummary(colors.data),
    sources: rows.map(p => ({ id: p.id, name: p.name, color: p.variant, details: p.details, price: p.price.toString(), total_qty: p.total_qty, sizes: p.sizes, images: p.images })),
  };
}
export async function mergeProducts(tx: Prisma.TransactionClient, productIds: number[], primaryId: number, fingerprint: string) {
  const products = await tx.product.findMany({ where: { id: { in: productIds } }, orderBy: { id: 'asc' } });
  if (products.length !== productIds.length) throw new HttpError(409, 'MERGE_CHANGED', 'Ürün listesi değişti. Ön izlemeyi yenileyin.');
  const plan = mergePlan(products, primaryId);
  if (plan.fingerprint !== fingerprint) throw new HttpError(409, 'MERGE_CHANGED', 'Ön izlemeden sonra ürünler değişti. Yeniden kontrol edin.');
  for (const source of products) {
    // Keep old cart lines attached to the correct color. Historical orders stay untouched.
    if (!readColorVariants(source.colorVariants).length) await tx.cartProduct.updateMany({ where: { productId: source.id, colorId: null }, data: { colorId: `p${source.id}`, color: source.variant } });
    if (source.id !== primaryId) await tx.cartProduct.updateMany({ where: { productId: source.id }, data: { productId: primaryId, name: plan.name } });
  }
  const sourceIds = productIds.filter(id => id !== primaryId);
  // Original records, pictures and descriptions remain available for audit/recovery.
  await tx.product.updateMany({ where: { mergedIntoId: { in: sourceIds } }, data: { mergedIntoId: primaryId } });
  await tx.product.updateMany({ where: { id: { in: sourceIds } }, data: { mergedIntoId: primaryId } });
  const primary = products.find(p => p.id === primaryId)!;
  return tx.product.update({ where: { id: primaryId }, data: { details: plan.sharedDetails, colorVariants: plan.colors, ...variantSummary(plan.colors), images: primary.images }, include: { campaign: true, category: true, mergedProducts: { select: { id: true } } } });
}
