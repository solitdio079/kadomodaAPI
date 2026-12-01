-- Preserve legacy aggregate inventories. Empty variants mean legacy stock rules.
ALTER TABLE "Product" ADD COLUMN "colorVariants" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "CartProduct" ADD COLUMN "colorId" TEXT, ADD COLUMN "color" TEXT;
ALTER TABLE "OrderProduct" ADD COLUMN "colorId" TEXT, ADD COLUMN "color" TEXT;
