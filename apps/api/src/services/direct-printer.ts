import net from "net";
import fs from "fs";
import os from "os";
import path from "path";
import { execFile } from "child_process";

const ESC = "\x1b";
const GS = "\x1d";
const CMD_INIT = `${ESC}@`;
const CMD_ALIGN_LEFT = `${ESC}a\x00`;
const CMD_ALIGN_CENTER = `${ESC}a\x01`;
const CMD_BOLD_ON = `${ESC}E\x01`;
const CMD_BOLD_OFF = `${ESC}E\x00`;
const CMD_SIZE_NORMAL = `${GS}!\x00`;
const CMD_SIZE_DOUBLE_H = `${GS}!\x01`;
const CMD_SIZE_LARGE = `${GS}!\x11`;
const CMD_CUT = `${GS}V\x42\x00`;

const LINE_WIDTH = 42;

function visibleLen(str: string): number {
  return str.replace(/\x1b[\s\S]{1,2}|\x1d[\s\S]{1,2}/g, "").length;
}

function padRow(left: string, right: string, width = LINE_WIDTH): string {
  const rightVis = visibleLen(right);
  const maxLeft = Math.max(0, width - rightVis - 1);
  const l = visibleLen(left) > maxLeft ? left.slice(0, maxLeft) : left;
  const spaces = Math.max(1, width - visibleLen(l) - rightVis);
  return `${l}${" ".repeat(spaces)}${right}`;
}

function divider(char = "-"): string {
  return char.repeat(LINE_WIDTH);
}

function moneyPlain(minor: number): string {
  return (Number(minor || 0) / 100).toFixed(2);
}

function signedMoney(minor: number): string {
  const n = Number(minor || 0) / 100;
  return n >= 0 ? `+${n.toFixed(2)}` : n.toFixed(2);
}

function dateParts(iso?: string): { d: string; t: string } {
  const dt = iso ? new Date(iso) : new Date();
  if (Number.isNaN(dt.getTime())) return { d: "", t: "" };
  const dd = String(dt.getDate()).padStart(2, "0");
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const yy = String(dt.getFullYear()).slice(-2);
  const hh = String(dt.getHours()).padStart(2, "0");
  const mi = String(dt.getMinutes()).padStart(2, "0");
  return { d: `${dd}/${mm}/${yy}`, t: `${hh}:${mi}` };
}

export async function sendRawToThermalPrinter(
  ip: string,
  port: number,
  content: string
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      try {
        socket.destroy();
      } catch {}
      if (err) reject(err);
      else resolve();
    };

    socket.setTimeout(3500);
    socket.on("timeout", () => finish(new Error(`Printer ${ip}:${port} timed out`)));
    socket.on("error", (err) => finish(err));
    socket.connect(port, ip, () => {
      socket.write(Buffer.from(content, "latin1"), (writeErr) => {
        if (writeErr) return finish(writeErr);
        socket.end(() => finish());
      });
    });
  });
}

