import type { Request, Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { Prisma } from '../generated/prisma/index.js';
import { positiveId } from '../validation/commerce.js';
import { mergePlan, mergeProducts } from '../services/productMerge.js';
import { HttpError } from '../middleware/http.js';
const selection = z.object({ productIds: z.array(positiveId).min(2).max(30).refine(ids => new Set(ids).size === ids.length), primaryId: positiveId }).strict();
const commit = selection.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
export async function previewMerge(req: Request, res: Response) {
  const { productIds, primaryId } = selection.parse(req.body);
  const products = await prisma.product.findMany({ where: { id: { in: productIds } }, orderBy: { id: 'asc' } });
  if (products.length !== productIds.length) throw new HttpError(409, 'MERGE_CHANGED', 'Ürün listesi değişti.');
  res.json({ data: mergePlan(products, primaryId) });
}
export async function commitMerge(req: Request, res: Response) {
  const { productIds, primaryId, fingerprint } = commit.parse(req.body);
  const data = await prisma.$transaction(tx => mergeProducts(tx, productIds, primaryId, fingerprint), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 30000 });
  res.json({ data, message: 'Ürün renkleri birleştirildi.' });
}
