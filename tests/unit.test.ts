import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '../src/generated/prisma/index.js';
import { cartFields, addressFields, productFields, productPatch, campaignFields, orderStatusFields } from '../src/validation/commerce.js';
import { idParam } from '../src/middleware/http.js';
import { priceLines } from '../src/services/pricing.js';
import ExcelJS from 'exceljs';
import { importColumns, parseProductSheet } from '../src/services/productImport.js';
import { validateParent, descendantIds } from '../src/services/categoryTree.js';

test('category hierarchy includes descendants and rejects missing/cyclic parents', () => {
  const nodes = [{ id: 1, parentId: null }, { id: 2, parentId: 1 }, { id: 3, parentId: 2 }, { id: 4, parentId: null }];
  assert.deepEqual(descendantIds(nodes, 1).sort(), [1, 2, 3]);
  validateParent(nodes, 1, 3); validateParent(nodes, null, 1);
  assert.throws(() => validateParent(nodes, 3, 1));
  assert.throws(() => validateParent(nodes, 2, 2));
  assert.throws(() => validateParent(nodes, 999, 1));
});

function importBook(rows: ExcelJS.CellValue[][], columns = importColumns) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Urunler');
  sheet.addRow(columns); rows.forEach(row => sheet.addRow(row));
  return book;
}
const importRow = ['Saten Elbise', 'Yumuşak dokulu saten elbise.', 'S, M, L', 12, 1890.50, 'Siyah'];
test('Excel import parses typed numbers, Turkish decimals, sizes and description', () => {
  const parsed = parseProductSheet(importBook([importRow, ['Keten Gömlek', 'Uzun kollu keten gömlek.', 'M|L', '0', '999,90', 'Beyaz']]));
  assert.deepEqual(parsed.issues, []);
  assert.equal(parsed.products[0].price, '1890.5');
  assert.equal(parsed.products[0].details, importRow[1]);
  assert.deepEqual(parsed.products[1].sizes, ['M', 'L']);
  assert.equal(parsed.products[1].price, '999.90');
  assert.equal(parsed.products[1].total_qty, 0);
});
test('Excel import reports row/field errors and rejects formulas and duplicate products', () => {
  const book = importBook([importRow, [...importRow.slice(0, 3), -1, 12, 'Beyaz'], [...importRow.slice(0, 4), { formula: '1+1', result: 2 }, 'Mavi'], importRow]);
  const result = parseProductSheet(book);
  assert.deepEqual(result.issues, [
    { row: 3, field: 'total_qty', reason: 'invalid' },
    { row: 4, field: 'price', reason: 'cell_type' },
    { row: 5, field: 'name', reason: 'duplicate' },
  ]);
  const invalidRows = [
    ['name', 'x'], ['details', 'short'], ['sizes', 'M,M'], ['sizes', ''], ['total_qty', '2.5'], ['total_qty', '2147483648'], ['price', '12.345'], ['price', '1.890,50'], ['variant', ''], ['price', new Date()],
  ];
  for (const [field, value] of invalidRows) {
    const row: ExcelJS.CellValue[] = [...importRow]; row[importColumns.indexOf(String(field))] = value;
    assert.ok(parseProductSheet(importBook([row])).issues.length, `${field}: ${value}`);
  }
});
test('Excel import accepts legacy columns, ignores empty rows, rejects empty/malformed/oversized sheets', () => {
  assert.deepEqual(parseProductSheet(importBook([['Legacy product', 'S|M', '1', '10.00', 'Siyah']], ['name', 'sizes', 'total_qty', 'price', 'variant'])).products[0].details, '');
  assert.equal(parseProductSheet(importBook([[], importRow])).products[0].row, 3);
  assert.throws(() => parseProductSheet(importBook([[]])));
  assert.throws(() => parseProductSheet(importBook([importRow], ['name', 'name', 'sizes', 'total_qty', 'price', 'variant'])));
  const huge = importBook([importRow]); huge.worksheets[0].getCell('A1002').value = 'overflow';
  assert.throws(() => parseProductSheet(huge));
});

