import { authedFetch } from "./auth";

// TEMP: Display target printer name when physical printers are not connected on this laptop.
// Set to false (or remove this block) once physical printers are connected in production.
export const SHOW_TEMP_PRINTER_NAME_BANNER = false;

function resolveTargetPrinterName(kind: "BILL" | "KOT", payload: any, apiPrinterLabel?: string): string {
  if (apiPrinterLabel) return apiPrinterLabel;
  if (kind === "BILL" && payload?.target === "WAITER_BILL") {
    return "RP 3220 star (Waiter Bill)";
  }
  if (kind === "BILL" && payload?.target === "PICKUP_BILL") {
    return "RP 3220 star (Pick Up Bill)";
  }
  if (kind === "BILL" && payload?.target === "DINEIN_BILL") {
    return "RP 3220 star (Dine-In Bill)";
  }
  const orderTypeStr = String(payload?.orderType || "").toUpperCase();
  if (kind === "KOT" && (payload?.target === "DINEIN_KOT" || orderTypeStr.includes("DINE"))) {
    return "RP 3220 star (Dine-In KOT)";
  }
  try {
    const customIp = localStorage.getItem("kapmeta_thermal_printer_ip");
    if (customIp) return `JP KOT & BILL (${customIp})`;
  } catch {}
  return "JP KOT & BILL (192.168.29.74)";
}

function showTempPrinterNameToast(printerName: string): void {
  if (!SHOW_TEMP_PRINTER_NAME_BANNER || typeof document === "undefined") return;
  const existing = document.getElementById("kapmeta-temp-printer-toast");
  if (existing) existing.remove();

  const el = document.createElement("div");
  el.id = "kapmeta-temp-printer-toast";
  el.style.position = "fixed";
  el.style.top = "16px";
  el.style.right = "16px";
  el.style.zIndex = "999999";
  el.style.background = "#0f172a";
  el.style.color = "#f8fafc";
  el.style.border = "2px solid #38bdf8";
  el.style.borderRadius = "10px";
  el.style.padding = "10px 16px";
  el.style.fontFamily = "system-ui, -apple-system, sans-serif";
  el.style.fontSize = "13px";
  el.style.fontWeight = "700";
  el.style.boxShadow = "0 10px 25px rgba(0, 0, 0, 0.35)";
  el.style.display = "flex";
  el.style.alignItems = "center";
  el.style.gap = "8px";
  el.textContent = `🖨️ Printer Selected: ${printerName}`;

  document.body.appendChild(el);
  setTimeout(() => {
    if (el.parentNode) el.remove();
  }, 4500);
}

/**
 * Shared thermal receipt & KOT slip printing utilities for KapMeta POS.
 * Attempts direct silent LAN thermal printing first, and falls back to a
 * painted off-screen iframe if no LAN thermal printer is reachable.
 */

export interface ThermalReceiptItem {
  name: string;
  qty: number;
  unitPriceMinor?: number;
  priceMinor: number;
}

export interface ThermalReceiptPayload {
  orderNumber: string;
  statusHeader?: string;
  subtitle?: string;
  outletName?: string;
  outletGstin?: string;
  outletAddress?: string;
  fssaiNumber?: string | null;
  tableNumber?: string | null;
  orderType?: string | null;
  orderChannel?: string | null;
  channelOrderRef?: string | null;
  cashierName?: string | null;
  tokenNumber?: string | null;
  coversCount?: number | null;
  deliveryOtp?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  customerAddress?: string | null;
  createdAt: string;
  items: ThermalReceiptItem[];
  totalSubtotalMinor: number;
  packagingChargeMinor?: number;
  discountMinor?: number;
  discountReason?: string | null;
  cgstMinor: number;
  sgstMinor: number;
  roundOffMinor?: number;
  grandTotalMinor: number;
  paymentMethod: string;
  paymentStatusLabel?: string;
  cashTenderedRupees?: number;
  changeDueRupees?: number;
  baseFontPx?: number;
  target?: "DEFAULT" | "WAITER_BILL" | "PICKUP_BILL" | "DINEIN_BILL";
  showPrintDialog?: boolean;
}

export interface ThermalKotItem {
  name: string;
  quantity: number;
  notes?: string | null;
  seatNumber?: number | null;
}

