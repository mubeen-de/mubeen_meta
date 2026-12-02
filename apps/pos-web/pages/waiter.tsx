import React, { useState, useEffect, useMemo, useRef } from "react";
import Head from "next/head";
import Link from "next/link";
import { authedFetch, useAuthGuard, logout } from "../lib/auth";
import { useKapmetaSocket } from "../lib/useKapmetaSocket";
import { posAudio } from "../lib/posAudio";
import { printThermalReceipt, getSavedReceiptFontSize } from "../lib/posPrint";
import CaptainNavDrawer from "../components/CaptainNavDrawer";
import UnsuccessfulKotModal from "../components/UnsuccessfulKotModal";
import LanServerDiscoveryModal from "../components/LanServerDiscoveryModal";
import CaptainPinLoginModal from "../components/CaptainPinLoginModal";
import WaiterCashTipsCalculator from "../components/WaiterCashTipsCalculator";
import CaptainStationModal from "../components/CaptainStationModal";
import CaptainMenuQrModal from "../components/CaptainMenuQrModal";
import AttractiveMenuItemCard, { MenuItemData } from "../components/menu/AttractiveMenuItemCard";
import MenuCustomizerModal, { CustomizedItemSelection } from "../components/menu/MenuCustomizerModal";
import { DietaryFilter } from "../components/menu/CategoryNavbar";

interface MenuItem {
  id: string;
  name: string;
  category: string;
  description: string;
  priceMinor: number;
  isVeg: boolean;
  isStocked: boolean;
  stockQty: number;
  icon: string;
  imageUrl?: string;
}

interface RawMenuItemApi extends Omit<MenuItem, "isStocked" | "stockQty" | "category"> {
  categoryName: string;
  availability: { isStocked: boolean; stockQty: number; version: number } | null;
}

interface DiningTable {
  id: string;
  tableNumber: string;
  capacity: number;
  section: string;
  status: "VACANT" | "OCCUPIED" | "BILLING" | "DIRTY";
  isActive: boolean;
  totalMinor?: number;
  kitchenStage?: "QUEUED" | "COOKING" | "READY" | "SERVED" | null;
  orderStatus?: string | null;
  currentOrderId?: string | null;
  waiterId?: string | null;
  waiterName?: string | null;
  mergeGroupId?: string | null;
  mergePrimaryTableId?: string | null;
  mergedWith?: string[];
  isMergePrimary?: boolean;
  currentOrder?: {
    id: string;
    waiterId?: string | null;
    waiterName?: string | null;
    grandTotalPaise?: number;
    totalAmount?: number;
    kots?: { id: string; ticketNumber: string; status: string }[];
  } | null;
}

type Course = "STARTER" | "MAIN" | "DESSERT" | "BEVERAGE";
const COURSES: Course[] = ["STARTER", "MAIN", "DESSERT", "BEVERAGE"];

interface CartItem {
  item: MenuItem;
  quantity: number;
  notes: string;
  course: Course;
  seatNumber?: number | null;
}

interface KOTTicket {
  id: string;
  orderId?: string | null;
  ticketNumber: string;
  status: "QUEUED" | "PREPARING" | "READY" | "SERVED";
  createdAt: string;
  tableNumber?: string | null;
  kotItems: {
    id: string;
    quantity: number;
    notes: string | null;
    course: Course | null;
    menuItem: { name: string };
  }[];
}

interface OrderDetail {
  id: string;
  orderNumber: string;
  status: string;
  grandTotalMinor: string;
  items: {
    id: string;
    menuItemId: string;
    menuItemName: string;
    quantity: number;
    unitPriceMinor: string;
    subtotalMinor: string;
    notes: string | null;
    isVoided: boolean;
    course: string | null;
    seatNumber: number | null;
    kitchenStatus?: string | null;
  }[];
}

interface BillItem {
  id: string;
  name: string;
  quantity: number;
  unitPriceMinor: string | number;
  subtotalMinor: string | number;
  course?: string | null;
  seatNumber?: number | null;
  notes?: string | null;
}

interface BillData {
  orderId: string;
  orderNumber: string;
  subtotalMinor: string;
  discountTotalMinor: string;
  taxTotalMinor: string;
  tipTotalMinor: string;
  serviceChargeTotalMinor: string;
  grandTotalMinor: string;
  paidMinor: string;
  dueMinor: string;
  items?: BillItem[];
}

interface SeatBillData {
  seatNumber: number | null;
  subtotalMinor: string;
  paidMinor: string;
}

interface QueuedRequest {
  id: string;
  url: string;
  method: string;
  body: any;
}

function kitchenItemLabel(status?: string | null): string {
  if (status === "SERVED") return "Served";
  if (status === "READY") return "Ready";
  if (status === "PREPARING" || status === "COOKING" || status === "IN_PREPARATION") return "Cooking";
  if (status === "QUEUED" || status === "KOT_CREATED" || status === "PENDING") return "In kitchen";
  return "Ticketed";
}

const OFFLINE_QUEUE_KEY = "kapmeta_waiter_offline_queue";