test('IDs reject partial strings, negative values and overflow', () => {
  assert.equal(idParam('123'), 123);
  for (const value of ['1oops', '-1', '0', '1.2', '2147483648', undefined]) assert.throws(() => idParam(value));
});
test('cart accepts only product, size and bounded integer quantity', () => {
  const line = { productId: 1, size: 'M', quantity: 1 };
  assert.ok(cartFields.safeParse([line]).success);
  for (const extra of [{ price: '0.01' }, { cartId: 99 }, { name: 'spoof' }]) assert.equal(cartFields.safeParse([{ ...line, ...extra }]).success, false);
  for (const quantity of [-1, 0, 1.5, 100]) assert.equal(cartFields.safeParse([{ ...line, quantity }]).success, false);
  assert.equal(cartFields.safeParse([line, line]).success, false);
});
test('address ownership cannot be supplied by the client', () => {
  const data = { name: 'Ev adresi', phone: '5551234567', address: 'Örnek Mahallesi No 12', city: 'İstanbul', zipCode: '34000' };
  assert.ok(addressFields.safeParse(data).success);
  assert.equal(addressFields.safeParse({ ...data, userId: 2 }).success, false);
});
test('multipart values are parsed without coercing empty or invalid quantities', () => {
  const data = { name: 'Örnek ürün', details: 'Örnek ürün açıklaması', sizesString: 'S, M', total_qty: '5', price: '19.99', categoryId: '1', variant: 'Siyah', campaignId: '' };
  const parsed = productFields.parse(data);
  assert.equal(parsed.total_qty, 5); assert.equal(parsed.campaignId, null);
  assert.equal(productFields.safeParse({ ...data, total_qty: '' }).success, false);
  assert.equal(productFields.safeParse({ ...data, sizesString: 'M,M' }).success, false);
  assert.equal(productFields.safeParse({ ...data, categoryId: 0 }).success, false);
  assert.ok(productPatch.safeParse({ price: '21.25' }).success);
  assert.equal(productPatch.safeParse({}).success, false);
  assert.equal(campaignFields.safeParse({ name: 'Sale', discount: 101 }).success, false);
});
test('orders cannot alter payment, ownership or line values through status updates', () => {
  assert.ok(orderStatusFields.safeParse({ status: 'KARGODA' }).success);
  for (const extra of [{ payment: { status: 'PAID' } }, { userId: 42 }, { addressId: 4 }, { subtotal: 0 }]) assert.equal(orderStatusFields.safeParse({ status: 'KARGODA', ...extra }).success, false);
});
const product = { id: 1, name: 'Ürün', sizes: ['S','M'], total_qty: 3, price: new Prisma.Decimal('19.99'), images: ['one.jpg'], campaign: { discount: 10 } };
const tx = { product: { findMany: async () => [product] } } as unknown as Prisma.TransactionClient;
test('pricing uses database values and exact decimal rounding', async () => {
  const { quoted, subtotal } = await priceLines(tx, [{ productId: 1, size: 'M', quantity: 2 }]);
  assert.equal(quoted[0].name, 'Ürün'); assert.equal(quoted[0].price.toString(), '17.99'); assert.equal(subtotal.toString(), '35.98');
});
test('pricing rejects missing products, invalid sizes and combined overstock', async () => {
  for (const lines of [[{ productId: 2, size: 'M', quantity: 1 }], [{ productId: 1, size: 'XL', quantity: 1 }], [{ productId: 1, size: 'S', quantity: 2 }, { productId: 1, size: 'M', quantity: 2 }]]) await assert.rejects(priceLines(tx, lines));
});