export interface ThermalKotPayload {
  ticketNumber: string | number;
  outletName?: string;
  orderType?: string;
  tableOrTag?: string;
  stationOrCaptainLabel: string;
  stationOrCaptainValue: string;
  createdAt?: string;
  items: ThermalKotItem[];
  baseFontPx?: number;
  target?: "DEFAULT" | "DINEIN_KOT";
  showPrintDialog?: boolean;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatPlainAmount(minor: number): string {
  return (Number(minor || 0) / 100).toFixed(2);
}

function formatSignedAmount(minor: number): string {
  const num = Number(minor || 0) / 100;
  return num >= 0 ? `+${num.toFixed(2)}` : num.toFixed(2);
}

function formatInr(minor: number): string {
  return `₹${formatPlainAmount(minor)}`;
}

export function formatOrderChannelLine(
  orderChannel?: string | null,
  channelOrderRef?: string | null,
  tableNumber?: string | null
): string {
  const channel = (orderChannel || "").trim();
  const ref = (channelOrderRef || "").trim();
  if (/^swiggy$/i.test(channel)) {
    return ref ? `From Swiggy [${ref}]` : "From Swiggy";
  }
  if (/^zomato$/i.test(channel)) {
    return ref ? `From Zomato [${ref}]` : "From Zomato";
  }
  if (/^dine[\s_-]?in$/i.test(channel) || !channel) {
    return tableNumber && tableNumber !== "Select Table" && tableNumber !== "Direct"
      ? `Dine In [Table ${tableNumber}]`
      : "Dine In";
  }
  return ref ? `${channel} [${ref}]` : channel;
}

export function formatReceiptDateParts(isoOrDate: string): { dateStr: string; timeStr: string } {
  const d = new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) {
    return { dateStr: isoOrDate, timeStr: "" };
  }
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yy = String(d.getFullYear()).slice(-2);
  const hh = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return { dateStr: `${dd}/${mm}/${yy}`, timeStr: `${hh}:${min}` };
}

export function getSavedReceiptFontSize(defaultSize = 10): number {
  if (typeof window === "undefined") return defaultSize;
  try {
    const saved = Number(localStorage.getItem("kapmeta_receipt_font_size"));
    if (saved >= 10 && saved <= 22) return saved;
  } catch {
    // Ignore storage read errors in restricted contexts
  }
  return defaultSize;
}

/**
 * Prints self-contained HTML inside a painted off-screen iframe.
 * Falls back to a popup window only if iframe creation fails.
 */
export function printHtmlDocument(html: string): void {
  if (typeof document === "undefined") return;

  // Prefer a top-level print window so Chromium's Print Preview compositor
  // renders thermal slips reliably with all printer settings ("More settings") enabled.
  try {
    const popup = window.open("", "kapmeta_print_preview", "width=420,height=720,scrollbars=yes");
    if (popup) {
      popup.document.open();
      popup.document.write(html);
      popup.document.close();
      let didPrint = false;
      const runPopupPrint = () => {
        if (didPrint) return;
        didPrint = true;
        popup.onafterprint = () => {
          setTimeout(() => {
            try { popup.close(); } catch {}
          }, 300);
        };
        setTimeout(() => {
          try {
            popup.focus();
            popup.print();
          } catch {}
        }, 200);
      };
      if (popup.document.readyState === "complete") {
        runPopupPrint();
      } else {
        popup.addEventListener("load", runPopupPrint, { once: true });
        setTimeout(runPopupPrint, 300);
      }
      return;
    }
  } catch {
    // Fall back to iframe if popup is blocked
  }

  const existing = document.querySelectorAll("iframe.kapmeta-print-frame");
  existing.forEach((node) => node.remove());

  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);

  const iframe = document.createElement("iframe");
  iframe.className = "kapmeta-print-frame";
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "1px";
  iframe.style.height = "1px";
  iframe.style.border = "0";
  iframe.style.pointerEvents = "none";

  let printed = false;
  const cleanup = () => {
    setTimeout(() => {
      if (iframe.parentNode) iframe.remove();
      try {
        URL.revokeObjectURL(blobUrl);
      } catch {}
    }, 1500);
  };

  iframe.onload = () => {
    if (printed) return;
    printed = true;
    const win = iframe.contentWindow;
    if (!win) {
      cleanup();
      return;
    }
    win.onafterprint = cleanup;
    setTimeout(() => {
      try {
        win.focus();
        win.print();
      } catch {
        cleanup();
      }
      setTimeout(cleanup, 120000);
    }, 150);
  };

  iframe.src = blobUrl;
  document.body.appendChild(iframe);
}

