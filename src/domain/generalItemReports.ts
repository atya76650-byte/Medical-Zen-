import type {
  Batch,
  GeneralItemCategory,
  Product,
  ProductType,
  ReturnRecord,
  Sale,
  SaleLine,
  StockMovement,
} from '../types/pharmacy.ts';
import { getCategoryDisplayName, getProductType } from './generalItems.ts';
import { doesRecordMatchBranchFilter } from './reportsEngine.ts';

export type ProductTypeFilter = 'all' | 'medicine' | 'general';

export function resolveSaleLineProductType(
  line: Pick<SaleLine, 'productId' | 'productTypeSnapshot'>,
  productMap: Map<string, Product>
): ProductType {
  if (line.productTypeSnapshot === 'general' || line.productTypeSnapshot === 'medicine') {
    return line.productTypeSnapshot;
  }
  return getProductType(productMap.get(line.productId));
}

export function matchesProductTypeFilter(
  actualType: ProductType,
  filter: ProductTypeFilter
): boolean {
  return filter === 'all' || actualType === filter;
}

export interface CategoryPerformanceRow {
  categoryId: string;
  categoryName: string;
  productType: ProductType;
  productCount: number;
  stockUnits: number;
  stockCostPaise: number;
  unitsSold: number;
  revenuePaise: number;
  estimatedCostPaise: number;
  estimatedProfitPaise: number;
  returnsPaise: number;
}

export interface ProductSalesPerformanceRow {
  productId: string;
  productName: string;
  productType: ProductType;
  categoryId: string;
  categoryName: string;
  brand: string | null;
  status: 'active' | 'archived';
  currentStockUnits: number;
  unitsSold: number;
  revenuePaise: number;
  estimatedCostPaise: number;
  estimatedProfitPaise: number;
  returnsUnits: number;
  returnsPaise: number;
}

export interface LowStockReportRow {
  productId: string;
  productName: string;
  productType: ProductType;
  categoryName: string;
  currentStockUnits: number;
  lowStockThreshold: number;
  unitLabel: string;
}

export interface GeneralRetailAnalyticsReport {
  productTypeFilter: ProductTypeFilter;
  inventorySummary: {
    productCount: number;
    activeCount: number;
    archivedCount: number;
    totalUnits: number;
    costValuationPaise: number;
    mrpValuationPaise: number;
    potentialMarginPaise: number;
  };
  salesSummary: {
    billCount: number;
    unitsSold: number;
    grossRevenuePaise: number;
    gstPaise: number;
    estimatedCostPaise: number;
    estimatedProfitPaise: number;
    marginPercent: number;
  };
  stockMovementSummary: {
    movementCount: number;
    inwardUnits: number;
    outwardUnits: number;
    returnInUnits: number;
    adjustmentNetUnits: number;
  };
  returnsSummary: {
    salesReturnCount: number;
    salesReturnUnits: number;
    salesReturnPaise: number;
    purchaseReturnCount: number;
    purchaseReturnUnits: number;
    purchaseReturnPaise: number;
  };
  lowStockItems: LowStockReportRow[];
  categoryPerformance: CategoryPerformanceRow[];
  productPerformance: ProductSalesPerformanceRow[];
}

