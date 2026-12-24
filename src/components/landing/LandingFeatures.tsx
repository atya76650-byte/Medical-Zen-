import React from 'react';
import { ScanBarcode, Package, Clock, Truck, Shield, BarChart3, CheckCircle2 } from 'lucide-react';

export const LandingFeatures: React.FC = () => {
  return (
    <section className="py-24 bg-white space-y-24 overflow-hidden">
      {/* Feature 1: POS */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
          <div className="space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-teal-50 text-teal-700 text-xs font-semibold">
              <ScanBarcode className="w-4 h-4" />
              <span>Smart POS &amp; Scanner</span>
            </div>
            <h3 className="text-3xl font-extrabold text-slate-900 tracking-tight">
              Billing That Keeps Your Pharmacy Moving.
            </h3>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Handle high-volume counter rushes effortlessly. Scan traditional 1D barcodes, QR codes, or GS1 DataMatrix labels instantly. Manage split tenders (Cash + UPI + Credit), customer khata accounts, and GST invoicing in seconds.
            </p>
            <ul className="space-y-2.5 text-sm text-slate-700 font-medium">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Universal 1D, QR and GS1 DataMatrix barcode support</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Automated intra-state CGST/SGST and inter-state IGST splits</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Thermal ESC/POS receipt printing &amp; secure public invoice links</span>
              </li>
            </ul>
          </div>
          <div className="bg-slate-900 p-4 sm:p-6 rounded-2xl shadow-xl border border-slate-800 text-slate-200">
            <div className="text-xs font-mono text-teal-400 mb-2">// POS Billing Console Preview</div>
            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-3 font-mono text-xs">
              <div className="flex justify-between text-slate-400 pb-2 border-b border-slate-800">
                <span>ITEM DESCRIPTION</span>
                <span>BATCH / QTY / TOTAL</span>
              </div>
              <div className="flex justify-between items-center">
                <div>
                  <div className="text-white font-bold">Paracetamol 650mg Tab</div>
                  <div className="text-[10px] text-slate-500">Strip of 15s &bull; HSN: 3004</div>
                </div>
                <div className="text-right">
                  <div className="text-teal-300">B# A2601 &bull; 2 strips</div>
                  <div className="font-bold text-white">₹58.00</div>
                </div>
              </div>
              <div className="pt-3 border-t border-slate-800 flex justify-between text-sm font-bold">
                <span className="text-slate-300">Grand Total (Incl. GST):</span>
                <span className="text-teal-400">₹58.00</span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Feature 2: Inventory */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
          <div className="order-2 lg:order-1 bg-slate-900 p-4 sm:p-6 rounded-2xl shadow-xl border border-slate-800 text-slate-200">
            <div className="text-xs font-mono text-teal-400 mb-2">// Inventory ERP &amp; Catalogue</div>
            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2.5 font-mono text-xs">
              <div className="text-emerald-400 font-bold">✓ 253,973 Indian Medicine Index</div>
              <div className="text-slate-400 text-[11px]">Instant salt search, manufacturer indexing, and pack unit conversion (Box ➔ Strip ➔ Tablet).</div>
              <div className="p-2.5 bg-slate-900 rounded-lg border border-slate-800 flex justify-between items-center">
                <span className="text-white">Augmentin 625 Duo</span>
                <span className="text-amber-400 text-[11px]">Low Stock (6 left)</span>
              </div>
            </div>
          </div>
          <div className="order-1 lg:order-2 space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-teal-50 text-teal-700 text-xs font-semibold">
              <Package className="w-4 h-4" />
              <span>Medicine Catalogue &amp; ERP</span>
            </div>
            <h3 className="text-3xl font-extrabold text-slate-900 tracking-tight">
              Know What's on Your Shelves.
            </h3>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Never lose track of stock. Medical Zen connects your local inventory with a pre-loaded database of hundreds of thousands of Indian pharmaceutical products, making cataloguing new purchases and bulk CSV imports instantaneous.
            </p>
            <ul className="space-y-2.5 text-sm text-slate-700 font-medium">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Instant salt name and brand search</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Custom low-stock threshold alerts per SKU</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Bulk CSV import tools for legacy pharmacy data</span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* Feature 3: Batch & Expiry */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-center">
          <div className="space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-teal-50 text-teal-700 text-xs font-semibold">
              <Clock className="w-4 h-4" />
              <span>Batch &amp; Expiry Intelligence</span>
            </div>
            <h3 className="text-3xl font-extrabold text-slate-900 tracking-tight">
              Stay Ahead of Stock and Expiry.
            </h3>
            <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
              Pharmaceutical waste eats into pharmacy margins. Medical Zen enforces First-Expiry-First-Out (FEFO) dispensing rules automatically at billing, while flagging near-expiry batches well in advance.
            </p>
            <ul className="space-y-2.5 text-sm text-slate-700 font-medium">
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Automated FEFO batch selection during POS checkout</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Visual expiry warning dashboards (30, 60, 90 days)</span>
              </li>
              <li className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-teal-600 shrink-0" />
                <span>Quarantine and stock write-off management</span>
              </li>
            </ul>
          </div>
          <div className="bg-slate-900 p-4 sm:p-6 rounded-2xl shadow-xl border border-slate-800 text-slate-200 font-mono text-xs">
            <div className="text-teal-400 mb-2">// FEFO Batch Allocation Rule</div>
            <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
              <div className="flex justify-between text-slate-400">
                <span>Batch #</span>
                <span>Expiry</span>
                <span>Stock</span>
              </div>
              <div className="flex justify-between text-emerald-400 font-bold bg-emerald-950/40 p-2 rounded">
                <span>BATCH-X901</span>
                <span>2027-04</span>
                <span>45 units (Selected First)</span>
              </div>
              <div className="flex justify-between text-slate-300 p-2">
                <span>BATCH-Y104</span>
                <span>2028-11</span>
                <span>120 units</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