function loadOfflineQueue(): QueuedRequest[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveOfflineQueue(queue: QueuedRequest[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
}

async function syncOfflineQueue() {
  if (typeof window === "undefined") return;
  const queue = loadOfflineQueue();
  if (queue.length === 0) return;
  const remaining: QueuedRequest[] = [];
  for (const item of queue) {
    try {
      const res = await authedFetch(item.url, {
        method: item.method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(item.body),
      });
      if (!res.ok) remaining.push(item);
    } catch {
      remaining.push(item);
    }
  }
  saveOfflineQueue(remaining);
}

// ----------------------------------------------------
// Web Audio API: Uses shared unlocked posAudio bell chime for Food Ready & pickup
// ----------------------------------------------------
function playPickupBeep() {
  posAudio.playFoodReadyBell();
}

const ORDER_CATEGORIES = [
  "Breakfast",
  "Meal Box (Online)",
  "Cold Beverage",
  "Hot Beverages",
  "Soup(Veg)",
  "Meals",
  "Soup(Non-Veg)",
  "Chinese Starters (Veg)",
  "Chinese Starters (Non-Veg)",
  "Tandoori Starters (Veg)",
  "Tandoori Starters (Non-Veg)",
  "Curries (Veg)",
  "Curries (Non-Veg)",
  "Roti",
  "Noodles (Veg)",
];

const DEFAULT_WAITER_TABLES: DiningTable[] = [];

// Offline/network-failure fallback ONLY — used when /menu/items cannot be reached.
// This is NOT the happy-path default; the captain tablet always fetches live menu
// data from the API on mount (see fetchMenu below).
const OFFLINE_FALLBACK_MENU_ITEMS: MenuItem[] = [
  // Breakfast Items (Exact Match)
  { id: "bk_1", name: "(2) Idly (1) Vada", category: "Breakfast", description: "Fresh steamed idlies with crispy medu vada & piping hot sambar", priceMinor: 7000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_2", name: "(S) Idly", category: "Breakfast", description: "Single steamed soft idly served with coconut chutney", priceMinor: 4000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_3", name: "(S) Idly (S) Vada", category: "Breakfast", description: "Single idly and single vada combo", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_4", name: "(S) Idly (S) Vada Sambar", category: "Breakfast", description: "Idly & vada dipped in aromatic south Indian sambar", priceMinor: 6500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "bk_5", name: "(S) Idly Sambar", category: "Breakfast", description: "Single idly dipped in hot sambar", priceMinor: 4500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "bk_6", name: "(S) Vada", category: "Breakfast", description: "Single crisp golden brown medu vada", priceMinor: 4500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍩" },
  { id: "bk_7", name: "(S) Vada Sambar", category: "Breakfast", description: "Single crisp vada submerged in flavourful sambar", priceMinor: 5000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "bk_8", name: "70 Mm Dosa", category: "Breakfast", description: "Extra-long jumbo crisp dosa served with 3 chutneys", priceMinor: 11000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_9", name: "Butter Masala Dosa", category: "Breakfast", description: "Crisp golden crepe smeared with Amul butter & potato masala", priceMinor: 9500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_10", name: "Chitti Pesarattu", category: "Breakfast", description: "Mini green gram crepes loaded with chopped onions & ginger", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_11", name: "Extra Aloo", category: "Breakfast", description: "Portion of spicy spiced potato stuffing", priceMinor: 2500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥔" },
  { id: "bk_12", name: "Extra Poori", category: "Breakfast", description: "Single freshly puffed golden poori", priceMinor: 3000, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "bk_13", name: "Ghee Karam Idly", category: "Breakfast", description: "Bite-sized button idlies tossed in spicy Guntur podi and pure ghee", priceMinor: 7500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_14", name: "Ghee Karvepaaku Podi Dosa", category: "Breakfast", description: "Curry leaf podi sprinkled dosa with generous desi ghee", priceMinor: 10500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_15", name: "Ghee Podi Dosa", category: "Breakfast", description: "Crispy dosa layered with spicy gun-powder and clarified butter", priceMinor: 9500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_16", name: "Ghee Podi Rava Dosa", category: "Breakfast", description: "Semolina net dosa roasted crisp with podi and ghee", priceMinor: 11500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_17", name: "Idly (2)", category: "Breakfast", description: "Pair of steamed rice cakes served with sambar & chutney", priceMinor: 5000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_18", name: "Idly Sambar", category: "Breakfast", description: "2 steamed idlies floating in fresh piping hot sambar", priceMinor: 5500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "bk_19", name: "Masala Dosa", category: "Breakfast", description: "Classic Bengaluru style crispy dosa stuffed with potato bhaji", priceMinor: 8000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_20", name: "Onion Dosa", category: "Breakfast", description: "Crispy dosa topped with caramelised chopped onions", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_21", name: "Onion Rava Dosa", category: "Breakfast", description: "Semolina lace crepe loaded with crushed onions & cumin", priceMinor: 10000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_22", name: "Onion Uttapam", category: "Breakfast", description: "Thick spongy rice pancake studded with juicy onions and chillies", priceMinor: 9000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_23", name: "Paneer Dosa", category: "Breakfast", description: "Thin crepe loaded with shredded seasoned cottage cheese", priceMinor: 11000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_24", name: "Paper Dosa", category: "Breakfast", description: "Wafer-thin ultra-crisp golden roast dosa", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_25", name: "Pesarattu", category: "Breakfast", description: "Whole moong dal savoury crepe served with ginger allam pachadi", priceMinor: 7500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_26", name: "Plain Dosa", category: "Breakfast", description: "Traditional fermented rice-lentil golden roasted crepe", priceMinor: 6500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_27", name: "Poori", category: "Breakfast", description: "3 fluffy deep-fried wheat breads served with potato sagu", priceMinor: 7000, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "bk_28", name: "Rava Dosa", category: "Breakfast", description: "Crisp instant semolina crepe roasted with green chillies & ginger", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_29", name: "Set Dosa", category: "Breakfast", description: "3 soft, spongy and fluffy dosas with sagu and coconut chutney", priceMinor: 8000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥞" },
  { id: "bk_30", name: "Thatte Idly", category: "Breakfast", description: "Famous Karnataka flat plate idly served with red chilli chutney & ghee", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥟" },
  { id: "bk_31", name: "Vada", category: "Breakfast", description: "2 crispy savoury lentil fritters with aromatic curry leaves", priceMinor: 5000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍩" },
  { id: "bk_32", name: "Vada Sambar", category: "Breakfast", description: "Pair of medu vadas steeped in authentic drumstick sambar", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },

  // Meal Box (Online)
  { id: "mb_1", name: "South Indian Executive Meal Box", category: "Meal Box (Online)", description: "Rice, Sambar, Rasam, 2 Poriyals, Curd, Sweet, Papad & Pickle", priceMinor: 19900, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },
  { id: "mb_2", name: "North Indian Mini Meal Box", category: "Meal Box (Online)", description: "2 Butter Rotis, Paneer Butter Masala, Dal Tadka, Jeera Rice, Gulab Jamun", priceMinor: 18900, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },
  { id: "mb_3", name: "Special Biryani Box (Veg)", category: "Meal Box (Online)", description: "Hyderabadi Veg Dum Biryani, Mirchi Ka Salan, Raita, Sweet", priceMinor: 22000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },
  { id: "mb_4", name: "Chicken Biryani Combo Box", category: "Meal Box (Online)", description: "Chicken Biryani, Chicken 65 (2 pcs), Salan, Raita, Boondi Ladoo", priceMinor: 26000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍱" },
  { id: "mb_5", name: "Paneer Tikka Meal Box", category: "Meal Box (Online)", description: "Paneer Tikka, Butter Naan, Dal Makhani, Pulao, Dessert", priceMinor: 24000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },
  { id: "mb_6", name: "Chinese Combo Meal Box", category: "Meal Box (Online)", description: "Veg Hakka Noodles, Veg Manchurian Gravy, Spring Roll", priceMinor: 23000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },

  // Cold Beverage
  { id: "cb_1", name: "Fresh Sweet Lime Soda", category: "Cold Beverage", description: "Bubbly and refreshing fresh squeezed lime soda", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥤" },
  { id: "cb_2", name: "Cold Coffee with Ice Cream", category: "Cold Beverage", description: "Rich chilled espresso topped with vanilla ice cream", priceMinor: 9000, isVeg: true, isStocked: true, stockQty: 100, icon: "🧋" },
  { id: "cb_3", name: "Watermelon Juice", category: "Cold Beverage", description: "100% natural freshly cold-pressed watermelon juice", priceMinor: 7000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍉" },
  { id: "cb_4", name: "Mango Lassi", category: "Cold Beverage", description: "Creamy Alphonso mango pulp blended with rich fresh yoghurt", priceMinor: 8000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥭" },
  { id: "cb_5", name: "Butter Milk (Masala Chaas)", category: "Cold Beverage", description: "Cooling spiced buttermilk with ginger, green chilli and coriander", priceMinor: 4000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥛" },
  { id: "cb_6", name: "Fresh Mint Lemonade", category: "Cold Beverage", description: "Chilled zesty lemonade infused with crushed garden mint", priceMinor: 5000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍋" },
  { id: "cb_7", name: "Kesar Badam Thandai", category: "Cold Beverage", description: "Traditional royal saffron and almond infused cold milk", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥛" },
  { id: "cb_8", name: "Oreo Chocolate Shake", category: "Cold Beverage", description: "Thick creamy shake blended with crushed Oreo cookies", priceMinor: 9500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥤" },

  // Hot Beverages
  { id: "hb_1", name: "South Indian Filter Coffee", category: "Hot Beverages", description: "Authentic chicory filter coffee frothed in traditional dabarah", priceMinor: 4000, isVeg: true, isStocked: true, stockQty: 100, icon: "☕" },
  { id: "hb_2", name: "Special Masala Chai", category: "Hot Beverages", description: "Strong freshly brewed tea simmered with cardamom and ginger", priceMinor: 3500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍵" },
  { id: "hb_3", name: "Ginger Lemon Green Tea", category: "Hot Beverages", description: "Organic detox green tea infused with fresh ginger & lemon", priceMinor: 4500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫖" },
  { id: "hb_4", name: "Hot Badam Milk", category: "Hot Beverages", description: "Steaming hot milk infused with crushed roasted almonds & saffron", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥛" },
  { id: "hb_5", name: "Cardamom Irani Chai", category: "Hot Beverages", description: "Slow-cooked dum brewed rich and creamy Hyderabad Irani chai", priceMinor: 4000, isVeg: true, isStocked: true, stockQty: 100, icon: "☕" },
  { id: "hb_6", name: "Hot Chocolate", category: "Hot Beverages", description: "Rich Belgian hot chocolate with velvety steamed milk", priceMinor: 7000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍫" },

  // Soup (Veg)
  { id: "sv_1", name: "Cream of Tomato Soup", category: "Soup(Veg)", description: "Velvety ripe tomato soup served with crunchy croutons", priceMinor: 8000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "sv_2", name: "Veg Hot and Sour Soup", category: "Soup(Veg)", description: "Spicy & tangy Asian soup packed with shredded veggies & mushrooms", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "sv_3", name: "Sweet Corn Veg Soup", category: "Soup(Veg)", description: "Comforting creamy broth with tender sweet corn kernels", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🌽" },
  { id: "sv_4", name: "Veg Manchow Soup", category: "Soup(Veg)", description: "Indo-Chinese garlicky soup topped with crispy fried noodles", priceMinor: 9000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "sv_5", name: "Lemon Coriander Veg Soup", category: "Soup(Veg)", description: "Zesty clear vegetable broth infused with fresh lemon and coriander", priceMinor: 8500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "sv_6", name: "Cream of Mushroom Soup", category: "Soup(Veg)", description: "Rich roasted button mushroom soup simmered in fresh cream", priceMinor: 9500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍄" },

  // Meals
  { id: "m_1", name: "Kapila Special Veg Thali", category: "Meals", description: "2 Roti, Paneer Curry, Dal, Veg Fry, Rice, Sambar, Rasam, Curd, Sweet", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍛" },
  { id: "m_2", name: "South Indian Full Meals", category: "Meals", description: "Unlimited hot rice, Ghee, Gunpowder, Sambar, Rasam, 2 Curries, Payasam", priceMinor: 14000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍛" },
  { id: "m_3", name: "Curd Rice with Pomegranate", category: "Meals", description: "Creamy seasoned curd rice tempered with mustard seeds and pearls", priceMinor: 8000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍚" },
  { id: "m_4", name: "Sambar Rice with Ghee", category: "Meals", description: "Classic hot Bisi Bele Bath style sambar rice drenched in desi ghee", priceMinor: 9000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍛" },
  { id: "m_5", name: "Andhra Special Meals", category: "Meals", description: "Fiery Andhra Pappu, Gongura pachadi, Royyala iguru gravy & Curd", priceMinor: 17000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍛" },
  { id: "m_6", name: "Mini Executive Lunch", category: "Meals", description: "Quick balanced meal with roti, dal, pulao, raita and salad", priceMinor: 12000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍱" },

  // Soup (Non-Veg)
  { id: "snv_1", name: "Chicken Manchow Soup", category: "Soup(Non-Veg)", description: "Spicy shredded chicken soup crowned with crisp noodles", priceMinor: 11000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "snv_2", name: "Chicken Sweet Corn Soup", category: "Soup(Non-Veg)", description: "Gentle chicken broth with sweet corn and egg ribbons", priceMinor: 11000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "snv_3", name: "Mutton Bone Marrow Soup (Paya)", category: "Soup(Non-Veg)", description: "Traditional slow-simmered aromatic paya shorba broth", priceMinor: 15000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍖" },
  { id: "snv_4", name: "Chicken Hot & Sour Soup", category: "Soup(Non-Veg)", description: "Bold chicken soup seasoned with dark soya, vinegar and pepper", priceMinor: 11500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "snv_5", name: "Chicken Clear Soup", category: "Soup(Non-Veg)", description: "Nourishing clear broth with chicken chunks and spring onions", priceMinor: 10500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "snv_6", name: "Mutton Shorba (Special)", category: "Soup(Non-Veg)", description: "Royal Nizami mutton bone broth flavored with cloves & cardamom", priceMinor: 16000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍖" },

  // Chinese Starters (Veg)
  { id: "csv_1", name: "Veg Manchurian Dry", category: "Chinese Starters (Veg)", description: "Crisp vegetable dumplings wok-tossed in ginger garlic glaze", priceMinor: 13000, isVeg: true, isStocked: true, stockQty: 100, icon: "🧆" },
  { id: "csv_2", name: "Chilli Paneer Dry", category: "Chinese Starters (Veg)", description: "Cottage cheese cubes wok-fried with bell peppers and green chillies", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🧀" },
  { id: "csv_3", name: "Crispy Corn Pepper Salt", category: "Chinese Starters (Veg)", description: "Golden fried sweet corn kernels tossed with freshly ground pepper", priceMinor: 14000, isVeg: true, isStocked: true, stockQty: 100, icon: "🌽" },
  { id: "csv_4", name: "Baby Corn 65", category: "Chinese Starters (Veg)", description: "Crunchy baby corn florets coated in spiced southern masala", priceMinor: 14500, isVeg: true, isStocked: true, stockQty: 100, icon: "🌽" },
  { id: "csv_5", name: "Veg Spring Rolls (6 Pcs)", category: "Chinese Starters (Veg)", description: "Golden crispy pastry rolls stuffed with shredded vegetables", priceMinor: 13500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥢" },
  { id: "csv_6", name: "Paneer 65 Crispy", category: "Chinese Starters (Veg)", description: "Paneer cubes marinated in yogurt chili paste and curry leaves", priceMinor: 16500, isVeg: true, isStocked: true, stockQty: 100, icon: "🧀" },
  { id: "csv_7", name: "Mushroom Chilli Dry", category: "Chinese Starters (Veg)", description: "Fresh button mushrooms tossed with green chillies & spring onions", priceMinor: 15000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍄" },
  { id: "csv_8", name: "Honey Chilli Potato", category: "Chinese Starters (Veg)", description: "Crispy potato fingers glazed in sweet honey and hot chilli paste", priceMinor: 12500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍟" },

  // Chinese Starters (Non-Veg)
  { id: "csnv_1", name: "Chilli Chicken Dry", category: "Chinese Starters (Non-Veg)", description: "Boneless chicken tossed with onions, green chillies and soya sauce", priceMinor: 18000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "csnv_2", name: "Chicken 65 Hyderabadi", category: "Chinese Starters (Non-Veg)", description: "Crispy spicy chicken chunks tempered with curry leaves and mustard", priceMinor: 19000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "csnv_3", name: "Apollo Fish Fry", category: "Chinese Starters (Non-Veg)", description: "Boneless fish fillets marinated in spiced curd and pan tossed", priceMinor: 22000, isVeg: false, isStocked: true, stockQty: 100, icon: "🐟" },
  { id: "csnv_4", name: "Dragon Chicken", category: "Chinese Starters (Non-Veg)", description: "Crispy chicken strips tossed in fiery red dragon sauce with cashews", priceMinor: 19500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "csnv_5", name: "Chicken Lollipop (6 Pcs)", category: "Chinese Starters (Non-Veg)", description: "Crisp frenched chicken winglets served with spicy Szechuan dip", priceMinor: 21000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "csnv_6", name: "Pepper Chicken Roast", category: "Chinese Starters (Non-Veg)", description: "Dry chicken roast seasoned with roasted black peppercorns", priceMinor: 19500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "csnv_7", name: "Garlic Butter Prawns", category: "Chinese Starters (Non-Veg)", description: "Juicy ocean prawns sautéed in rich garlic butter glaze", priceMinor: 25000, isVeg: false, isStocked: true, stockQty: 100, icon: "🦐" },
  { id: "csnv_8", name: "Chicken Majestic", category: "Chinese Starters (Non-Veg)", description: "Tender chicken strips tossed with green chillies and mint yogurt", priceMinor: 20000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },

  // Tandoori Starters (Veg)
  { id: "tsv_1", name: "Paneer Tikka Angara", category: "Tandoori Starters (Veg)", description: "Smoky cottage cheese cubes charred in clay tandoor oven", priceMinor: 18000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsv_2", name: "Malai Broccoli Tikka", category: "Tandoori Starters (Veg)", description: "Tender broccoli florets marinated in cream, cheese and cardamom", priceMinor: 19000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥦" },
  { id: "tsv_3", name: "Tandoori Mushroom Tikka", category: "Tandoori Starters (Veg)", description: "Button mushrooms filled with spiced paneer and roasted over coals", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsv_4", name: "Veg Seekh Kabab", category: "Tandoori Starters (Veg)", description: "Minced vegetable and corn skewers spiced and charcoal grilled", priceMinor: 15000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsv_5", name: "Haryali Paneer Tikka", category: "Tandoori Starters (Veg)", description: "Paneer cubes infused with fresh mint, spinach and coriander paste", priceMinor: 18500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsv_6", name: "Tandoori Stuffed Aloo", category: "Tandoori Starters (Veg)", description: "Scooped potatoes stuffed with dry fruits and roasted golden", priceMinor: 14000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥔" },

  // Tandoori Starters (Non-Veg)
  { id: "tsnv_1", name: "Tandoori Murgh (Full)", category: "Tandoori Starters (Non-Veg)", description: "Whole chicken marinated in Kashmiri chili yogurt & tandoor grilled", priceMinor: 34000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "tsnv_2", name: "Murgh Tikka (6 Pcs)", category: "Tandoori Starters (Non-Veg)", description: "Succulent boneless chicken chunks roasted on iron skewers", priceMinor: 21000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsnv_3", name: "Tangdi Kabab (4 Pcs)", category: "Tandoori Starters (Non-Veg)", description: "Chicken drumsticks marinated in rich cheese cream and roasted", priceMinor: 23000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },
  { id: "tsnv_4", name: "Reshmi Chicken Kabab", category: "Tandoori Starters (Non-Veg)", description: "Silky soft chicken breast chunks marinated in cashew cream", priceMinor: 22000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsnv_5", name: "Mutton Seekh Kabab", category: "Tandoori Starters (Non-Veg)", description: "Spiced minced mutton cylinders grilled over hot glowing coals", priceMinor: 26000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsnv_6", name: "Fish Tikka (Tandoori)", category: "Tandoori Starters (Non-Veg)", description: "Ajwain spiced river fish fillets roasted to flaky perfection", priceMinor: 24000, isVeg: false, isStocked: true, stockQty: 100, icon: "🐟" },
  { id: "tsnv_7", name: "Pahadi Chicken Kabab", category: "Tandoori Starters (Non-Veg)", description: "Chicken chunks coated in rustic Himalayan green herb marinade", priceMinor: 21500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍢" },
  { id: "tsnv_8", name: "Kalmi Kabab (3 Pcs)", category: "Tandoori Starters (Non-Veg)", description: "Mughlai style marinated chicken thighs cooked over slow fire", priceMinor: 23500, isVeg: false, isStocked: true, stockQty: 100, icon: "🍗" },

  // Curries (Veg)
  { id: "cv_1", name: "Paneer Butter Masala", category: "Curries (Veg)", description: "Soft paneer cubes simmered in velvety tomato cashew makhani gravy", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },
  { id: "cv_2", name: "Kaju Curry (Special)", category: "Curries (Veg)", description: "Whole roasted cashews cooked in rich onion-tomato aromatic gravy", priceMinor: 20000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },
  { id: "cv_3", name: "Dal Tadka Desi Ghee", category: "Curries (Veg)", description: "Yellow lentils tempered with cumin, garlic, dry red chillies and ghee", priceMinor: 12000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "cv_4", name: "Methi Chaman", category: "Curries (Veg)", description: "Kashmiri cottage cheese delicacy cooked with fresh fenugreek leaves", priceMinor: 17000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },
  { id: "cv_5", name: "Kadai Paneer", category: "Curries (Veg)", description: "Cottage cheese and crunchy bell peppers tossed in pounded spices", priceMinor: 16500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },
  { id: "cv_6", name: "Dal Makhani (Slow Cooked)", category: "Curries (Veg)", description: "Black urad lentils and kidney beans simmered overnight with butter", priceMinor: 15000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥣" },
  { id: "cv_7", name: "Mix Veg Curry", category: "Curries (Veg)", description: "Seasonal garden vegetables cooked in mild North Indian gravy", priceMinor: 13500, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },
  { id: "cv_8", name: "Palak Paneer", category: "Curries (Veg)", description: "Paneer cubes steeped in velvety garlic-tempered spinach gravy", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🥘" },

  // Curries (Non-Veg)
  { id: "cnv_1", name: "Butter Chicken Delhi Style", category: "Curries (Non-Veg)", description: "Tandoori chicken pieces simmered in silky buttery tomato gravy", priceMinor: 22000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_2", name: "Telangana Style Chicken Curry", category: "Curries (Non-Veg)", description: "Rustic country style chicken curry with roasted spices & poppy seeds", priceMinor: 21000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_3", name: "Mutton Rogan Josh", category: "Curries (Non-Veg)", description: "Classic Kashmiri tender mutton braised in aromatic ratanjot gravy", priceMinor: 28000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_4", name: "Chicken Tikka Masala", category: "Curries (Non-Veg)", description: "Charcoal grilled chicken tikka in spiced onion-tomato masala", priceMinor: 23000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_5", name: "Chettinad Chicken Curry", category: "Curries (Non-Veg)", description: "Fiery Tamil style chicken with roasted black peppercorns and coconut", priceMinor: 22000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_6", name: "Andhra Mutton Curry", category: "Curries (Non-Veg)", description: "Spicy tender goat meat curry slow cooked with green chili paste", priceMinor: 29000, isVeg: false, isStocked: true, stockQty: 100, icon: "🍲" },
  { id: "cnv_7", name: "Nellore Fish Curry", category: "Curries (Non-Veg)", description: "Tangy raw mango and tamarind fish curry cooked in earthen pot", priceMinor: 24000, isVeg: false, isStocked: true, stockQty: 100, icon: "🐟" },
  { id: "cnv_8", name: "Egg Masala Curry (2 Eggs)", category: "Curries (Non-Veg)", description: "Boiled fried eggs in thick seasoned onion tomato gravy", priceMinor: 14000, isVeg: false, isStocked: true, stockQty: 100, icon: "🥚" },

  // Roti
  { id: "r_1", name: "Butter Naan", category: "Roti", description: "Leavened oven-baked flatbread brushed with butter", priceMinor: 4500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_2", name: "Garlic Butter Naan", category: "Roti", description: "Crisp naan topped with minced roasted garlic & fresh coriander", priceMinor: 5500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_3", name: "Tandoori Roti (Butter)", category: "Roti", description: "Whole wheat round flatbread cooked crisp in clay tandoor", priceMinor: 3000, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_4", name: "Rumali Roti", category: "Roti", description: "Ultra thin handkerchief style soft Indian flatbread", priceMinor: 3500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_5", name: "Plain Tandoori Roti", category: "Roti", description: "Healthy whole wheat bread baked in clay tandoor", priceMinor: 2500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_6", name: "Laccha Paratha", category: "Roti", description: "Multi-layered flaky whole wheat paratha roasted with ghee", priceMinor: 5000, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_7", name: "Amritsari Kulcha", category: "Roti", description: "Crispy tandoori kulcha stuffed with spiced mashed potatoes", priceMinor: 6000, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },
  { id: "r_8", name: "Cheese Garlic Naan", category: "Roti", description: "Naan stuffed with melting mozzarella cheese and garlic", priceMinor: 7500, isVeg: true, isStocked: true, stockQty: 100, icon: "🫓" },

  // Noodles (Veg)
  { id: "nv_1", name: "Veg Hakka Noodles", category: "Noodles (Veg)", description: "Wok tossed noodles with shredded cabbage, carrots & bell peppers", priceMinor: 14000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
  { id: "nv_2", name: "Veg Schezwan Noodles", category: "Noodles (Veg)", description: "Spicy wok noodles tossed with fiery red Schezwan pepper sauce", priceMinor: 15000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
  { id: "nv_3", name: "Chilli Garlic Veg Noodles", category: "Noodles (Veg)", description: "Noodles tossed with roasted garlic, red chillies and spring onion", priceMinor: 15500, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
  { id: "nv_4", name: "Singapore Veg Noodles", category: "Noodles (Veg)", description: "Thin vermicelli noodles seasoned with mild yellow curry powder", priceMinor: 16000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
  { id: "nv_5", name: "Burnt Garlic Veg Noodles", category: "Noodles (Veg)", description: "Aromatic noodles loaded with golden browned garlic and soy", priceMinor: 15000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
  { id: "nv_6", name: "Paneer Hakka Noodles", category: "Noodles (Veg)", description: "Hakka noodles loaded with spiced paneer cubes and crunchy veggies", priceMinor: 17000, isVeg: true, isStocked: true, stockQty: 100, icon: "🍜" },
];

export default function WaiterDashboard() {
  const { me, loading: authLoading } = useAuthGuard("order.create");

  const isWaiterOnly = Boolean(
    !me ||
      (me.roles?.some((r: string) => {
        const up = r.toUpperCase();
        return up.includes("WAITER") || up.includes("CAPTAIN") || up.includes("FLOOR") || up.includes("SERVER");
      }) &&
        !me.roles?.some((r: string) =>
          ["ADMIN", "SUPER_ADMIN", "OWNER", "MANAGER", "CASHIER", "OUTLET_MANAGER", "RESTAURANT_ADMIN"].includes(
            r.toUpperCase()
          )
        ))
  );

  // Floor Map & Catalog States
  const [tables, setTables] = useState<DiningTable[]>(DEFAULT_WAITER_TABLES);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [loadingMenu, setLoadingMenu] = useState<boolean>(true);
  const [categories, setCategories] = useState<string[]>(ORDER_CATEGORIES);
  const [myKots, setMyKots] = useState<KOTTicket[]>([]);
  const kotFetchGen = useRef(0);
  const [selectedSection, setSelectedSection] = useState<string>("All");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Active Order Building State
  const [activeTable, setActiveTable] = useState<DiningTable | null>(null);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [coversCount, setCoversCount] = useState<number>(2);
  const [selectedCourse, setSelectedCourse] = useState<Course>("STARTER");
  const [selectedSeat, setSelectedSeat] = useState<number | null>(null);
  const [dietaryFilter, setDietaryFilter] = useState<DietaryFilter>("ALL");
  const [menuViewMode, setMenuViewMode] = useState<"tile" | "compact">("tile");
  const [customizingItem, setCustomizingItem] = useState<MenuItemData | null>(null);
  const [detailItem, setDetailItem] = useState<MenuItem | null>(null);

  // Manage existing occupied table order (add items / void)
  const [manageOrder, setManageOrder] = useState<OrderDetail | null>(null);
  const [loadingManageOrder, setLoadingManageOrder] = useState(false);
  const manageOrderRef = useRef<OrderDetail | null>(null);
  const activeTableRef = useRef<DiningTable | null>(null);
  manageOrderRef.current = manageOrder;
  activeTableRef.current = activeTable;

  // Table Transfer & Merge states
  const [transferFromTable, setTransferFromTable] = useState<DiningTable | null>(null);
  const [mergeSourceIds, setMergeSourceIds] = useState<string[]>([]);
  const [mergeMode, setMergeMode] = useState(false);
  const [tableActionError, setTableActionError] = useState<string | null>(null);

  // Bill & Pay modal states
  const [billTable, setBillTable] = useState<DiningTable | null>(null);
  const [bill, setBill] = useState<BillData | null>(null);
  const [loadingBill, setLoadingBill] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState<string>("");
  const [paymentMethod, setPaymentMethod] = useState<string>("CASH");
  const [partialAmounts, setPartialAmounts] = useState<{ CASH: string; UPI: string; CARD: string; DUE: string }>({
    CASH: "",
    UPI: "",
    CARD: "",
    DUE: "",
  });
  const [customerPhoneInput, setCustomerPhoneInput] = useState<string>("");
  const [customerNameInput, setCustomerNameInput] = useState<string>("");
  const [tipInput, setTipInput] = useState<string>("");
  const [serviceChargeInput, setServiceChargeInput] = useState<string>("");
  const [savingCharges, setSavingCharges] = useState(false);
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [seatBills, setSeatBills] = useState<SeatBillData[]>([]);
  const [splitBySeat, setSplitBySeat] = useState(false);

  // Captain Drawer & Modals
  const [isCaptainDrawerOpen, setIsCaptainDrawerOpen] = useState<boolean>(false);
  const [isUnsuccessfulModalOpen, setIsUnsuccessfulModalOpen] = useState<boolean>(false);
  const [isServerIpModalOpen, setIsServerIpModalOpen] = useState<boolean>(false);
  const [isPinLoginModalOpen, setIsPinLoginModalOpen] = useState<boolean>(false);
  const [isCashTipsCalculatorOpen, setIsCashTipsCalculatorOpen] = useState<boolean>(false);
  const [isCustomerQrOpen, setIsCustomerQrOpen] = useState<boolean>(false);
  const [selectedQrTable, setSelectedQrTable] = useState<DiningTable | null>(null);
  const [lastCustomerSelfOrder, setLastCustomerSelfOrder] = useState<{
    orderId: string;
    orderNumber: string | null;
    tableId: string;
    tableNumber: string;
    itemsCount?: number;
    captainCode?: string | null;
  } | null>(null);

  // Connectivity & Feedback
  const [mounted, setMounted] = useState<boolean>(false);
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [offlineCount, setOfflineCount] = useState<number>(0);
  const [offlineQueue, setOfflineQueue] = useState<QueuedRequest[]>([]);
  const [loadingTables, setLoadingTables] = useState<boolean>(true);
  const [submittingOrder, setSubmittingOrder] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const knownReadyKotIdsRef = useRef<Set<string> | null>(null);

  // Waiter Personal Shift Stats
  const [showStats, setShowStats] = useState<boolean>(false);
  const [refreshingStats, setRefreshingStats] = useState<boolean>(false);
  const [myStats, setMyStats] = useState<{
    ordersToday: number;
    tablesServed: number;
    completedOrders: number;
    activeOrders?: number;
    avgOrderMinutes: number | null;
    tipsMinor: string;
    serviceChargeMinor?: string;
    revenueMinor: string;
    subtotalMinor?: string;
    taxMinor?: string;
    discountMinor?: string;
    cashInHandMinor?: string;
    cardSalesMinor?: string;
    upiSalesMinor?: string;
    otherSalesMinor?: string;
    totalCollectedMinor?: string;
    pendingDueMinor?: string;
  } | null>(null);

  // Captain Station State (Dynamically resolved per waiter)
  const [stationCode, setStationCode] = useState<string>("cp1");
  const [autoStationCode, setAutoStationCode] = useState<string>("cp1");
  const [isStationModalOpen, setIsStationModalOpen] = useState<boolean>(false);

  // Load Tables
  const fetchTables = async () => {
    try {
      const res = await authedFetch("/tables");
      if (res.ok) {
        const data = await res.json();
        const mapped: DiningTable[] = (data || []).map((tbl: any) => {
          const live = !!tbl.currentOrder;
          let status: DiningTable["status"] = "VACANT";
          if (!live) status = "VACANT";
          else if (tbl.status === "PRINTED" || tbl.status === "BILLING" || tbl.status === "PAID") status = "BILLING";
          else status = "OCCUPIED";
          const waiterId = tbl.waiterId || tbl.currentOrder?.waiterId || null;
          const waiterName = tbl.waiterName || tbl.currentOrder?.waiterName || null;
          const orderTotalMinor = Number(tbl.currentOrder?.grandTotalPaise || tbl.currentOrderAmountMinor || tbl.totalMinor || 0);
          return {
            id: tbl.id,
            tableNumber: tbl.tableNumber,
            capacity: tbl.groupCapacity || tbl.capacity || 4,
            section: tbl.section || "General",
            status,
            isActive: tbl.isActive !== false,
            kitchenStage: tbl.kitchenStage || null,
            orderStatus: tbl.currentOrder?.status || null,
            currentOrderId: tbl.currentOrder?.id || tbl.activeOrderId || null,
            waiterId,
            waiterName,
            totalMinor: orderTotalMinor,
            mergeGroupId: tbl.mergeGroupId || null,
            mergePrimaryTableId: tbl.mergePrimaryTableId || null,
            mergedWith: Array.isArray(tbl.mergedWith) ? tbl.mergedWith : [],
            isMergePrimary: !!tbl.isMergePrimary,
            currentOrder: tbl.currentOrder
              ? {
                  id: tbl.currentOrder.id,
                  waiterId: tbl.currentOrder.waiterId || waiterId,
                  waiterName: tbl.currentOrder.waiterName || waiterName,
                  grandTotalPaise: orderTotalMinor,
                  totalAmount: orderTotalMinor / 100,
                  kots: tbl.currentOrder.kots || [],
                }
              : null,
          };
        });
        setTables(mapped);
      }
    } catch (e) {
      console.error("Failed to fetch tables", e);
    } finally {
      setLoadingTables(false);
    }
  };

  const fetchMyStats = async () => {
    setRefreshingStats(true);
    try {
      const res = await authedFetch("/waiters/me/stats");
      if (res.ok) setMyStats(await res.json());
    } catch {
      // keep last snapshot
    } finally {
      setRefreshingStats(false);
    }
  };

  // Load Menu
  const fetchMenu = async () => {
    setLoadingMenu(true);
    try {
      const res = await authedFetch("/menu/items");
      if (res.ok) {
        const data = await res.json();
        const rawItems = Array.isArray(data) ? data : data.items || [];
        const rawOverrides = typeof window !== "undefined" ? localStorage.getItem("kapmeta_stock_overrides") : null;
        const overrides = rawOverrides ? JSON.parse(rawOverrides) : {};
        const mapped: MenuItem[] = rawItems.map((item: any) => ({
          id: item.id,
          name: item.name || "Dish",
          category: item.categoryName || item.category?.name || item.category || "General",
          description: item.description || "",
          priceMinor: Number(item.priceMinor || (Number(item.price || 0) * 100)),
          isVeg: item.isVeg ?? true,
          isStocked: overrides[item.id] !== undefined
            ? (typeof overrides[item.id] === "object"
                ? (overrides[item.id].autoResumeAt && Date.now() >= new Date(overrides[item.id].autoResumeAt).getTime()
                    ? true
                    : overrides[item.id].isStocked)
                : overrides[item.id])
            : (item.isStocked !== undefined ? item.isStocked : (item.availability ? item.availability.isStocked : (item.isActive ?? true))),
          stockQty: item.availability ? item.availability.stockQty : (item.stockQty ?? 100),
          icon: item.icon || "🍽️",
          imageUrl: item.imageUrl || item.image_url || undefined,
        }));
        setMenuItems(mapped);
        const cats = Array.from(new Set(mapped.map((item) => item.category).filter(Boolean)));
        setCategories(["All", ...cats]);
      } else if (menuItems.length === 0) {
        // Live fetch failed and we have nothing on screen yet — fall back to the
        // offline snapshot so the tablet isn't blank, rather than as the default.
        setMenuItems(OFFLINE_FALLBACK_MENU_ITEMS);
        const cats = Array.from(new Set(OFFLINE_FALLBACK_MENU_ITEMS.map((item) => item.category).filter(Boolean)));
        setCategories(["All", ...cats]);
      }
    } catch (e) {
      console.error("Failed to fetch menu items", e);
      if (menuItems.length === 0) {
        setMenuItems(OFFLINE_FALLBACK_MENU_ITEMS);
        const cats = Array.from(new Set(OFFLINE_FALLBACK_MENU_ITEMS.map((item) => item.category).filter(Boolean)));
        setCategories(["All", ...cats]);
      }
    } finally {
      setLoadingMenu(false);
    }
  };

  // Load Waiter Active KOTs
  const fetchKots = async () => {
    const gen = ++kotFetchGen.current;
    try {
      const res = await authedFetch("/kitchen/kot");
      if (!res.ok) return;
      const data = await res.json();
      const rows: KOTTicket[] = Array.isArray(data) ? data : Array.isArray(data?.tickets) ? data.tickets : [];
      const live = rows.filter((k) => k.status === "QUEUED" || k.status === "PREPARING" || k.status === "READY");
      // #region agent log
      fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
        body: JSON.stringify({
          sessionId: "9c675b",
          runId: "wave2-ws",
          hypothesisId: "F",
          location: "waiter.tsx:fetchKots",
          message: "waiter kitchen tickets",
          data: {
            gen,
            applied: gen === kotFetchGen.current,
            rawCount: rows.length,
            liveCount: live.length,
            statuses: rows.map((k) => k.status),
          },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      if (gen !== kotFetchGen.current) return;
      const readyNow = live.filter((k) => k.status === "READY");
      if (knownReadyKotIdsRef.current === null) {
        knownReadyKotIdsRef.current = new Set(readyNow.map((k) => k.id));
      } else {
        const newlyReady = readyNow.filter((k) => !knownReadyKotIdsRef.current!.has(k.id));
        if (newlyReady.length > 0) {
          playPickupBeep();
          const first = newlyReady[0];
          const tblTag = first.tableNumber ? `Table ${first.tableNumber}` : "Pickup";
          showPickupNotification(`🔔 Food Ready: ${tblTag} (KOT #${first.ticketNumber})!`);
        }
        knownReadyKotIdsRef.current = new Set(readyNow.map((k) => k.id));
      }
      setMyKots(live);
    } catch (e) {
      console.error("Failed to fetch KOTs", e);
    }
  };

  const heartbeat = async () => {
    try {
      await authedFetch("/waiters/heartbeat", { method: "POST" });
    } catch {
      // offline — presence just goes stale, nothing to queue
    }
  };

  const flushOfflineQueue = async () => {
    const queue = loadOfflineQueue();
    if (queue.length === 0) return;
    const remaining: QueuedRequest[] = [];
    for (const req of queue) {
      try {
        const res = await authedFetch(req.url, {
          method: req.method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(req.body),
        });
        if (!res.ok) remaining.push(req);
      } catch {
        remaining.push(req);
      }
    }
    saveOfflineQueue(remaining);
    setOfflineCount(remaining.length);
    if (remaining.length < queue.length) {
      fetchTables();
      fetchKots();
      showPickupNotification(`Synced ${queue.length - remaining.length} queued order(s)`);
    }
  };

  useEffect(() => {
    setMounted(true);
    setOfflineQueue(loadOfflineQueue());
    if (authLoading) return;
    fetchTables();
    fetchMenu();
    fetchKots();
    heartbeat();
    setOfflineCount(loadOfflineQueue().length);

    // Dynamically resolve captain station (permanent staff code from database)
    if (me?.captainCode) {
      setStationCode(me.captainCode);
      setAutoStationCode(me.captainCode);
      return;
    }

    if (me?.userId) {
      const userStorageKey = `kapmeta_station_${me.userId}`;
      const saved = typeof window !== "undefined" ? localStorage.getItem(userStorageKey) : null;
      if (saved) {
        setStationCode(saved);
      }

      authedFetch("/users")
        .then((res) => (res.ok ? res.json() : []))
        .then((users: any[]) => {
          if (Array.isArray(users) && users.length > 0) {
            const waiterUsers = users
              .filter((u) =>
                u.userRoles?.some((ur: any) =>
                  ur.roleName?.toUpperCase().includes("WAITER") ||
                  ur.role?.name?.toUpperCase().includes("WAITER") ||
                  ur.roleName?.toUpperCase().includes("CAPTAIN") ||
                  ur.role?.name?.toUpperCase().includes("CAPTAIN") ||
                  ur.roleName?.toUpperCase().includes("FLOOR")
                )
              )
              .sort((a, b) => (a.id || "").localeCompare(b.id || ""));

            const myIdx = waiterUsers.findIndex((u) => u.id === me.userId);
            const computed = myIdx !== -1 ? `cp${myIdx + 1}` : "cp1";
            setAutoStationCode(computed);
            if (!saved) {
              setStationCode(computed);
            }
            return;
          }

          let hash = 0;
          const key = me.userId || me.name || "captain";
          for (let i = 0; i < key.length; i++) {
            hash = ((hash << 5) - hash) + key.charCodeAt(i);
            hash |= 0;
          }
          const num = (Math.abs(hash) % 6) + 1;
          const computed = `cp${num}`;
          setAutoStationCode(computed);
          if (!saved) setStationCode(computed);
        })
        .catch(() => {
          let hash = 0;
          const key = me.userId || me.name || "captain";
          for (let i = 0; i < key.length; i++) {
            hash = ((hash << 5) - hash) + key.charCodeAt(i);
            hash |= 0;
          }
          const num = (Math.abs(hash) % 6) + 1;
          const computed = `cp${num}`;
          setAutoStationCode(computed);
          if (!saved) setStationCode(computed);
        });
    }

    // Real-time 86 Stock Control Listener
    const handleAvailabilityChange = (e: any) => {
      if (e.detail && e.detail.itemId !== undefined) {
        setMenuItems((prev) =>
          prev.map((it) =>
            it.id === e.detail.itemId
              ? { ...it, isStocked: e.detail.isStocked, stockQty: e.detail.stockQty ?? 100 }
              : it
          )
        );
      }
    };
    window.addEventListener("item-availability-changed", handleAvailabilityChange);

    const goOnline = () => {
      setIsOnline(true);
      flushOfflineQueue();
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    setIsOnline(navigator.onLine);

    const interval = setInterval(() => {
      fetchTables();
      fetchKots();
      heartbeat();
      if (navigator.onLine) flushOfflineQueue();
    }, 15000);

    return () => {
      clearInterval(interval);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [authLoading]);

  const showPickupNotification = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 8000);
  };

  useKapmetaSocket(
    (payload) => {
      // Single active device rule: If account logged in on another device, terminate session here
      if (payload.topic === "auth.session_revoked" && payload.data?.userId === me?.userId) {
        showPickupNotification("⚠️ Session transferred: Your account logged in on another device. Logging out...");
        setTimeout(() => {
          if (typeof window !== "undefined") {
            window.localStorage.removeItem("kapmeta_pos_session");
            window.location.href = "/login?reason=session_transferred";
          }
        }, 1200);
        return;
      }

      const status = payload.data?.status;
      const stage = payload.data?.stage;
      const servedIds = [
        payload.data?.kotTicketId,
        ...((payload.data?.kotTicketIds as string[] | undefined) || []),
      ].filter((id): id is string => typeof id === "string" && id.length > 0);

      if (status === "SERVED" && servedIds.length > 0) {
        setMyKots((prev) => prev.filter((k) => !servedIds.includes(k.id)));
      }

      // Real-time item portion stock updates
      if (payload.topic === "inventory.stock_updated") {
        if (Array.isArray(payload.data?.items)) {
          const itemUpdates = new Map(payload.data.items.map((it: any) => [it.menuItemId, it]));
          setMenuItems((prev) =>
            prev.map((m) => {
              const up: any = itemUpdates.get(m.id);
              if (!up) return m;
              return {
                ...m,
                stockQty: typeof up.stockQty === "number" ? up.stockQty : m.stockQty,
                isStocked: typeof up.isStocked === "boolean" ? up.isStocked : m.isStocked,
              };
            })
          );
        } else {
          fetchMenu();
        }
      } else if (payload.topic === "menu.item_availability_changed" && payload.data?.itemId) {
        const { itemId, stockQty, isStocked } = payload.data;
        setMenuItems((prev) =>
          prev.map((m) => {
            if (m.id !== itemId) return m;
            return {
              ...m,
              stockQty: typeof stockQty === "number" ? stockQty : m.stockQty,
              isStocked: typeof isStocked === "boolean" ? isStocked : m.isStocked,
            };
          })
        );
      }

      fetchKots();
      fetchTables();
      fetchMyStats();
      const openOrderId = manageOrderRef.current?.id;
      if (openOrderId) {
        authedFetch(`/orders/${openOrderId}`)
          .then(async (r) => {
            if (r.ok) setManageOrder(await r.json());
          })
          .catch(() => {});
      }
      // Customer QR Self-Order notification (Real-time attribution to this captain)
      if (
        payload.topic === "customer.self_order_placed" ||
        (payload.topic === "order.created" && payload.data?.isCustomerSelfOrder)
      ) {
        const orderData = (payload.data || {}) as any;
        const myUserId = me?.userId;
        const capCode = typeof orderData.captainCode === "string" ? orderData.captainCode.trim().toLowerCase() : "";
        const isAttributedToMe =
          (orderData.waiterId && myUserId && orderData.waiterId === myUserId) ||
          (capCode && capCode === stationCode.trim().toLowerCase());

        setLastCustomerSelfOrder({
          orderId: String(orderData.orderId || ""),
          orderNumber: orderData.orderNumber ? String(orderData.orderNumber) : "NEW",
          tableId: String(orderData.tableId || orderData.diningTableId || ""),
          tableNumber: String(orderData.tableNumber || ""),
          itemsCount: Number(orderData.itemsCount || 1),
          captainCode: orderData.captainCode ? String(orderData.captainCode) : stationCode,
        });

        const alertText = isAttributedToMe
          ? `🔔 Customer Order at Table ${orderData?.tableNumber || ""}! Assigned to you (${stationCode}).`
          : `📱 Customer Order at Table ${orderData?.tableNumber || ""} (Cap: ${orderData?.captainCode || "Staff"}).`;

        showPickupNotification(alertText);
        playPickupBeep();
      }

      if (
        (payload.topic === "kot.status_updated" && status === "READY") ||
        (payload.topic === "order.status_updated" && (stage === "READY" || stage === "FOOD_READY")) ||
        (payload.topic === "table.status_updated" && (stage === "READY" || stage === "FOOD_READY"))
      ) {
        const ticketId = String(payload.data?.kotTicketId || payload.data?.orderId || "");
        if (!ticketId || !knownReadyKotIdsRef.current?.has(ticketId)) {
          if (ticketId) {
            if (!knownReadyKotIdsRef.current) knownReadyKotIdsRef.current = new Set();
            knownReadyKotIdsRef.current.add(ticketId);
          }
          const msg = `🔔 Food Ready for pickup (#${ticketId.slice(-4)})!`;
          showPickupNotification(msg);
          playPickupBeep();
          if (typeof Notification !== "undefined" && Notification.permission === "granted") {
            new Notification("Kitchen: Order Ready", { body: msg, icon: undefined });
          }
        }
      }
    },
    !authLoading,
    "waiter"
  );

  // Unique sections list
  const sections = useMemo(() => {
    const s = Array.from(new Set(tables.map((t) => t.section))).filter(Boolean) as string[];
    const myTablesCount = tables.filter((t) => {
      const wId = t.currentOrder?.waiterId || t.waiterId;
      return wId && wId === me?.userId;
    }).length;
    const myTabLabel = myTablesCount > 0 ? `⭐ My Tables (${myTablesCount})` : "⭐ My Tables";
    return ["All", myTabLabel, ...s];
  }, [tables, me?.userId]);

  // Filtered tables
  const filteredTables = useMemo(() => {
    if (selectedSection.startsWith("⭐ My Tables")) {
      return tables.filter((t) => {
        const wId = t.currentOrder?.waiterId || t.waiterId;
        return wId && wId === me?.userId;
      });
    }
    return tables.filter((t) => selectedSection === "All" || t.section === selectedSection);
  }, [tables, selectedSection, me?.userId]);

  // Filtered menu
  const filteredMenu = useMemo(() => {
    return menuItems.filter((item) => {
      const isSearchActive = searchQuery.trim().length > 0;
      const matchCat =
        isSearchActive ||
        selectedCategory === "All" ||
        item.category === selectedCategory;

      const matchSearch =
        !isSearchActive ||
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase());

      let matchDiet = true;
      if (dietaryFilter === "VEG_ONLY") matchDiet = item.isVeg === true;
      else if (dietaryFilter === "NON_VEG_ONLY") matchDiet = item.isVeg === false;
      else if (dietaryFilter === "BESTSELLERS_ONLY") matchDiet = (item.priceMinor > 8000 && item.priceMinor < 30000);

      return matchCat && matchSearch && matchDiet;
    });
  }, [menuItems, selectedCategory, searchQuery, dietaryFilter]);

  const addCustomizedToCart = (item: MenuItemData, customization: CustomizedItemSelection) => {
    const customizedName = `${item.name} (${customization.portion === "HALF" ? "Half" : customization.portion === "FULL" ? "Full" : "Reg"}${customization.addons.length > 0 ? " + " + customization.addons.map((a) => a.name).join(", ") : ""})`;
    const customItem: MenuItem = {
      id: item.id,
      name: customizedName,
      category: item.category,
      description: item.description || "",
      priceMinor: customization.finalPriceMinor,
      isVeg: item.isVeg,
      isStocked: item.isStocked ?? true,
      stockQty: item.stockQty ?? 100,
      icon: "🍽️",
    };

    setCart((prev) => [
      ...prev,
      {
        item: customItem,
        quantity: 1,
        course: selectedCourse,
        seatNumber: selectedSeat,
        notes: customization.specialInstructions || "",
      },
    ]);
  };

  // Cart operations
  const addToCart = (item: MenuItem) => {
    setCart((prev) => {
      const existing = prev.find((ci) => ci.item.id === item.id);
      if (existing) {
        return prev.map((ci) => ci.item.id === item.id ? { ...ci, quantity: ci.quantity + 1 } : ci);
      }
      return [...prev, { item, quantity: 1, notes: "", course: selectedCourse, seatNumber: selectedSeat }];
    });
  };

  const updateItemCourse = (itemId: string, course: Course) => {
    setCart((prev) => prev.map((ci) => (ci.item.id === itemId ? { ...ci, course } : ci)));
  };

  const updateItemSeat = (itemId: string, seatNumber: number | null) => {
    setCart((prev) => prev.map((ci) => (ci.item.id === itemId ? { ...ci, seatNumber } : ci)));
  };

  const updateQuantity = (itemId: string, qty: number) => {
    if (qty <= 0) {
      setCart((prev) => prev.filter((ci) => ci.item.id !== itemId));
    } else {
      setCart((prev) => prev.map((ci) => ci.item.id === itemId ? { ...ci, quantity: qty } : ci));
    }
  };

  const updateItemNotes = (itemId: string, notes: string) => {
    setCart((prev) => prev.map((ci) => ci.item.id === itemId ? { ...ci, notes } : ci));
  };

  const manageOrderTotal = useMemo(() => {
    if (!manageOrder) return 0;
    const activeItems = (manageOrder.items && Array.isArray(manageOrder.items))
      ? manageOrder.items.filter((i: any) => !i.isVoided)
      : [];
    if (activeItems.length === 0) return 0;
    return activeItems.reduce(
      (sum: number, i: any) => sum + Number(i.subtotalMinor || (Number(i.unitPriceMinor || 0) * (Number(i.quantity) || 1)) || 0),
      0
    );
  }, [manageOrder]);

  const cartTotal = useMemo(() => {
    return cart.reduce((acc, ci) => acc + (Number(ci.item.priceMinor || 0) * ci.quantity), 0);
  }, [cart]);

  const totalAmount = useMemo(() => {
    return manageOrderTotal + cartTotal;
  }, [manageOrderTotal, cartTotal]);

  const loadedWaiterTableRef = React.useRef<string | null>(null);
  const isWaiterLoadedRef = React.useRef<boolean>(false);

  // Sync draft cart to localStorage ONLY when loaded for this specific active table
  useEffect(() => {
    if (
      isWaiterLoadedRef.current &&
      activeTable &&
      loadedWaiterTableRef.current === activeTable.tableNumber &&
      !manageOrder &&
      typeof window !== "undefined"
    ) {
      if (cart.length > 0) {
        localStorage.setItem(`kapmeta_draft_${activeTable.tableNumber}`, JSON.stringify(cart));
      } else {
        localStorage.removeItem(`kapmeta_draft_${activeTable.tableNumber}`);
      }
    }
  }, [cart, activeTable, manageOrder]);

  const openNewOrder = (table: DiningTable) => {
    isWaiterLoadedRef.current = false;
    loadedWaiterTableRef.current = table.tableNumber;
    setActiveTable(table);
    setCoversCount(table.capacity || 2);
    setManageOrder(null);
    let loaded = false;
    if (typeof window !== "undefined") {
      try {
        const draft = localStorage.getItem(`kapmeta_draft_${table.tableNumber}`) || localStorage.getItem(`kapmeta_draft_${table.id}`);
        if (draft) {
          const parsed = JSON.parse(draft);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setCart(parsed);
            loaded = true;
          }
        }
      } catch (e) {}
    }
    if (!loaded) {
      setCart([]);
    }
    isWaiterLoadedRef.current = true;
  };

  // Place Table Order — courseFilter fires only that course's cart lines (course-wise firing);
  // omit to fire the whole cart at once.
  const submitOrder = async (courseFilter?: Course) => {
    if (!activeTable) return;
    const firing = courseFilter ? cart.filter((ci) => ci.course === courseFilter) : cart;
    if (firing.length === 0) return;
    setSubmittingOrder(true);
    setOrderError(null);

    const idempotencyKey = `waiter-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const lines = firing.map((ci) => ({
      menuItemId: ci.item.id,
      quantity: ci.quantity,
      modifierOptionIds: [],
      notes: ci.notes || undefined,
      course: ci.course,
      seatNumber: ci.seatNumber ?? undefined,
    }));
    const body = {
      action: "KOT",
      status: "KOT_CREATED",
      terminalNumber: stationCode.toUpperCase(),
      orderType: "DINE_IN",
      diningTableId: activeTable.mergePrimaryTableId || activeTable.id,
      tableNumber: activeTable.tableNumber,
      waiterId: me?.userId,
      idempotencyKey,
      lines,
    };

    try {
      const existingOrderId = activeTable.currentOrderId;
      const res = existingOrderId
        ? await authedFetch(`/orders/${existingOrderId}/items`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ lines }),
          })
        : await authedFetch("/orders", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });

      if (res.ok) {
        const created = await res.json();
        const orderId = created.id || existingOrderId;
        if (!created.alreadyExisted && created.id) {
          await authedFetch(`/orders/${created.id}/status`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ toStatus: "CONFIRMED" }),
          }).catch((e) => console.error("Failed to auto-confirm order", e));
        }
        if (activeTable && typeof window !== "undefined") {
          localStorage.removeItem(`kapmeta_draft_${activeTable.tableNumber}`);
          localStorage.removeItem(`kapmeta_draft_${activeTable.id}`);
        }
        setCart((prev) => prev.filter((ci) => !firing.includes(ci)));
        if (courseFilter && !manageOrder && orderId) {
          const detailRes = await authedFetch(`/orders/${orderId}`);
          if (detailRes.ok) setManageOrder(await detailRes.json());
        } else if (!courseFilter) {
          setActiveTable(null);
        }
        fetchTables();
        fetchKots();
        fetchMenu();
        showPickupNotification(`KOT sent for Table ${activeTable.tableNumber}.`);
      } else {
        const errData = await res.json().catch(() => ({}));
        // #region agent log
        fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
          body: JSON.stringify({
            sessionId: "9c675b",
            runId: "waiter-kot",
            hypothesisId: "G",
            location: "waiter.tsx:submitOrder:fail",
            message: "waiter order POST failed",
            data: { table: activeTable.tableNumber, httpStatus: res.status, error: errData.error },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
        setOrderError(errData.error || "Failed to place order");
      }
    } catch (e) {
      // Offline — queue it. idempotencyKey guarantees a later retry can't double-create.
      const queue = loadOfflineQueue();
      queue.push({ id: idempotencyKey, url: "/orders", method: "POST", body });
      saveOfflineQueue(queue);
      setOfflineCount(queue.length);
      setCart((prev) => prev.filter((ci) => !firing.includes(ci)));
      if (!courseFilter) setActiveTable(null);
      showPickupNotification("Offline — order queued, will sync when back online");
    } finally {
      setSubmittingOrder(false);
    }
  };

  // Change Table Status directly
  const updateTableStatus = async (tableId: string, status: "VACANT" | "OCCUPIED" | "BILLING" | "DIRTY") => {
    try {
      const url = status === "VACANT" ? `/tables/${tableId}/vacant` : `/tables/${tableId}/status`;
      const res = await authedFetch(url, {
        method: status === "VACANT" ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: status === "VACANT" ? undefined : JSON.stringify({ status }),
      });
      if (res.ok) {
        fetchTables();
      } else {
        const errData = await res.json().catch(() => ({}));
        setTableActionError(errData.error || "Could not update table");
        showPickupNotification(errData.error || "Could not update table");
      }
    } catch (e) {
      console.error("Failed to update table status", e);
    }
  };

  const handleVacateTable = async (table: DiningTable) => {
    // Waiter isolation check
    const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
    const tableWaiterId = table.currentOrder?.waiterId || table.waiterId;
    if (!isManagerOrAdmin && tableWaiterId && me?.userId && tableWaiterId !== me.userId) {
      const captainName = table.currentOrder?.waiterName || table.waiterName || "another captain";
      showPickupNotification(`⚠️ Table ${table.tableNumber} belongs to Captain ${captainName}. You cannot vacate another captain's table.`);
      return;
    }

    const totalDue = table.currentOrder ? Number((table.currentOrder as any).grandTotalPaise || (table.currentOrder as any).grandTotalMinor || (table.currentOrder as any).totalAmount || 0) : 0;
    if (totalDue > 0) {
      alert(`⚠️ Table ${table.tableNumber} has an unpaid running order of ₹${totalDue.toFixed(2)}!\n\nPlease click "Bill" to collect payment before vacating.`);
      return;
    }
    const confirmed = window.confirm(`Mark Table ${table.tableNumber} as VACANT?`);
    if (!confirmed) return;
    await updateTableStatus(table.id, "VACANT");
  };

  const serveTable = async (table: DiningTable) => {
    // Waiter isolation check
    const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
    const tableWaiterId = table.currentOrder?.waiterId || table.waiterId;
    if (!isManagerOrAdmin && tableWaiterId && me?.userId && tableWaiterId !== me.userId) {
      const captainName = table.currentOrder?.waiterName || table.waiterName || "another captain";
      showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${captainName}. You cannot serve another captain's table.`);
      return;
    }
    try {
      const res = await authedFetch(`/tables/${table.id}/serve`, { method: "POST" });
      if (res.ok) {
        fetchTables();
        fetchKots();
        showPickupNotification(`Table ${table.tableNumber} served — still running until billed`);
        if (activeTableRef.current?.id === table.id) {
          await openManageTable(table);
        }
      } else {
        const errData = await res.json().catch(() => ({}));
        showPickupNotification(errData.error || "Serve failed");
      }
    } catch (e) {
      console.error("Failed to serve table", e);
    }
  };

  // Open an OCCUPIED table for management (add items / void / bill) — loads its live order
  const openManageTable = async (table: DiningTable) => {
    // Waiter isolation check: only assigned captain or admin/manager can manage order
    const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
    const tableWaiterId = table.currentOrder?.waiterId || table.waiterId;
    if (!isManagerOrAdmin && tableWaiterId && me?.userId && tableWaiterId !== me.userId) {
      const captainName = table.currentOrder?.waiterName || table.waiterName || "another captain";
      showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${captainName}. You cannot manage another captain's table.`);
      return;
    }
    setActiveTable(table);
    setCart([]);
    setManageOrder(null);
    setLoadingManageOrder(true);
    try {
      const activeRes = await authedFetch(`/orders/by-table/${table.id}/active`);
      if (!activeRes.ok) {
        setOrderError("No active order found for this table");
        return;
      }
      const { id: orderId } = await activeRes.json();
      const detailRes = await authedFetch(`/orders/${orderId}`);
      if (detailRes.ok) {
        const detail = await detailRes.json();
        setManageOrder(detail);
        // #region agent log
        fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
          body: JSON.stringify({
            sessionId: "9c675b",
            runId: "waiter-lifecycle",
            hypothesisId: "H",
            location: "waiter.tsx:openManageTable",
            message: "manage order kitchenStatus",
            data: {
              table: table.tableNumber,
              orderId: detail.id,
              orderStatus: detail.status,
              kitchenStatuses: (detail.items || []).map((i: any) => i.kitchenStatus),
            },
            timestamp: Date.now(),
          }),
        }).catch(() => {});
        // #endregion
      }
    } catch (e) {
      console.error("Failed to load table order", e);
    } finally {
      setLoadingManageOrder(false);
    }
  };

  const refreshManageOrder = async () => {
    if (!manageOrder) return;
    const res = await authedFetch(`/orders/${manageOrder.id}`);
    if (res.ok) setManageOrder(await res.json());
  };

  // Send cart items as additional items on an already-fired order (fires its own KOT).
  // courseFilter fires only that course's lines — used for course-wise firing.
  const submitAddItems = async (courseFilter?: Course) => {
    if (!manageOrder) return;
    const firing = courseFilter ? cart.filter((ci) => ci.course === courseFilter) : cart;
    if (firing.length === 0) return;
    setSubmittingOrder(true);
    setOrderError(null);
    const lines = firing.map((ci) => ({
      menuItemId: ci.item.id,
      quantity: ci.quantity,
      modifierOptionIds: [],
      notes: ci.notes || undefined,
      course: ci.course,
      seatNumber: ci.seatNumber ?? undefined,
    }));
    const url = `/orders/${manageOrder.id}/items`;
    try {
      const res = await authedFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lines }),
      });
      if (res.ok) {
        setCart((prev) => prev.filter((ci) => !firing.includes(ci)));
        await refreshManageOrder();
        fetchKots();
        fetchMenu();
        showPickupNotification("Items sent to kitchen!");
      } else {
        const errData = await res.json();
        setOrderError(errData.error || "Failed to add items");
      }
    } catch (e) {
      const queue = loadOfflineQueue();
      queue.push({ id: `${manageOrder.id}-${Date.now()}`, url, method: "POST", body: { lines } });
      saveOfflineQueue(queue);
      setOfflineCount(queue.length);
      setCart((prev) => prev.filter((ci) => !firing.includes(ci)));
      showPickupNotification("Offline — items queued, will sync when back online");
    } finally {
      setSubmittingOrder(false);
    }
  };

  // Transfer: move active order from one table to a chosen vacant table
  const startTransfer = (table: DiningTable) => {
    const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
    const tableWaiterId = table.currentOrder?.waiterId || table.waiterId;
    if (!isManagerOrAdmin && tableWaiterId && me?.userId && tableWaiterId !== me.userId) {
      const captainName = table.currentOrder?.waiterName || table.waiterName || "another captain";
      showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${captainName}. You cannot transfer another captain's table.`);
      return;
    }
    setTableActionError(null);
    setTransferFromTable(table);
  };

  const completeTransfer = async (toTableId: string) => {
    if (!transferFromTable) return;
    try {
      const res = await authedFetch(`/tables/${transferFromTable.id}/transfer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetTableId: toTableId, toTableId }),
      });
      if (res.ok) {
        setTransferFromTable(null);
        fetchTables();
        showPickupNotification(`Table ${transferFromTable.tableNumber} transferred successfully!`);
      } else {
        const errData = await res.json();
        setTableActionError(errData.error || "Transfer failed");
      }
    } catch (e) {
      setTableActionError("Network error during transfer");
    }
  };

  // Merge: fold selected occupied tables' orders into one target table
  const toggleMergeSource = (tableId: string) => {
    const target = tables.find((t) => t.id === tableId);
    if (target) {
      const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
      const targetWaiterId = target.currentOrder?.waiterId || target.waiterId;
      if (!isManagerOrAdmin && targetWaiterId && me?.userId && targetWaiterId !== me.userId) {
        const captainName = target.currentOrder?.waiterName || target.waiterName || "another captain";
        showPickupNotification(`⚠️ Table ${target.tableNumber} is assigned to Captain ${captainName}. You cannot merge another captain's table.`);
        return;
      }
    }
    setMergeSourceIds((prev) => (prev.includes(tableId) ? prev.filter((id) => id !== tableId) : [...prev, tableId]));
  };

  const completeMerge = async (targetTableId: string) => {
    if (mergeSourceIds.length === 0) return;
    const target = tables.find((t) => t.id === targetTableId);
    if (target) {
      const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
      const targetWaiterId = target.currentOrder?.waiterId || target.waiterId;
      if (!isManagerOrAdmin && targetWaiterId && me?.userId && targetWaiterId !== me.userId) {
        const captainName = target.currentOrder?.waiterName || target.waiterName || "another captain";
        showPickupNotification(`⚠️ Target Table ${target.tableNumber} is assigned to Captain ${captainName}. You cannot merge into another captain's table.`);
        return;
      }
    }
    try {
      const res = await authedFetch("/tables/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceTableIds: mergeSourceIds, targetTableId }),
      });
      // #region agent log
      fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
        body: JSON.stringify({
          sessionId: "9c675b",
          runId: "merge-fix",
          hypothesisId: "Q",
          location: "waiter.tsx:completeMerge",
          message: "waiter merge POST /tables/merge",
          data: { ok: res.ok, status: res.status, sourceTableIds: mergeSourceIds, targetTableId },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      if (res.ok) {
        setMergeSourceIds([]);
        setMergeMode(false);
        fetchTables();
        fetchKots();
        showPickupNotification("Tables merged!");
      } else {
        const errData = await res.json();
        setTableActionError(errData.error || "Merge failed");
      }
    } catch (e) {
      setTableActionError("Network error during merge");
    }
  };

  // Bill & payment (any captain/waiter can open & print bill even for Cashier or another Waiter's table)
  const openBill = async (table: DiningTable) => {
    const hasPendingKots = myKots.some((kot) => {
      const matchTable = kot.tableNumber && table.tableNumber &&
        kot.tableNumber.trim().toLowerCase() === table.tableNumber.trim().toLowerCase();
      const matchOrderId = table.currentOrderId && kot.orderId && kot.orderId === table.currentOrderId;
      return (matchTable || matchOrderId) && (kot.status === "QUEUED" || kot.status === "PREPARING" || kot.status === "READY");
    });
    const tableOrderKots = (table.currentOrder?.kots || []).some((k: any) =>
      k.status === "QUEUED" || k.status === "PREPARING" || k.status === "READY"
    );
    if (table.status === "OCCUPIED" && (table.kitchenStage !== "SERVED" || hasPendingKots || tableOrderKots)) {
      showPickupNotification(`Cannot bill Table ${table.tableNumber}: All ordered food must be served first 🍽️`);
      return;
    }

    setBillTable(table);
    setBill(null);
    setSeatBills([]);
    setSplitBySeat(false);
    setTipInput("");
    setServiceChargeInput("");
    setLoadingBill(true);
    try {
      const orderId = (table as any).activeOrderId || (table as any).currentOrderId || (table as any).currentOrder?.id || (table as any).active_order_id;
      let resolvedOrderId = orderId || null;
      if (!resolvedOrderId) {
        const activeRes = await authedFetch(`/orders/by-table/${table.id}/active`);
        if (!activeRes.ok) return;
        const { id } = await activeRes.json();
        resolvedOrderId = id;
      }
      const [billRes, orderRes] = await Promise.all([
        authedFetch(`/orders/${resolvedOrderId}/bill`),
        authedFetch(`/orders/${resolvedOrderId}`).catch(() => null),
      ]);
      if (billRes.ok) {
        const b = await billRes.json();
        let ordInfo: any = null;
        if (orderRes && orderRes.ok) {
          try {
            ordInfo = await orderRes.json();
          } catch {}
        }
        if ((!b.items || b.items.length === 0) && ordInfo && Array.isArray(ordInfo.items) && ordInfo.items.length > 0) {
          b.items = ordInfo.items.filter((i: any) => !i.isVoided).map((i: any) => ({
            id: i.id,
            name: i.menuItemName || i.name || "Item",
            quantity: i.quantity,
            unitPriceMinor: i.unitPriceMinor || i.unitPrice || 0,
            subtotalMinor: i.subtotalMinor || i.subtotal || 0,
            course: i.course,
            seatNumber: i.seatNumber,
            notes: i.notes,
          }));
        }
        setBill(b);
        setPaymentAmount((Number(b.dueMinor) / 100).toFixed(2));
        setTipInput((Number(b.tipTotalMinor) / 100).toFixed(2));
        setServiceChargeInput((Number(b.serviceChargeTotalMinor) / 100).toFixed(2));
        setPartialAmounts({ CASH: "", UPI: "", CARD: "", DUE: "" });
        setCustomerPhoneInput(ordInfo?.customerPhone ? String(ordInfo.customerPhone) : "");
        setCustomerNameInput(ordInfo?.customerName ? String(ordInfo.customerName) : "");
      }
    } catch (e) {
      console.error("Failed to load bill", e);
    } finally {
      setLoadingBill(false);
    }
  };

  const loadSeatBills = async () => {
    if (!bill) return;
    try {
      const res = await authedFetch(`/orders/${bill.orderId}/bill/by-seat`);
      if (res.ok) setSeatBills(await res.json());
    } catch (e) {
      console.error("Failed to load seat bills", e);
    }
  };

  const applyCharges = async (): Promise<boolean> => {
    if (!bill) return false;
    setSavingCharges(true);
    try {
      const tipMinor = Math.round((parseFloat(tipInput) || 0) * 100);
      const serviceChargeMinor = Math.round((parseFloat(serviceChargeInput) || 0) * 100);
      // #region agent log
      fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
        body: JSON.stringify({
          sessionId: "9c675b",
          runId: "waiter-charges",
          hypothesisId: "K",
          location: "waiter.tsx:applyCharges",
          message: "waiter applying tip/service before bill",
          data: { orderId: bill.orderId, tipMinor, serviceChargeMinor },
          timestamp: Date.now(),
        }),
      }).catch(() => {});
      // #endregion
      const res = await authedFetch(`/orders/${bill.orderId}/charges`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tipMinor, serviceChargeMinor }),
      });
      if (res.ok) {
        const refreshed = await authedFetch(`/orders/${bill.orderId}/bill`);
        if (refreshed.ok) {
          const b = await refreshed.json();
          setBill(b);
          setPaymentAmount((Number(b.dueMinor) / 100).toFixed(2));
        }
        return true;
      }
      return false;
    } catch (e) {
      console.error("Failed to apply charges", e);
      return false;
    } finally {
      setSavingCharges(false);
    }
  };

  const handleTipChange = (val: string) => {
    setTipInput(val);
    if (!bill) return;
    const tMinor = Math.round((parseFloat(val) || 0) * 100);
    const sMinor = Math.round((parseFloat(serviceChargeInput) || 0) * 100);
    const baseDue = Number(bill.subtotalMinor || 0) - Number(bill.discountTotalMinor || 0) + Number(bill.taxTotalMinor || 0) - Number(bill.paidMinor || 0);
    const newDue = Math.max(0, baseDue + tMinor + sMinor);
    setPaymentAmount((newDue / 100).toFixed(2));
  };

  const handleServiceChargeChange = (val: string) => {
    setServiceChargeInput(val);
    if (!bill) return;
    const tMinor = Math.round((parseFloat(tipInput) || 0) * 100);
    const sMinor = Math.round((parseFloat(val) || 0) * 100);
    const baseDue = Number(bill.subtotalMinor || 0) - Number(bill.discountTotalMinor || 0) + Number(bill.taxTotalMinor || 0) - Number(bill.paidMinor || 0);
    const newDue = Math.max(0, baseDue + tMinor + sMinor);
    setPaymentAmount((newDue / 100).toFixed(2));
  };

  const submitPayment = async (overrideAmountMinor?: number, seatNumber?: number) => {
    if (!bill) return;

    // Waiter isolation check
    const tableWaiterId = billTable?.currentOrder?.waiterId || billTable?.waiterId;
    if (tableWaiterId && me?.userId && tableWaiterId !== me.userId) {
      showPickupNotification("⚠️ Payment blocked: This table belongs to another captain. You can only take payments for your own tables.");
      return;
    }

    // Option 2 (Strict Flow): Prevent payment and settlement if food is still unserved in kitchen
    const pendingKots = myKots.filter((kot) => {
      const matchOrderId = bill?.orderId && kot.orderId && kot.orderId === bill.orderId;
      const matchTable = kot.tableNumber && billTable &&
        kot.tableNumber.trim().toLowerCase() === billTable.tableNumber.trim().toLowerCase();
      const isUnserved = kot.status === "QUEUED" || kot.status === "PREPARING" || kot.status === "READY";
      return (matchOrderId || matchTable) && isUnserved;
    });
    const tableOrderKots = (billTable?.currentOrder?.kots || []).filter((k: any) =>
      k.status === "QUEUED" || k.status === "PREPARING" || k.status === "READY"
    );
    if (pendingKots.length > 0 || tableOrderKots.length > 0) {
      showPickupNotification("Cannot take payment: Food is still in kitchen. Mark all as served to table first.");
      return;
    }

    const trimmedPhone = customerPhoneInput.trim();
    const phoneDigits = trimmedPhone.replace(/\D/g, "");
    const partialSplitList = (["CASH", "UPI", "CARD", "DUE"] as const)
      .map((m) => ({
        method: m,
        amountMinor: Math.round(Number(partialAmounts[m] || 0) * 100),
      }))
      .filter((p) => p.amountMinor > 0);
    const isPartialMode = paymentMethod === "PART" && overrideAmountMinor === undefined;
    const usesDue = isPartialMode
      ? partialSplitList.some((p) => p.method === "DUE" && p.amountMinor > 0)
      : paymentMethod === "DUE";

    if (usesDue && (phoneDigits.length < 10 || trimmedPhone.startsWith("cust-"))) {
      showPickupNotification("⚠️ Enter customer phone number (at least 10 digits) for Due / Credit payment.");
      return;
    }

    setSubmittingPayment(true);
    try {
      await applyCharges();
      const latestBillRes = await authedFetch(`/orders/${bill.orderId}/bill`);
      const latestBill = latestBillRes.ok ? await latestBillRes.json() : bill;
      if (latestBillRes.ok) setBill(latestBill);

      if (isPartialMode) {
        const dueTargetMinor = Number(latestBill.dueMinor || 0);
        const partialSumMinor = partialSplitList.reduce((s, p) => s + p.amountMinor, 0);
        if (partialSplitList.length === 0 || Math.abs(partialSumMinor - dueTargetMinor) > 100) {
          showPickupNotification(
            `⚠️ Partial payment total (₹${(partialSumMinor / 100).toFixed(2)}) must match Balance Due (₹${(dueTargetMinor / 100).toFixed(2)}).`
          );
          setSubmittingPayment(false);
          return;
        }
        const settleRes = await authedFetch(`/orders/${bill.orderId}/settle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paymentMethod: partialSplitList.length > 1 ? "SPLIT" : partialSplitList[0].method,
            amountPaidMinor: partialSumMinor,
            payments: partialSplitList,
            customerPhone: trimmedPhone || undefined,
            customerName: customerNameInput.trim() || undefined,
          }),
        });
        if (!settleRes.ok) {
          const errData = await settleRes.json().catch(() => ({}));
          showPickupNotification(errData.error || "Partial payment settle failed");
          setSubmittingPayment(false);
          return;
        }
        if (billTable) {
          await authedFetch(`/tables/${billTable.id}/status`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "DIRTY" }),
          }).catch(() => null);
          setBillTable(null);
        }
        setPartialAmounts({ CASH: "", UPI: "", CARD: "", DUE: "" });
        fetchTables();
        fetchMyStats();
        showPickupNotification("Partial payment settled! Table needs cleaning 🧹");
        setSubmittingPayment(false);
        return;
      }

      const amountMinor =
        overrideAmountMinor ??
        (Number(latestBill.dueMinor) || Math.round(parseFloat(paymentAmount) * 100));
      const alreadyPaidInFull = Number(latestBill.dueMinor) <= 0;
      if ((!amountMinor || amountMinor <= 0) && !alreadyPaidInFull) {
        setSubmittingPayment(false);
        return;
      }
      if (alreadyPaidInFull && billTable) {
        const settleRes = await authedFetch(`/orders/${bill.orderId}/settle`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            paymentMethod,
            customerPhone: trimmedPhone || undefined,
            customerName: customerNameInput.trim() || undefined,
          }),
        });
        await authedFetch(`/tables/${billTable.id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status: "DIRTY" }),
        }).catch(() => {});
        setBillTable(null);
        fetchTables();
        fetchMyStats();
        showPickupNotification(settleRes.ok ? "Bill settled — table needs cleaning 🧹" : "Settle failed");
        setSubmittingPayment(false);
        return;
      }
      const res = await authedFetch(`/orders/${bill.orderId}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amountMinor,
          method: paymentMethod,
          seatNumber,
          customerPhone: trimmedPhone || undefined,
          customerName: customerNameInput.trim() || undefined,
        }),
      });
      if (res.ok) {
        const refreshed = await authedFetch(`/orders/${bill.orderId}/bill`);
        if (refreshed.ok) {
          const b = await refreshed.json();
          setBill(b);
          if (Number(b.dueMinor) <= 0 && billTable) {
            const settleRes = await authedFetch(`/orders/${bill.orderId}/settle`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                paymentMethod,
                customerPhone: trimmedPhone || undefined,
                customerName: customerNameInput.trim() || undefined,
              }),
            });
            // #region agent log
            fetch("http://127.0.0.1:7323/ingest/28c85a32-5ef1-4fe5-9437-78139f7a5bfb", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-Debug-Session-Id": "9c675b" },
              body: JSON.stringify({
                sessionId: "9c675b",
                runId: "post-merge",
                hypothesisId: "W",
                location: "waiter.tsx:submitPayment",
                message: "waiter pay then settle",
                data: {
                  orderId: bill.orderId,
                  tableId: billTable.id,
                  tableNumber: billTable.tableNumber,
                  mergeGroupId: billTable.mergeGroupId || null,
                  settleOk: settleRes.ok,
                  settleStatus: settleRes.status,
                },
                timestamp: Date.now(),
              }),
            }).catch(() => {});
            // #endregion
            if (!settleRes.ok) {
              const errData = await settleRes.json().catch(() => ({}));
              showPickupNotification(errData.error || "Paid, but settle failed");
            }
            await authedFetch(`/tables/${billTable.id}/status`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: "DIRTY" }),
            }).catch(() => null);
            setBillTable(null);
            fetchTables();
            fetchMyStats();
            showPickupNotification("Bill paid & settled! Table needs cleaning 🧹");
          }
        }
        if (splitBySeat) await loadSeatBills();
        showPickupNotification("Payment recorded!");
      }
    } catch (e) {
      console.error("Payment failed", e);
    } finally {
      setSubmittingPayment(false);
    }
  };

  // Serve KOT (Waiter food delivery)
  const serveKot = async (ticketId: string) => {
    try {
      const res = await authedFetch(`/kitchen/kot/${ticketId}/status`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toStatus: "SERVED" }),
      });
      if (res.ok) {
        fetchKots();
        fetchTables();
        const openOrderId = manageOrderRef.current?.id;
        if (openOrderId) {
          const detailRes = await authedFetch(`/orders/${openOrderId}`);
          if (detailRes.ok) setManageOrder(await detailRes.json());
        }
      }
    } catch (e) {
      console.error("Failed to serve KOT", e);
    }
  };

  if (!mounted || authLoading || loadingTables) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-indigo-500 mx-auto mb-4"></div>
          <p className="text-slate-400">Loading floor map...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      <Head>
        <title>KapMeta Captain - {me?.outlet?.name || "Hotel Kapila"}</title>
      </Head>

      <div className="flex-1 flex flex-col min-w-0">

      {/* KapMeta Captain Mobile / Tablet Topbar */}
      <div className="bg-slate-900 border-b border-slate-800 px-3 sm:px-4 py-2 sm:py-2.5 flex items-center justify-between sticky top-0 z-30 gap-2">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setIsCaptainDrawerOpen(true)}
            className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white hover:bg-slate-700 shrink-0"
            title="Open Captain Menu"
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="font-extrabold text-blue-400 text-xs tracking-wider whitespace-nowrap">KAPMETA CAPTAIN</span>
              <button
                type="button"
                onClick={() => setIsStationModalOpen(true)}
                className="text-[10px] bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 font-bold px-1.5 py-0.5 rounded flex items-center gap-1 transition-all border border-amber-500/30 cursor-pointer shadow-sm active:scale-95 shrink-0"
                title="Click to change Captain Station (cp1 - cp6)"
              >
                <span>{stationCode}</span>
                <span className="text-[8px] opacity-70">▼</span>
              </button>
              {me?.name && (
                <span className="text-[11px] bg-indigo-950 text-indigo-300 border border-indigo-500/30 px-2 py-0.5 rounded-full font-bold truncate max-w-[90px] sm:max-w-[140px] md:max-w-none flex items-center gap-1 shrink-0">
                  👤 {me.name}
                </span>
              )}
            </div>
            <div className="text-[10px] sm:text-[11px] text-slate-400 font-medium truncate">{me?.outlet?.name || "Hotel kapila"}</div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 text-slate-400 text-xs shrink-0">
          {!isWaiterOnly && (
            <div className="hidden xl:flex items-center gap-1.5">
              <Link
                href="/"
                className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded-lg text-[11px] font-bold"
                title="Switch to POS Terminal"
              >
                🖥️ POS
              </Link>

              <Link
                href="/kitchen"
                className="flex items-center gap-1 bg-slate-800 hover:bg-slate-700 text-slate-200 px-2.5 py-1 rounded-lg text-[11px] font-bold"
                title="Switch to Kitchen KOT"
              >
                👨‍🍳 KOT
              </Link>

              <Link
                href="/admin?tab=daily-ops"
                className="flex items-center gap-1 bg-indigo-950/60 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-900/80 px-2.5 py-1 rounded-lg text-[11px] font-bold"
                title="Switch to Daily Operations"
              >
                📊 Ops
              </Link>
            </div>
          )}

          {/* Show Menu QR for Customer button */}
          <button
            type="button"
            onClick={() => {
              setSelectedQrTable(activeTable || tables[0] || null);
              setIsCustomerQrOpen(true);
            }}
            className="flex items-center gap-1 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-500 hover:to-indigo-500 text-white border border-indigo-400/40 px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold shadow-md shadow-indigo-900/30 transition active:scale-95 whitespace-nowrap"
            title="Show Customer Menu QR Scanner"
          >
            <span>📱</span>
            <span className="hidden sm:inline">Menu </span>QR
          </button>

          <button
            type="button"
            onClick={() => setIsCashTipsCalculatorOpen(true)}
            className="flex items-center gap-1 bg-emerald-950/40 text-emerald-400 border border-emerald-500/30 px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold hover:bg-emerald-900/50 whitespace-nowrap"
            title="Shift Cash & Tips Reconciliation"
          >
            <span>💰</span>
            <span className="hidden sm:inline">Cash & Tips</span>
            <span className="sm:hidden">Cash</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !soundEnabled;
              setSoundEnabled(next);
              posAudio.setEnabled(next);
              if (next) {
                posAudio.unlockAudio();
                posAudio.playFoodReadyBell();
                showPickupNotification("🔔 Waiter Food Ready bell alerts enabled!");
              }
            }}
            className={`flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold border transition whitespace-nowrap ${
              soundEnabled
                ? "bg-amber-950/40 text-amber-300 border-amber-500/30 hover:bg-amber-900/50"
                : "bg-slate-800 text-slate-400 border-slate-700"
            }`}
            title="Toggle & test Food Ready bell notification"
          >
            {soundEnabled ? "🔔 Bell" : "🔕 Muted"}
          </button>

          <button
            type="button"
            onClick={logout}
            className="flex items-center gap-1 bg-rose-950/40 text-rose-400 hover:text-white hover:bg-rose-900/60 border border-rose-500/30 px-2 sm:px-2.5 py-1 rounded-lg text-[10px] sm:text-[11px] font-bold transition whitespace-nowrap"
            title="Log Out & End Shift"
          >
            🚪 <span className="hidden sm:inline">Logout</span>
          </button>

          {offlineCount > 0 ? (
            <button
              type="button"
              onClick={() => setIsUnsuccessfulModalOpen(true)}
              className="flex items-center gap-1 text-rose-400 bg-rose-950/40 border border-rose-500/30 px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0"
            >
              ⚠️ {offlineCount}
            </button>
          ) : (
            <span className="hidden xs:flex items-center gap-1 text-emerald-400 text-[10px] font-bold shrink-0">
              ● Sync
            </span>
          )}
          <span title="Wi-Fi Signal Strong" className="hidden md:inline">📶</span>
          <span title="Battery Level" className="hidden lg:inline text-[10px]">🔋 66%</span>
        </div>
      </div>

      {/* Real-time alert banner */}
      {toastMessage && (
        <div className="fixed top-20 right-4 z-50 bg-indigo-600 text-white px-6 py-4 rounded-xl shadow-2xl flex items-center gap-3 animate-bounce border border-indigo-400 max-w-sm">
          <span className="text-2xl">🍳</span>
          <div>
            <p className="font-semibold text-sm">Kitchen Announcement</p>
            <p className="text-xs text-indigo-100 mt-0.5">{toastMessage}</p>
          </div>
          <button onClick={() => setToastMessage(null)} className="ml-auto text-indigo-200 hover:text-white text-lg">×</button>
        </div>
      )}

      <main className="flex-1 p-3 sm:p-4 lg:p-6 max-w-[1600px] mx-auto w-full">
        {/* Dedicated Full-Screen Order Taking Canvas when a table is selected */}
        {activeTable ? (
          <div className="w-full flex flex-col gap-3 sm:gap-4 animate-fade-in pb-16 md:pb-0">
            {/* Top Bar: Table Info, Covers, and Actions */}
            <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-3 sm:p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 sm:gap-4 shadow-xl">
              <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTable(null);
                    setManageOrder(null);
                    setCart([]);
                  }}
                  className="bg-slate-800 hover:bg-slate-700 text-slate-200 px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition shrink-0"
                >
                  ← Back to Floor
                </button>

                <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                  <span className="text-lg sm:text-xl font-extrabold text-white whitespace-nowrap">
                    Table {activeTable.tableNumber}
                  </span>
                  <span className="text-xs bg-indigo-950 text-indigo-300 border border-indigo-500/30 px-2.5 py-0.5 rounded-full font-bold whitespace-nowrap">
                    {activeTable.section}
                  </span>
                  {manageOrder ? (
                    <span className={`text-xs border px-2.5 py-0.5 rounded-full font-bold whitespace-nowrap ${
                      manageOrder.items.filter((i) => !i.isVoided).every((i) => i.kitchenStatus === "SERVED")
                        ? "bg-emerald-950 text-emerald-300 border-emerald-500/30"
                        : "bg-amber-950 text-amber-300 border-amber-500/30"
                    }`}>
                      {manageOrder.items.filter((i) => !i.isVoided).every((i) => i.kitchenStatus === "SERVED")
                        ? `Running — Served · #${manageOrder.orderNumber}`
                        : `Order #${manageOrder.orderNumber}`}
                    </span>
                  ) : (
                    <span className="text-xs bg-emerald-950 text-emerald-300 border border-emerald-500/30 px-2.5 py-0.5 rounded-full font-bold whitespace-nowrap">
                      New Order
                    </span>
                  )}
                </div>
              </div>

              {/* Middle: Covers / Guests Counter & View Switcher */}
              <div className="flex items-center gap-2 sm:gap-3 shrink-0">
                <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 px-2.5 sm:px-3 py-1.5 rounded-xl">
                  <span className="text-[11px] text-slate-400 font-semibold">Guests:</span>
                  <button
                    type="button"
                    onClick={() => setCoversCount((c) => Math.max(1, c - 1))}
                    className="w-6 h-6 rounded-lg bg-slate-800 text-slate-200 font-bold flex items-center justify-center hover:bg-slate-700 active:scale-90"
                  >
                    −
                  </button>
                  <span className="text-xs font-extrabold text-indigo-400 min-w-[20px] text-center">{coversCount}</span>
                  <button
                    type="button"
                    onClick={() => setCoversCount((c) => c + 1)}
                    className="w-6 h-6 rounded-lg bg-slate-800 text-slate-200 font-bold flex items-center justify-center hover:bg-slate-700 active:scale-90"
                  >
                    +
                  </button>
                  <span className="text-[11px] text-slate-400">Pax</span>
                </div>

                <div className="flex items-center bg-slate-950 border border-slate-800 p-1 rounded-xl gap-1">
                  <button
                    type="button"
                    onClick={() => setMenuViewMode("tile")}
                    className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-bold transition ${
                      menuViewMode === "tile" ? "bg-indigo-600 text-white shadow-sm" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    🖼️ Tiles
                  </button>
                  <button
                    type="button"
                    onClick={() => setMenuViewMode("compact")}
                    className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-bold transition ${
                      menuViewMode === "compact" ? "bg-indigo-600 text-white shadow-sm" : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    📋 List
                  </button>
                </div>
              </div>
            </div>

            {/* 2-Column Ordering Layout (Responsive Split: Tablet & Desktop Side-by-Side) */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 lg:gap-6 items-start">
              {/* Left Cols: Search, Filters, Categories & Food Photos Grid (7 cols on tablet, 8 on wide desktop) */}
              <div className="md:col-span-7 lg:col-span-7 xl:col-span-8 flex flex-col gap-3 min-w-0">
                {/* Search & Filter Toolbar */}
                <div className="bg-slate-900/80 border border-slate-800 p-3 sm:p-4 rounded-2xl flex flex-col gap-2.5 sm:gap-3 shadow-lg">
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 sm:gap-3">
                    <div className="relative flex-1">
                      <span className="absolute left-3 top-2.5 text-slate-400 text-xs sm:text-sm">🔍</span>
                      <input
                        type="text"
                        placeholder="Search dish by name, category, or code..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-8 sm:pl-9 pr-8 py-2 text-xs text-slate-200 focus:outline-none focus:border-indigo-500 placeholder-slate-500"
                      />
                      {searchQuery && (
                        <button
                          onClick={() => setSearchQuery("")}
                          className="absolute right-3 top-2 text-slate-400 hover:text-slate-200 text-sm"
                        >
                          ✕
                        </button>
                      )}
                    </div>

                    {/* Dietary Filter Pills */}
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 custom-scroll">
                      <button
                        type="button"
                        onClick={() => setDietaryFilter("ALL")}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
                          dietaryFilter === "ALL" ? "bg-slate-100 text-slate-900" : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200"
                        }`}
                      >
                        All ({menuItems.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDietaryFilter("VEG_ONLY")}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
                          dietaryFilter === "VEG_ONLY" ? "bg-emerald-600 text-white" : "bg-slate-950 text-emerald-400 border border-emerald-500/20"
                        }`}
                      >
                        🟢 Pure Veg
                      </button>
                      <button
                        type="button"
                        onClick={() => setDietaryFilter("NON_VEG_ONLY")}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
                          dietaryFilter === "NON_VEG_ONLY" ? "bg-rose-600 text-white" : "bg-slate-950 text-rose-400 border border-rose-500/20"
                        }`}
                      >
                        🔴 Non-Veg
                      </button>
                      <button
                        type="button"
                        onClick={() => setDietaryFilter("BESTSELLERS_ONLY")}
                        className={`px-2.5 sm:px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition ${
                          dietaryFilter === "BESTSELLERS_ONLY" ? "bg-amber-600 text-white" : "bg-slate-950 text-amber-400 border border-amber-500/20"
                        }`}
                      >
                        ⭐ Bestsellers
                      </button>
                    </div>
                  </div>

                  {/* Categories Row */}
                  <div className="flex gap-1.5 sm:gap-2 overflow-x-auto pb-1 custom-scroll">
                    <button
                      onClick={() => setSelectedCategory("All")}
                      className={`px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl text-xs font-bold whitespace-nowrap transition shrink-0 ${
                        selectedCategory === "All" ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30" : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-white"
                      }`}
                    >
                      🍽️ All Categories
                    </button>
                    {categories.map((c) => (
                      <button
                        key={c}
                        onClick={() => setSelectedCategory(c)}
                        className={`px-3 sm:px-3.5 py-1.5 sm:py-2 rounded-xl text-xs font-bold whitespace-nowrap transition shrink-0 ${
                          selectedCategory === c ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30" : "bg-slate-950 text-slate-400 border border-slate-800 hover:text-white"
                        }`}
                      >
                        {c}
                      </button>
                    ))}
                  </div>

                  {/* Target Course Selector */}
                  <div className="flex flex-wrap items-center gap-2 bg-slate-950/80 p-2 rounded-xl border border-slate-800/80">
                    <span className="text-xs text-slate-400 font-bold px-1 whitespace-nowrap">Adding items as Course:</span>
                    <div className="flex gap-1.5 overflow-x-auto custom-scroll">
                      {COURSES.map((c) => (
                        <button
                          key={c}
                          onClick={() => setSelectedCourse(c)}
                          className={`px-2.5 sm:px-3 py-1 rounded-lg text-xs font-bold transition whitespace-nowrap ${
                            selectedCourse === c ? "bg-indigo-600 text-white" : "bg-slate-900 text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {c}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* High-Resolution Dishes Photo Grid (Clear & Visible) */}
                <div className="bg-slate-900/60 border border-slate-800/80 rounded-2xl p-3 sm:p-4 min-h-[480px] max-h-[calc(100vh-260px)] overflow-y-auto shadow-inner custom-scroll">
                  {loadingMenu && menuItems.length === 0 ? (
                    <div className="text-center py-20 text-slate-500 text-sm">
                      Loading menu…
                    </div>
                  ) : filteredMenu.length === 0 ? (
                    <div className="text-center py-20 text-slate-500 text-sm">
                      No dishes found matching the current filters.
                    </div>
                  ) : (
                    <div className={menuViewMode === "tile" ? "grid grid-cols-2 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-2.5 sm:gap-3" : "grid grid-cols-1 sm:grid-cols-1 md:grid-cols-1 xl:grid-cols-2 gap-2"}>
                      {filteredMenu.map((item) => {
                        const cartItem = cart.find((ci) => ci.item.id === item.id);
                        const cartQty = cartItem ? cartItem.quantity : 0;

                        return (
                          <AttractiveMenuItemCard
                            key={item.id}
                            item={{
                              ...item,
                              isBestseller: item.priceMinor > 8000 && item.priceMinor < 20000,
                            }}
                            cartQuantity={cartQty}
                            onAdd={() => addToCart(item)}
                            onIncrement={() => updateQuantity(item.id, cartQty + 1)}
                            onDecrement={() => updateQuantity(item.id, cartQty - 1)}
                            onCustomize={(it) => setCustomizingItem(it)}
                            viewMode={menuViewMode}
                            compact={menuViewMode === "compact"}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Cols: Live Cart Ticket & Actions (5 cols on tablet, 4 on wide desktop) */}
              <div id="order-cart-container" className="md:col-span-5 lg:col-span-5 xl:col-span-4 flex flex-col gap-4 md:sticky md:top-[68px]">
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 shadow-2xl flex flex-col gap-3.5 sm:gap-4 max-h-[calc(100vh-80px)] overflow-y-auto custom-scroll">
                  <div className="flex justify-between items-center border-b border-slate-800 pb-3">
                    <h3 className="text-sm font-extrabold text-white flex items-center gap-2">
                      <span>🛒 Order Ticket</span>
                      <span className="text-xs bg-indigo-950 text-indigo-300 border border-indigo-500/30 px-2 py-0.5 rounded-full font-bold">
                        {cart.reduce((s, i) => s + i.quantity, 0)} items
                      </span>
                    </h3>
                    {cart.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setCart([])}
                        className="text-xs text-rose-400 hover:text-rose-300 font-semibold"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  {/* Fired items if managing */}
                  {manageOrder && manageOrder.items.filter((i) => !i.isVoided).length > 0 && (
                    <div className="border border-slate-800/80 rounded-xl p-3 bg-slate-950/60 max-h-32 sm:max-h-36 overflow-y-auto custom-scroll">
                      <div className="text-[10px] font-bold text-slate-400 uppercase mb-2">
                        {manageOrder.items.filter((i) => !i.isVoided).every((i) => i.kitchenStatus === "SERVED")
                          ? "Served — table still running"
                          : "Fired tickets"}
                      </div>
                      {manageOrder.items.filter((i) => !i.isVoided).map((i) => (
                        <div key={i.id} className="flex justify-between items-center text-xs text-slate-300 py-1.5 border-b border-slate-900 last:border-0 gap-2">
                          <span className="flex items-center flex-wrap gap-1.5 min-w-0">
                            <span className="font-semibold text-slate-200 truncate">{i.menuItemName}</span>
                            <b className="text-indigo-400 shrink-0">x{i.quantity}</b>
                            <span className="text-slate-400 text-[10px] shrink-0">
                              (₹{(Number(i.subtotalMinor || (Number(i.unitPriceMinor || 0) * (Number(i.quantity) || 1))) / 100).toFixed(2)})
                            </span>
                            {i.seatNumber != null && (
                              <span className="text-[9px] font-extrabold bg-blue-900/80 text-blue-200 border border-blue-700/60 px-1.5 py-0.5 rounded shrink-0" title={`Serve to Seat #${i.seatNumber}`}>
                                🪑 Seat {i.seatNumber}
                              </span>
                            )}
                            {i.notes && (
                              <span className="text-[9px] font-bold bg-amber-950/80 text-amber-300 border border-amber-800/50 px-1.5 py-0.5 rounded shrink-0" title="Special Preparation Note">
                                💬 {i.notes}
                              </span>
                            )}
                            <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                              i.kitchenStatus === "SERVED" ? "bg-emerald-950 text-emerald-400 border border-emerald-800/40" :
                              i.kitchenStatus === "READY" ? "bg-amber-950 text-amber-400 border border-amber-800/40" :
                              i.kitchenStatus === "PREPARING" ? "bg-indigo-950 text-indigo-400 border border-indigo-800/40" : "bg-slate-900 text-slate-400 border border-slate-800"
                            }`}>
                              {kitchenItemLabel(i.kitchenStatus)}
                            </span>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Unsent Cart Items List */}
                  <div className="flex flex-col gap-2.5 max-h-[300px] sm:max-h-[360px] overflow-y-auto min-h-[120px] pr-1 custom-scroll">
                    {cart.length === 0 ? (
                      <div className="text-center py-8 text-slate-500 text-xs flex flex-col items-center gap-2">
                        <span className="text-2xl">🍽️</span>
                        <span>Tap any dish tile to add to order</span>
                      </div>
                    ) : (
                      cart.map((ci) => (
                        <div key={ci.item.id} className="bg-slate-950 border border-slate-800/80 rounded-xl p-2.5 sm:p-3 flex flex-col gap-2 shadow-sm">
                          <div className="flex justify-between items-start gap-2">
                            <div className="min-w-0 flex-1">
                              <span className="font-bold text-xs text-white block truncate" title={ci.item.name}>{ci.item.name}</span>
                              <span className="text-[11px] text-slate-400">₹{(Number(ci.item.priceMinor) / 100).toFixed(2)} each</span>
                            </div>
                            <div className="flex items-center gap-1 bg-slate-900 p-0.5 sm:p-1 rounded-lg border border-slate-800 shrink-0">
                              <button
                                onClick={() => updateQuantity(ci.item.id, ci.quantity - 1)}
                                className="text-slate-300 hover:text-white font-bold w-6 h-6 flex items-center justify-center rounded hover:bg-slate-800 active:scale-90"
                              >
                                −
                              </button>
                              <span className="text-xs font-extrabold text-indigo-400 min-w-[18px] text-center">{ci.quantity}</span>
                              <button
                                onClick={() => updateQuantity(ci.item.id, ci.quantity + 1)}
                                className="text-slate-300 hover:text-white font-bold w-6 h-6 flex items-center justify-center rounded hover:bg-slate-800 active:scale-90"
                              >
                                +
                              </button>
                            </div>
                          </div>

                          {/* Course & Seat Tag */}
                          <div className="flex items-center gap-1.5 sm:gap-2">
                            <select
                              value={ci.course}
                              onChange={(e) => updateItemCourse(ci.item.id, e.target.value as Course)}
                              className="bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-[10px] text-slate-300 font-bold flex-1"
                            >
                              {COURSES.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                            <input
                              type="number"
                              min={1}
                              placeholder="Seat #"
                              value={ci.seatNumber ?? ""}
                              onChange={(e) => updateItemSeat(ci.item.id, e.target.value ? parseInt(e.target.value, 10) : null)}
                              className="w-16 bg-slate-900 border border-slate-800 rounded-lg px-2 py-1 text-[10px] text-slate-300 font-semibold"
                            />
                          </div>

                          {/* Special Instructions */}
                          <input
                            type="text"
                            placeholder="Chef notes (e.g. less oil, extra crisp)..."
                            value={ci.notes || ""}
                            onChange={(e) => updateItemNotes(ci.item.id, e.target.value)}
                            className="bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1 text-[10px] text-slate-300 placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                      ))
                    )}
                  </div>

                  {orderError && <div className="text-rose-400 text-xs text-center bg-rose-950/40 p-2 rounded-lg border border-rose-500/20">{orderError}</div>}

                  {/* Order Bill Summary */}
                  <div className="border-t border-slate-800 pt-3 flex flex-col gap-1.5">
                    {manageOrder && manageOrderTotal > 0 && (
                      <div className="flex justify-between items-center text-xs text-slate-400">
                        <span>Running Order (Fired):</span>
                        <span className="font-semibold text-slate-200">₹{(manageOrderTotal / 100).toFixed(2)}</span>
                      </div>
                    )}
                    {cart.length > 0 && (
                      <div className="flex justify-between items-center text-xs text-slate-400">
                        <span>New Items to Fire:</span>
                        <span className="font-semibold text-indigo-300">₹{(cartTotal / 100).toFixed(2)}</span>
                      </div>
                    )}
                    <div className="flex justify-between items-center text-xs text-slate-400">
                      <span>Subtotal:</span>
                      <span>₹{(totalAmount / 100).toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between items-center text-sm font-bold text-white pt-1 border-t border-slate-800/60">
                      <span>Total Amount:</span>
                      <span className="text-lg text-emerald-400 font-extrabold">₹{(totalAmount / 100).toFixed(2)}</span>
                    </div>
                  </div>

                  {/* Fire KOT CTA Buttons */}
                  {COURSES.filter((c) => cart.some((ci) => ci.course === c)).map((c) => (
                    <button
                      key={c}
                      onClick={() => (manageOrder ? submitAddItems(c) : submitOrder(c))}
                      disabled={submittingOrder}
                      className="w-full bg-emerald-800 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl py-2 text-xs font-bold transition-all active:scale-95"
                    >
                      Fire {c} Only ({cart.filter((ci) => ci.course === c).length})
                    </button>
                  ))}

                  <button
                    onClick={() => (manageOrder ? submitAddItems() : submitOrder())}
                    disabled={submittingOrder || cart.length === 0}
                    className="send-to-kitchen w-full bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-extrabold text-sm py-3 sm:py-3.5 rounded-xl shadow-lg shadow-emerald-600/30 flex items-center justify-center gap-2 active:scale-[0.98] transition"
                  >
                    {submittingOrder ? "Sending..." : manageOrder ? "Send All Added Items to Kitchen" : "🚀 Send Everything to Kitchen (KOT)"}
                  </button>
                </div>
              </div>
            </div>

            {/* Mobile Bottom Quick Cart Bar (visible only on < md screens when cart has items) */}
            {cart.length > 0 && (
              <div className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-slate-900/95 border-t border-slate-800 p-3 backdrop-blur-lg flex items-center justify-between gap-3 shadow-2xl">
                <div className="flex flex-col">
                  <div className="text-xs font-extrabold text-white flex items-center gap-1.5">
                    <span>🛒 {cart.reduce((s, i) => s + i.quantity, 0)} items</span>
                    <span className="text-slate-400">•</span>
                    <span className="text-emerald-400">₹{(totalAmount / 100).toFixed(2)}</span>
                  </div>
                  <span className="text-[10px] text-slate-400">Table {activeTable.tableNumber}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const cartElement = document.getElementById("order-cart-container");
                    cartElement?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-3.5 py-2 rounded-xl shadow-md flex items-center gap-1 active:scale-95"
                >
                  <span>View Cart</span>
                  <span>↓</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Floor Map & Live Kitchen Pickups 3-Column Layout */
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 Columns: Tables Floor View */}
            <div className="lg:col-span-2 flex flex-col gap-6">
              <div className="bg-slate-900/60 backdrop-blur-md p-5 rounded-2xl border border-slate-800 shadow-xl">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4 mb-4 sm:mb-6">
                  <div>
                    <h1 className="text-lg sm:text-xl font-bold tracking-tight">Floor Map</h1>
                    <p className="text-xs text-slate-400 mt-0.5">Tap a table to log an order or manage table state</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    <button
                      onClick={() => {
                        setMergeMode((v) => !v);
                        setMergeSourceIds([]);
                        setTransferFromTable(null);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-[10px] font-bold transition-all ${
                        mergeMode ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-300 hover:text-slate-100"
                      }`}
                    >
                      {mergeMode ? "Cancel Merge" : "Merge Tables"}
                    </button>
                    {offlineCount > 0 && (
                      <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-amber-950/40 text-amber-400 border border-amber-500/20">
                        {offlineCount} queued
                      </span>
                    )}
                    <button
                      onClick={async () => {
                        setShowStats(true);
                        await fetchMyStats();
                      }}
                      className="px-3 py-1.5 rounded-lg text-[10px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700/60 flex items-center gap-1.5 transition-all shadow-sm"
                    >
                      <span>📊</span>
                      <span>Shift & Tax Stats</span>
                    </button>
                    <Link href="/waiter-monitor" className="px-3 py-1.5 rounded-lg text-[10px] font-bold bg-slate-800 text-slate-300 hover:text-slate-100">
                      Floor Monitor
                    </Link>
                    <div className="text-xs text-slate-400 hidden md:block">
                      Logged in as: <span className="font-medium text-slate-200">{me?.name}</span>
                    </div>
                  </div>
                </div>

                {transferFromTable && (
                  <div className="mb-4 bg-indigo-950/40 border border-indigo-500/30 rounded-xl p-3 flex items-center justify-between text-xs text-indigo-200">
                    <span>Moving Table {transferFromTable.tableNumber} — tap a vacant table to drop it there.</span>
                    <button onClick={() => setTransferFromTable(null)} className="text-indigo-300 hover:text-white font-bold">Cancel</button>
                  </div>
                )}
                {tableActionError && (
                  <div className="mb-4 bg-rose-950/40 border border-rose-500/30 rounded-xl p-3 text-xs text-rose-300">{tableActionError}</div>
                )}

                {/* Section tabs */}
                <div className="flex gap-2 overflow-x-auto pb-2 border-b border-slate-800 mb-6">
                  {sections.map((section) => (
                    <button
                      key={section}
                      onClick={() => setSelectedSection(section)}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all duration-200 ${
                        (selectedSection.startsWith("⭐ My Tables") && section.startsWith("⭐ My Tables")) || selectedSection === section
                          ? "bg-indigo-600 text-white shadow-md shadow-indigo-600/30"
                          : "bg-slate-800 text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {section}
                    </button>
                  ))}
                </div>

                {/* Tables Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-3 2xl:grid-cols-4 gap-3 sm:gap-4">
                  {filteredTables.map((table) => {
                    let statusBorder = "border-emerald-500/60";
                    let seatDotColor = "bg-emerald-400";
                    let badgeStyle = "bg-[#062c20]/80 border-emerald-500/60 text-emerald-400";
                    let badgeLabel = "VACANT";

                    if (table.status === "BILLING") {
                      statusBorder = "border-indigo-400/70";
                      seatDotColor = "bg-indigo-400";
                      badgeStyle = "bg-[#1e1b4b]/80 border-indigo-500/60 text-indigo-300";
                      badgeLabel = "BILLING";
                    } else if (table.status === "DIRTY") {
                      statusBorder = "border-amber-600/70";
                      seatDotColor = "bg-amber-500";
                      badgeStyle = "bg-[#331c04]/80 border-amber-600/60 text-amber-400";
                      badgeLabel = "🧹 CLEANING";
                    } else if (table.status === "OCCUPIED" && table.kitchenStage === "READY") {
                      statusBorder = "border-amber-400/70";
                      seatDotColor = "bg-amber-400";
                      badgeStyle = "bg-[#2d1b04]/80 border-amber-400/60 text-amber-300";
                      badgeLabel = "READY";
                    } else if (table.status === "OCCUPIED" && table.kitchenStage === "SERVED") {
                      statusBorder = "border-cyan-500/70";
                      seatDotColor = "bg-cyan-400";
                      badgeStyle = "bg-[#072438]/80 border-cyan-500/60 text-cyan-400";
                      badgeLabel = "SERVED -\nRUNNING";
                    } else if (table.status === "OCCUPIED" && (table.kitchenStage === "QUEUED" || table.kitchenStage === "COOKING")) {
                      statusBorder = "border-rose-500/70";
                      seatDotColor = "bg-rose-400";
                      badgeStyle = "bg-[#350a14]/80 border-rose-500/60 text-rose-300";
                      badgeLabel = table.kitchenStage === "COOKING" ? "COOKING" : "IN KITCHEN";
                    } else if (table.status === "OCCUPIED") {
                      statusBorder = "border-sky-500/60";
                      seatDotColor = "bg-sky-400";
                      badgeStyle = "bg-[#082845]/80 border-sky-500/60 text-sky-300";
                      badgeLabel = "RUNNING";
                    }

                    const isMergeSelected = mergeSourceIds.includes(table.id);
                    const hasPendingKots = myKots.some((kot) => {
                      const matchTable = kot.tableNumber && table.tableNumber &&
                        kot.tableNumber.trim().toLowerCase() === table.tableNumber.trim().toLowerCase();
                      const matchOrderId = table.currentOrderId && kot.orderId && kot.orderId === table.currentOrderId;
                      return (matchTable || matchOrderId) && (kot.status === "QUEUED" || kot.status === "PREPARING" || kot.status === "READY");
                    });
                    const tableOrderKots = (table.currentOrder?.kots || []).some((k: any) =>
                      k.status === "QUEUED" || k.status === "PREPARING" || k.status === "READY"
                    );
                    const isAllServed = table.kitchenStage === "SERVED" && !hasPendingKots && !tableOrderKots;

                    const orderWaiterId = table.currentOrder?.waiterId || table.waiterId;
                    const orderWaiterName = table.currentOrder?.waiterName || table.waiterName;
                    const hasActiveWaiter = Boolean(orderWaiterId);
                    const isManagerOrAdmin = me?.roles?.some((r: string) => ["ADMIN", "SUPER_ADMIN", "MANAGER", "CASHIER"].includes(r));
                    const isOtherWaitersTable = !isManagerOrAdmin && hasActiveWaiter && (me?.userId ? orderWaiterId !== me.userId : false);

                    return (
                      <div
                        key={table.id}
                        data-table-id={table.tableNumber}
                        data-status={table.status}
                        data-table-uuid={table.id}
                        onClick={() => {
                          if (mergeMode) toggleMergeSource(table.id);
                        }}
                        className={`border-2 border-dotted rounded-2xl p-3 sm:p-4 flex flex-col justify-between h-auto min-h-[220px] transition-all duration-200 relative overflow-hidden group bg-[#0e1626] ${statusBorder} ${
                          isMergeSelected ? "ring-2 ring-indigo-400" : "hover:border-slate-300/80"
                        }`}
                      >
                        <div>
                          {/* Table Header: Name & Status */}
                          <div className="flex justify-between items-start gap-1.5 sm:gap-2">
                            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                              <span className="text-xl sm:text-2xl font-bold tracking-tight text-white whitespace-nowrap">{table.tableNumber}</span>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedQrTable(table);
                                  setIsCustomerQrOpen(true);
                                }}
                                className="px-1.5 sm:px-2 py-0.5 rounded-lg bg-indigo-950/80 hover:bg-indigo-600 text-indigo-300 hover:text-white border border-indigo-700/60 hover:border-indigo-400 text-[9px] sm:text-[10px] font-bold transition flex items-center gap-1 shadow-sm shrink-0"
                                title={`Show Customer Menu QR for Table ${table.tableNumber}`}
                              >
                                <span>📱</span>
                                <span>QR</span>
                              </button>
                            </div>
                            <span className={`text-[9px] sm:text-[10px] font-extrabold tracking-wider uppercase px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full border text-center leading-tight shrink-0 whitespace-nowrap ${badgeStyle}`}>
                              {badgeLabel}
                            </span>
                          </div>

                          {/* Table Capacity & Seat Dots */}
                          <div className="flex items-center gap-1.5 text-xs text-slate-400 mt-1.5">
                            <span>Capacity: {table.capacity} Pax</span>
                            <span className="text-slate-500">•</span>
                            <span className="inline-flex items-center gap-1" title={`${table.capacity} Seats`}>
                              {Array.from({ length: Math.min(Number(table.capacity) || 4, 8) }).map((_, i) => (
                                <span key={i} className={`w-2 h-2 rounded-full ${seatDotColor}`} />
                              ))}
                            </span>
                          </div>

                          {table.mergedWith && table.mergedWith.length > 1 && (
                            <span className="text-[10px] text-indigo-300 mt-1 block font-medium">
                              Merged {table.mergedWith.join(" + ")}
                            </span>
                          )}

                          {(table.status === "OCCUPIED" || table.status === "BILLING") && (
                            <div className="mt-2.5 flex items-center justify-between bg-slate-950/80 border border-slate-800/80 rounded-xl px-3 py-1.5 shadow-inner">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Bill Amount</span>
                              <span className="text-sm font-black text-emerald-400 tracking-tight">
                                ₹{(((table.totalMinor || (table.currentOrder as any)?.grandTotalPaise || 0)) / 100).toFixed(2)}
                              </span>
                            </div>
                          )}

                          {(table.status === "OCCUPIED" || table.status === "BILLING") && (
                            <div className="mt-2 flex items-center gap-1">
                              {isOtherWaitersTable ? (
                                <span
                                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300 bg-amber-950/60 border border-amber-700/60 px-2.5 py-0.5 rounded-lg truncate max-w-full"
                                  title={`Assigned Captain: ${orderWaiterName || "Another Captain"}`}
                                >
                                  <span>🧑‍🍳</span>
                                  <span className="truncate">{orderWaiterName || "Captain"}</span>
                                </span>
                              ) : hasActiveWaiter ? (
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-700/60 px-2.5 py-0.5 rounded-lg">
                                  <span className="text-emerald-400">★</span>
                                  <span>My Table</span>
                                </span>
                              ) : null}
                            </div>
                          )}
                        </div>

                        {mergeMode ? (
                          <div className="mt-auto pt-3 z-10 flex flex-col gap-1.5">
                            <span className="text-[10px] text-center text-indigo-300 font-medium">
                              {isMergeSelected ? "✓ Selected (Source)" : "Tap to select / target"}
                            </span>
                            {mergeSourceIds.length > 0 && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  completeMerge(table.id);
                                }}
                                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl py-2 text-xs font-bold transition-all shadow-md active:scale-95"
                              >
                                Merge into Table {table.tableNumber}
                              </button>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-col gap-2 mt-auto pt-3 z-10">
                            {table.status === "VACANT" && transferFromTable && (
                              <button
                                onClick={() => completeTransfer(table.id)}
                                className="w-full bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl py-2.5 text-sm font-semibold transition-all shadow active:scale-95"
                              >
                                Move {transferFromTable.tableNumber} Here
                              </button>
                            )}
                            {table.status === "VACANT" && !transferFromTable && (
                              <button
                                onClick={() => openNewOrder(table)}
                                className="new-order-btn w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl py-2.5 text-sm font-bold transition-all shadow-sm active:scale-95"
                              >
                                + New Order
                              </button>
                            )}
                            {table.status === "OCCUPIED" && (
                              <>
                                {table.kitchenStage === "READY" && (
                                  <button
                                    onClick={() => {
                                      if (isOtherWaitersTable) {
                                        showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${orderWaiterName || "another captain"}. You cannot serve their food.`);
                                        return;
                                      }
                                      serveTable(table);
                                    }}
                                    disabled={isOtherWaitersTable}
                                    title={
                                      isOtherWaitersTable
                                        ? `Assigned to Captain ${orderWaiterName || "another captain"}. You cannot serve this table.`
                                        : "Serve ready dishes to table"
                                    }
                                    className={`w-full rounded-xl py-2 text-xs font-bold transition-all shadow-sm active:scale-95 mb-0.5 ${
                                      isOtherWaitersTable
                                        ? "bg-[#182232]/40 text-slate-500 border border-slate-700/30 cursor-not-allowed opacity-60"
                                        : "bg-emerald-600 hover:bg-emerald-500 text-white"
                                    }`}
                                  >
                                    {isOtherWaitersTable ? "🔒 Serve" : "Serve"}
                                  </button>
                                )}
                                <button
                                  onClick={() => {
                                    if (isOtherWaitersTable) {
                                      showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${orderWaiterName || "another captain"}. You cannot manage their orders.`);
                                      return;
                                    }
                                    setCoversCount(table.capacity || 2);
                                    openManageTable(table);
                                  }}
                                  disabled={isOtherWaitersTable}
                                  title={
                                    isOtherWaitersTable
                                      ? `Assigned to Captain ${orderWaiterName || "another captain"}. You cannot manage this table.`
                                      : table.kitchenStage === "SERVED"
                                      ? "Add next / Running"
                                      : "Manage Order"
                                  }
                                  className={`w-full rounded-xl py-2.5 text-sm font-bold transition-all active:scale-95 text-center ${
                                    isOtherWaitersTable
                                      ? "bg-[#182232]/40 text-slate-500 border border-slate-700/30 cursor-not-allowed opacity-60"
                                      : "bg-[#4f46e5] hover:bg-[#4338ca] text-white shadow shadow-indigo-600/20"
                                  }`}
                                >
                                  {isOtherWaitersTable
                                    ? "🔒 Manage Order"
                                    : table.kitchenStage === "SERVED"
                                    ? "Add next / Running"
                                    : "Manage Order"}
                                </button>
                                <div className="grid grid-cols-3 gap-1 sm:gap-1.5">
                                  <button
                                    onClick={() => {
                                      if (isOtherWaitersTable) {
                                        showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${orderWaiterName || "another captain"}. You cannot transfer their table.`);
                                        return;
                                      }
                                      startTransfer(table);
                                    }}
                                    disabled={isOtherWaitersTable}
                                    title={
                                      isOtherWaitersTable
                                        ? `Assigned to Captain ${orderWaiterName || "another captain"}. You cannot transfer this table.`
                                        : "Transfer table"
                                    }
                                    className={`rounded-xl py-2 px-1 text-[11px] sm:text-xs font-semibold transition-all active:scale-95 text-center ${
                                      isOtherWaitersTable
                                        ? "bg-[#182232]/40 text-slate-500 border border-slate-700/30 cursor-not-allowed opacity-60"
                                        : "bg-[#182232] hover:bg-slate-700 text-slate-300"
                                    }`}
                                  >
                                    {isOtherWaitersTable ? "🔒 Transfer" : "Transfer"}
                                  </button>
                                  <button
                                    onClick={() => openBill(table)}
                                    disabled={!isAllServed}
                                    title={
                                      !isAllServed
                                        ? "Food is still being prepared in kitchen. Must be served before billing."
                                        : isOtherWaitersTable
                                        ? `Print Bill (${orderWaiterName || "Captain"})`
                                        : "Open, Print & Settle Bill"
                                    }
                                    className={`rounded-xl py-2 px-1 text-[11px] sm:text-xs font-bold transition-all active:scale-95 text-center ${
                                      !isAllServed
                                        ? "bg-[#182232]/80 text-slate-500 cursor-not-allowed border border-slate-700/50"
                                        : "bg-[#0070f3] hover:bg-blue-500 text-white shadow-md shadow-blue-500/20"
                                    }`}
                                  >
                                    {isOtherWaitersTable ? "🖨️ Bill" : "Bill"}
                                  </button>
                                  <button
                                    onClick={() => {
                                      if (isOtherWaitersTable) {
                                        showPickupNotification(`⚠️ Table ${table.tableNumber} is assigned to Captain ${orderWaiterName || "another captain"}. You cannot vacate their table.`);
                                        return;
                                      }
                                      handleVacateTable(table);
                                    }}
                                    disabled={isOtherWaitersTable}
                                    title={
                                      isOtherWaitersTable
                                        ? `Assigned to Captain ${orderWaiterName || "another captain"}. You cannot vacate this table.`
                                        : "Vacate table"
                                    }
                                    className={`rounded-xl py-2 px-1 text-[11px] sm:text-xs font-semibold transition-all active:scale-95 text-center ${
                                      isOtherWaitersTable
                                        ? "bg-[#182232]/40 text-slate-500 border border-slate-700/30 cursor-not-allowed opacity-60"
                                        : "bg-[#182232] hover:bg-slate-700 text-slate-300"
                                    }`}
                                  >
                                    {isOtherWaitersTable ? "🔒 Vacate" : "Vacate"}
                                  </button>
                                </div>
                              </>
                            )}
                            {table.status === "BILLING" && (
                              <button
                                onClick={() => openBill(table)}
                                title={
                                  isOtherWaitersTable
                                    ? `Print Bill (${orderWaiterName || "Captain"})`
                                    : "Pay & Vacate"
                                }
                                className="w-full rounded-xl py-2.5 text-sm font-bold transition-all shadow active:scale-95 bg-[#4f46e5] hover:bg-[#4338ca] text-white shadow-indigo-600/20"
                              >
                                {isOtherWaitersTable ? `🖨️ Print Bill (${orderWaiterName || "Captain"})` : "Pay & Vacate"}
                              </button>
                            )}
                            {table.status === "DIRTY" && (
                              <button
                                onClick={() => updateTableStatus(table.id, "VACANT")}
                                className="w-full bg-amber-600 hover:bg-amber-500 text-white rounded-xl py-2.5 text-sm font-bold transition-all shadow active:scale-95"
                              >
                                ✨ Mark Clean & Ready
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Right Column: Live Kitchen Outputs Monitor */}
            <div className="bg-slate-900 p-5 rounded-2xl border border-slate-800 shadow-xl flex flex-col h-[650px]">
              <div className="mb-4">
                <h2 className="font-bold text-lg text-slate-100">Live Kitchen Outputs</h2>
                <p className="text-xs text-slate-400">Track ready dishes and deliver to tables</p>
              </div>

              <div className="flex-1 overflow-y-auto min-h-0 flex flex-col gap-3">
                {myKots.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500">
                    <span className="text-3xl mb-2">🍽️</span>
                    <p className="text-xs">No active food tickets</p>
                    <p className="text-[10px] text-slate-600 mt-1">New KOTs will update here in real-time</p>
                  </div>
                ) : (
                  myKots.map((kot) => {
                    let badgeColor = "bg-amber-950 text-amber-400 border border-amber-500/20";
                    let isReady = false;

                    if (kot.status === "READY") {
                      badgeColor = "bg-emerald-950 text-emerald-400 border border-emerald-500/20 animate-pulse";
                      isReady = true;
                    } else if (kot.status === "PREPARING") {
                      badgeColor = "bg-indigo-950 text-indigo-400 border border-indigo-500/20";
                    }

                    return (
                      <div
                        key={kot.id}
                        className={`bg-slate-950 border rounded-xl p-4 flex flex-col justify-between transition-all duration-300 ${
                          isReady ? "border-emerald-500/30 shadow-md shadow-emerald-500/5" : "border-slate-800/80"
                        }`}
                      >
                        <div>
                          <div className="flex justify-between items-center mb-3">
                            <div>
                              <span className="font-bold text-xs text-slate-100">
                                KOT #{kot.ticketNumber}{kot.tableNumber ? ` · ${kot.tableNumber}` : ""}
                              </span>
                              {kot.createdAt && (
                                <div className="text-[10px] text-indigo-300 font-semibold mt-0.5">
                                  🕒 Ordered: {new Date(kot.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: true })}
                                </div>
                              )}
                            </div>
                            <span className={`text-[9px] font-semibold uppercase px-2 py-0.5 rounded-full ${badgeColor}`}>
                              {kot.status}
                            </span>
                          </div>

                          <div className="flex flex-col gap-1.5 pl-1">
                            {kot.kotItems.map((item) => (
                              <div key={item.id} className="flex justify-between text-xs text-slate-300">
                                <span>{item.menuItem.name}</span>
                                <span className="font-bold text-indigo-400">x{item.quantity}</span>
                              </div>
                            ))}
                          </div>
                        </div>

                        {isReady && (
                          <button
                            onClick={() => serveKot(kot.id)}
                            className="mt-4 w-full bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg py-2 text-xs font-semibold transition-all shadow-md shadow-emerald-600/10"
                          >
                            Serve to Table
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {detailItem && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setDetailItem(null)}>
          <div
            className="bg-slate-900 border border-slate-800 rounded-2xl p-6 w-full max-w-sm shadow-2xl max-h-[90vh] overflow-y-auto custom-scroll"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-start mb-3">
              <div className="flex items-center gap-2">
                <span className={`text-[9px] px-1.5 py-0.5 rounded ${detailItem.isVeg ? "bg-emerald-950 text-emerald-400 border border-emerald-500/20" : "bg-red-950 text-red-400 border border-red-500/20"}`}>
                  {detailItem.isVeg ? "VEG" : "NON-VEG"}
                </span>
                <h2 className="font-bold text-base text-slate-100">{detailItem.name}</h2>
              </div>
              <button onClick={() => setDetailItem(null)} className="text-slate-400 hover:text-slate-200 text-xl font-bold w-9 h-9 flex items-center justify-center">×</button>
            </div>

            {detailItem.description && (
              <p className="text-xs text-slate-400 leading-relaxed mb-4">{detailItem.description}</p>
            )}

            <div className="flex items-center justify-between mb-5">
              <span className="text-lg font-bold text-slate-100">₹{(detailItem.priceMinor / 100).toFixed(2)}</span>
              {detailItem.isStocked ? (
                <span className="text-[10px] text-emerald-400 font-semibold">{detailItem.stockQty} in stock</span>
              ) : (
                <span className="text-[10px] text-rose-400 font-semibold">86'd — unavailable</span>
              )}
            </div>

            <button
              onClick={() => {
                if (detailItem.isStocked) {
                  addToCart(detailItem);
                  setDetailItem(null);
                }
              }}
              disabled={!detailItem.isStocked}
              className="w-full bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white rounded-xl py-3 text-xs font-bold transition-all"
            >
              {detailItem.isStocked ? `Add to Cart — ${selectedCourse}` : "Unavailable"}
            </button>
          </div>
        </div>
      )}

      {showStats && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" onClick={() => setShowStats(false)}>
          <div
            className="bg-slate-900 border border-slate-800 rounded-3xl p-5 sm:p-6 w-full max-w-lg shadow-2xl max-h-[92vh] overflow-y-auto custom-scroll flex flex-col gap-4 text-slate-100"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="flex justify-between items-start border-b border-slate-800/80 pb-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-400 bg-indigo-950/60 border border-indigo-800/50 px-2.5 py-0.5 rounded-full">
                    Captain Shift Dashboard
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-400 bg-emerald-950/50 border border-emerald-500/30 px-2 py-0.5 rounded-full">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                    Live Today
                  </span>
                </div>
                <h2 className="text-xl font-black text-white mt-1">My Shift — Today</h2>
                <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-2">
                  <span>🧑‍🍳 {me?.name || "Captain"}</span>
                  <span>•</span>
                  <span className="text-amber-400 font-bold uppercase">{stationCode}</span>
                  <span>•</span>
                  <span>{me?.outlet?.name || "Hotel Kapila"}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={fetchMyStats}
                  disabled={refreshingStats}
                  className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center transition border border-slate-700/60 disabled:opacity-50"
                  title="Refresh Live Stats"
                >
                  <span className={refreshingStats ? "animate-spin inline-block text-xs" : "text-xs"}>🔄</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowStats(false)}
                  className="w-8 h-8 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white text-lg font-bold flex items-center justify-center transition border border-slate-700/60"
                >
                  ×
                </button>
              </div>
            </div>

            {!myStats ? (
              <div className="py-12 text-center text-slate-500 flex flex-col items-center gap-2">
                <span className="text-3xl animate-spin">⏳</span>
                <p className="text-xs">Loading shift records & live collections...</p>
              </div>
            ) : (() => {
              const cashInHand = Number(myStats.cashInHandMinor || 0) / 100;
              const cardSales = Number(myStats.cardSalesMinor || 0) / 100;
              const upiSales = Number(myStats.upiSalesMinor || 0) / 100;
              const totalCollected = Number(myStats.totalCollectedMinor || 0) / 100;
              const pendingDue = Number(myStats.pendingDueMinor || 0) / 100;
              const totalRevenue = Number(myStats.revenueMinor || 0) / 100;
              const tax = Number(myStats.taxMinor || 0) / 100;
              const tips = Number(myStats.tipsMinor || 0) / 100;
              const serviceCharge = Number(myStats.serviceChargeMinor || 0) / 100;
              const discount = Number(myStats.discountMinor || 0) / 100;
              const rawSubtotal = Number(myStats.subtotalMinor || 0) / 100;
              // Food subtotal is the full base sales before tax (tax is added on top)
              const netFoodSales = rawSubtotal;

              return (
                <div className="flex flex-col gap-3.5">
                  {/* Hero Card: CASH IN HAND */}
                  <div className="relative overflow-hidden bg-gradient-to-br from-emerald-950/80 via-slate-900 to-slate-950 border border-emerald-500/30 rounded-2xl p-4 shadow-lg shadow-emerald-950/40">
                    <div className="flex justify-between items-start">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-base">💵</span>
                          <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-300">
                            Cash In Hand (Physical Notes)
                          </span>
                        </div>
                        <div className="text-3xl sm:text-4xl font-black text-emerald-400 mt-1 tracking-tight">
                          ₹{cashInHand.toFixed(2)}
                        </div>
                      </div>
                      <span className="text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2.5 py-1 rounded-full">
                        To Handover
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-2 leading-relaxed">
                      Physical currency in hand collected by you during this shift. Must be surrendered and reconciled at cashier counter.
                    </p>
                  </div>

                  {/* Collections Breakdown Grid */}
                  <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5">
                    <div className="flex justify-between items-center mb-2.5">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Collections By Tender Mode
                      </span>
                      <span className="text-[11px] font-bold text-slate-300">
                        Total Collected: <span className="text-emerald-400">₹{totalCollected.toFixed(2)}</span>
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 flex flex-col justify-between">
                        <span className="text-[10px] text-slate-400 flex items-center gap-1">💵 Cash</span>
                        <span className="text-base font-extrabold text-emerald-400 mt-1">₹{cashInHand.toFixed(2)}</span>
                        <span className="text-[9px] text-slate-500 mt-0.5">Physical In-Hand</span>
                      </div>
                      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 flex flex-col justify-between">
                        <span className="text-[10px] text-slate-400 flex items-center gap-1">📱 UPI / QR</span>
                        <span className="text-base font-extrabold text-cyan-400 mt-1">₹{upiSales.toFixed(2)}</span>
                        <span className="text-[9px] text-slate-500 mt-0.5">Direct Bank</span>
                      </div>
                      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 flex flex-col justify-between">
                        <span className="text-[10px] text-slate-400 flex items-center gap-1">💳 Card</span>
                        <span className="text-base font-extrabold text-indigo-300 mt-1">₹{cardSales.toFixed(2)}</span>
                        <span className="text-[9px] text-slate-500 mt-0.5">POS Machine</span>
                      </div>
                      <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-2.5 flex flex-col justify-between">
                        <span className="text-[10px] text-rose-300/80 flex items-center gap-1">⏳ Running Due</span>
                        <span className={`text-base font-extrabold mt-1 ${pendingDue > 0 ? "text-rose-400" : "text-slate-400"}`}>
                          ₹{pendingDue.toFixed(2)}
                        </span>
                        <span className="text-[9px] text-slate-500 mt-0.5">Unsettled Tables</span>
                      </div>
                    </div>
                  </div>

                  {/* Revenue & Tax Breakdown */}
                  <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4">
                    <div className="flex justify-between items-center mb-3 pb-2 border-b border-slate-800/80">
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm">🏛️</span>
                        <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                          Order Revenue & Tax Breakdown
                        </span>
                      </div>
                      <span className="text-[10px] bg-indigo-950 text-indigo-300 border border-indigo-500/30 px-2 py-0.5 rounded font-bold">
                        GST (5%)
                      </span>
                    </div>

                    <div className="flex flex-col gap-2 text-xs">
                      <div className="flex justify-between items-center text-slate-400">
                        <span>Net Food Subtotal (Base)</span>
                        <span className="font-semibold text-slate-200">₹{netFoodSales.toFixed(2)}</span>
                      </div>

                      <div className="flex justify-between items-center bg-indigo-950/40 border border-indigo-800/40 rounded-lg px-2.5 py-1.5">
                        <span className="text-indigo-300 font-medium flex items-center gap-1.5">
                          <span>🧾 GST Tax (5%)</span>
                        </span>
                        <span className="font-bold text-indigo-200">₹{tax.toFixed(2)}</span>
                      </div>

                      {discount > 0 && (
                        <div className="flex justify-between items-center text-amber-400">
                          <span>Discounts Applied</span>
                          <span className="font-semibold">-₹{discount.toFixed(2)}</span>
                        </div>
                      )}

                      <div className="flex justify-between items-center text-slate-400">
                        <span>Service Charge</span>
                        <span className="font-semibold text-slate-300">₹{serviceCharge.toFixed(2)}</span>
                      </div>

                      <div className="flex justify-between items-center text-emerald-400 font-medium">
                        <span>Tips Earned (Gratuity)</span>
                        <span className="font-bold">₹{tips.toFixed(2)}</span>
                      </div>

                      <div className="border-t border-slate-800 pt-2.5 mt-1 flex justify-between items-center">
                        <div>
                          <span className="text-sm font-extrabold text-white">Total Revenue Handled</span>
                          <div className="text-[10px] text-slate-400">(All order volume handled by captain with Tax)</div>
                        </div>
                        <span className="text-lg font-black text-white">₹{totalRevenue.toFixed(2)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Floor Service & Turnaround Metrics */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-2.5 text-center">
                      <div className="text-lg font-black text-slate-100">{myStats.ordersToday}</div>
                      <div className="text-[10px] font-medium text-slate-400 mt-0.5">Orders Taken</div>
                      <div className="text-[9px] text-slate-500 mt-0.5">
                        {myStats.completedOrders} settled • {myStats.activeOrders ?? Math.max(0, myStats.ordersToday - myStats.completedOrders)} active
                      </div>
                    </div>

                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-2.5 text-center">
                      <div className="text-lg font-black text-slate-100">{myStats.tablesServed}</div>
                      <div className="text-[10px] font-medium text-slate-400 mt-0.5">Tables Served</div>
                      <div className="text-[9px] text-slate-500 mt-0.5">Distinct tables</div>
                    </div>

                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-2.5 text-center">
                      <div className="text-lg font-black text-emerald-400">{myStats.completedOrders}</div>
                      <div className="text-[10px] font-medium text-slate-400 mt-0.5">Settled Orders</div>
                      <div className="text-[9px] text-emerald-500/80 mt-0.5">Paid & cleared</div>
                    </div>

                    <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-2.5 text-center">
                      <div className="text-lg font-black text-amber-300">
                        {myStats.avgOrderMinutes ? `${myStats.avgOrderMinutes}m` : "—"}
                      </div>
                      <div className="text-[10px] font-medium text-slate-400 mt-0.5">Avg Turnaround</div>
                      <div className="text-[9px] text-slate-500 mt-0.5">Order to settle</div>
                    </div>
                  </div>

                  {/* Quick Action Footer */}
                  <div className="pt-2 border-t border-slate-800/80 flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowStats(false);
                        setIsCashTipsCalculatorOpen(true);
                      }}
                      className="flex-1 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl py-2.5 px-3 text-xs font-bold flex items-center justify-center gap-1.5 shadow-lg shadow-emerald-950/50 transition-all active:scale-[0.98]"
                    >
                      <span>🧮</span>
                      <span>Physical Cash Denomination Counter</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowStats(false)}
                      className="bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-xl py-2.5 px-4 text-xs font-bold transition"
                    >
                      Close
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {billTable && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-3 sm:p-4"
          onClick={() => setBillTable(null)}
        >
          <div
            className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 w-full max-w-md shadow-2xl max-h-[90vh] flex flex-col my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex justify-between items-center pb-3 mb-3 border-b border-slate-800 flex-shrink-0">
              <div>
                <h2 className="font-bold text-lg text-slate-100">Bill — Table {billTable.tableNumber}</h2>
                <div className="text-xs text-slate-400 mt-0.5 flex items-center gap-1.5">
                  <span>🧑‍🍳 Captain:</span>
                  <span className="font-medium text-emerald-400">
                    {billTable.currentOrder?.waiterName || billTable.waiterName || me?.name || "Assigned Captain"}
                  </span>
                </div>
              </div>
              <button
                onClick={() => setBillTable(null)}
                className="text-slate-400 hover:text-slate-200 text-xl font-bold w-8 h-8 rounded-lg hover:bg-slate-800 flex items-center justify-center transition"
              >
                ×
              </button>
            </div>

            <div className="overflow-y-auto flex-1 pr-1.5 custom-scroll flex flex-col gap-3">

            {loadingBill && <p className="text-xs text-slate-500 py-4 text-center">Loading live bill details...</p>}

            {!loadingBill && !bill && (
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-5 text-center flex flex-col items-center gap-3">
                <span className="text-3xl">🧾</span>
                <p className="text-xs text-slate-400">No active running order or pending bill for Table {billTable.tableNumber}.</p>
                <button
                  onClick={() => {
                    const tbl = billTable;
                    setBillTable(null);
                    openManageTable(tbl);
                  }}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg px-4 py-2 text-xs font-semibold transition-all"
                >
                  Manage / Create Order
                </button>
              </div>
            )}

            {bill && (() => {
              const liveTip = parseFloat(tipInput) || 0;
              const liveService = parseFloat(serviceChargeInput) || 0;
              const liveTipMinor = Math.round(liveTip * 100);
              const liveServiceMinor = Math.round(liveService * 100);
              const subtotalNum = Number(bill.subtotalMinor || 0);
              const discountNum = Number(bill.discountTotalMinor || 0);
              const taxNum = Number(bill.taxTotalMinor || 0);
              const paidNum = Number(bill.paidMinor || 0);
              const liveGrandTotal = (subtotalNum - discountNum + taxNum + liveTipMinor + liveServiceMinor) / 100;
              const liveDue = Math.max(0, (subtotalNum - discountNum + taxNum + liveTipMinor + liveServiceMinor - paidNum) / 100);

              const unservedKots = myKots.filter((kot) => {
                const matchOrderId = bill?.orderId && kot.orderId && kot.orderId === bill.orderId;
                const matchTable = kot.tableNumber && billTable &&
                  kot.tableNumber.trim().toLowerCase() === billTable.tableNumber.trim().toLowerCase();
                const isUnserved = kot.status === "QUEUED" || kot.status === "PREPARING" || kot.status === "READY";
                return (matchOrderId || matchTable) && isUnserved;
              });
              const tableOrderKots = (billTable.currentOrder?.kots || []).filter((k: any) =>
                k.status === "QUEUED" || k.status === "PREPARING" || k.status === "READY"
              );
              const hasPendingFood = unservedKots.length > 0 || tableOrderKots.length > 0;

              return (
              <div className="flex flex-col gap-3">
                {/* Itemized Order Breakdown */}
                <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                  <div className="flex justify-between items-center mb-2 pb-1.5 border-b border-slate-800">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Ordered Items</span>
                    <span className="text-[10px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full font-semibold">
                      {bill.items && bill.items.length > 0
                        ? `${bill.items.reduce((s, it) => s + (Number(it.quantity) || 1), 0)} item${bill.items.length > 1 ? "s" : ""}`
                        : "0 items"}
                    </span>
                  </div>

                  {bill.items && bill.items.length > 0 ? (
                    <div className="flex flex-col gap-2 max-h-44 overflow-y-auto pr-1">
                      {bill.items.map((it, idx) => {
                        const price = Number(it.subtotalMinor || 0) > 0
                          ? Number(it.subtotalMinor) / 100
                          : (Number(it.unitPriceMinor || 0) / 100) * (Number(it.quantity) || 1);
                        return (
                          <div key={it.id || idx} className="flex justify-between items-start text-xs border-b border-slate-900/80 pb-1.5 last:border-0 last:pb-0">
                            <div className="flex-1 pr-2">
                              <div className="flex items-center gap-1.5">
                                <span className="font-semibold text-slate-200">{it.name}</span>
                                <span className="text-slate-400 text-[11px] font-bold">×{it.quantity}</span>
                              </div>
                              <div className="flex items-center gap-1.5 mt-0.5">
                                {it.course && (
                                  <span className="text-[9px] bg-slate-800 text-slate-400 px-1.5 py-0.2 rounded font-medium">
                                    {it.course}
                                  </span>
                                )}
                                {it.seatNumber && (
                                  <span className="text-[9px] bg-indigo-950 text-indigo-300 border border-indigo-800/40 px-1.5 py-0.2 rounded font-medium">
                                    Seat #{it.seatNumber}
                                  </span>
                                )}
                                {it.notes && (
                                  <span className="text-[10px] text-amber-300/80 italic truncate max-w-[130px]">
                                    "{it.notes}"
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="text-slate-200 font-semibold text-xs whitespace-nowrap">
                              ₹{price.toFixed(2)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 text-center py-2">No individual item details available</p>
                  )}
                </div>

                <div className="text-xs text-slate-400 flex flex-col gap-1.5 border-b border-slate-800 pb-3">
                  <div className="flex justify-between">
                    <span>Food Subtotal (Base)</span>
                    <span className="font-semibold text-slate-200">₹{(subtotalNum / 100).toFixed(2)}</span>
                  </div>
                  {discountNum > 0 && (
                    <div className="flex justify-between text-amber-400">
                      <span>Discount</span>
                      <span className="font-semibold">-₹{(discountNum / 100).toFixed(2)}</span>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <span className="flex items-center gap-1.5">
                      <span>Tax (GST 5%)</span>
                    </span>
                    <span className="font-semibold text-slate-200">₹{(taxNum / 100).toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-indigo-300"><span>Tip</span><span>+₹{liveTip.toFixed(2)}</span></div>
                  <div className="flex justify-between text-indigo-300"><span>Service Charge</span><span>+₹{liveService.toFixed(2)}</span></div>
                  <div className="flex justify-between text-slate-100 font-bold text-sm pt-1 border-t border-slate-800/60">
                    <span>Grand Total</span>
                    <span>₹{liveGrandTotal.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-400"><span>Paid</span><span>₹{(paidNum / 100).toFixed(2)}</span></div>
                  <div className="flex justify-between text-rose-400 font-bold text-sm"><span>Due</span><span>₹{liveDue.toFixed(2)}</span></div>
                </div>

                <div className="flex gap-1.5 items-end border-b border-slate-800 pb-3">
                  <div className="flex-1">
                    <label className="text-[10px] text-slate-500">Tip (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={tipInput}
                      onChange={(e) => handleTipChange(e.target.value)}
                      placeholder="0.00"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="text-[10px] text-slate-500">Service Chg (₹)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={serviceChargeInput}
                      onChange={(e) => handleServiceChargeChange(e.target.value)}
                      placeholder="0.00"
                      className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-slate-200 focus:outline-none"
                    />
                  </div>
                  <button
                    onClick={applyCharges}
                    disabled={savingCharges}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg px-3 py-1.5 text-[10px] font-bold transition-all"
                  >
                    {savingCharges ? "..." : "Save"}
                  </button>
                </div>

                <button
                  onClick={() => {
                    const next = !splitBySeat;
                    setSplitBySeat(next);
                    if (next) loadSeatBills();
                  }}
                  className={`text-[10px] font-bold rounded-lg py-1.5 ${splitBySeat ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-400"}`}
                >
                  {splitBySeat ? "Hide Split by Seat" : "Split Bill by Seat"}
                </button>

                {splitBySeat && (
                  <div className="flex flex-col gap-1.5 border-b border-slate-800 pb-3">
                    {seatBills.length === 0 ? (
                      <p className="text-[10px] text-slate-500 text-center">No seat numbers tagged on this order's items yet</p>
                    ) : (
                      seatBills.map((s) => {
                        const due = Number(s.subtotalMinor) - Number(s.paidMinor);
                        return (
                          <div key={s.seatNumber ?? "none"} className="flex justify-between items-center text-xs bg-slate-950 rounded-lg px-3 py-2">
                            <span className="text-slate-300">{s.seatNumber ? `Seat ${s.seatNumber}` : "Unassigned"}</span>
                            <span className="text-slate-400">₹{(Number(s.subtotalMinor) / 100).toFixed(2)}</span>
                            {due > 0 ? (
                              <button
                                onClick={() => submitPayment(due, s.seatNumber ?? undefined)}
                                disabled={submittingPayment || hasPendingFood}
                                className={`text-[10px] rounded-lg px-2 py-1 font-bold ${
                                  hasPendingFood
                                    ? "bg-slate-800 text-slate-500 cursor-not-allowed"
                                    : "bg-emerald-700 hover:bg-emerald-600 text-white"
                                }`}
                              >
                                Pay ₹{(due / 100).toFixed(2)}
                              </button>
                            ) : (
                              <span className="text-[10px] text-emerald-400 font-bold">Paid</span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {/* Option 2 (Strict Flow): Warning banner when food is still cooking or unserved */}
                {hasPendingFood && (
                  <div className="bg-amber-950/80 border border-amber-500/50 rounded-xl p-3 flex flex-col gap-2.5 text-amber-200 shadow-lg shadow-amber-950/40">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 font-bold text-xs">
                        <span className="text-base">⚠️</span>
                        <span>Food Pending in Kitchen</span>
                      </div>
                      <span className="text-[9px] bg-amber-500/20 text-amber-300 font-bold px-2 py-0.5 rounded-full uppercase border border-amber-500/30">
                        {unservedKots.length || tableOrderKots.length} Unserved
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-300/90 leading-relaxed">
                      Dishes are still cooking or waiting to be delivered. Under strict Dine-In rules, all items must be served to Table {billTable.tableNumber} before taking payment.
                    </p>
                    {unservedKots.length > 0 && (
                      <div className="flex flex-col gap-1.5 bg-slate-950/70 rounded-lg p-2 border border-amber-900/50 max-h-32 overflow-y-auto">
                        {unservedKots.map((k) => (
                          <div key={k.id} className="flex justify-between items-center text-[10px] py-1 border-b border-slate-900 last:border-0">
                            <span className="font-semibold text-slate-200">
                              KOT #{k.ticketNumber} &middot; <span className="uppercase text-amber-400 font-bold">{k.status}</span>
                            </span>
                            <button
                              type="button"
                              onClick={async () => {
                                await serveKot(k.id);
                              }}
                              className="bg-emerald-600 hover:bg-emerald-500 text-white text-[9px] font-bold px-2.5 py-1 rounded-md transition-all shadow-sm"
                            >
                              Serve to Table 🍽️
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        for (const k of unservedKots) {
                          await serveKot(k.id);
                        }
                      }}
                      className="w-full bg-emerald-700/30 hover:bg-emerald-700/50 border border-emerald-500/50 text-emerald-300 text-[10px] font-bold py-2 rounded-lg transition-all"
                    >
                      🍽️ Mark All Dishes Served to Table
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const subNum = Number(bill.subtotalMinor || 0);
                    const discNum = Number(bill.discountTotalMinor || 0);
                    const taxNum = Number(bill.taxTotalMinor || 0);
                    const grandNum = Number(bill.grandTotalMinor || 0);
                    const roundOffNum = grandNum - (Math.max(0, subNum - discNum) + taxNum);
                    printThermalReceipt({
                      orderNumber: bill.orderNumber,
                      statusHeader: Number(bill.dueMinor || 0) <= 0 ? "PAID" : "BILL",
                      outletName: me?.outlet?.name || "KAPMETA POS",
                      outletAddress: me?.outlet?.address || undefined,
                      outletGstin: me?.outlet?.taxNumber || undefined,
                      fssaiNumber: me?.outlet?.fssaiNumber || undefined,
                      tableNumber: billTable.tableNumber,
                      orderType: "Dine In",
                      orderChannel: "Dine In",
                      cashierName: billTable.currentOrder?.waiterName || billTable.waiterName || me?.name || "biller",
                      coversCount: billTable.capacity || undefined,
                      createdAt: new Date().toISOString(),
                      items: (bill.items || []).map((it) => ({
                        name: it.name,
                        qty: Number(it.quantity || 1),
                        unitPriceMinor: Number(it.unitPriceMinor || 0),
                        priceMinor: Number(it.subtotalMinor || 0),
                      })),
                      totalSubtotalMinor: subNum,
                      discountMinor: discNum,
                      cgstMinor: Math.floor(taxNum / 2),
                      sgstMinor: Math.ceil(taxNum / 2),
                      roundOffMinor: roundOffNum,
                      grandTotalMinor: grandNum,
                      paymentMethod: Number(bill.dueMinor || 0) <= 0 ? paymentMethod : "Pending",
                      baseFontPx: getSavedReceiptFontSize(16),
                      target: "WAITER_BILL",
                    });
                    const printedTableNum = billTable.tableNumber;
                    setBillTable(null);
                    setBill(null);
                    showPickupNotification(`🖨️ Bill for Table ${printedTableNum} sent to printer!`);
                  }}
                  className="w-full rounded-xl py-2.5 text-xs font-bold bg-indigo-600 hover:bg-indigo-500 text-white shadow-md transition-all"
                >
                  🖨️ Print Bill
                </button>

                {Number(bill.dueMinor) > 0 ? (() => {
                  const billOwnerId = billTable.currentOrder?.waiterId || billTable.waiterId;
                  const isOtherBillOwner = isWaiterOnly && Boolean(billOwnerId && me?.userId && billOwnerId !== me.userId);
                  if (isOtherBillOwner) {
                    return (
                      <div className="bg-amber-950/40 border border-amber-800/40 rounded-lg p-2.5 text-center text-[11px] text-amber-300 font-semibold">
                        Print Only — Assigned to {billTable.currentOrder?.waiterName || billTable.waiterName || "another captain / cashier"}
                      </div>
                    );
                  }
                  const billDueMinor = Number(bill.dueMinor || 0);
                  const waiterEnteredList = (["CASH", "UPI", "CARD", "DUE"] as const).map((m) => ({
                    method: m,
                    amountMinor: Math.round(Number(partialAmounts[m] || 0) * 100),
                  }));
                  const waiterEnteredMinor = waiterEnteredList.reduce((s, p) => s + p.amountMinor, 0);
                  const waiterRemainingMinor = billDueMinor - waiterEnteredMinor;
                  const isPartialMatched = waiterEnteredMinor > 0 && Math.abs(waiterRemainingMinor) <= 100;
                  const partialDueMinor = waiterEnteredList.find((p) => p.method === "DUE")?.amountMinor || 0;
                  const needsPhoneForDue =
                    paymentMethod === "DUE" || (paymentMethod === "PART" && partialDueMinor > 0);
                  const trimmedDuePhone = customerPhoneInput.trim();
                  const isWaiterDuePhoneValid =
                    !needsPhoneForDue ||
                    (trimmedDuePhone.replace(/\D/g, "").length >= 10 && !trimmedDuePhone.startsWith("cust-"));
                  const canSubmitWaiterPayment =
                    !submittingPayment &&
                    !hasPendingFood &&
                    isWaiterDuePhoneValid &&
                    (paymentMethod !== "PART" || isPartialMatched);

                  return (
                  <>
                    <div className="flex gap-1.5 flex-wrap">
                      {(["CASH", "CARD", "UPI", "DUE", "PART", "OTHER"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPaymentMethod(m)}
                          className={`flex-1 min-w-[50px] py-1.5 rounded-lg text-[10px] font-bold transition-all ${
                            paymentMethod === m ? "bg-indigo-600 text-white" : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {m === "PART" ? "PART" : m}
                        </button>
                      ))}
                    </div>
                    {paymentMethod === "UPI" && (
                      <div className="bg-emerald-950/40 border border-emerald-800/40 rounded-lg p-2 text-center">
                        <div className="text-[10px] text-emerald-400 font-bold">📱 UPI VPA: hotelkapila@okaxis</div>
                        <div className="text-[9px] text-slate-400">Ask guest to scan QR or send to VPA</div>
                      </div>
                    )}
                    {paymentMethod === "OTHER" && (
                      <div className="bg-amber-950/40 border border-amber-800/40 rounded-lg p-2 text-center">
                        <div className="text-[10px] text-amber-400 font-bold">🏨 Room Service / Folio</div>
                        <div className="text-[9px] text-slate-400">Settled to hotel guest folio / custom tender</div>
                      </div>
                    )}
                    {paymentMethod === "PART" ? (
                      <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-2.5 flex flex-col gap-2">
                        <div className="flex justify-between items-center text-[11px] font-bold text-slate-300 pb-1 border-b border-slate-800/80">
                          <span>💳 Partial / Split Payment</span>
                          <span className="text-indigo-400">Due: ₹{(billDueMinor / 100).toFixed(2)}</span>
                        </div>
                        {(
                          [
                            { key: "CASH", label: "💵 Cash" },
                            { key: "UPI", label: "📱 UPI" },
                            { key: "CARD", label: "💳 Card" },
                            { key: "DUE", label: "📝 Due / Credit" },
                          ] as const
                        ).map(({ key, label }) => {
                          const currentKeyMinor = Math.round(Number(partialAmounts[key] || 0) * 100);
                          const fillRemainingMinor = Math.max(0, billDueMinor - (waiterEnteredMinor - currentKeyMinor));
                          return (
                            <div key={key} className="flex items-center gap-2">
                              <span className="w-24 text-[11px] font-semibold text-slate-300 shrink-0">{label}</span>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={partialAmounts[key]}
                                disabled={hasPendingFood}
                                onChange={(e) =>
                                  setPartialAmounts((prev) => ({ ...prev, [key]: e.target.value }))
                                }
                                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-bold focus:outline-none focus:border-indigo-500"
                              />
                              <button
                                type="button"
                                disabled={hasPendingFood}
                                onClick={() =>
                                  setPartialAmounts((prev) => ({
                                    ...prev,
                                    [key]: (fillRemainingMinor / 100).toFixed(2),
                                  }))
                                }
                                className="px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-indigo-600 text-[10px] font-bold text-indigo-300 hover:text-white transition shrink-0"
                              >
                                Fill Rem
                              </button>
                            </div>
                          );
                        })}
                        <div
                          className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold flex justify-between items-center ${
                            isPartialMatched
                              ? "bg-emerald-950/60 border border-emerald-700/50 text-emerald-300"
                              : "bg-amber-950/50 border border-amber-700/40 text-amber-300"
                          }`}
                        >
                          <span>Entered: ₹{(waiterEnteredMinor / 100).toFixed(2)}</span>
                          <span>
                            {isPartialMatched
                              ? "✓ Exact Match"
                              : waiterRemainingMinor > 0
                              ? `Remaining: ₹${(waiterRemainingMinor / 100).toFixed(2)}`
                              : `Excess: ₹${(Math.abs(waiterRemainingMinor) / 100).toFixed(2)}`}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <input
                        type="number"
                        step="0.01"
                        value={paymentAmount}
                        onChange={(e) => setPaymentAmount(e.target.value)}
                        disabled={hasPendingFood}
                        className="bg-slate-950 border border-slate-800 disabled:opacity-50 rounded-xl px-4 py-2 text-xs text-slate-200 focus:outline-none focus:border-indigo-500"
                      />
                    )}
                    {needsPhoneForDue && (
                      <div
                        className={`rounded-xl p-2.5 border flex flex-col gap-1.5 ${
                          isWaiterDuePhoneValid
                            ? "bg-emerald-950/40 border-emerald-700/50"
                            : "bg-amber-950/50 border-amber-600/60"
                        }`}
                      >
                        <div className="text-[11px] font-bold text-slate-200">
                          📞 Customer Phone Required for Due
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          <input
                            type="tel"
                            placeholder="10-digit Phone Number *"
                            value={customerPhoneInput}
                            onChange={(e) => setCustomerPhoneInput(e.target.value)}
                            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white font-semibold focus:outline-none focus:border-amber-400"
                          />
                          <input
                            type="text"
                            placeholder="Customer Name (optional)"
                            value={customerNameInput}
                            onChange={(e) => setCustomerNameInput(e.target.value)}
                            className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                          />
                        </div>
                        {!isWaiterDuePhoneValid && (
                          <div className="text-[10px] text-amber-300 font-semibold">
                            Enter at least 10 digits so we can call this customer later to collect Due.
                          </div>
                        )}
                      </div>
                    )}
                    <button
                      onClick={() => submitPayment()}
                      disabled={!canSubmitWaiterPayment}
                      title={hasPendingFood ? "All items must be served to the table before taking payment" : ""}
                      className={`w-full rounded-xl py-3 text-xs font-bold transition-all ${
                        !canSubmitWaiterPayment
                          ? "bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700/80"
                          : "bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 text-white shadow-lg shadow-emerald-600/20"
                      }`}
                    >
                      {submittingPayment
                        ? "Processing..."
                        : hasPendingFood
                        ? "🚫 Serve Food Before Payment"
                        : paymentMethod === "PART"
                        ? "✓ Settle Partial Payment"
                        : "Take Payment (Full Order)"}
                    </button>
                  </>
                  );
                })() : (
                  <p className="text-center text-emerald-400 text-xs font-semibold py-2">Fully Paid — table cleared</p>
                )}
              </div>
              );
            })()}
            </div>
          </div>
        </div>
      )}

      {/* Slide-out Captain Navigation Drawer */}
      <CaptainNavDrawer
        isOpen={isCaptainDrawerOpen}
        onClose={() => setIsCaptainDrawerOpen(false)}
        hideAdminNav={isWaiterOnly}
        outletName={me?.outlet?.name || "Main Outlet"}
        stationCode={stationCode}
        staffName={me?.name || "Captain"}
        unsuccessfulCount={offlineCount}
        onNewKot={() => {
          setSelectedSection("All");
          setActiveTable(null);
          showPickupNotification("Select a vacant table to log a new KOT.");
        }}
        onOpenUnsuccessfulModal={() => setIsUnsuccessfulModalOpen(true)}
        onOpenCashTipsCalculator={() => setIsCashTipsCalculatorOpen(true)}
        onOpenShiftStats={() => {
          setShowStats(true);
          fetchMyStats();
        }}
        onOpenStationModal={() => setIsStationModalOpen(true)}
        onSyncData={async () => {
          await fetchTables();
          await fetchMenu();
          await fetchKots();
          await flushOfflineQueue();
          showPickupNotification("✅ Tables, menu catalog, and KOT data synchronized!");
        }}
        onUpdateMenu={async () => {
          await fetchMenu();
          showPickupNotification("🍴 Menu catalog updated to latest version!");
        }}
        onOpenServerIpModal={() => setIsServerIpModalOpen(true)}
        onOpenSettings={() => {
          showPickupNotification(`⚙️ Captain Station: ${stationCode} | Mode: High-Reliability Local LAN`);
        }}
        onLogout={logout}
      />

      {/* Captain Station Selection Modal */}
      <CaptainStationModal
        isOpen={isStationModalOpen}
        onClose={() => setIsStationModalOpen(false)}
        currentStation={stationCode}
        autoStation={autoStationCode}
        captainName={me?.name || "Captain"}
        onSelectStation={(code) => {
          setStationCode(code);
          if (me?.userId) {
            localStorage.setItem(`kapmeta_station_${me.userId}`, code);
          }
          localStorage.setItem("kapmeta_captain_station", code);
          showPickupNotification(`✅ Captain station set to ${code}`);
        }}
      />

      {/* Unsuccessful KOT Sync Modal */}
      {isUnsuccessfulModalOpen && (
        <UnsuccessfulKotModal
          queuedKots={offlineQueue.map((q) => ({
            id: q.id,
            tableNumber: q.url.split("/")[2] || "Table",
            itemCount: q.body?.lines?.length || 1,
            createdAt: new Date().toISOString(),
            errorMessage: "Offline LAN Sync Pending",
          }))}
          onClose={() => setIsUnsuccessfulModalOpen(false)}
          onRetryAll={async () => {
            await syncOfflineQueue();
            setIsUnsuccessfulModalOpen(false);
          }}
          onClearAll={() => {
            saveOfflineQueue([]);
            setOfflineCount(0);
            setIsUnsuccessfulModalOpen(false);
          }}
        />
      )}

      {/* Customer Menu QR Scanner Modal */}
      <CaptainMenuQrModal
        isOpen={isCustomerQrOpen}
        onClose={() => setIsCustomerQrOpen(false)}
        tables={tables}
        selectedTable={selectedQrTable || activeTable || tables[0] || null}
        captainCode={stationCode}
        waiterId={me?.userId || null}
        waiterName={me?.name || stationCode}
        onTableChange={(t) => setSelectedQrTable(t)}
        lastCustomerOrder={lastCustomerSelfOrder}
      />

      {/* LAN Server IP Configuration Modal */}
      {isServerIpModalOpen && (
        <LanServerDiscoveryModal
          onClose={() => setIsServerIpModalOpen(false)}
          onServerConfigured={(ip) => {
            alert(`Configured Local POS Server Endpoint: ${ip}`);
          }}
        />
      )}

      {/* Shift Cash & Tips Reconciliation Calculator */}
      <WaiterCashTipsCalculator
        isOpen={isCashTipsCalculatorOpen}
        onClose={() => setIsCashTipsCalculatorOpen(false)}
      />

      {/* Fast Staff PIN Login Modal */}
      <CaptainPinLoginModal
        isOpen={isPinLoginModalOpen}
        onClose={() => setIsPinLoginModalOpen(false)}
        onSuccess={(user) => {
          alert(`Welcome back, ${user.name}! Shift active.`);
          window.location.reload();
        }}
      />

      {/* Item Customizer Modal */}
      <MenuCustomizerModal
        isOpen={!!customizingItem}
        item={customizingItem}
        onClose={() => setCustomizingItem(null)}
        onConfirm={(item, custom) => {
          addCustomizedToCart(item, custom);
          setCustomizingItem(null);
        }}
      />

      <style jsx global>{`
        .custom-scroll::-webkit-scrollbar {
          width: 6px;
        }
        .custom-scroll::-webkit-scrollbar-track {
          background: #0f172a;
          border-radius: 9999px;
        }
        .custom-scroll::-webkit-scrollbar-thumb {
          background: #334155;
          border-radius: 9999px;
        }
        .custom-scroll::-webkit-scrollbar-thumb:hover {
          background: #64748b;
        }
        .custom-scroll {
          scrollbar-width: thin;
          scrollbar-color: #334155 #0f172a;
        }
      `}</style>

      </div>
    </div>
  );
}