export function buildGeneralRetailAnalyticsReport(params: {
  products: Product[];
  batches: Batch[];
  sales: Sale[];
  returns: ReturnRecord[];
  stockMovements: StockMovement[];
  categories: GeneralItemCategory[];
  productTypeFilter: ProductTypeFilter;
  startMs: number;
  endMs: number;
  isRangeValid: boolean;
  branchFilterId?: string | null;
  defaultBranchId?: string | null;
}): GeneralRetailAnalyticsReport {
  const {
    products,
    batches,
    sales,
    returns,
    stockMovements,
    categories,
    productTypeFilter,
    startMs,
    endMs,
    isRangeValid,
    branchFilterId,
    defaultBranchId,
  } = params;

  const productMap = new Map<string, Product>();
  for (const p of products) {
    productMap.set(p.productId, p);
  }

  const filteredProducts = products.filter((p) =>
    matchesProductTypeFilter(getProductType(p), productTypeFilter)
  );
  const filteredProductIds = new Set(filteredProducts.map((p) => p.productId));

  // Active batch stock map per product
  const stockByProduct = new Map<string, { units: number; costPaise: number; mrpPaise: number }>();
  for (const b of batches) {
    if (b.status !== 'active') continue;
    if (!doesRecordMatchBranchFilter(b.branchId, branchFilterId, defaultBranchId)) continue;
    const prod = productMap.get(b.productId);
    const pType = getProductType(prod);
    if (!matchesProductTypeFilter(pType, productTypeFilter)) continue;

    const qty = Math.max(0, Number(b.quantityOnHand) || 0);
    const unitCost = Math.max(0, Number(b.purchasePricePaise) || 0);
    const unitMrp = Math.max(0, Number(b.mrpPaise ?? prod?.mrpPaise ?? b.sellingPricePaise) || 0);
    const prev = stockByProduct.get(b.productId) || { units: 0, costPaise: 0, mrpPaise: 0 };
    stockByProduct.set(b.productId, {
      units: prev.units + qty,
      costPaise: prev.costPaise + qty * unitCost,
      mrpPaise: prev.mrpPaise + qty * unitMrp,
    });
  }

  let totalUnits = 0;
  let costValuationPaise = 0;
  let mrpValuationPaise = 0;
  let activeCount = 0;
  let archivedCount = 0;
  const lowStockItems: LowStockReportRow[] = [];

  for (const p of filteredProducts) {
    if (p.status === 'active') activeCount += 1;
    else archivedCount += 1;

    const stock = stockByProduct.get(p.productId) || { units: 0, costPaise: 0, mrpPaise: 0 };
    totalUnits += stock.units;
    costValuationPaise += stock.costPaise;
    mrpValuationPaise += stock.mrpPaise;

    if (p.status === 'active' && stock.units <= (p.lowStockThreshold ?? 0)) {
      const pType = getProductType(p);
      lowStockItems.push({
        productId: p.productId,
        productName: p.name,
        productType: pType,
        categoryName:
          pType === 'general'
            ? getCategoryDisplayName(categories, p.categoryId, p.categoryName)
            : 'Medicines',
        currentStockUnits: stock.units,
        lowStockThreshold: p.lowStockThreshold ?? 0,
        unitLabel: p.baseUnit || 'unit',
      });
    }
  }
  lowStockItems.sort((a, b) => a.currentStockUnits - b.currentStockUnits || a.productName.localeCompare(b.productName));

  // Sales aggregation strictly by line productType (prevents double-counting on mixed bills)
  const productPerfMap = new Map<string, ProductSalesPerformanceRow>();
  const ensurePerfRow = (
    productId: string,
    fallbackName: string,
    pType: ProductType,
    categoryId: string,
    categoryName: string,
    brand: string | null
  ): ProductSalesPerformanceRow => {
    const key = `${productId}::${categoryId}`;
    const existing = productPerfMap.get(key);
    if (existing) return existing;
    const prod = productMap.get(productId);
    const stock = stockByProduct.get(productId)?.units ?? 0;
    const created: ProductSalesPerformanceRow = {
      productId,
      productName: prod?.name || fallbackName,
      productType: pType,
      categoryId,
      categoryName,
      brand: prod?.brand ?? brand ?? null,
      status: prod?.status ?? 'archived',
      currentStockUnits: stock,
      unitsSold: 0,
      revenuePaise: 0,
      estimatedCostPaise: 0,
      estimatedProfitPaise: 0,
      returnsUnits: 0,
      returnsPaise: 0,
    };
    productPerfMap.set(key, created);
    return created;
  };

  let billCount = 0;
  let unitsSold = 0;
  let grossRevenuePaise = 0;
  let gstPaise = 0;
  let estimatedCostPaise = 0;

  for (const s of sales) {
    if (s.status !== 'completed') continue;
    if (!doesRecordMatchBranchFilter(s.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = Date.parse(s.createdAt);
    if (!isRangeValid || ms < startMs || ms > endMs) continue;

    let saleHasMatch = false;
    for (const l of s.lines) {
      const lineType = resolveSaleLineProductType(l, productMap);
      if (!matchesProductTypeFilter(lineType, productTypeFilter)) continue;

      saleHasMatch = true;
      const prod = productMap.get(l.productId);
      const catId = lineType === 'general' ? l.categoryIdSnapshot ?? prod?.categoryId ?? 'other' : 'medicines';
      const catName =
        lineType === 'general'
          ? getCategoryDisplayName(
              categories,
              l.categoryIdSnapshot ?? prod?.categoryId,
              l.categoryNameSnapshot ?? prod?.categoryName
            )
          : 'Medicines';
      const lineCost = Math.max(0, Number(l.costPricePaiseSnapshot) || 0) * (Number(l.quantity) || 0);
      const lineRev = Math.max(0, Number(l.lineTotalPaise) || 0);
      const lineGst = Math.max(0, Number(l.gstPaise) || 0);

      unitsSold += Number(l.quantity) || 0;
      grossRevenuePaise += lineRev;
      gstPaise += lineGst;
      estimatedCostPaise += lineCost;

      const row = ensurePerfRow(
        l.productId,
        l.productNameSnapshot,
        lineType,
        catId,
        catName,
        l.brandSnapshot ?? prod?.brand ?? null
      );
      row.unitsSold += Number(l.quantity) || 0;
      row.revenuePaise += lineRev;
      row.estimatedCostPaise += lineCost;
      row.estimatedProfitPaise += lineRev - lineGst - lineCost;
    }

    if (saleHasMatch) {
      billCount += 1;
    }
  }

  // Returns aggregation by line product type
  let salesReturnCount = 0;
  let salesReturnUnits = 0;
  let salesReturnPaise = 0;
  let purchaseReturnCount = 0;
  let purchaseReturnUnits = 0;
  let purchaseReturnPaise = 0;

  for (const r of returns) {
    if (!doesRecordMatchBranchFilter(r.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = Date.parse(r.createdAt);
    if (!isRangeValid || ms < startMs || ms > endMs) continue;

    let returnMatched = false;
    for (const rl of r.lines) {
      const prod = productMap.get(rl.productId);
      const lineType = getProductType(prod);
      if (!matchesProductTypeFilter(lineType, productTypeFilter)) continue;

      returnMatched = true;
      const qty = Math.max(0, Number(rl.quantity) || 0);
      const amt = Math.max(0, Number(rl.lineTotalPaise) || 0);
      const catId = lineType === 'general' ? prod?.categoryId || 'other' : 'medicines';
      const catName =
        lineType === 'general'
          ? getCategoryDisplayName(categories, prod?.categoryId, prod?.categoryName)
          : 'Medicines';

      if (r.type === 'sales_return') {
        salesReturnUnits += qty;
        salesReturnPaise += amt;
        const row = ensurePerfRow(rl.productId, rl.productNameSnapshot, lineType, catId, catName, prod?.brand ?? null);
        row.returnsUnits += qty;
        row.returnsPaise += amt;
      } else {
        purchaseReturnUnits += qty;
        purchaseReturnPaise += amt;
      }
    }

    if (returnMatched) {
      if (r.type === 'sales_return') salesReturnCount += 1;
      else purchaseReturnCount += 1;
    }
  }

  // Stock movement summary
  let movementCount = 0;
  let inwardUnits = 0;
  let outwardUnits = 0;
  let returnInUnits = 0;
  let adjustmentNetUnits = 0;

  for (const m of stockMovements) {
    if (!doesRecordMatchBranchFilter(m.branchId, branchFilterId, defaultBranchId)) continue;
    const ms = Date.parse(m.createdAt);
    if (!isRangeValid || ms < startMs || ms > endMs) continue;
    if (!filteredProductIds.has(m.productId)) {
      const pType = getProductType(productMap.get(m.productId));
      if (!matchesProductTypeFilter(pType, productTypeFilter)) continue;
    }

    movementCount += 1;
    if (m.type === 'purchase_in' || m.type === 'transfer_in') {
      inwardUnits += Math.max(0, m.quantityDelta);
    } else if (m.type === 'sale_out' || m.type === 'transfer_out' || m.type === 'purchase_return_out' || m.type === 'write_off' || m.type === 'return_out') {
      outwardUnits += Math.abs(Math.min(0, m.quantityDelta));
    } else if (m.type === 'sales_return_in' || m.type === 'sale_cancel_in') {
      returnInUnits += Math.max(0, m.quantityDelta);
    } else if (m.type === 'adjustment') {
      adjustmentNetUnits += m.quantityDelta;
    }
  }

  // Category-wise rollup
  const catMap = new Map<string, CategoryPerformanceRow>();
  const ensureCatRow = (catId: string, catName: string, pType: ProductType): CategoryPerformanceRow => {
    const key = `${pType}::${catId}`;
    const existing = catMap.get(key);
    if (existing) return existing;
    const created: CategoryPerformanceRow = {
      categoryId: catId,
      categoryName: catName,
      productType: pType,
      productCount: 0,
      stockUnits: 0,
      stockCostPaise: 0,
      unitsSold: 0,
      revenuePaise: 0,
      estimatedCostPaise: 0,
      estimatedProfitPaise: 0,
      returnsPaise: 0,
    };
    catMap.set(key, created);
    return created;
  };

  for (const p of filteredProducts) {
    const pType = getProductType(p);
    const catId = pType === 'general' ? p.categoryId || 'other' : 'medicines';
    const catName =
      pType === 'general'
        ? getCategoryDisplayName(categories, p.categoryId, p.categoryName)
        : 'Medicines';
    const stock = stockByProduct.get(p.productId) || { units: 0, costPaise: 0, mrpPaise: 0 };
    const catRow = ensureCatRow(catId, catName, pType);
    catRow.productCount += 1;
    catRow.stockUnits += stock.units;
    catRow.stockCostPaise += stock.costPaise;
  }

  for (const perf of productPerfMap.values()) {
    const catRow = ensureCatRow(perf.categoryId, perf.categoryName, perf.productType);
    catRow.unitsSold += perf.unitsSold;
    catRow.revenuePaise += perf.revenuePaise;
    catRow.estimatedCostPaise += perf.estimatedCostPaise;
    catRow.estimatedProfitPaise += perf.estimatedProfitPaise;
    catRow.returnsPaise += perf.returnsPaise;
  }

  const netExclTaxPaise = Math.max(0, grossRevenuePaise - gstPaise);
  const estimatedProfitPaise = netExclTaxPaise - estimatedCostPaise;
  const marginPercent = netExclTaxPaise > 0 ? (estimatedProfitPaise / netExclTaxPaise) * 100 : 0;

  return {
    productTypeFilter,
    inventorySummary: {
      productCount: filteredProducts.length,
      activeCount,
      archivedCount,
      totalUnits,
      costValuationPaise,
      mrpValuationPaise,
      potentialMarginPaise: Math.max(0, mrpValuationPaise - costValuationPaise),
    },
    salesSummary: {
      billCount,
      unitsSold,
      grossRevenuePaise,
      gstPaise,
      estimatedCostPaise,
      estimatedProfitPaise,
      marginPercent,
    },
    stockMovementSummary: {
      movementCount,
      inwardUnits,
      outwardUnits,
      returnInUnits,
      adjustmentNetUnits,
    },
    returnsSummary: {
      salesReturnCount,
      salesReturnUnits,
      salesReturnPaise,
      purchaseReturnCount,
      purchaseReturnUnits,
      purchaseReturnPaise,
    },
    lowStockItems,
    categoryPerformance: Array.from(catMap.values()).sort(
      (a, b) => b.revenuePaise - a.revenuePaise || b.stockCostPaise - a.stockCostPaise || a.categoryName.localeCompare(b.categoryName)
    ),
    productPerformance: Array.from(productPerfMap.values()).sort(
      (a, b) => b.revenuePaise - a.revenuePaise || b.unitsSold - a.unitsSold
    ),
  };
}