export async function sendRawToWindowsPrinter(
  printerName: string,
  content: string
): Promise<void> {
  const tmpFile = path.join(os.tmpdir(), `kapmeta_raw_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.bin`);
  await fs.promises.writeFile(tmpFile, Buffer.from(content, "latin1"));

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Runtime.InteropServices;
public class RawPrinterHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
  public class DOCINFOA {
    [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
  }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool ClosePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true, CallingConvention = CallingConvention.StdCall)]
  public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);

  public static void SendFile(string printerName, string filePath) {
    byte[] bytes = File.ReadAllBytes(filePath);
    IntPtr hPrinter = IntPtr.Zero;
    DOCINFOA di = new DOCINFOA();
    di.pDocName = "KapMeta POS Ticket";
    di.pDataType = "RAW";
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new Exception("OpenPrinter failed for " + printerName + " (err " + Marshal.GetLastWin32Error() + ")");
    }
    try {
      if (!StartDocPrinter(hPrinter, 1, di)) throw new Exception("StartDocPrinter failed");
      try {
        if (!StartPagePrinter(hPrinter)) throw new Exception("StartPagePrinter failed");
        try {
          IntPtr pUnmanaged = Marshal.AllocCoTaskMem(bytes.Length);
          try {
            Marshal.Copy(bytes, 0, pUnmanaged, bytes.Length);
            int written = 0;
            if (!WritePrinter(hPrinter, pUnmanaged, bytes.Length, out written)) {
              throw new Exception("WritePrinter failed");
            }
          } finally {
            Marshal.FreeCoTaskMem(pUnmanaged);
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@
[RawPrinterHelper]::SendFile('${printerName.replace(/'/g, "''")}', '${tmpFile.replace(/'/g, "''")}')
`;

  return new Promise((resolve, reject) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], { timeout: 10000 }, (err, _stdout, stderr) => {
      fs.promises.unlink(tmpFile).catch(() => {});
      if (err) {
        reject(new Error(stderr?.trim() || err.message));
      } else {
        resolve();
      }
    });
  });
}

export function formatEscPosBill(bill: any): string {
  const lines: string[] = [];
  const { d, t } = dateParts(bill.createdAt);
  const channelStr = String(bill.orderChannel || "").trim();
  const isSwiggy = /^swiggy$/i.test(channelStr);
  const isZomato = /^zomato$/i.test(channelStr);
  const isDineIn =
    /^dine[\s_-]?in$/i.test(channelStr) ||
    (!isSwiggy && !isZomato && !/delivery|pick\s*up/i.test(channelStr));
  const cleanTable =
    bill.tableNumber && bill.tableNumber !== "Select Table" && bill.tableNumber !== "Direct"
      ? String(bill.tableNumber)
      : "";
  const orderTypeDisplay = isDineIn
    ? cleanTable
      ? `Dine In: ${cleanTable}`
      : "Dine In"
    : bill.orderType || channelStr || "Delivery";

  lines.push(CMD_INIT);
  lines.push(CMD_ALIGN_CENTER, CMD_BOLD_ON, CMD_SIZE_NORMAL);
  lines.push(String(bill.statusHeader || "PAID"));
  if (bill.subtitle) lines.push(String(bill.subtitle));
  lines.push(CMD_SIZE_DOUBLE_H);
  lines.push(String(bill.outletName || "KAPMETA POS").toUpperCase());
  lines.push(CMD_SIZE_NORMAL, CMD_BOLD_OFF);
  if (bill.outletAddress) lines.push(String(bill.outletAddress));
  if (bill.outletGstin) lines.push(`GSTIN : ${bill.outletGstin}`);

  lines.push(CMD_ALIGN_LEFT, divider("-"));
  if (!isDineIn) {
    const ref = bill.channelOrderRef ? `[${bill.channelOrderRef}]` : "";
    lines.push(`${CMD_BOLD_ON}From ${channelStr || orderTypeDisplay}${ref}${CMD_BOLD_OFF}`);
  }
  if (bill.deliveryOtp) {
    lines.push(CMD_ALIGN_CENTER + `${CMD_BOLD_ON}OTP: ${bill.deliveryOtp}${CMD_BOLD_OFF}` + CMD_ALIGN_LEFT);
  }
  lines.push(`Name: ${bill.customerName || ""}${bill.customerPhone ? ` (${bill.customerPhone})` : ""}`);
  if (bill.customerAddress) lines.push(`Adr: ${bill.customerAddress}`);

  lines.push(divider("-"));
  lines.push(padRow(`Date: ${d} ${t}`, `${CMD_BOLD_ON}${orderTypeDisplay}${CMD_BOLD_OFF}`));
  lines.push(padRow(`Cashier: ${bill.cashierName || "biller"}`, `Bill No.: ${bill.orderNumber || ""}`));
  if (bill.tokenNumber || (isDineIn && bill.coversCount)) {
    lines.push(
      padRow(
        bill.tokenNumber ? `Token No.: ${bill.tokenNumber}` : "",
        isDineIn && bill.coversCount ? `Persons: ${bill.coversCount}` : ""
      )
    );
  }

  lines.push(divider("-"));
  lines.push(`${CMD_BOLD_ON}Item                 Qty   Price    Amount${CMD_BOLD_OFF}`);
  lines.push(divider("-"));

  let totalQty = 0;
  for (const it of bill.items || []) {
    const qty = Math.max(1, Number(it.qty || 1));
    totalQty += qty;
    const lineMinor = Number(it.priceMinor || 0);
    const unitMinor =
      it.unitPriceMinor !== undefined ? Number(it.unitPriceMinor) : Math.round(lineMinor / qty);
    const nameStr = String(it.name || "Item").slice(0, 20).padEnd(20, " ");
    const qtyStr = String(qty).padStart(4, " ");
    const priceStr = moneyPlain(unitMinor).padStart(8, " ");
    const amtStr = moneyPlain(lineMinor).padStart(10, " ");
    lines.push(`${nameStr}${qtyStr}${priceStr}${amtStr}`);
  }

  lines.push(divider("-"));
  lines.push(padRow(`Total Qty: ${totalQty}`, `Sub Total ${moneyPlain(bill.totalSubtotalMinor).padStart(10, " ")}`));
  if (Number(bill.packagingChargeMinor || 0) > 0) {
    lines.push(padRow("Packaging Charge", moneyPlain(bill.packagingChargeMinor).padStart(10, " ")));
  }
  if (Number(bill.discountMinor || 0) > 0) {
    lines.push(padRow(`Discount (${bill.discountReason || "Courtesy"})`, `-${moneyPlain(bill.discountMinor)}`.padStart(10, " ")));
  }
  lines.push(padRow("", `CGST 2.5% ${moneyPlain(bill.cgstMinor).padStart(10, " ")}`));
  lines.push(padRow("", `SGST 2.5% ${moneyPlain(bill.sgstMinor).padStart(10, " ")}`));
  lines.push(divider("-"));
  lines.push(padRow("", `Round off ${signedMoney(bill.roundOffMinor || 0).padStart(10, " ")}`));
  lines.push(`${CMD_BOLD_ON}${CMD_SIZE_DOUBLE_H}${padRow("Grand Total", `Rs.${moneyPlain(bill.grandTotalMinor)}`)}${CMD_SIZE_NORMAL}${CMD_BOLD_OFF}`);

  if (!isDineIn && bill.paymentMethod) {
    lines.push(divider("-"));
    lines.push(`Paid via ${bill.paymentMethod}${channelStr ? ` [${channelStr}]` : ""}`);
  }
  if (isSwiggy || isZomato) {
    lines.push(divider("-"));
    lines.push("Tax to be paid under section 9(5) by Eco");
  }

  lines.push(divider("-"));
  lines.push(CMD_ALIGN_CENTER);
  if (bill.fssaiNumber) lines.push(`FSSAI Lic No. ${bill.fssaiNumber}`);
  lines.push("Thank You. Please Visit Again.");
  lines.push("\n\n\n" + CMD_CUT);
  return lines.join("\n");
}

export function formatEscPosKot(kot: any): string {
  const lines: string[] = [];
  const { d, t } = dateParts(kot.createdAt);
  const shortKotNo =
    String(kot.ticketNumber || "").replace(/^KOT-\d+-/i, "").replace(/^KOT-?/i, "") ||
    String(kot.ticketNumber || "1");
  const modeDisplay = String(kot.orderType || "TAKE AWAY").toUpperCase();
  const tag =
    kot.tableOrTag && kot.tableOrTag !== "Direct" && kot.tableOrTag !== "Walk-In"
      ? ` (${kot.tableOrTag})`
      : "";

  lines.push(CMD_INIT);
  lines.push(CMD_ALIGN_CENTER, CMD_SIZE_NORMAL);
  lines.push(`${d} ${t}`);
  lines.push(`${CMD_BOLD_ON}${CMD_SIZE_LARGE}KOT - ${shortKotNo}${CMD_SIZE_NORMAL}`);
  lines.push(`${CMD_SIZE_DOUBLE_H}${modeDisplay}${tag}${CMD_SIZE_NORMAL}${CMD_BOLD_OFF}`);
  lines.push(CMD_ALIGN_LEFT, divider("-"));
  lines.push(`Biller: ${kot.stationOrCaptainValue || "biller"}`);
  lines.push(divider("-"));
  lines.push(`${CMD_BOLD_ON}${padRow("Item", "Qt")}${CMD_BOLD_OFF}`);
  for (const it of kot.items || []) {
    lines.push(`${CMD_BOLD_ON}${padRow(String(it.name || "Item"), String(it.quantity || 1))}${CMD_BOLD_OFF}`);
    if (it.notes) lines.push(`  -> ${it.notes}`);
  }
  lines.push("\n\n\n" + CMD_CUT);
  return lines.join("\n");
}