export function buildThermalReceiptHtml(bill: ThermalReceiptPayload, printerLabel?: string): string {
  const baseFontPx = Math.max(10, Math.min(22, Number(bill.baseFontPx || 10)));
  const headerPx = baseFontPx + 2;
  const totalPx = baseFontPx + 3;
  const subPx = Math.max(9, baseFontPx - 1);

  const { dateStr, timeStr } = formatReceiptDateParts(bill.createdAt);
  const channelStr = (bill.orderChannel || "").trim();
  const isSwiggy = /^swiggy$/i.test(channelStr);
  const isZomato = /^zomato$/i.test(channelStr);
  const isDineIn = /^dine[\s_-]?in$/i.test(channelStr) || (!isSwiggy && !isZomato && !/delivery|pick\s*up/i.test(channelStr));
  const channelLine = formatOrderChannelLine(bill.orderChannel, bill.channelOrderRef, bill.tableNumber);
  const cleanTable = bill.tableNumber && bill.tableNumber !== "Select Table" && bill.tableNumber !== "Direct" ? bill.tableNumber : "";
  const orderTypeDisplay = isDineIn
    ? (cleanTable ? `Dine In: ${cleanTable}` : "Dine In")
    : (bill.orderType || channelStr || "Delivery");
  const totalQty = (bill.items || []).reduce((sum, it) => sum + Number(it.qty || 1), 0);
  const roundOffMinor = Number(bill.roundOffMinor ?? 0);
  const channelBadge = bill.orderChannel ? ` [${bill.orderChannel}]` : "";

  const itemsRows = (bill.items || [])
    .map((it) => {
      const qty = Math.max(1, Number(it.qty || 1));
      const lineTotal = Number(it.priceMinor || 0);
      const unitMinor =
        it.unitPriceMinor !== undefined ? Number(it.unitPriceMinor) : Math.round(lineTotal / qty);
      return `
      <tr>
        <td style="padding: 4px 6px 4px 0; font-size: ${baseFontPx}px; font-weight: 600; vertical-align: top; word-break: break-word;">${escapeHtml(it.name)}</td>
        <td style="padding: 4px 2px; font-size: ${baseFontPx}px; font-weight: 600; text-align: center; white-space: nowrap; vertical-align: top;">${qty}</td>
        <td style="padding: 4px 4px; font-size: ${baseFontPx}px; font-weight: 600; text-align: right; white-space: nowrap; vertical-align: top;">${formatPlainAmount(unitMinor)}</td>
        <td style="padding: 4px 0 4px 4px; font-size: ${baseFontPx}px; font-weight: 600; text-align: right; white-space: nowrap; vertical-align: top;">${formatPlainAmount(lineTotal)}</td>
      </tr>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Bill #${escapeHtml(bill.orderNumber)}</title>
  <style>
    @page { margin: 2mm; }
    * { box-sizing: border-box; color: #000 !important; }
    html, body {
      margin: 0;
      padding: 2mm 3mm;
      width: 100%;
      max-width: 72mm;
      font-family: Verdana, Geneva, 'Segoe UI', Arial, sans-serif;
      font-variant-numeric: tabular-nums;
      font-size: ${baseFontPx}px;
      line-height: 1.35;
      color: #000 !important;
      background: #fff !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .center { text-align: center; }
    .line { border-top: 1px solid #000; margin: 5px 0; }
    .dashed { border-top: 1px dashed #000; margin: 5px 0; }
    .row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; margin: 2px 0; }
    .row > span:last-child { text-align: right; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th { border-bottom: 1px solid #000; padding: 3px 2px; font-size: ${subPx}px; font-weight: 700; }
    .summary-table td { padding: 2px 0; vertical-align: baseline; }
    .summary-label { text-align: right; padding-right: 8px !important; white-space: nowrap; }
    .summary-val { text-align: right; white-space: nowrap; }
  </style>
</head>
<body>
  ${SHOW_TEMP_PRINTER_NAME_BANNER && printerLabel ? `<div class="center" style="font-size: ${Math.max(10, subPx - 1)}px; font-weight: 800; border: 1px dashed #000; padding: 2px 4px; margin-bottom: 4px;">🖨️ PRINTER: ${escapeHtml(printerLabel)}</div>` : ""}
  <div class="center">
    <div style="font-size: ${subPx}px; font-weight: 800; letter-spacing: 0.5px;">${escapeHtml(bill.statusHeader || "PAID")}</div>
    ${bill.subtitle ? `<div style="font-size: ${subPx}px; font-weight: 600;">${escapeHtml(bill.subtitle)}</div>` : ""}
    <div style="font-size: ${headerPx}px; font-weight: 900; margin-top: 2px;">${escapeHtml((bill.outletName || "KAPMETA POS").toUpperCase())}</div>
    ${bill.outletAddress ? `<div style="font-size: ${subPx}px; margin-top: 1px;">${escapeHtml(bill.outletAddress)}</div>` : ""}
    ${bill.outletGstin ? `<div style="font-size: ${subPx}px; font-weight: 600; margin-top: 1px;">GSTIN : ${escapeHtml(bill.outletGstin)}</div>` : ""}
  </div>

  <div class="line"></div>
  ${!isDineIn ? `<div style="font-size: ${baseFontPx}px; font-weight: 800;">${escapeHtml(channelLine)}</div>` : ""}
  ${bill.deliveryOtp ? `<div class="center" style="font-size: ${subPx}px; font-weight: 800;">OTP: ${escapeHtml(bill.deliveryOtp)}</div>` : ""}
  <div style="font-size: ${subPx}px; font-weight: 600; margin-top: 1px;">Name: ${escapeHtml(bill.customerName || "")}${bill.customerPhone ? ` (${escapeHtml(bill.customerPhone)})` : ""}</div>
  ${bill.customerAddress ? `<div style="font-size: ${subPx}px; margin-top: 1px;">Adr: ${escapeHtml(bill.customerAddress)}</div>` : ""}

  <div class="line"></div>
  <div class="row" style="font-size: ${subPx}px;">
    <span>Date: ${escapeHtml(dateStr)}${timeStr ? `<br/>${escapeHtml(timeStr)}` : ""}</span>
    <span style="font-weight: 800;">${escapeHtml(orderTypeDisplay)}</span>
  </div>
  <div class="row" style="font-size: ${subPx}px; margin-top: 3px;">
    <span>Cashier: ${escapeHtml(bill.cashierName || "biller")}</span>
    <span>Bill No.: <strong>${escapeHtml(bill.orderNumber)}</strong></span>
  </div>
  ${(bill.tokenNumber || (isDineIn && bill.coversCount)) ? `
    <div class="row" style="font-size: ${subPx}px; margin-top: 2px;">
      <span>${bill.tokenNumber ? `<strong style="font-size: ${baseFontPx}px;">Token No.: ${escapeHtml(bill.tokenNumber)}</strong>` : ""}</span>
      <span>${isDineIn && bill.coversCount ? `Persons: ${escapeHtml(bill.coversCount)}` : ""}</span>
    </div>
  ` : ""}

  <div class="line"></div>
  <table>
    <colgroup>
      <col style="width: auto;" />
      <col style="width: 34px;" />
      <col style="width: 60px;" />
      <col style="width: 70px;" />
    </colgroup>
    <thead>
      <tr>
        <th style="text-align: left;">Item</th>
        <th style="text-align: center;">Qty.</th>
        <th style="text-align: right;">Price</th>
        <th style="text-align: right;">Amount</th>
      </tr>
    </thead>
    <tbody>${itemsRows}</tbody>
  </table>
  <div class="line"></div>

  <table class="summary-table">
    <colgroup>
      <col style="width: auto;" />
      <col style="width: 112px;" />
      <col style="width: 78px;" />
    </colgroup>
    <tbody>
      <tr style="font-size: ${baseFontPx}px; font-weight: 600;">
        <td style="text-align: left; white-space: nowrap;">Total Qty: ${totalQty}</td>
        <td class="summary-label">Sub Total</td>
        <td class="summary-val">${formatPlainAmount(bill.totalSubtotalMinor)}</td>
      </tr>
      ${Number(bill.packagingChargeMinor || 0) > 0 ? `
      <tr style="font-size: ${subPx}px;">
        <td colspan="2" class="summary-label">Packaging Charge</td>
        <td class="summary-val">${formatPlainAmount(Number(bill.packagingChargeMinor || 0))}</td>
      </tr>` : ""}
      ${Number(bill.discountMinor || 0) > 0 ? `
      <tr style="font-size: ${subPx}px; font-weight: 600;">
        <td colspan="2" class="summary-label">Discount (${escapeHtml(bill.discountReason || "Courtesy")})</td>
        <td class="summary-val">-${formatPlainAmount(Number(bill.discountMinor || 0))}</td>
      </tr>` : ""}
      <tr style="font-size: ${subPx}px;">
        <td></td>
        <td class="summary-label">${isDineIn ? "CGST 2.5%" : "SGST 2.5%"}</td>
        <td class="summary-val">${formatPlainAmount(isDineIn ? bill.cgstMinor : bill.sgstMinor)}</td>
      </tr>
      <tr style="font-size: ${subPx}px;">
        <td></td>
        <td class="summary-label">${isDineIn ? "SGST 2.5%" : "CGST 2.5%"}</td>
        <td class="summary-val">${formatPlainAmount(isDineIn ? bill.sgstMinor : bill.cgstMinor)}</td>
      </tr>
    </tbody>
  </table>

  <div class="line"></div>
  <table class="summary-table">
    <colgroup>
      <col style="width: auto;" />
      <col style="width: 112px;" />
      <col style="width: 78px;" />
    </colgroup>
    <tbody>
      <tr style="font-size: ${subPx}px;">
        <td></td>
        <td class="summary-label">Round off</td>
        <td class="summary-val">${formatSignedAmount(roundOffMinor)}</td>
      </tr>
      <tr style="font-size: ${totalPx}px; font-weight: 900;">
        <td colspan="2" class="summary-label">Grand Total</td>
        <td class="summary-val">${formatInr(bill.grandTotalMinor)}</td>
      </tr>
    </tbody>
  </table>

  ${!isDineIn ? `
    <div style="font-size: ${subPx}px; font-weight: 600; margin-top: 3px;">
      Paid via ${escapeHtml(bill.paymentMethod)}${escapeHtml(channelBadge)}${bill.paymentStatusLabel ? ` (${escapeHtml(bill.paymentStatusLabel)})` : ""}
    </div>
  ` : ""}
  ${bill.cashTenderedRupees !== undefined ? `
    <div class="row" style="font-size: ${subPx}px;"><span>Cash Tendered:</span><span>₹${Number(bill.cashTenderedRupees).toFixed(2)}</span></div>
    <div class="row" style="font-size: ${subPx}px;"><span>Change Returned:</span><span>₹${Number(bill.changeDueRupees || 0).toFixed(2)}</span></div>
  ` : ""}

  ${(isSwiggy || isZomato) ? `
    <div class="line"></div>
    <div style="font-size: ${subPx}px; font-weight: 700;">Tax to be paid under section 9(5) by Eco</div>
  ` : ""}

  <div class="line"></div>
  <div class="center" style="font-size: ${subPx}px; font-weight: 600; margin-top: 4px;">
    ${bill.fssaiNumber ? `<div>FSSAI Lic No. ${escapeHtml(bill.fssaiNumber)}</div>` : ""}
    <div style="margin-top: 2px;">Thank You. Please Visit Again.</div>
  </div>
</body>
</html>`;
}

async function tryDirectThermalPrint(
  kind: "BILL" | "KOT",
  payload: unknown
): Promise<{ printed: boolean; printerLabel: string }> {
  let apiPrinterLabel: string | undefined;
  try {
    let printerIp: string | undefined;
    try {
      printerIp = localStorage.getItem("kapmeta_thermal_printer_ip") || undefined;
    } catch {}
    const res = await authedFetch("/orders/print-direct", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, payload, printerIp }),
    });
    if (res.ok) {
      const data = await res.json();
      apiPrinterLabel = typeof data?.targetPrinterLabel === "string" ? data.targetPrinterLabel : undefined;
      return {
        printed: Boolean(data?.printed),
        printerLabel: resolveTargetPrinterName(kind, payload, apiPrinterLabel),
      };
    }
  } catch {
    // Fallback to browser iframe print
  }
  return {
    printed: false,
    printerLabel: resolveTargetPrinterName(kind, payload, apiPrinterLabel),
  };
}