test('color inventory rejects duplicate colors, duplicate sizes and invalid quantities', async () => {
  const { colorVariantsSchema, variantSummary } = await import('../src/services/colorVariants.js');
  const black = { id: 'black', color: 'Siyah', sizes: [{ size: 'S', quantity: 2 }, { size: 'M', quantity: 0 }] };
  assert.deepEqual(variantSummary(colorVariantsSchema.parse([black, { id: 'blue', color: 'Mavi', sizes: [{ size: 'L', quantity: 3 }] }])), { total_qty: 5, sizes: ['S', 'M', 'L'], variant: 'Siyah, Mavi' });
  for (const value of [[], [black, black], [black, { ...black, id: 'other', color: 'SİYAH' }], [{ ...black, sizes: [black.sizes[0], black.sizes[0]] }], [{ ...black, sizes: [{ size: 'M', quantity: -1 }] }], [{ ...black, sizes: [{ size: 'M', quantity: 1.5 }] }]]) assert.equal(colorVariantsSchema.safeParse(value).success, false);
});
test('pricing requires the chosen color and caps each color-size separately', async () => {
  const colors = [{ id: 'black', color: 'Siyah', sizes: [{ size: 'S', quantity: 1 }, { size: 'M', quantity: 0 }] }, { id: 'blue', color: 'Mavi', sizes: [{ size: 'M', quantity: 3 }] }];
  const db = { product: { findMany: async () => [{ ...product, colorVariants: colors }] } } as unknown as Prisma.TransactionClient;
  const result = await priceLines(db, [{ productId: 1, colorId: 'black', size: 'S', quantity: 1 }, { productId: 1, colorId: 'blue', size: 'M', quantity: 3 }]);
  assert.equal(result.quoted[1].color, 'Mavi'); assert.equal(result.quoted[1].colorId, 'blue');
  for (const line of [{ productId: 1, size: 'S', quantity: 1 }, { productId: 1, colorId: 'unknown', size: 'S', quantity: 1 }, { productId: 1, colorId: 'black', size: 'M', quantity: 1 }, { productId: 1, colorId: 'blue', size: 'S', quantity: 1 }, { productId: 1, colorId: 'black', size: 'S', quantity: 2 }]) await assert.rejects(priceLines(db, [line]));
  await assert.rejects(priceLines(db, [{ productId: 1, colorId: 'black', size: 'S', quantity: 1 }, { productId: 1, colorId: 'black', size: 'S', quantity: 1 }]));
  assert.ok(cartFields.safeParse([{ productId: 1, colorId: 'black', size: 'M', quantity: 1 }, { productId: 1, colorId: 'blue', size: 'M', quantity: 1 }]).success);
});

test('same-name merge preserves legacy color totals and photos without inventing size quantities', async () => {
  const { mergePlan } = await import('../src/services/productMerge.js');
  const base = { ...product, details: 'Ortak açıklama', categoryId: 1, campaignId: null, isDemo: false, mergedIntoId: null, colorVariants: [], seedKey: null, variant: 'Siyah' };
  const rows = [base, { ...base, id: 2, name: ' ÜRÜN ', variant: 'Mavi', images: ['blue.webp'], details: 'Diğer açıklama' }] as unknown as import('../src/generated/prisma/index.js').Product[];
  const plan = mergePlan(rows);
  assert.equal(plan.total_qty, 6); assert.equal(plan.colors[0].sharedStock, 3); assert.deepEqual(plan.colors[0].sizes.map(s => s.quantity), [0, 0]);
  assert.deepEqual(plan.colors[1].images, ['blue.webp']); assert.equal(plan.descriptionDiffers, true);
  assert.throws(() => mergePlan([rows[0], { ...rows[1], price: new Prisma.Decimal('20') }]));
  assert.throws(() => mergePlan([rows[0], { ...rows[1], variant: 'Siyah' }]));
  assert.throws(() => mergePlan([rows[0], { ...rows[1], categoryId: 99 }]));
});
