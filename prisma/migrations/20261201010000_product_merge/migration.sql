ALTER TABLE "Product" ADD COLUMN "mergedIntoId" INTEGER;
CREATE INDEX "Product_mergedIntoId_idx" ON "Product"("mergedIntoId");
ALTER TABLE "Product" ADD CONSTRAINT "Product_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