export function printThermalReceipt(bill: ThermalReceiptPayload): void {
  if (bill.showPrintDialog) {
    const printerLabel = resolveTargetPrinterName("BILL", bill);
    showTempPrinterNameToast(printerLabel);
    printHtmlDocument(buildThermalReceiptHtml(bill, printerLabel));
    return;
  }
  tryDirectThermalPrint("BILL", bill).then(({ printed, printerLabel }) => {
    if (!printed) {
      showTempPrinterNameToast(printerLabel);
      printHtmlDocument(buildThermalReceiptHtml(bill, printerLabel));
    }
  });
}

export function buildThermalKotHtml(kot: ThermalKotPayload, printerLabel?: string): string {
  const baseFontPx = Math.max(10, Math.min(20, Number(kot.baseFontPx || 10)));
  const subPx = Math.max(9, baseFontPx - 1);
  const { dateStr, timeStr } = formatReceiptDateParts(kot.createdAt || new Date().toISOString());
  const shortKotNo = String(kot.ticketNumber || "").replace(/^KOT-\d+-/i, "").replace(/^KOT-?/i, "") || String(kot.ticketNumber || "1");
  const modeDisplay = (kot.orderType || "TAKE AWAY").toUpperCase();
  const billerValue = kot.stationOrCaptainValue || "biller";

  const itemsHtml = (kot.items || [])
    .map(
      (it) => `
      <tr>
        <td style="font-size: ${baseFontPx}px; font-weight: 700; vertical-align: top; padding: 4px 6px 4px 0;">
          ${escapeHtml(it.name)}
          ${it.seatNumber ? `<span style="font-size: ${subPx}px; font-weight: 600;"> [Seat #${it.seatNumber}]</span>` : ""}
          ${it.notes ? `<div style="font-size: ${subPx}px; font-weight: 600; margin-top: 2px;">↳ ${escapeHtml(it.notes)}</div>` : ""}
        </td>
        <td style="width: 40px; font-size: ${baseFontPx}px; font-weight: 700; text-align: right; vertical-align: top; padding: 4px 0;">${it.quantity}</td>
      </tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>KOT - ${escapeHtml(shortKotNo)}</title>
  <style>
    @page { margin: 2mm; }
    * { box-sizing: border-box; color: #000 !important; }
    html, body {
      margin: 0;
      padding: 2mm 3mm;
      width: 100%;
      max-width: 72mm;
      font-family: Verdana, Geneva, 'Segoe UI', Arial, sans-serif;
      font-variant-numeric: tabular-nums;
      font-size: ${baseFontPx}px;
      line-height: 1.35;
      color: #000 !important;
      background: #fff !important;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .center { text-align: center; }
    .dashed { border-top: 1px dashed #000; margin: 5px 0; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 2px; }
    th { padding: 3px 0; font-size: ${subPx}px; font-weight: 700; }
  </style>
</head>
<body>
  ${SHOW_TEMP_PRINTER_NAME_BANNER && printerLabel ? `<div class="center" style="font-size: ${Math.max(10, subPx - 1)}px; font-weight: 800; border: 1px dashed #000; padding: 2px 4px; margin-bottom: 4px;">🖨️ PRINTER: ${escapeHtml(printerLabel)}</div>` : ""}
  <div class="center">
    <div style="font-size: ${baseFontPx}px; font-weight: 600;">${escapeHtml(dateStr)} ${escapeHtml(timeStr)}</div>
    <div style="font-size: ${baseFontPx + 2}px; font-weight: 700; margin-top: 2px;">KOT - ${escapeHtml(shortKotNo)}</div>
    <div style="font-size: ${baseFontPx + 1}px; font-weight: 900; margin-top: 2px;">${escapeHtml(modeDisplay)}${kot.tableOrTag && kot.tableOrTag !== "Direct" && kot.tableOrTag !== "Walk-In" ? ` (${escapeHtml(kot.tableOrTag)})` : ""}</div>
  </div>
  <div class="dashed"></div>
  <div style="font-size: ${baseFontPx}px; font-weight: 600;">Biller: ${escapeHtml(billerValue)}</div>
  <div class="dashed"></div>
  <table>
    <colgroup>
      <col style="width: auto;" />
      <col style="width: 42px;" />
    </colgroup>
    <thead>
      <tr>
        <th style="text-align: left;">Item</th>
        <th style="text-align: right;">Qt</th>
      </tr>
    </thead>
    <tbody>${itemsHtml}</tbody>
  </table>
</body>
</html>`;
}

export function printThermalKot(kot: ThermalKotPayload): void {
  if (kot.showPrintDialog) {
    const printerLabel = resolveTargetPrinterName("KOT", kot);
    showTempPrinterNameToast(printerLabel);
    printHtmlDocument(buildThermalKotHtml(kot, printerLabel));
    return;
  }
  tryDirectThermalPrint("KOT", kot).then(({ printed, printerLabel }) => {
    if (!printed) {
      showTempPrinterNameToast(printerLabel);
      printHtmlDocument(buildThermalKotHtml(kot, printerLabel));
    }
  });
}
