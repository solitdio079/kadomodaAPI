// Default is a product-only, read-only report. Apply only after API + storefront deployment.
import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { mergePlan, mergeProducts, productNameKey } from '../src/services/productMerge.js';
import { Prisma, type Product } from '../src/generated/prisma/index.js';
const args = process.argv.slice(2);
const applyPath = args.includes('--apply') ? args[args.indexOf('--apply') + 1] : undefined;
if (applyPath && !args.includes('--api-deployed')) throw new Error('Deploy API and storefront first, then add --api-deployed.');
const destination = path.resolve(args.includes('--report') ? args[args.indexOf('--report') + 1] : '../outputs/kadomoda-product-merge/merge-report.json');
if (applyPath) {
 const report = JSON.parse(await fs.readFile(applyPath, 'utf8'));
 if (!Array.isArray(report.plans) || !report.plans.length || report.conflicts?.length) throw new Error('A valid conflict-free preview report is required.');
 const { prisma } = await import('../src/lib/prisma.js');
 try {
  // Every group is checked against its saved snapshot; one stale group rolls back all.
  await prisma.$transaction(async tx => {
   for (const plan of report.plans) await mergeProducts(tx, plan.productIds, plan.primaryId, plan.fingerprint);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 });
  console.log(JSON.stringify({ mergedGroups: report.plans.length, status: 'applied' }));
 } finally { await prisma.$disconnect(); }
} else {
 const client = new pg.Client({connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL, connectionTimeoutMillis: 10000});
 try {
  await client.connect(); await client.query('BEGIN READ ONLY'); await client.query("SET LOCAL statement_timeout='15s'");
  const { rows } = await client.query('SELECT * FROM "Product" ORDER BY id');
  await client.query('ROLLBACK');
  const groups = new Map<string, Product[]>();
  for (const p of rows.filter(p => !p.mergedIntoId)) groups.set(productNameKey(p.name), [...(groups.get(productNameKey(p.name)) ?? []), p]);
  const plans: ReturnType<typeof mergePlan>[] = [], conflicts: Array<{ name: string; productIds: number[] }> = [];
  for (const products of groups.values()) {
   if (products.length < 2) continue;
   try { plans.push(mergePlan(products)); } catch { conflicts.push({ name: products[0].name, productIds: products.map(p => p.id) }); }
  }
  await fs.mkdir(path.dirname(destination), {recursive:true});
  await fs.writeFile(destination, JSON.stringify({ generatedAt: new Date().toISOString(), originalVisibleCount: rows.filter(p => !p.mergedIntoId).length, proposedVisibleCount: rows.filter(p => !p.mergedIntoId).length - plans.reduce((n,p) => n + p.productIds.length - 1, 0), plans, conflicts, backup: rows }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ report: destination, mergeableGroups: plans.length, conflicts: conflicts.length, reduction: plans.reduce((n,p) => n + p.productIds.length - 1, 0) }));
 } finally { await client.end(); }
}
