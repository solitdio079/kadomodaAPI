import { Prisma } from '../generated/prisma/index.js';
import { readColorVariants } from './colorVariants.js';
import { HttpError } from '../middleware/http.js';
export interface RequestedLine { productId: number; colorId?: string; size: string; quantity: number }
export async function priceLines(tx: Prisma.TransactionClient, lines: RequestedLine[]) {
  const requested = await tx.product.findMany({ where: { id: { in: [...new Set(lines.map(l => l.productId))] } }, include: { campaign: true } });
  const parentIds = requested.flatMap(p => p.mergedIntoId ? [p.mergedIntoId] : []);
  const products = parentIds.length ? [...requested, ...await tx.product.findMany({ where: { id: { in: parentIds } }, include: { campaign: true } })] : requested;
  const quantities = new Map<string, number>();
  const quoted = lines.map(line => {
    const original = products.find(p => p.id === line.productId);
    const product = original?.mergedIntoId ? products.find(p => p.id === original.mergedIntoId) : original;
    if (!product) throw new HttpError(409, 'PRODUCT_UNAVAILABLE', 'Sepetinizdeki bir ürün artık mevcut değil.');
    const variants = readColorVariants(product.colorVariants);
    const colorId = line.colorId ?? (variants.some(v => v.id === `p${line.productId}`) ? `p${line.productId}` : undefined);
    const variant = variants.find(v => v.id === colorId);
    if ((variants.length && !variant) || (!variants.length && line.colorId)) throw new HttpError(400, 'INVALID_COLOR', 'Geçerli bir renk seçin.');
    const stock = variant?.sizes.find(s => s.size === line.size);
    if (variant ? !stock : !product.sizes.includes(line.size)) throw new HttpError(400, 'INVALID_SIZE', 'Seçilen beden bu renkte mevcut değil.');
    const key = variant ? variant.sharedStock !== undefined ? `${product.id}:${variant.id}` : `${product.id}:${variant.id}:${line.size}` : String(product.id);
    const amount = (quantities.get(key) ?? 0) + line.quantity;
    quantities.set(key, amount);
    if (amount > (variant?.sharedStock ?? stock?.quantity ?? product.total_qty)) throw new HttpError(409, 'INSUFFICIENT_STOCK', 'Seçilen renk ve beden için yeterli stok yok.');
    const discount = product.campaign?.discount ?? 0;
    if (discount < 0 || discount > 100) throw new HttpError(409, 'INVALID_CAMPAIGN', 'Ürün kampanyası şu anda kullanılamıyor.');
    const price = new Prisma.Decimal(product.price).mul(100 - discount).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
    return { productId: product.id, name: product.name, colorId: variant?.id ?? null, color: variant?.color ?? product.variant, size: line.size, quantity: line.quantity, image: product.images[0] ?? '', price };
  });
  const subtotal = quoted.reduce((sum, line) => sum.add(line.price.mul(line.quantity)), new Prisma.Decimal(0));
  if (subtotal.greaterThan('99999999.99')) throw new HttpError(400, 'CART_LIMIT', 'Sepet tutarı izin verilen sınırı aşıyor.');
  return { quoted, subtotal };
}
