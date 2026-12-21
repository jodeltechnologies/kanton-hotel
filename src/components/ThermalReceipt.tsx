"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

/** Leave room for the printer's unprintable edges, including when using Ctrl+P. */
export default function ThermalReceipt({ children, backHref, invoiceHref, label, editPanel }: {
  children: React.ReactNode; backHref: string; invoiceHref?: string; label: string; editPanel?: React.ReactNode;
}) {
  const [paper, setPaper] = useState<"58" | "80">("58");
  const [printing, setPrinting] = useState(false);
  const sheet = useRef<HTMLElement>(null);

  useEffect(() => {
    try {
      // Start with the compact layout rather than carrying over the old 80 mm default.
      const saved = localStorage.getItem("kanton.receipt.paper.v2");
      if (saved === "58" || saved === "80") setPaper(saved);
    } catch { /* Printing also works when browser storage is unavailable. */ }
  }, []);

  async function print() {
    setPrinting(true);
    try {
      // The receipt uses system fonts, so network font loading cannot hold up printing.
      await Promise.all(Array.from(sheet.current?.querySelectorAll("img") ?? []).map(async (img) => {
        try { await img.decode(); } catch { /* Text remains printable if the logo cannot load. */ }
      }));
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      window.print();
    } finally { setPrinting(false); }
  }

  return (
    <main className="receipt-page" data-paper={paper}>
      {editPanel && <div className="receipt-toolbar noprint" style={{ maxWidth: 680 }}>{editPanel}</div>}
      <div className="receipt-toolbar noprint">
        <div className="row">
          <Link className="btn ghost sm" href={backHref}>Back</Link>
          <label className="receipt-paper">Receipt paper
            <select value={paper} onChange={(event) => {
              const width = event.target.value === "58" ? "58" : "80";
              setPaper(width);
              try { localStorage.setItem("kanton.receipt.paper.v2", width); } catch { /* Optional preference. */ }
            }}>
              <option value="58">58 mm (compact)</option><option value="80">80 mm</option>
            </select>
          </label>
          <button type="button" className="btn" onClick={print} disabled={printing}>
            {printing ? "Preparing print" : label}
          </button>
          {invoiceHref && <Link className="btn ghost" href={invoiceHref}>See the full invoice</Link>}
        </div>
        <p className="small muted">Match the paper width to your thermal printer. The compact layout keeps amounts
          inside a 48 mm print area. For POS-58C, use the 58(48) mm roll, no margins, 100% scale and turn off browser headers and footers. If your driver supports continuous roll paper, choose it to avoid feeding unused paper.</p>
      </div>
      <article className="receipt-sheet" ref={sheet}>{children}</article>
    </main>
  );
}
