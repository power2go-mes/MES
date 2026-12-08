// api/index.ts
import "dotenv/config";

// server/app.ts
import express from "express";

// server/routes.ts
import { Router } from "express";

// server/auth.ts
import crypto from "crypto";
var DEFAULT_ADMIN_EMAIL = "admin@gmail.com";
var DEFAULT_ADMIN_USERNAME = "admin";
var DEFAULT_ADMIN_PASSWORD = "admin123456";
var SESSION_COOKIE = "p2g_session";
var SESSION_COOKIE_MAX_AGE_SEC = 60 * 60 * 8;
var SCRYPT_KEYLEN = 64;
var OTP_PEPPER = process.env.OTP_PEPPER || "p2g-static-otp-pepper-change-in-production";
var SESSION_TTL_MS = 1e3 * 60 * 60 * 8;
var PENDING_TTL_MS = 1e3 * 60 * 5;
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith("scrypt$")) return false;
  const parts = stored.split("$");
  const salt = parts[1];
  const hash = parts[2];
  if (!salt || !hash) return false;
  const computed = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(computed, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function generateOtp() {
  const n = crypto.randomInt(0, 1e6);
  return n.toString().padStart(6, "0");
}
function hashOtp(otp) {
  return crypto.createHash("sha256").update(`${otp}:${OTP_PEPPER}`).digest("hex");
}
function constantTimeEquals(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function userHasOtpExpired(otpExpiresAt) {
  if (!otpExpiresAt) return true;
  return new Date(otpExpiresAt).getTime() < Date.now();
}
function canAttemptOtp(otpAttempts, maxAttempts = 5) {
  return otpAttempts < maxAttempts;
}
function isLockedUntil(lockedUntil) {
  if (!lockedUntil) return false;
  return new Date(lockedUntil).getTime() > Date.now();
}
function setUserOtp(user, otp) {
  const otpHash = hashOtp(otp);
  const now = /* @__PURE__ */ new Date();
  const expires = new Date(now.getTime() + 1e3 * 60 * 5);
  return {
    ...user,
    otpHash,
    otpExpiresAt: expires.toISOString(),
    otpAttempts: 0,
    otpLastSentAt: now.toISOString()
  };
}
function clearUserOtp(user) {
  return {
    ...user,
    otpHash: null,
    otpExpiresAt: null,
    otpAttempts: 0,
    otpLastSentAt: null
  };
}
function incrementUserOtpAttempts(user) {
  return {
    ...user,
    otpAttempts: (user.otpAttempts || 0) + 1
  };
}
function verifyOtp(inputOtp, storedOtpHash, otpExpiresAt, currentAttempts, lockedUntil = null) {
  if (isLockedUntil(lockedUntil)) {
    return { valid: false, newAttempts: currentAttempts, lockedUntil };
  }
  if (userHasOtpExpired(otpExpiresAt)) {
    return { valid: false, newAttempts: currentAttempts, lockedUntil: null };
  }
  if (!canAttemptOtp(currentAttempts)) {
    return { valid: false, newAttempts: currentAttempts, lockedUntil: null };
  }
  if (!storedOtpHash || !constantTimeEquals(hashOtp(inputOtp), storedOtpHash)) {
    const newAttempts = currentAttempts + 1;
    let lockedUntil2 = null;
    if (newAttempts >= 5) {
      const lockUntil = new Date(Date.now() + 1e3 * 60 * 30);
      lockedUntil2 = lockUntil.toISOString();
    }
    return { valid: false, newAttempts, lockedUntil: lockedUntil2 };
  }
  return { valid: true, newAttempts: 0, lockedUntil: null };
}
function isResendCooldownActive(otpLastSentAt, cooldownSec = 60) {
  if (!otpLastSentAt) return false;
  const lastSent = new Date(otpLastSentAt).getTime();
  const now = Date.now();
  return now - lastSent < cooldownSec * 1e3;
}
function parseCookies(req) {
  const header = req?.headers?.cookie;
  const out = {};
  if (!header) return out;
  header.split(";").forEach((part) => {
    const idx = part.indexOf("=");
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}
var isProd = process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
function appendCookie(res, value) {
  const existing = res.getHeader("Set-Cookie");
  if (!existing) {
    res.setHeader("Set-Cookie", value);
  } else if (Array.isArray(existing)) {
    res.setHeader("Set-Cookie", [...existing, value]);
  } else {
    res.setHeader("Set-Cookie", [existing, value]);
  }
}
function cookieAttributes(maxAgeSec, expire) {
  const attrs = [
    `Max-Age=${expire ? 0 : maxAgeSec}`,
    "HttpOnly",
    "Path=/",
    "SameSite=Lax"
  ];
  if (isProd) attrs.push("Secure");
  return attrs;
}
function setCookie(res, name, value, maxAgeSec) {
  appendCookie(res, `${name}=${encodeURIComponent(value)}; ${cookieAttributes(maxAgeSec, false).join("; ")}`);
}
function clearCookie(res, name) {
  appendCookie(res, `${name}=; ${cookieAttributes(0, true).join("; ")}`);
}
var sessions = /* @__PURE__ */ new Map();
function createSession(user) {
  const sessionId = crypto.randomBytes(32).toString("hex");
  const now = /* @__PURE__ */ new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  const session = {
    sessionId,
    userId: user.id,
    username: user.username,
    role: user.role,
    roleId: user.roleId,
    issuedAt: now.toISOString(),
    expiresAt: expires.toISOString()
  };
  sessions.set(sessionId, session);
  return { sessionId, session };
}
function getSession(sessionId) {
  if (!sessionId) return null;
  const s = sessions.get(sessionId);
  if (!s) return null;
  if (new Date(s.expiresAt).getTime() < Date.now()) {
    sessions.delete(sessionId);
    return null;
  }
  return s;
}
function destroySession(sessionId) {
  if (sessionId) sessions.delete(sessionId);
}
var pendingLogins = /* @__PURE__ */ new Map();
function createPending(userId, username) {
  const token = crypto.randomBytes(32).toString("hex");
  const expires = new Date(Date.now() + PENDING_TTL_MS);
  pendingLogins.set(token, { userId, username, expiresAt: expires.toISOString() });
  return { token };
}
function getPending(token) {
  if (!token) return null;
  const p = pendingLogins.get(token);
  if (!p) return null;
  if (new Date(p.expiresAt).getTime() < Date.now()) {
    pendingLogins.delete(token);
    return null;
  }
  return p;
}
function destroyPending(token) {
  if (token) pendingLogins.delete(token);
}

// server/db.ts
function isVercelRuntime() {
  return Boolean(process.env.VERCEL);
}
function isProduction() {
  return process.env.NODE_ENV === "production" || isVercelRuntime();
}
var Database = class {
  constructor() {
    this.users = [];
    this.roles = [];
    this.products = [];
    this.suppliers = [];
    this.cells = /* @__PURE__ */ new Map();
    this.bmsUnits = /* @__PURE__ */ new Map();
    this.bmuUnits = /* @__PURE__ */ new Map();
    this.modules = /* @__PURE__ */ new Map();
    this.batteries = /* @__PURE__ */ new Map();
    this.orders = /* @__PURE__ */ new Map();
    this.machines = /* @__PURE__ */ new Map();
    this.auditLogs = [];
    this.quarantineRecords = [];
    this.imports = [];
    this.version = 1;
    this.persistPromise = Promise.resolve();
    this.readyPromise = this.hydrate();
  }
  async ready() {
    await this.readyPromise;
  }
  snapshot(includeSecrets) {
    const users = includeSecrets ? this.users : this.users.map(({ passwordHash, otpHash, ...safe }) => safe);
    return {
      users,
      roles: this.roles,
      products: this.products,
      suppliers: this.suppliers,
      cells: Array.from(this.cells.entries()),
      bmsUnits: Array.from(this.bmsUnits.entries()),
      bmuUnits: Array.from(this.bmuUnits.entries()),
      modules: Array.from(this.modules.entries()),
      batteries: Array.from(this.batteries.entries()),
      orders: Array.from(this.orders.entries()),
      machines: Array.from(this.machines.entries()),
      auditLogs: this.auditLogs,
      quarantineRecords: this.quarantineRecords,
      imports: this.imports
    };
  }
  applySnapshot(state) {
    this.users = state.users || [];
    this.roles = state.roles || [];
    this.products = state.products || [];
    this.suppliers = state.suppliers || [];
    this.cells = new Map(state.cells || []);
    this.bmsUnits = new Map(state.bmsUnits || []);
    this.bmuUnits = new Map(state.bmuUnits || []);
    this.modules = new Map(state.modules || []);
    this.batteries = new Map(state.batteries || []);
    this.orders = new Map(state.orders || []);
    this.machines = new Map(state.machines || []);
    this.auditLogs = state.auditLogs || [];
    this.quarantineRecords = state.quarantineRecords || [];
    this.imports = state.imports || [];
  }
  snapshotHasFactoryData(state) {
    if (!state) return false;
    return Boolean(
      state.roles && state.roles.length || state.users && state.users.length || state.cells && state.cells.length || state.products && state.products.length
    );
  }
  async hydrate() {
    this.seedConfigurationOnly();
  }
  commit() {
    this.persistPromise = this.persistNow();
  }
  async flush() {
    await this.persistPromise;
  }
  async persistNow() {
  }
  seedConfigurationOnly() {
    const now = (/* @__PURE__ */ new Date()).toISOString();
    this.roles = [
      {
        id: "role-admin",
        name: "Administrator",
        description: "Full system access and security administration",
        status: "ACTIVE",
        permissions: ["ALL"],
        createdAt: now,
        updatedAt: now
      },
      ...[
        ["role-operator", "Operator"],
        ["role-ceo", "CEO"],
        ["role-inventory-manager", "Inventory Manager"]
      ].map(([id, name]) => ({
        id,
        name,
        description: `${name} access`,
        status: "ACTIVE",
        permissions: id === "role-ceo" ? ["READ_MES"] : ["ALL"],
        createdAt: now,
        updatedAt: now
      }))
    ];
    const bootstrap = process.env.ADMIN_BOOTSTRAP_PASSWORD || (isProduction() ? "" : DEFAULT_ADMIN_PASSWORD);
    this.users = bootstrap ? [
      {
        id: "usr-admin-01",
        name: "Administrator",
        username: DEFAULT_ADMIN_USERNAME,
        email: DEFAULT_ADMIN_EMAIL,
        roleId: "role-admin",
        role: "admin",
        badgeId: "P2G-ADMIN-001",
        status: "ACTIVE",
        passwordHash: hashPassword(bootstrap),
        mustChangePassword: false,
        loginAttempts: 0,
        otpAttempts: 0
      }
    ] : [];
    this.products = [];
    this.suppliers = [
      { id: "sup-eve", code: "EVE", name: "EVE Energy Co., Ltd.", country: "China", cellChemistry: "LFP", nominalCapacityAh: 108, ratingScore: 98 },
      { id: "sup-catl", code: "CATL", name: "Contemporary Amperex Technology (CATL)", country: "China", cellChemistry: "LFP", nominalCapacityAh: 110, ratingScore: 99 },
      { id: "sup-gotion", code: "GOTION", name: "Gotion High-Tech Inc.", country: "China", cellChemistry: "LFP", nominalCapacityAh: 105, ratingScore: 95 }
    ];
    this.cells = /* @__PURE__ */ new Map();
    this.bmsUnits = /* @__PURE__ */ new Map();
    this.bmuUnits = /* @__PURE__ */ new Map();
    this.modules = /* @__PURE__ */ new Map();
    this.batteries = /* @__PURE__ */ new Map();
    this.orders = /* @__PURE__ */ new Map();
    this.auditLogs = [];
    this.quarantineRecords = [];
    this.imports = [];
    this.seedMachines();
  }
  seedDemoMonitoringData() {
    if (this.cells.size > 0 || this.batteries.size > 0 || this.orders.size > 0) return;
    const now = Date.now();
    const iso = (offsetDays, hour = 12) => {
      const d = new Date(now - offsetDays * 864e5 + hour * 36e5);
      return d.toISOString();
    };
    const cellStatuses = [
      { status: "AVAILABLE", lifecycleStatus: "IN_STOCK", count: 12450 },
      { status: "RESERVED", lifecycleStatus: "IN_STOCK", count: 980 },
      { status: "IN_PROCESS", lifecycleStatus: "IN_PACK", count: 2850 },
      { status: "ASSEMBLED", lifecycleStatus: "IN_MODULE", count: 3100 },
      { status: "QUARANTINED", lifecycleStatus: "SCRAP", count: 100 },
      { status: "AVAILABLE", lifecycleStatus: "FLOOR_STOCK", count: 5200 },
      { status: "PASSED", lifecycleStatus: "IN_RACK", count: 900 },
      { status: "FAILED", lifecycleStatus: "SCRAP", count: 400 }
    ];
    let index = 0;
    for (const entry of cellStatuses) {
      for (let i = 0; i < entry.count; i += 1) {
        const cellId = `cell-demo-${index + 1}`;
        const cell = {
          id: cellId,
          internalSerial: `P2G-C-${String(index + 1).padStart(6, "0")}`,
          supplierBarcode: `SUP-${String(index + 1).padStart(6, "0")}`,
          supplierId: "sup-eve",
          supplierName: "EVE Energy Co., Ltd.",
          batchNumber: `BATCH-${String(Math.floor(index / 100) + 1).padStart(3, "0")}`,
          palletNumber: `PAL-${String(Math.floor(index / 50) + 1).padStart(3, "0")}`,
          boxNumber: `BOX-${String(Math.floor(index / 10) + 1).padStart(3, "0")}`,
          manufacturingDate: iso(25 + index % 7, 9),
          supplierCapacityAh: 108.4,
          supplierOcvV: 3.304,
          supplierIrMilliOhm: 0.18,
          supplierIrMohm: 180,
          supplierGrade: "A",
          productionOcvV: 3.302 + index % 15 * 7e-4,
          productionIrMilliOhm: 0.16 + index % 11 * 8e-3,
          productionIrMohm: 160 + index % 25,
          productionCapacityAh: 108.1,
          productionGrade: "A",
          measurementMethod: "MACHINE_AUTO",
          testedAt: iso(Math.floor(index / 1250) + 1, 10),
          testedBy: "AUTO-OCV-01",
          testMachineId: "MC-OCV-01",
          status: entry.status,
          lifecycleStatus: entry.lifecycleStatus,
          createdAt: iso(45 + index % 18, 8),
          updatedAt: iso(1 + index % 7, 15)
        };
        this.cells.set(cellId, cell);
        index += 1;
      }
    }
    const demoProducts = [
      { id: "product-5kwh", name: "5 kWh Battery Pack" },
      { id: "product-7kwh", name: "7.5 kWh Battery Pack" }
    ];
    const orderTemplate = [
      { orderNumber: "PO-2026-1001", productId: "product-5kwh", productName: "5 kWh Battery Pack", quantityPlanned: 18, quantityCompleted: 18, quantityInProcess: 4, status: "IN_PROCESS" },
      { orderNumber: "PO-2026-1002", productId: "product-7kwh", productName: "7.5 kWh Battery Pack", quantityPlanned: 22, quantityCompleted: 16, quantityInProcess: 5, status: "IN_PROCESS" },
      { orderNumber: "PO-2026-1003", productId: "product-5kwh", productName: "5 kWh Battery Pack", quantityPlanned: 12, quantityCompleted: 12, quantityInProcess: 0, status: "COMPLETED" },
      { orderNumber: "PO-2026-1004", productId: "product-7kwh", productName: "7.5 kWh Battery Pack", quantityPlanned: 10, quantityCompleted: 10, quantityInProcess: 0, status: "COMPLETED" }
    ];
    orderTemplate.forEach((order, idx) => {
      const id = `order-demo-${idx + 1}`;
      this.orders.set(id, {
        id,
        orderNumber: order.orderNumber,
        productId: order.productId,
        productSku: order.productId,
        productName: order.productName,
        quantityPlanned: order.quantityPlanned,
        quantityCompleted: order.quantityCompleted,
        quantityInProcess: order.quantityInProcess,
        quantityFailed: 0,
        status: order.status,
        requiredCells: 12,
        availableCells: 16,
        reservedCells: 8,
        shortageCells: 0,
        requiredBms: 1,
        availableBms: 2,
        reservedBms: 1,
        shortageBms: 0,
        batteryIds: [],
        createdBy: "usr-admin-01",
        createdAt: iso(8 + idx, 9),
        updatedAt: iso(1 + idx, 15)
      });
    });
    for (let i = 0; i < 59; i += 1) {
      const batteryId = `battery-demo-${i + 1}`;
      const isLatest = i > 48;
      const battery = {
        id: batteryId,
        serialNumber: `P2G-BATT-${String(i + 1).padStart(5, "0")}`,
        qrCode: `QR-${String(i + 1).padStart(5, "0")}`,
        productionOrderId: this.orders.keys().next().value || "order-demo-1",
        productId: demoProducts[i % demoProducts.length].id,
        productName: demoProducts[i % demoProducts.length].name,
        currentStep: isLatest ? "FINAL_QC" : "RELEASED",
        progressPercent: 100,
        status: "FINISHED",
        packTemplateCode: i % 2 === 0 ? "PACK_5KWH" : "PACK_7_5KWH",
        lifecycleStatus: "SOLD",
        modules: [],
        stepResults: { FINAL_TESTING: { stepName: "FINAL_TESTING", status: "PASSED", mode: "AUTO", completedAt: iso(1 + i % 5, 12), completedBy: "AUTO-TESTER" } },
        finalQcResult: {
          status: "PASSED",
          packVoltageV: 52.4 + i % 3 * 0.2,
          internalResistanceMilliOhm: 0.15 + i % 5 * 0.01,
          hiPotInsulationMOhm: 120 + i % 20,
          bmsTelemetryOk: true,
          thermalSensorDeltaC: 0.2,
          enclosureVisualOk: true,
          testedBy: "QC-01",
          testedAt: iso(1 + i % 6, 16)
        },
        createdAt: iso(18 + i % 12, 8),
        updatedAt: iso(1 + i % 7, 14)
      };
      this.batteries.set(batteryId, battery);
    }
    for (let i = 0; i < 12; i += 1) {
      const batteryId = `battery-demo-wip-${i + 1}`;
      const battery = {
        id: batteryId,
        serialNumber: `P2G-WIP-${String(i + 1).padStart(5, "0")}`,
        qrCode: `QR-WIP-${String(i + 1).padStart(5, "0")}`,
        productionOrderId: "order-demo-1",
        productId: demoProducts[i % demoProducts.length].id,
        productName: demoProducts[i % demoProducts.length].name,
        currentStep: ["CELL_TESTING", "MODULE_MATE", "PACK_ASSEMBLY", "FINAL_QC"][i % 4],
        progressPercent: [35, 55, 72, 88][i % 4],
        status: "IN_PROCESS",
        packTemplateCode: i % 2 === 0 ? "PACK_5KWH" : "PACK_7_5KWH",
        lifecycleStatus: "IN_PACK",
        modules: [],
        stepResults: {
          CELL_TESTING: { stepName: "CELL_TESTING", status: "PASSED", mode: "AUTO", completedAt: iso(2 + i, 10), completedBy: "AUTO-OCV-01" },
          MODULE_MATE: { stepName: "MODULE_MATE", status: i % 2 === 0 ? "PASSED" : "EXECUTING", mode: "AUTO", completedAt: iso(1 + i, 11), completedBy: "AUTOMATION" }
        },
        createdAt: iso(3 + i, 8),
        updatedAt: iso(1 + i % 5, 14)
      };
      this.batteries.set(batteryId, battery);
    }
    this.auditLogs = [
      { id: "audit-demo-1", userId: "usr-admin-01", userName: "Administrator", userRole: "admin", action: "Production output updated", entityType: "SYSTEM", entityId: "CEO-DASHBOARD", timestamp: iso(0, 9) },
      { id: "audit-demo-2", userId: "usr-admin-01", userName: "Administrator", userRole: "admin", action: "Inventory sync completed", entityType: "IMPORT", entityId: "SUPPLIER-EVE", timestamp: iso(1, 8) }
    ];
  }
  seedMachines() {
    const ping = (/* @__PURE__ */ new Date()).toISOString();
    this.machines.set("MC-OCV-01", {
      id: "MC-OCV-01",
      name: "Hioki BT3562 Auto OCV/IR Station",
      type: "OCV_IR_TESTER",
      status: "ONLINE",
      ipAddress: "192.168.10.45",
      lastPing: ping,
      totalRuns: 0,
      successRate: 100,
      model: "HIOKI-BT3562-PRO"
    });
    this.machines.set("MC-WELD-01", {
      id: "MC-WELD-01",
      name: "Trumpf TruDisk 3kW Laser Welder #1",
      type: "LASER_WELDER",
      status: "ONLINE",
      ipAddress: "192.168.10.50",
      lastPing: ping,
      totalRuns: 0,
      successRate: 100,
      model: "TRUMPF-TRUDISK-3000"
    });
    this.machines.set("MC-BMS-01", {
      id: "MC-BMS-01",
      name: "Kvaser CAN-Tester & Calibration Rig",
      type: "BMS_TESTER",
      status: "ONLINE",
      ipAddress: "192.168.10.62",
      lastPing: ping,
      totalRuns: 0,
      successRate: 100,
      model: "KVASER-LEAF-CAN-CAL"
    });
    this.machines.set("MC-DYN-01", {
      id: "MC-DYN-01",
      name: "Chroma 17020 Final Pack Dyn Load 100A",
      type: "FINAL_DYN_TESTER",
      status: "ONLINE",
      ipAddress: "192.168.10.80",
      lastPing: ping,
      totalRuns: 0,
      successRate: 100,
      model: "CHROMA-17020E-500V"
    });
  }
  ensureConfigSeeded() {
    let dirty = false;
    const roleDefaults = [["role-operator", "Operator"]];
    if (this.roles.length === 0) {
      this.seedConfigurationOnly();
      return true;
    }
    for (const [id, name] of roleDefaults) {
      if (!this.roles.some((role) => role.id === id)) {
        this.roles.push({ id, name, description: `${name} access`, status: "ACTIVE", permissions: [], createdAt: (/* @__PURE__ */ new Date()).toISOString(), updatedAt: (/* @__PURE__ */ new Date()).toISOString() });
        dirty = true;
      }
    }
    if (this.machines.size === 0) {
      this.seedMachines();
      dirty = true;
    }
    if (this.suppliers.length === 0) {
      this.suppliers = [
        { id: "sup-eve", code: "EVE", name: "EVE Energy Co., Ltd.", country: "China", cellChemistry: "LFP", nominalCapacityAh: 108, ratingScore: 98 },
        { id: "sup-catl", code: "CATL", name: "Contemporary Amperex Technology (CATL)", country: "China", cellChemistry: "LFP", nominalCapacityAh: 110, ratingScore: 99 },
        { id: "sup-gotion", code: "GOTION", name: "Gotion High-Tech Inc.", country: "China", cellChemistry: "LFP", nominalCapacityAh: 105, ratingScore: 95 }
      ];
      dirty = true;
    }
    if (!isProduction()) {
      const admin = this.users.find((u) => u.id === "usr-admin-01" || u.username === "admin");
      const bootstrap = process.env.ADMIN_BOOTSTRAP_PASSWORD || DEFAULT_ADMIN_PASSWORD;
      if (admin) {
        admin.email = DEFAULT_ADMIN_EMAIL;
        admin.username = DEFAULT_ADMIN_USERNAME;
        admin.status = "ACTIVE";
        admin.roleId = "role-admin";
        admin.role = "admin";
        admin.passwordHash = hashPassword(bootstrap);
        admin.loginAttempts = 0;
        admin.lockedUntil = null;
        dirty = true;
      }
    }
    return dirty;
  }
  addAuditLog(userId, action, entityType, entityId, oldValue, newValue, reason) {
    const user = this.users.find((u) => u.id === userId) || { name: "System Auto", role: "admin" };
    const log = {
      id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      userId,
      userName: user.name,
      userRole: user.role,
      action,
      entityType,
      entityId,
      oldValue,
      newValue,
      reason,
      timestamp: (/* @__PURE__ */ new Date()).toISOString()
    };
    this.auditLogs.unshift(log);
    if (this.auditLogs.length > 5e3) this.auditLogs.pop();
  }
  matchCellsForModule(availableCells, requiredCount, rules) {
    if (availableCells.length < requiredCount) return null;
    const validCells = availableCells.filter(
      (c) => c.status === "AVAILABLE" || c.status === "RESERVED" || c.status === "VALIDATING" || c.status === "PASSED"
    );
    if (validCells.length < requiredCount) return null;
    validCells.sort((a, b) => (a.supplierCapacityAh || 108) - (b.supplierCapacityAh || 108));
    let bestWindow = [];
    let bestSpread = Infinity;
    for (let i = 0; i <= validCells.length - requiredCount; i++) {
      const window = validCells.slice(i, i + requiredCount);
      const caps2 = window.map((c) => c.productionCapacityAh || c.supplierCapacityAh || 108);
      const ocvs2 = window.map((c) => c.productionOcvV || c.supplierOcvV || 3.3);
      const irs2 = window.map((c) => c.productionIrMilliOhm || c.supplierIrMilliOhm || 0.25);
      const cost = (Math.max(...caps2) - Math.min(...caps2)) * 10 + (Math.max(...ocvs2) - Math.min(...ocvs2)) * 1e3 + (Math.max(...irs2) - Math.min(...irs2)) * 20;
      if (cost < bestSpread) {
        bestSpread = cost;
        bestWindow = window;
      }
    }
    if (bestWindow.length < requiredCount) return null;
    const caps = bestWindow.map((c) => c.productionCapacityAh || c.supplierCapacityAh || 108);
    const ocvs = bestWindow.map((c) => c.productionOcvV || c.supplierOcvV || 3.3);
    const irs = bestWindow.map((c) => c.productionIrMilliOhm || c.supplierIrMilliOhm || 0.25);
    return {
      matched: bestWindow,
      score: Math.max(70, Math.min(99.8, Number((100 - (Math.max(...caps) - Math.min(...caps)) * 8 - (Math.max(...ocvs) - Math.min(...ocvs)) * 400 - (Math.max(...irs) - Math.min(...irs)) * 10).toFixed(1)))),
      metrics: {
        avgCapacityAh: Number((caps.reduce((a, b) => a + b, 0) / caps.length).toFixed(4)),
        deltaCapacityAh: Number((Math.max(...caps) - Math.min(...caps)).toFixed(4)),
        avgOcvV: Number((ocvs.reduce((a, b) => a + b, 0) / ocvs.length).toFixed(4)),
        deltaOcvV: Number((Math.max(...ocvs) - Math.min(...ocvs)).toFixed(4)),
        avgIrMilliOhm: Number((irs.reduce((a, b) => a + b, 0) / irs.length).toFixed(4)),
        deltaIrMilliOhm: Number((Math.max(...irs) - Math.min(...irs)).toFixed(4))
      }
    };
  }
};
var db = new Database();

// server/machineAdapters.ts
var MachineGateway = class {
  // Simulate execution on a connected machine
  static async executeStep(machineId, stepName, inputParams) {
    const machine = db.machines.get(machineId);
    if (!machine) {
      return { success: false, machineId, data: {}, error: `Machine ${machineId} not registered` };
    }
    if (machine.status === "OFFLINE") {
      return {
        success: false,
        machineId,
        data: {},
        error: `Machine [${machine.name}] is currently OFFLINE. Use Manual Mode or reconnect machine in Maintenance settings.`
      };
    }
    if (machine.status === "MAINTENANCE") {
      return {
        success: false,
        machineId,
        data: {},
        error: `Machine [${machine.name}] is locked for calibration/maintenance.`
      };
    }
    machine.status = "BUSY";
    machine.lastPing = (/* @__PURE__ */ new Date()).toISOString();
    let resultData = {};
    switch (machine.type) {
      case "OCV_IR_TESTER": {
        const baseOcv = inputParams.baseOcv || 3.3;
        const baseIr = inputParams.baseIr || 0.25;
        const jitterOcv = (Math.random() - 0.5) * 15e-4;
        const jitterIr = (Math.random() - 0.5) * 8e-3;
        const measuredOcv = Number((baseOcv + jitterOcv).toFixed(4));
        const measuredIr = Number((baseIr + jitterIr).toFixed(3));
        const measuredCap = Number((inputParams.supplierCapacity || 108 + (Math.random() - 0.5) * 0.1).toFixed(4));
        resultData = {
          measuredOcvV: measuredOcv,
          measuredIrMilliOhm: measuredIr,
          measuredCapacityAh: measuredCap,
          calculatedGrade: measuredIr < 0.3 && measuredOcv >= 3.28 ? "Grade-A" : "Grade-B",
          temperatureC: Number((23.4 + Math.random() * 1.2).toFixed(1)),
          probesContactResistanceOk: true,
          measurementTimestamp: (/* @__PURE__ */ new Date()).toISOString()
        };
        break;
      }
      case "LASER_WELDER": {
        const laserPower = 2800 + Math.floor(Math.random() * 80);
        const weldTime = 4100 + Math.floor(Math.random() * 150);
        const pullForce = Number((18 + Math.random() * 2.2).toFixed(1));
        const gasShieldOk = true;
        resultData = {
          laserPowerWatts: laserPower,
          weldTimeMs: weldTime,
          pullForceKg: pullForce,
          gasShieldFlowLpm: 15.2,
          opticalSeamTrackingOk: true,
          weldedSeamPoints: inputParams.cellCount ? inputParams.cellCount * 2 : 16,
          weldedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        break;
      }
      case "BMS_TESTER": {
        const cellVoltages = Array.from(
          { length: inputParams.cellCount || 16 },
          () => Number((3.298 + (Math.random() - 0.5) * 4e-3).toFixed(4))
        );
        const deltaMv = Number(((Math.max(...cellVoltages) - Math.min(...cellVoltages)) * 1e3).toFixed(2));
        resultData = {
          canCommsOk: true,
          baudRate: "500 kbps",
          cellVoltages,
          deltaMv,
          ntcSensors: [24.1, 24.3, 24, 24.5],
          mosfetPrechargeOk: true,
          shortCircuitProtectionOk: true,
          firmwareHashVerified: true,
          testedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        break;
      }
      case "FINAL_DYN_TESTER": {
        const packVoltage = Number((52.8 + (Math.random() - 0.5) * 0.15).toFixed(3));
        const totalIr = Number((0.41 + (Math.random() - 0.5) * 0.04).toFixed(3));
        const hiPot = Math.floor(500 + Math.random() * 80);
        resultData = {
          packVoltageV: packVoltage,
          internalResistanceMilliOhm: totalIr,
          hiPotInsulationMOhm: hiPot,
          bmsTelemetryOk: true,
          maxDischargeCurrentA: 102.4,
          thermalSensorDeltaC: 0.5,
          enclosureGroundBondingOk: true,
          testedAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        break;
      }
    }
    machine.status = "ONLINE";
    machine.totalRuns += 1;
    return {
      success: true,
      machineId,
      data: resultData
    };
  }
  static toggleMachineStatus(machineId, status) {
    const m = db.machines.get(machineId);
    if (m) {
      m.status = status;
      m.lastPing = (/* @__PURE__ */ new Date()).toISOString();
      return m;
    }
    return null;
  }
};

// server/email.ts
import fs from "fs";
import path from "path";
var DEV_OTP_LOG_PATH = path.join(process.cwd(), "memory", "otp-dev.log");
async function sendOtpEmail(opts) {
  const apiKey = process.env.RESEND_API_KEY;
  const appUrl = process.env.APP_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "http://localhost:3000");
  if (apiKey) {
    try {
      const spec = "resend";
      const resendMod = await import(spec);
      const Resend = resendMod.Resend;
      const resend = new Resend(apiKey);
      await resend.emails.send({
        from: process.env.RESEND_FROM || "Power2Go MES <noreply@power2go.com>",
        to: [opts.to],
        subject: "Your Power2Go MES Verification Code",
        text: `Hello ${opts.username},

Your Power2Go MES one-time verification code is: ${opts.otp}

This code expires in 5 minutes. If you did not request this, you can safely ignore this email.

${appUrl}`,
        html: `<div style="font-family:sans-serif;max-width:420px;margin:auto"><h2>Power2Go MES</h2><p>Hello <strong>${opts.username}</strong>,</p><p>Your one-time verification code is:</p><p style="font-size:32px;letter-spacing:8px;font-weight:700">${opts.otp}</p><p>This code expires in 5 minutes.</p></div>`
      });
      return { delivered: true, channel: "resend" };
    } catch (err) {
      console.error("[email] Resend delivery failed, falling back to dev log", err);
    }
  }
  if (process.env.VERCEL) {
    console.log(`[OTP] delivery skipped on Vercel without RESEND_API_KEY for ${opts.username}`);
    return { delivered: false, channel: "dev" };
  }
  const line = `${(/* @__PURE__ */ new Date()).toISOString()} OTP ${opts.otp} for ${opts.username} <${opts.to}>
`;
  try {
    fs.mkdirSync(path.dirname(DEV_OTP_LOG_PATH), { recursive: true });
    fs.appendFileSync(DEV_OTP_LOG_PATH, line);
  } catch {
  }
  return { delivered: true, channel: "dev" };
}

// server/supabase.ts
import { createClient } from "@supabase/supabase-js";
function envUrl() {
  return process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "";
}
function envAnon() {
  return process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
}
function envService() {
  return process.env.SUPABASE_SERVICE_ROLE_KEY || "";
}
function getServiceOrAnonClient() {
  const url = envUrl();
  const key = envService() || envAnon();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
function getServiceClient() {
  const url = envUrl();
  const key = envService();
  if (!url || !key) return null;
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}
function getUserScopedClient(accessToken) {
  const url = envUrl();
  const anon = envAnon();
  if (!url || !anon || !accessToken) return null;
  return createClient(url, anon, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${accessToken}` } }
  });
}
async function getUserFromBearer(authorizationHeader) {
  if (!authorizationHeader?.startsWith("Bearer ")) return null;
  const token = authorizationHeader.slice("Bearer ".length).trim();
  if (!token) return null;
  const client = getServiceOrAnonClient();
  if (!client) return null;
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}
function getBearerToken(authorizationHeader) {
  if (!authorizationHeader?.startsWith("Bearer ")) return null;
  const token = authorizationHeader.slice("Bearer ".length).trim();
  return token || null;
}
var lastUserJwt = null;
function rememberUserJwt(token) {
  lastUserJwt = token;
}

// server/routes.ts
function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    role: user.role,
    roleId: user.roleId,
    status: user.status,
    badgeId: user.badgeId
  };
}
function issueLocalSession(res, user) {
  const { sessionId } = createSession({
    id: user.id,
    username: user.username,
    role: user.role,
    roleId: user.roleId
  });
  setCookie(res, SESSION_COOKIE, sessionId, SESSION_COOKIE_MAX_AGE_SEC);
  return { sessionId, user: publicUser(user) };
}
async function ensureLocalUserFromSupabase(sbUser, accessToken) {
  const email = sbUser.email || "";
  const profileClient = accessToken ? getUserScopedClient(accessToken) : getServiceClient();
  const { data: profile } = profileClient ? await profileClient.from("profiles").select("full_name, username, role_id, badge_id, status").eq("id", sbUser.id).maybeSingle() : { data: null };
  const roleId = profile?.role_id || sbUser.user_metadata?.role_id || "role-operator";
  const role = db.roles.find((item) => item.id === roleId);
  let existing = db.users.find((u) => u.id === sbUser.id || email && u.email === email);
  if (existing) {
    existing.id = sbUser.id;
    if (email) existing.email = email;
    existing.roleId = roleId;
    existing.role = roleId === "role-admin" ? "admin" : role?.name.toLowerCase() || roleId.replace(/^role-/, "");
    existing.status = profile?.status || existing.status;
    return existing;
  }
  const isAdmin = roleId === "role-admin";
  const created = {
    id: sbUser.id,
    name: profile?.full_name || sbUser.user_metadata?.full_name || (email.split("@")[0] || "Operator"),
    username: profile?.username || sbUser.user_metadata?.username || (email.split("@")[0] || "operator"),
    email,
    roleId,
    role: isAdmin ? "admin" : role?.name.toLowerCase() || "operator",
    badgeId: profile?.badge_id || sbUser.user_metadata?.badge_id || "",
    status: profile?.status || "ACTIVE"
  };
  db.users.push(created);
  return created;
}
var apiRouter = Router();
function asyncHandler(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
apiRouter.use((req, res, next) => {
  const originalJson = res.json;
  const originalSend = res.send;
  if (["POST", "PUT", "DELETE", "PATCH"].includes(req.method)) {
    res.json = function(body) {
      const response = this;
      db.commit();
      return db.flush().then(
        () => originalJson.call(response, body),
        (err) => {
          console.error(err);
          return originalJson.call(response.status(500), { error: "Failed to persist factory data" });
        }
      );
    };
    res.send = function(body) {
      const response = this;
      db.commit();
      return db.flush().then(
        () => originalSend.call(response, body),
        (err) => originalSend.call(response.status(500), JSON.stringify({ error: "Failed to persist factory data" }))
      );
    };
  }
  next();
});
apiRouter.post("/auth/login", async (req, res) => {
  const { identifier, password } = req.body;
  if (!password) {
    return res.status(400).json({ error: "Password is required" });
  }
  const ident = String(identifier || "").trim().toLowerCase();
  let user = db.users.find(
    (u) => String(u.username || "").toLowerCase() === ident || String(u.email || "").toLowerCase() === ident
  );
  if (!user) {
    return res.status(400).json({ error: "Invalid username or password." });
  }
  if (user.status === "INACTIVE") {
    return res.status(400).json({ error: "Your account is disabled. Contact an administrator." });
  }
  if (isLockedUntil(user.lockedUntil || null)) {
    return res.status(429).json({ error: "Too many verification attempts. Please try again later." });
  }
  const passwordValid = verifyPassword(password, user.passwordHash);
  if (!passwordValid) {
    user.loginAttempts = (user.loginAttempts || 0) + 1;
    db.users = db.users.map((u) => u.id === user.id ? user : u);
    db.addAuditLog(user.id, `LOGIN_FAILED: username=${user.username}`, "AUTH", user.id, void 0, "failed password");
    return res.status(400).json({ error: "Invalid username or password." });
  }
  const otp = generateOtp();
  const userWithOtp = setUserOtp({ ...user, loginAttempts: 0, lockedUntil: null }, otp);
  db.users = db.users.map((u) => u.id === user.id ? userWithOtp : u);
  db.commit();
  const delivery = await sendOtpEmail({ to: user.email, username: user.username, otp });
  if (!delivery.delivered) {
    return res.status(503).json({ error: "Verification email delivery is unavailable. Contact an administrator." });
  }
  const pending = createPending(user.id, user.username);
  db.addAuditLog(user.id, `LOGIN: username=${user.username}`, "AUTH", user.id, void 0, "otp sent");
  return res.json({
    message: "Verification code sent",
    pendingToken: pending.token
  });
});
apiRouter.post("/auth/verify-otp", (req, res) => {
  const { token, otp } = req.body;
  if (!token || !otp) {
    return res.status(400).json({ error: "Token and OTP are required" });
  }
  const pending = getPending(token);
  if (!pending) {
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  const user = db.users.find((u) => u.id === pending.userId);
  if (!user) {
    return res.status(400).json({ error: "User not found" });
  }
  const { valid, newAttempts, lockedUntil } = verifyOtp(
    otp,
    user.otpHash || null,
    user.otpExpiresAt || null,
    user.otpAttempts || 0,
    user.lockedUntil || null
  );
  if (!valid) {
    const updatedUser = { ...incrementUserOtpAttempts(user), lockedUntil };
    db.users = db.users.map((u) => u.id === user.id ? updatedUser : u);
    db.commit();
    db.addAuditLog(user.id, `OTP_FAILED: username=${user.username}`, "AUTH", user.id, void 0, `attempts=${newAttempts}`);
    if (lockedUntil) {
      return res.status(400).json({ error: "Too many verification attempts. Please try again later." });
    }
    return res.status(400).json({ error: "Invalid verification code." });
  }
  const clearedUser = { ...clearUserOtp(user), lockedUntil: null };
  db.users = db.users.map((u) => u.id === user.id ? clearedUser : u);
  db.commit();
  destroyPending(token);
  const issued = issueLocalSession(res, clearedUser);
  db.addAuditLog(user.id, `OTP_VERIFIED: username=${user.username}`, "AUTH", user.id, void 0, "session created");
  return res.json({
    message: "OTP verified, session created",
    sessionId: issued.sessionId,
    user: issued.user
  });
});
apiRouter.post("/auth/resend-otp", async (req, res) => {
  const { token } = req.body;
  if (!token) {
    return res.status(400).json({ error: "Verification token is required" });
  }
  const pending = getPending(token);
  if (!pending) {
    return res.status(400).json({ error: "Invalid or expired verification token" });
  }
  let user = db.users.find((u) => u.id === pending.userId);
  if (!user) {
    return res.status(400).json({ error: "User not found" });
  }
  const lastSentAt = user.otpLastSentAt || null;
  if (isResendCooldownActive(lastSentAt, 60)) {
    const remaining = 60 - Math.floor((Date.now() - new Date(lastSentAt || 0).getTime()) / 1e3);
    return res.status(400).json({ error: `Resend available in ${remaining}s` });
  }
  const otp = generateOtp();
  const userWithOtp = setUserOtp(user, otp);
  user = { ...userWithOtp };
  db.users = db.users.map((u) => u.id === user.id ? user : u);
  db.commit();
  await sendOtpEmail({ to: user.email, username: user.username, otp });
  const adminId = req.headers["x-user-id"] || "usr-admin-01";
  db.addAuditLog(adminId, `OTP_RESENT: username=${user.username}`, "AUTH", user.id, void 0, "otp resent");
  return res.json({ message: "New OTP sent to registered email address" });
});
apiRouter.get("/auth/me", async (req, res) => {
  const token = getBearerToken(req.headers.authorization);
  const sbUser = await getUserFromBearer(req.headers.authorization);
  if (sbUser) {
    rememberUserJwt(token);
    const user2 = await ensureLocalUserFromSupabase(sbUser, token || void 0);
    return res.json({
      id: user2.id,
      name: user2.name,
      username: user2.username,
      email: user2.email,
      role: user2.role,
      roleId: user2.roleId,
      status: user2.status,
      badgeId: user2.badgeId
    });
  }
  const sid = parseCookies(req)[SESSION_COOKIE];
  const session = getSession(sid);
  if (!session) {
    return res.status(401).json({ error: "Unauthorized: Authentication required" });
  }
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) {
    return res.status(401).json({ error: "User not found" });
  }
  return res.json({
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    role: user.role,
    roleId: user.roleId,
    status: user.status
  });
});
apiRouter.post("/auth/logout", (req, res) => {
  const sid = parseCookies(req)[SESSION_COOKIE];
  if (sid) {
    destroySession(sid);
    const adminId = req.headers["x-user-id"] || "usr-admin-01";
    db.addAuditLog(adminId, `LOGOUT: username=unknown`, "AUTH", sid, void 0, "session invalidated");
  }
  clearCookie(res, SESSION_COOKIE);
  return res.json({ message: "Logged out successfully" });
});
apiRouter.get("/public/rack-reports/:rackId/pdf", asyncHandler(async (req, res) => {
  const rackId = String(req.params.rackId || "").trim();
  if (!rackId || rackId.length > 100) return res.status(404).send("Report not found");
  const service = getServiceClient();
  if (!service) return res.status(503).send("Report download is unavailable");
  const { data, error } = await service.from("rack_inspection_reports").select("pdf_file_name, pdf_data_url").eq("rack_id", rackId).maybeSingle();
  if (error) throw error;
  if (!data?.pdf_data_url) return res.status(404).send("Report PDF not found");
  const match = String(data.pdf_data_url).match(/^data:application\/pdf;base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if (!match) return res.status(404).send("Report PDF not found");
  const pdfBytes = Buffer.from(match[1].replace(/\s/g, ""), "base64");
  if (!pdfBytes.length) return res.status(404).send("Report PDF not found");
  const safeName = String(data.pdf_file_name || `rack-${rackId}-report.pdf`).replace(/[\\/:*?"<>|\r\n]/g, "_");
  res.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="report.pdf"; filename*=UTF-8''${encodeURIComponent(safeName)}`,
    "Content-Length": String(pdfBytes.length),
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  });
  return res.status(200).send(pdfBytes);
}));
apiRouter.use(async (req, res, next) => {
  const p = req.path;
  if (p.startsWith("/auth/") || p === "/health") {
    return next();
  }
  const token = getBearerToken(req.headers.authorization);
  const sbUser = await getUserFromBearer(req.headers.authorization);
  if (sbUser) {
    rememberUserJwt(token);
    const local = await ensureLocalUserFromSupabase(sbUser, token || void 0);
    req.userId = local.id;
    req.session = { userId: local.id, username: local.username, role: local.role, roleId: local.roleId };
    if (req.body && typeof req.body === "object") req.body.userId = local.id;
    return next();
  }
  const sid = parseCookies(req)[SESSION_COOKIE];
  const session = getSession(sid);
  if (!session) {
    return res.status(401).json({ error: "Unauthorized: Authentication required" });
  }
  req.userId = session.userId;
  req.session = session;
  if (req.body && typeof req.body === "object") req.body.userId = session.userId;
  next();
});
apiRouter.put("/racks/:rackId/inspection-report", requirePermission("qc.perform"), asyncHandler(async (req, res) => {
  const rackId = String(req.params.rackId || "").trim();
  const body = req.body || {};
  const service = getServiceClient();
  if (!rackId || !service) return res.status(service ? 400 : 503).json({ error: service ? "Rack ID is required." : "Report editing is unavailable." });
  const { data: rack, error: rackError } = await service.from("racks").select("id, serial_number").eq("id", rackId).maybeSingle();
  if (rackError) throw rackError;
  if (!rack) return res.status(404).json({ error: "Rack not found." });
  const numericOrNull = (value, label) => {
    if (value === "" || value == null) return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`${label} must be a number.`);
    return parsed;
  };
  const row = {
    rack_id: rackId,
    rack_serial: rack.serial_number || String(body.rackSerial || ""),
    pack_socs: body.packSocs && typeof body.packSocs === "object" ? body.packSocs : {},
    pack_voltages: body.packVoltages && typeof body.packVoltages === "object" ? body.packVoltages : {},
    pack_currents: body.packCurrents && typeof body.packCurrents === "object" ? body.packCurrents : {},
    cycle1_charged_kwh: numericOrNull(body.cycle1ChargedKwh, "Cycle 1 charged energy"),
    cycle1_discharged_kwh: numericOrNull(body.cycle1DischargedKwh, "Cycle 1 discharged energy"),
    cycle2_charged_kwh: numericOrNull(body.cycle2ChargedKwh, "Cycle 2 charged energy"),
    cycle2_discharged_kwh: numericOrNull(body.cycle2DischargedKwh, "Cycle 2 discharged energy"),
    solis_bms_comm: body.solisBmsComm === "Fault observed" ? "Fault observed" : "Stable",
    pdf_file_name: typeof body.pdfFileName === "string" ? body.pdfFileName : null,
    pdf_file_size: typeof body.pdfFileSize === "string" ? body.pdfFileSize : null,
    pdf_data_url: typeof body.pdfDataUrl === "string" && body.pdfDataUrl.startsWith("data:application/pdf;base64,") ? body.pdfDataUrl : null
  };
  const { data, error } = await service.from("rack_inspection_reports").upsert(row, { onConflict: "rack_id" }).select("*").single();
  if (error) throw error;
  return res.json(data);
}));
function requirePermission(permissionId) {
  return async (req, res, next) => {
    const userId = req.userId;
    const user = db.users.find((u) => u.id === userId);
    if (!user) {
      return res.status(401).json({ error: "Unauthorized: User not found" });
    }
    if (user.status === "INACTIVE") {
      return res.status(403).json({ error: "Forbidden: User account is inactive" });
    }
    if (user.role === "admin" || user.roleId === "role-admin") {
      return next();
    }
    const role = db.roles.find((r) => r.id === user.roleId);
    if (!role || role.status === "INACTIVE") {
      return res.status(403).json({ error: "Forbidden: Assigned role is inactive or not found" });
    }
    if (role.permissions.includes("ALL") || role.permissions.includes(permissionId)) {
      return next();
    }
    const service = getServiceClient();
    if (service) {
      const { data: grant, error } = await service.from("role_permissions").select("permission_id").eq("role_id", user.roleId).eq("permission_id", permissionId).maybeSingle();
      if (!error && (grant?.permission_id === permissionId || grant?.permission_id === "ALL")) return next();
    }
    return res.status(403).json({ error: `Access Denied: Requires permission [${permissionId}]` });
  };
}
function requireAdministrator(req, res, next) {
  const user = db.users.find((item) => item.id === req.userId);
  if (!user || user.status === "INACTIVE") {
    return res.status(403).json({ error: "Administrator access is required." });
  }
  if (user.roleId !== "role-admin" && user.role !== "admin") {
    return res.status(403).json({ error: "Only an Administrator can manage users and roles." });
  }
  return next();
}
apiRouter.get("/health", (req, res) => {
  res.json({ status: "ok", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
});
apiRouter.get("/users", requirePermission("security.users"), requireAdministrator, (req, res) => {
  res.json(db.users.map(({ passwordHash, otpHash, ...safe }) => safe));
});
apiRouter.post("/users", requirePermission("security.users"), requireAdministrator, async (req, res) => {
  const { name, username, email, password, roleId, status, badgeId } = req.body;
  if (!name || !username || !email || !password) return res.status(400).json({ error: "Name, username, email, and password are required" });
  const service = getServiceClient();
  if (!service) return res.status(503).json({ error: "Supabase service client is not configured" });
  const assignedRoleId = roleId || "role-operator";
  const role = db.roles.find((r) => r.id === assignedRoleId);
  if (!role || role.status !== "ACTIVE") {
    return res.status(400).json({ error: "The selected role does not exist or is inactive." });
  }
  const assignedBadgeId = badgeId || `P2G-${Math.random().toString(36).substr(2, 5).toUpperCase()}`;
  const { data: authData, error: authError } = await service.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: name, username, role_id: assignedRoleId, badge_id: assignedBadgeId }
  });
  if (authError || !authData.user) return res.status(400).json({ error: authError?.message || "Could not create Auth user" });
  const { data: profile, error: profileError } = await service.from("profiles").upsert({
    id: authData.user.id,
    full_name: name,
    email,
    username,
    role_id: assignedRoleId,
    badge_id: assignedBadgeId,
    status: status || "ACTIVE"
  }, { onConflict: "id" }).select().single();
  if (profileError) {
    await service.auth.admin.deleteUser(authData.user.id);
    return res.status(400).json({ error: profileError.message });
  }
  const newUser = await ensureLocalUserFromSupabase({ id: authData.user.id, email, user_metadata: { full_name: name, username, role_id: assignedRoleId, badge_id: assignedBadgeId } });
  newUser.roleId = assignedRoleId;
  newUser.role = role?.name.toLowerCase() || "operator";
  newUser.badgeId = assignedBadgeId;
  newUser.status = status || "ACTIVE";
  if (!db.users.some((user) => user.id === newUser.id)) db.users.push(newUser);
  db.addAuditLog(req.userId, `Created User: ${name} (${username})`, "SYSTEM", newUser.id, void 0, JSON.stringify(newUser));
  res.json(newUser);
});
apiRouter.put("/users/:id", requirePermission("security.users"), requireAdministrator, async (req, res) => {
  const { id } = req.params;
  const { name, username, email, roleId, status, badgeId } = req.body;
  const user = db.users.find((u) => u.id === id);
  if (!user) return res.status(404).json({ error: "User not found" });
  if (user.id === req.userId && (status === "INACTIVE" || roleId && roleId !== "role-admin")) {
    return res.status(400).json({ error: "Cannot deactivate or change role of the primary Administrator account." });
  }
  const service = getServiceClient();
  if (!service) return res.status(503).json({ error: "Supabase service client is not configured" });
  const nextRoleId = roleId || user.roleId;
  const role = db.roles.find((item) => item.id === nextRoleId);
  if (!role || role.status !== "ACTIVE") {
    return res.status(400).json({ error: "The selected role does not exist or is inactive." });
  }
  const oldVal = JSON.stringify(user);
  user.name = name !== void 0 ? name : user.name;
  user.username = username !== void 0 ? username : user.username;
  user.email = email !== void 0 ? email : user.email;
  user.roleId = nextRoleId;
  user.role = nextRoleId === "role-admin" ? "admin" : role.name.toLowerCase();
  user.status = status !== void 0 ? status : user.status;
  user.badgeId = badgeId !== void 0 ? badgeId : user.badgeId;
  const { error: profileError } = await service.from("profiles").update({
    full_name: user.name,
    email: user.email,
    username: user.username,
    role_id: user.roleId,
    badge_id: user.badgeId,
    status: user.status,
    updated_at: (/* @__PURE__ */ new Date()).toISOString()
  }).eq("id", user.id);
  if (profileError) return res.status(400).json({ error: profileError.message });
  db.addAuditLog(req.userId, `Updated User: ${user.name}`, "SYSTEM", user.id, oldVal, JSON.stringify(user));
  res.json(user);
});
apiRouter.delete("/users/:id", requirePermission("security.users"), requireAdministrator, async (req, res) => {
  const { id } = req.params;
  if (id === req.userId) return res.status(400).json({ error: "You cannot delete your own account." });
  const service = getServiceClient();
  if (!service) return res.status(503).json({ error: "Supabase service client is not configured" });
  const { error } = await service.auth.admin.deleteUser(id);
  if (error) return res.status(400).json({ error: error.message, detail: error.message });
  const user = db.users.find((u) => u.id === id);
  if (user) db.users = db.users.filter((u) => u.id !== id);
  db.addAuditLog(req.userId, `Deleted User: ${id}`, "SYSTEM", id);
  return res.json({ success: true });
});
apiRouter.get("/roles", requirePermission("security.roles"), requireAdministrator, (req, res) => {
  res.json(db.roles);
});
apiRouter.post("/roles", requirePermission("security.roles"), requireAdministrator, (req, res) => {
  const { name, description, permissions, status } = req.body;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const newRole = {
    id: `role-${Date.now()}`,
    name,
    description: description || "",
    status: status || "ACTIVE",
    permissions: permissions || [],
    createdAt: now,
    updatedAt: now
  };
  db.roles.push(newRole);
  res.json(newRole);
});
apiRouter.put("/roles/:id", requirePermission("security.roles"), requireAdministrator, (req, res) => {
  const { id } = req.params;
  const { name, description, permissions, status } = req.body;
  const role = db.roles.find((r) => r.id === id);
  if (!role) return res.status(404).json({ error: "Role not found" });
  if (role.id === "role-admin" && status === "INACTIVE") {
    return res.status(400).json({ error: "Cannot deactivate the default Administrator role" });
  }
  const oldVal = JSON.stringify(role);
  role.name = name !== void 0 ? name : role.name;
  role.description = description !== void 0 ? description : role.description;
  role.permissions = permissions !== void 0 ? permissions : role.permissions;
  role.status = status !== void 0 ? status : role.status;
  role.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const userId = req.headers["x-user-id"] || "usr-admin-01";
  db.addAuditLog(userId, `Updated Role: ${role.name}`, "SYSTEM", role.id, oldVal, JSON.stringify(role));
  res.json(role);
});
apiRouter.delete("/roles/:id", requirePermission("security.roles"), requireAdministrator, (req, res) => {
  const { id } = req.params;
  if (["role-admin", "role-operator"].includes(id)) {
    return res.status(400).json({ error: "Cannot delete default roles" });
  }
  const index = db.roles.findIndex((r) => r.id === id);
  if (index === -1) return res.status(404).json({ error: "Role not found" });
  db.roles.splice(index, 1);
  res.json({ success: true });
});
apiRouter.get("/dashboard/stats", (req, res) => {
  const cells = Array.from(db.cells.values());
  const modules = Array.from(db.modules.values());
  const batteries = Array.from(db.batteries.values());
  const orders = Array.from(db.orders.values());
  const machines = Array.from(db.machines.values());
  const isAssigned = (c) => Boolean(c.assignedToModuleId || c.reservedForBatteryId || c.reservedForOrderId);
  const activeProductionStatuses = /* @__PURE__ */ new Set(["RESERVED", "MODULE_ASSIGNED", "SCANNED", "ASSEMBLED", "IN_PROCESS", "VALIDATING", "TESTING", "PASSED"]);
  const isUsed = (c) => isAssigned(c) || activeProductionStatuses.has(c.status || "");
  const usedCells = cells.filter(isUsed).length;
  const availableCells = cells.filter((c) => c.status === "AVAILABLE" && !c.reservedForBatteryId && !c.reservedForOrderId).length;
  const reservedCells = cells.filter(
    (c) => !isAssigned(c) && (c.status === "RESERVED" || (c.reservedForOrderId || c.reservedForBatteryId) && c.status !== "QUARANTINED" && c.status !== "ASSEMBLED")
  ).length;
  const inProcessCells = cells.filter(
    (c) => (c.status === "IN_PROCESS" || c.status === "VALIDATING" || c.status === "TESTING" || c.status === "SCANNED" || c.status === "PASSED") && !isAssigned(c)
  ).length;
  const assembledCells = cells.filter((c) => c.status === "ASSEMBLED" || Boolean(c.assignedToModuleId)).length;
  const quarantinedCells = cells.filter((c) => c.status === "QUARANTINED").length;
  const finishedBatteries = batteries.filter((b) => b.status === "FINISHED" || b.status === "DISPATCHED").length;
  const inProcessBatteries = batteries.filter((b) => b.status === "IN_PROCESS").length;
  const totalCompleted = finishedBatteries;
  const totalQuarantined = db.quarantineRecords.length;
  const yieldPct = totalCompleted + totalQuarantined > 0 ? Number((totalCompleted / (totalCompleted + totalQuarantined) * 100).toFixed(1)) : 0;
  const finishedPackTrend = batteries.filter((b) => b.status === "FINISHED" || b.status === "DISPATCHED").slice(0, 6).reverse().map((b) => ({ label: b.serialNumber, value: 1 }));
  const activeBatchTrend = orders.slice(0, 6).reverse().map((o) => ({ label: o.orderNumber, value: o.quantityInProcess }));
  const batteryBuildByDay = /* @__PURE__ */ new Map();
  batteries.filter((b) => b.status === "FINISHED" || b.status === "DISPATCHED").forEach((b) => {
    const day = b.createdAt ? new Date(b.createdAt).toISOString().slice(0, 10) : "Unknown";
    batteryBuildByDay.set(day, (batteryBuildByDay.get(day) || 0) + 1);
  });
  const batteryBuildTrend = Array.from(batteryBuildByDay.entries()).sort(([first], [second]) => first.localeCompare(second)).slice(-7).map(([label, value]) => ({ label, value }));
  res.json({
    inventory: {
      totalCells: cells.length,
      availableCells,
      usedCells,
      reservedCells,
      inProcessCells,
      assembledCells,
      quarantinedCells,
      finishedBatteries,
      inProcessBatteries
    },
    quality: {
      firstPassYieldPercent: yieldPct,
      quarantinedCount: db.quarantineRecords.filter((q) => q.status === "OPEN").length
    },
    orders: {
      total: orders.length,
      inProcess: orders.filter((o) => o.status === "IN_PROCESS").length,
      completed: orders.filter((o) => o.status === "COMPLETED").length,
      planned: orders.filter((o) => o.status === "PLANNED").length
    },
    kpis: {
      totalCellsInInventory: cells.length,
      availableCells,
      usedCells,
      reservedCells,
      inProcessCells,
      assembledCells,
      quarantinedCells,
      totalBatteriesCompleted: finishedBatteries,
      batteriesInProduction: inProcessBatteries,
      activeOrders: orders.filter((o) => o.status === "IN_PROCESS").length,
      firstPassYield: yieldPct,
      onlineMachines: machines.filter((m) => m.status === "ONLINE" || m.status === "BUSY").length,
      totalMachines: machines.length
    },
    recentBatteries: batteries.slice(0, 5).map((b) => ({
      ...b,
      progressPercent: b.progressPercent ?? (b.status === "FINISHED" || b.status === "DISPATCHED" ? 100 : null)
    })),
    recentOrders: orders.slice(0, 5),
    recentAuditLogs: db.auditLogs.slice(0, 10),
    machines,
    finishedPackTrend,
    activeBatchTrend,
    batteryBuildTrend,
    bmsTelemetry: {
      total: db.bmsUnits.size,
      tested: Array.from(db.bmsUnits.values()).filter((b) => b.testResult).length
    },
    quarantineOpenCount: db.quarantineRecords.filter((q) => q.status === "OPEN").length
  });
});
apiRouter.get("/reports/analytics", (req, res) => {
  const cells = Array.from(db.cells.values());
  const batteries = Array.from(db.batteries.values());
  const modules = Array.from(db.modules.values());
  const quarantine = db.quarantineRecords;
  const bmsUnits = Array.from(db.bmsUnits.values());
  const hasData = cells.length > 0 || batteries.length > 0 || modules.length > 0 || bmsUnits.length > 0 || quarantine.length > 0;
  if (!hasData) {
    return res.json({
      hasData: false,
      fpy: 0,
      totalCycles: 0,
      laserWeldQuality: 0,
      bmsTelemetryRate: 0,
      ocvDistribution: [],
      pareto: [],
      totalCells: 0,
      totalModules: 0,
      totalBatteries: 0,
      testedCells: 0,
      testedBatteries: 0,
      testedBms: 0,
      totalBms: bmsUnits.length,
      weldedModules: 0,
      quarantineOpen: 0,
      quarantineResolved: 0
    });
  }
  const testedCells = cells.filter((c) => c.testedAt).length;
  const testedBatteries = batteries.filter((b) => Boolean(b.stepResults?.FINAL_TESTING?.status)).length;
  const totalTestCycles = testedCells + testedBatteries;
  const totalQuarantined = quarantine.length;
  const fpy = totalTestCycles > 0 ? Number((Math.max(0, totalTestCycles - totalQuarantined) / totalTestCycles * 100).toFixed(1)) : 0;
  const weldedModules = modules.filter((m) => Boolean(m.weldingResult?.status));
  const passedWelds = weldedModules.filter((m) => m.weldingResult?.status === "PASSED").length;
  const laserWeldQuality = weldedModules.length > 0 ? Number((passedWelds / weldedModules.length * 100).toFixed(1)) : 0;
  const testedBms = bmsUnits.filter((b) => Boolean(b.testResult?.status));
  const passedBms = testedBms.filter((b) => b.testResult?.status === "PASSED").length;
  const bmsTelemetryRate = testedBms.length > 0 ? Number((passedBms / testedBms.length * 100).toFixed(1)) : 0;
  const buckets = {
    "< 3.297V": 0,
    "3.298V": 0,
    "3.300V": 0,
    "3.302V": 0,
    "> 3.303V": 0
  };
  cells.forEach((c) => {
    const v = c.productionOcvV || c.supplierOcvV || 3.3;
    if (v < 3.298) buckets["< 3.297V"]++;
    else if (v < 3.2995) buckets["3.298V"]++;
    else if (v < 3.3015) buckets["3.300V"]++;
    else if (v < 3.303) buckets["3.302V"]++;
    else buckets["> 3.303V"]++;
  });
  const maxCount = Math.max(1, ...Object.values(buckets));
  const ocvDistribution = Object.entries(buckets).map(([label, count]) => ({
    label,
    count,
    height: `${Math.max(8, Math.round(count / maxCount * 100))}%`
  }));
  const defectCounts = {};
  quarantine.forEach((q) => {
    const r = q.reason || "General Quality Deviation";
    defectCounts[r] = (defectCounts[r] || 0) + 1;
  });
  const totalDefects = Math.max(1, quarantine.length);
  const paretoColors = ["bg-amber-500", "bg-indigo-500", "bg-purple-500", "bg-emerald-500", "bg-rose-500"];
  const pareto = Object.entries(defectCounts).sort((a, b) => b[1] - a[1]).map(([mode, count], idx) => ({
    mode,
    count,
    pct: Math.round(count / totalDefects * 100),
    color: paretoColors[idx % paretoColors.length]
  }));
  res.json({
    hasData: true,
    fpy,
    totalCycles: totalTestCycles,
    laserWeldQuality,
    bmsTelemetryRate,
    ocvDistribution,
    pareto,
    totalCells: cells.length,
    totalModules: modules.length,
    totalBatteries: batteries.length,
    weldedModules: weldedModules.length,
    testedCells,
    testedBatteries,
    testedBms: testedBms.length,
    totalBms: db.bmsUnits.size,
    quarantineOpen: quarantine.filter((q) => q.status === "OPEN").length,
    quarantineResolved: quarantine.filter((q) => q.status === "RESOLVED").length
  });
});
apiRouter.get("/products", (req, res) => {
  res.json(db.products);
});
apiRouter.post("/products", requirePermission("products.edit"), (req, res) => {
  const body = req.body;
  if (!body.name || !body.sku || !body.cellsPerModule || !body.numModules) {
    return res.status(400).json({ error: "Missing required product configuration fields" });
  }
  if (!body.productModel || !body.batteryName || !["LV", "HV"].includes(body.voltageType)) {
    return res.status(400).json({ error: "Product model, battery name, and LV/HV voltage type are required" });
  }
  const newProd = {
    ...body,
    id: `prod-${Date.now()}`,
    totalCells: body.numModules * body.cellsPerModule,
    productModel: body.productModel,
    batteryName: body.batteryName,
    voltageType: body.voltageType,
    bmsConfig: body.bmsConfig || {
      required: true,
      model: body.bmsModel || "PACE 51.2V",
      protocol: body.bmsProtocol || "CAN_2.0B"
    },
    bmuConfig: body.bmuConfig || {
      required: false
    },
    active: true
  };
  db.products.push(newProd);
  db.addAuditLog("usr-1", `Created product template: ${newProd.name} (${newProd.sku})`, "SYSTEM", newProd.id);
  res.status(201).json(newProd);
});
apiRouter.delete("/products/:id", requirePermission("products.edit"), (req, res) => {
  const { id } = req.params;
  const idx = db.products.findIndex((p) => p.id === id);
  if (idx === -1) {
    return res.status(404).json({ error: "Product template not found" });
  }
  const removed = db.products.splice(idx, 1)[0];
  db.addAuditLog("usr-1", `Deleted product template: ${removed.name} (${removed.sku})`, "SYSTEM", removed.id);
  res.json({ success: true, removed });
});
apiRouter.get("/suppliers", (req, res) => {
  res.json(db.suppliers);
});
apiRouter.post("/supplier-imports", requirePermission("cells.create"), asyncHandler(async (req, res) => {
  const { filename, rows, userId = "usr-1" } = req.body;
  if (!Array.isArray(rows) || rows.length === 0) {
    return res.status(400).json({ error: "No data rows provided" });
  }
  const accessToken = getBearerToken(req.headers.authorization);
  const client = accessToken ? getUserScopedClient(accessToken) : null;
  if (!client) {
    return res.status(401).json({ error: "A valid authenticated Supabase session is required for supplier imports" });
  }
  const supplierName = rows.find((row) => row.manufacturer_name)?.manufacturer_name || "Unknown Supplier";
  const { data: bulkResult, error: bulkError } = await client.rpc("import_supplier_cells_bulk", {
    p_filename: filename || "supplier_cells_manifest.csv",
    p_supplier_name: supplierName,
    p_rows: rows
  });
  if (bulkError) return res.status(502).json({ error: bulkError.message });
  return res.json(bulkResult);
}));
apiRouter.get("/supplier-imports", (req, res) => {
  const client = getServiceClient();
  if (!client) return res.status(503).json({ error: "Supabase service client is not configured" });
  void client.from("supplier_imports").select("*").order("imported_at", { ascending: false }).then(({ data, error }) => {
    if (error) return res.status(502).json({ error: error.message });
    return res.json(data || []);
  });
});
apiRouter.post("/inventory/issue", asyncHandler(async (req, res) => {
  const { entityType, entityId, serialNumber, person, department, issuedBy, notes } = req.body;
  if (!entityType || !entityId) {
    return res.status(400).json({ error: "entityType and entityId are required." });
  }
  if (!person || !String(person).trim()) {
    return res.status(400).json({ error: "Person is compulsory and required." });
  }
  const tableMap = {
    CELL: "cells",
    BMS: "bms_units",
    BMU: "bmu_units",
    MODULE: "modules",
    BATTERY: "batteries",
    RACK: "racks"
  };
  const table = tableMap[String(entityType).toUpperCase()];
  if (!table) return res.status(400).json({ error: `Unsupported entity type: ${entityType}` });
  const client = getServiceClient();
  if (!client) return res.status(503).json({ error: "Supabase service client is not configured" });
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const updatePayload = {
    issued_to_person: String(person).trim(),
    issued_to_department: department && String(department).trim() ? String(department).trim() : null,
    issued_by: issuedBy && String(issuedBy).trim() ? String(issuedBy).trim() : "Operator",
    issued_at: now
  };
  const { error: updateError } = await client.from(table).update(updatePayload).eq("id", entityId);
  if (updateError) return res.status(502).json({ error: updateError.message });
  const deptLabel = updatePayload.issued_to_department ? ` (${updatePayload.issued_to_department})` : "";
  await client.from("audit_logs").insert({
    id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    entity_type: String(entityType).toUpperCase(),
    entity_id: entityId,
    action: `ISSUED: ${String(entityType).toUpperCase()} ${serialNumber || entityId} to ${updatePayload.issued_to_person}${deptLabel} by ${updatePayload.issued_by}`,
    actor: updatePayload.issued_by,
    result: "SUCCESS",
    after_state: updatePayload,
    details: notes || null
  }).then((r) => {
    if (r.error) console.warn("Audit log write error:", r.error);
  });
  return res.json({ success: true, ...updatePayload });
}));
apiRouter.post("/inventory/return", asyncHandler(async (req, res) => {
  const { entityType, entityId, serialNumber, returnedBy } = req.body;
  if (!entityType || !entityId) {
    return res.status(400).json({ error: "entityType and entityId are required." });
  }
  const tableMap = {
    CELL: "cells",
    BMS: "bms_units",
    BMU: "bmu_units",
    MODULE: "modules",
    BATTERY: "batteries",
    RACK: "racks"
  };
  const table = tableMap[String(entityType).toUpperCase()];
  if (!table) return res.status(400).json({ error: `Unsupported entity type: ${entityType}` });
  const client = getServiceClient();
  if (!client) return res.status(503).json({ error: "Supabase service client is not configured" });
  const updatePayload = {
    issued_to_person: null,
    issued_to_department: null,
    issued_by: null,
    issued_at: null
  };
  const { error: updateError } = await client.from(table).update(updatePayload).eq("id", entityId);
  if (updateError) return res.status(502).json({ error: updateError.message });
  const actor = returnedBy || "SYSTEM";
  await client.from("audit_logs").insert({
    id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
    entity_type: String(entityType).toUpperCase(),
    entity_id: entityId,
    action: `RETURNED: ${String(entityType).toUpperCase()} ${serialNumber || entityId} returned to stock by ${actor}`,
    actor,
    result: "SUCCESS",
    after_state: updatePayload,
    details: `Returned at ${(/* @__PURE__ */ new Date()).toISOString()}`
  }).then((r) => {
    if (r.error) console.warn("Audit log write error:", r.error);
  });
  return res.json({ success: true });
}));
apiRouter.get("/inventory/issued", asyncHandler(async (req, res) => {
  const client = getServiceClient();
  if (!client) return res.status(503).json({ error: "Supabase service client is not configured" });
  const [cells, bms, bmu, modules, batteries, racks] = await Promise.all([
    client.from("cells").select("id, internal_serial, supplier_barcode, qr_code, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null),
    client.from("bms_units").select("id, serial_number, model, status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null),
    client.from("bmu_units").select("id, serial_number, model, status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null),
    client.from("modules").select("id, serial_number, qr_code, module_type, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null),
    client.from("batteries").select("id, serial_number, qr_code, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null),
    client.from("racks").select("id, serial_number, qr_code, rack_template_code, location, status, issued_to_person, issued_to_department, issued_by, issued_at").not("issued_to_person", "is", null)
  ]);
  const items = [
    ...(cells.data || []).map((c) => ({
      id: c.id,
      entityType: "CELL",
      serialNumber: c.internal_serial || c.id,
      barcode: c.supplier_barcode || c.qr_code || null,
      issuedToPerson: c.issued_to_person,
      issuedToDepartment: c.issued_to_department,
      issuedBy: c.issued_by,
      issuedAt: c.issued_at,
      status: c.status || c.lifecycle_status
    })),
    ...(bms.data || []).map((b) => ({
      id: b.id,
      entityType: "BMS",
      serialNumber: b.serial_number || b.id,
      barcode: b.serial_number || null,
      issuedToPerson: b.issued_to_person,
      issuedToDepartment: b.issued_to_department,
      issuedBy: b.issued_by,
      issuedAt: b.issued_at,
      status: b.status
    })),
    ...(bmu.data || []).map((b) => ({
      id: b.id,
      entityType: "BMU",
      serialNumber: b.serial_number || b.id,
      barcode: b.serial_number || null,
      issuedToPerson: b.issued_to_person,
      issuedToDepartment: b.issued_to_department,
      issuedBy: b.issued_by,
      issuedAt: b.issued_at,
      status: b.status
    })),
    ...(modules.data || []).map((m) => ({
      id: m.id,
      entityType: "MODULE",
      serialNumber: m.serial_number || m.id,
      barcode: m.qr_code || m.serial_number || null,
      issuedToPerson: m.issued_to_person,
      issuedToDepartment: m.issued_to_department,
      issuedBy: m.issued_by,
      issuedAt: m.issued_at,
      status: m.status || m.lifecycle_status
    })),
    ...(batteries.data || []).map((b) => ({
      id: b.id,
      entityType: "BATTERY",
      serialNumber: b.serial_number || b.id,
      barcode: b.qr_code || b.serial_number || null,
      issuedToPerson: b.issued_to_person,
      issuedToDepartment: b.issued_to_department,
      issuedBy: b.issued_by,
      issuedAt: b.issued_at,
      status: b.status || b.lifecycle_status
    })),
    ...(racks.data || []).map((r) => ({
      id: r.id,
      entityType: "RACK",
      serialNumber: r.serial_number || r.id,
      barcode: r.qr_code || r.serial_number || null,
      issuedToPerson: r.issued_to_person,
      issuedToDepartment: r.issued_to_department,
      issuedBy: r.issued_by,
      issuedAt: r.issued_at,
      status: r.status
    }))
  ].sort((a, b) => new Date(b.issuedAt || 0).getTime() - new Date(a.issuedAt || 0).getTime());
  return res.json(items);
}));
apiRouter.get("/inventory/lookup", asyncHandler(async (req, res) => {
  const query = String(req.query.q || "").trim();
  if (!query) return res.status(400).json({ error: "Search query q is required." });
  const client = getServiceClient();
  if (!client) return res.status(503).json({ error: "Supabase service client is not configured" });
  const [cells, bms, bmu, modules, batteries, racks] = await Promise.all([
    client.from("cells").select("id, internal_serial, supplier_barcode, qr_code, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").or(`internal_serial.ilike.${query},supplier_barcode.ilike.${query},id.ilike.${query}`).limit(1),
    client.from("bms_units").select("id, serial_number, model, status, issued_to_person, issued_to_department, issued_by, issued_at").or(`serial_number.ilike.${query},id.ilike.${query}`).limit(1),
    client.from("bmu_units").select("id, serial_number, model, status, issued_to_person, issued_to_department, issued_by, issued_at").or(`serial_number.ilike.${query},id.ilike.${query}`).limit(1),
    client.from("modules").select("id, serial_number, qr_code, module_type, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").or(`serial_number.ilike.${query},qr_code.ilike.${query},id.ilike.${query}`).limit(1),
    client.from("batteries").select("id, serial_number, qr_code, status, lifecycle_status, issued_to_person, issued_to_department, issued_by, issued_at").or(`serial_number.ilike.${query},qr_code.ilike.${query},id.ilike.${query}`).limit(1),
    client.from("racks").select("id, serial_number, qr_code, rack_template_code, location, status, issued_to_person, issued_to_department, issued_by, issued_at").or(`serial_number.ilike.${query},qr_code.ilike.${query},id.ilike.${query}`).limit(1)
  ]);
  if (cells.data?.[0]) {
    const c = cells.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "CELL",
        entityId: c.id,
        serialNumber: c.internal_serial || c.id,
        barcode: c.supplier_barcode || c.qr_code || null,
        status: c.status || c.lifecycle_status,
        currentIssuance: c.issued_to_person ? {
          issuedToPerson: c.issued_to_person,
          issuedToDepartment: c.issued_to_department,
          issuedBy: c.issued_by,
          issuedAt: c.issued_at
        } : void 0
      }
    });
  }
  if (bms.data?.[0]) {
    const b = bms.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "BMS",
        entityId: b.id,
        serialNumber: b.serial_number || b.id,
        barcode: b.serial_number || null,
        status: b.status,
        currentIssuance: b.issued_to_person ? {
          issuedToPerson: b.issued_to_person,
          issuedToDepartment: b.issued_to_department,
          issuedBy: b.issued_by,
          issuedAt: b.issued_at
        } : void 0
      }
    });
  }
  if (bmu.data?.[0]) {
    const b = bmu.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "BMU",
        entityId: b.id,
        serialNumber: b.serial_number || b.id,
        barcode: b.serial_number || null,
        status: b.status,
        currentIssuance: b.issued_to_person ? {
          issuedToPerson: b.issued_to_person,
          issuedToDepartment: b.issued_to_department,
          issuedBy: b.issued_by,
          issuedAt: b.issued_at
        } : void 0
      }
    });
  }
  if (modules.data?.[0]) {
    const m = modules.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "MODULE",
        entityId: m.id,
        serialNumber: m.serial_number || m.id,
        barcode: m.qr_code || m.serial_number || null,
        status: m.status || m.lifecycle_status,
        currentIssuance: m.issued_to_person ? {
          issuedToPerson: m.issued_to_person,
          issuedToDepartment: m.issued_to_department,
          issuedBy: m.issued_by,
          issuedAt: m.issued_at
        } : void 0
      }
    });
  }
  if (batteries.data?.[0]) {
    const b = batteries.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "BATTERY",
        entityId: b.id,
        serialNumber: b.serial_number || b.id,
        barcode: b.qr_code || b.serial_number || null,
        status: b.status || b.lifecycle_status,
        currentIssuance: b.issued_to_person ? {
          issuedToPerson: b.issued_to_person,
          issuedToDepartment: b.issued_to_department,
          issuedBy: b.issued_by,
          issuedAt: b.issued_at
        } : void 0
      }
    });
  }
  if (racks.data?.[0]) {
    const r = racks.data[0];
    return res.json({
      found: true,
      item: {
        entityType: "RACK",
        entityId: r.id,
        serialNumber: r.serial_number || r.id,
        barcode: r.qr_code || r.serial_number || null,
        status: r.status,
        currentIssuance: r.issued_to_person ? {
          issuedToPerson: r.issued_to_person,
          issuedToDepartment: r.issued_to_department,
          issuedBy: r.issued_by,
          issuedAt: r.issued_at
        } : void 0
      }
    });
  }
  return res.json({ found: false, message: `No hardware matching '${query}' found in database.` });
}));
apiRouter.get("/inventory/cells", (req, res) => {
  const { status, search, limit, usedOnly } = req.query;
  let items = Array.from(db.cells.values());
  if (status) {
    items = items.filter((c) => c.status === status);
  }
  if (usedOnly === "true") {
    items = items.filter((c) => c.status !== "AVAILABLE");
  }
  if (search && typeof search === "string") {
    const q = search.toLowerCase();
    items = items.filter(
      (c) => c.internalSerial.toLowerCase().includes(q) || c.supplierBarcode.toLowerCase().includes(q) || c.supplierName.toLowerCase().includes(q) || c.palletNumber.toLowerCase().includes(q) || c.boxNumber.toLowerCase().includes(q)
    );
  }
  const maxItems = limit ? Number(limit) : items.length;
  res.json(items.slice(0, maxItems));
});
apiRouter.get("/inventory/bms", (req, res) => {
  res.json(Array.from(db.bmsUnits.values()));
});
apiRouter.post("/inventory/bms/batch", requirePermission("bms.edit"), (req, res) => {
  const { count = 10, model = "PACE-51.2V-100A-CAN", supplier = "Pace Electronic Tech", protocol = "CAN_2.0B" } = req.body;
  const created = [];
  const currentCount = db.bmsUnits.size;
  for (let i = 1; i <= count; i++) {
    const nextNum = currentCount + i;
    const serial = `P2G-BMS-${String(nextNum).padStart(6, "0")}`;
    const id = `bms-${Date.now()}-${i}`;
    const bmsItem = {
      id,
      serialNumber: serial,
      model,
      supplier,
      firmwareVersion: "v4.2.1-prod",
      hardwareVersion: "HW-Rev3",
      protocol,
      status: "AVAILABLE",
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    db.bmsUnits.set(id, bmsItem);
    created.push(bmsItem);
  }
  db.addAuditLog("usr-1", `Ingested batch of ${created.length} BMS units (${model})`, "BMS", `bms-batch-${Date.now()}`);
  res.status(201).json({ count: created.length, items: created });
});
apiRouter.get("/inventory/modules", (req, res) => {
  res.json(Array.from(db.modules.values()));
});
apiRouter.get("/inventory/module-cell-counts", asyncHandler(async (req, res) => {
  const service = getServiceClient();
  if (!service) return res.status(503).json({ error: "Module cell counts are unavailable because the Supabase service client is not configured." });
  const accessToken = getBearerToken(req.headers.authorization);
  const userClient = accessToken ? getUserScopedClient(accessToken) : null;
  if (!userClient) return res.status(401).json({ error: "A valid authenticated Supabase session is required." });
  const moduleIds = Array.from(new Set(String(req.query.ids || "").split(",").map((id) => id.trim()).filter(Boolean)));
  if (moduleIds.length === 0 || moduleIds.length > 50 || moduleIds.some((id) => id.length > 128)) {
    return res.status(400).json({ error: "Provide between 1 and 50 valid module IDs." });
  }
  const { data: visibleModules, error: visibleModulesError } = await userClient.from("modules").select("id").in("id", moduleIds);
  if (visibleModulesError) throw visibleModulesError;
  const visibleModuleIds = (visibleModules || []).map((module) => String(module.id));
  const counts = Object.fromEntries(visibleModuleIds.map((id) => [id, 0]));
  if (visibleModuleIds.length === 0) return res.json({ counts });
  const pageSize = 1e3;
  for (let offset = 0; ; offset += pageSize) {
    const { data: assignments, error } = await service.from("module_cells").select("module_id").in("module_id", visibleModuleIds).order("module_id", { ascending: true }).order("cell_slot_index", { ascending: true }).range(offset, offset + pageSize - 1);
    if (error) throw error;
    const page = assignments || [];
    page.forEach((assignment) => {
      const moduleId = String(assignment.module_id || "");
      if (Object.prototype.hasOwnProperty.call(counts, moduleId)) counts[moduleId] += 1;
    });
    if (page.length < pageSize) break;
  }
  res.set("Cache-Control", "private, no-store");
  return res.json({ counts });
}));
apiRouter.get("/inventory/batteries", (req, res) => {
  res.json(Array.from(db.batteries.values()));
});
apiRouter.get("/production-orders", (req, res) => {
  res.json(Array.from(db.orders.values()));
});
apiRouter.post("/production-orders", requirePermission("production_orders.create"), (req, res) => {
  const { productId, quantity = 1, orderNumber, userId = "usr-2" } = req.body;
  if (!Number.isInteger(quantity) || quantity < 1) {
    return res.status(400).json({ error: "Quantity must be a positive whole number" });
  }
  const product = db.products.find((p) => p.id === productId);
  if (!product) {
    return res.status(400).json({ error: "Product template not found" });
  }
  const requiredCells = product.totalCells * quantity;
  const availableCells = Array.from(db.cells.values()).filter((c) => c.status === "AVAILABLE");
  const shortageCells = Math.max(0, requiredCells - availableCells.length);
  if (shortageCells > 0) {
    return res.status(400).json({
      error: "Insufficient cell inventory to start production order",
      shortage: {
        requiredCells,
        availableCells: availableCells.length,
        shortageCells
      }
    });
  }
  const orderId = `po-${Date.now()}`;
  const poNum = orderNumber || `PO-${(/* @__PURE__ */ new Date()).getFullYear()}${String((/* @__PURE__ */ new Date()).getMonth() + 1).padStart(2, "0")}-${String(db.orders.size + 1).padStart(4, "0")}`;
  const batteryIds = [];
  for (let q = 0; q < quantity; q++) {
    const batId = `bat-${Date.now()}-${q}`;
    const batteryBase = `P2G-${product.productModel.toUpperCase().replace(/[^A-Z0-9.]+/g, "")}-${(/* @__PURE__ */ new Date()).toISOString().slice(2, 7).replace("-", "")}`;
    const nextBatteryNumber = Array.from(db.batteries.values()).reduce((max, battery2) => {
      if (!battery2.serialNumber.toUpperCase().includes(product.productModel.toUpperCase())) return max;
      return Math.max(max, Number(battery2.serialNumber.match(/(\d+)$/)?.[1] || 0));
    }, 0) + q + 1;
    const batSerial = `${batteryBase}-${String(nextBatteryNumber).padStart(6, "0")}`;
    batteryIds.push(batId);
    const modules = [];
    for (let m = 0; m < product.numModules; m++) {
      const modId = `mod-${Date.now()}-${q}-${m}`;
      const now = /* @__PURE__ */ new Date();
      const day = String(now.getDate()).padStart(2, "0");
      const month = String(now.getMonth() + 1).padStart(2, "0");
      const modulePrefix = `P2G-MOD-${day}${month}`;
      const nextModuleNumber = Array.from(db.modules.values()).reduce((max, module) => {
        const match = module.serialNumber.match(/^P2G-MOD-[A-Z0-9-]+-(\d+)$/i);
        return Math.max(max, Number(match?.[1] || 0));
      }, 0) + m + 1;
      const modSerial = `P2G-MOD-${day}${month}-${String(nextModuleNumber).padStart(5, "0")}`;
      const mod = {
        id: modId,
        serialNumber: modSerial,
        qrCode: `${modSerial}|${product.sku}|MOD-${m + 1}`,
        productId: product.id,
        productionOrderId: orderId,
        batteryId: batId,
        moduleIndex: m,
        cells: [],
        matchingScore: 0,
        matchingMetrics: {
          avgCapacityAh: 0,
          deltaCapacityAh: 0,
          avgOcvV: 0,
          deltaOcvV: 0,
          avgIrMilliOhm: 0,
          deltaIrMilliOhm: 0
        },
        status: "IN_PROCESS",
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      modules.push(mod);
      db.modules.set(modId, mod);
    }
    const cellsToReserve = availableCells.splice(0, product.totalCells);
    for (const cell of cellsToReserve) {
      cell.status = "RESERVED";
      cell.reservedForOrderId = orderId;
      cell.reservedForBatteryId = batId;
      cell.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
    const battery = {
      id: batId,
      serialNumber: batSerial,
      qrCode: `${batSerial}|${product.sku}|IN_PROCESS`,
      productionOrderId: orderId,
      productId: product.id,
      productName: product.name,
      currentStep: "CELL_IDENTIFICATION",
      progressPercent: 5,
      status: "IN_PROCESS",
      modules,
      stepResults: {
        CELL_IDENTIFICATION: { stepName: "Cell Identification & Verification", status: "READY", mode: "AUTO" },
        CELL_TESTING: { stepName: "OCV & IR Testing", status: "PENDING", mode: "AUTO" },
        GRADING: { stepName: "Automatic Cell Grading", status: "PENDING", mode: "AUTO" },
        CELL_MATCHING: { stepName: "Module Cell Matching", status: "PENDING", mode: "AUTO" },
        MODULE_ASSEMBLY: { stepName: "Module Assembly", status: "PENDING", mode: "MANUAL" },
        LASER_WELDING: { stepName: "Laser Busbar Welding", status: "PENDING", mode: "AUTO" },
        MODULE_QC: { stepName: "Module QC Inspection", status: "PENDING", mode: "MANUAL" },
        BATTERY_ASSEMBLY: { stepName: "Battery Enclosure Assembly", status: "PENDING", mode: "MANUAL" },
        BMS_INTEGRATION: { stepName: "BMS Harness & Comms Testing", status: "PENDING", mode: "AUTO" },
        FINAL_TESTING: { stepName: "Pack High-Pot & Dyn Load Test", status: "PENDING", mode: "AUTO" },
        FINAL_QC: { stepName: "Final Quality Release & Label", status: "PENDING", mode: "MANUAL" }
      },
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      updatedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    db.batteries.set(batId, battery);
  }
  const order = {
    id: orderId,
    orderNumber: poNum,
    productId: product.id,
    productSku: product.sku,
    productName: product.name,
    quantityPlanned: quantity,
    quantityCompleted: 0,
    quantityInProcess: quantity,
    quantityFailed: 0,
    status: "IN_PROCESS",
    requiredCells,
    availableCells: availableCells.length,
    reservedCells: requiredCells,
    shortageCells: 0,
    requiredBms: 0,
    availableBms: 0,
    reservedBms: 0,
    shortageBms: 0,
    batteryIds,
    createdBy: userId,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  db.orders.set(orderId, order);
  db.addAuditLog(userId, `Created Production Order ${poNum} for ${quantity}x ${product.name} (Reserved ${requiredCells} cells)`, "ORDER", orderId);
  res.status(201).json({
    order,
    batteryIds
  });
});
apiRouter.post("/production-orders/:id/cancel", requirePermission("production_orders.edit"), (req, res) => {
  const { id } = req.params;
  const { reason = "Order cancelled by operator", userId = "usr-2" } = req.body;
  const order = db.orders.get(id);
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (order.status === "COMPLETED") {
    return res.status(400).json({ error: "Cannot cancel a completed production order" });
  }
  for (const cell of db.cells.values()) {
    if (cell.reservedForOrderId === id && cell.status === "RESERVED") {
      cell.status = "AVAILABLE";
      cell.reservedForOrderId = void 0;
      cell.reservedForBatteryId = void 0;
      cell.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
  }
  order.status = "CANCELLED";
  order.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Cancelled Production Order ${order.orderNumber} - Reason: ${reason}`, "ORDER", id);
  res.json({ message: "Order cancelled and reserved cells released", order });
});
function findBattery(id) {
  if (!id) return void 0;
  const direct = db.batteries.get(id);
  if (direct) return direct;
  const ql = String(id).toLowerCase();
  const byIdentifier = Array.from(db.batteries.values()).find(
    (x) => x.serialNumber && x.serialNumber.toLowerCase() === ql || x.qrCode && x.qrCode.toLowerCase() === ql
  );
  if (byIdentifier) return byIdentifier;
  if (id === "bat-active-101") {
    const all = Array.from(db.batteries.values());
    if (all.length) return all[all.length - 1];
  }
  return void 0;
}
apiRouter.get("/batteries/:id", (req, res) => {
  const { id } = req.params;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const product = db.products.find((p) => p.id === battery.productId);
  const order = db.orders.get(battery.productionOrderId);
  const hydratedModules = battery.modules.map((m) => {
    const realMod = db.modules.get(m.id) || m;
    return realMod;
  });
  res.json({
    battery: {
      ...battery,
      modules: hydratedModules
    },
    product,
    order
  });
});
apiRouter.post("/batteries/:id/scan", requirePermission("production.scan_component"), (req, res) => {
  const { id } = req.params;
  const { barcode, slotType, moduleIndex, cellSlotIndex, userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const query = (barcode || "").trim();
  if (!query) return res.status(400).json({ error: "No barcode provided" });
  const product = db.products.find((p) => p.id === battery.productId);
  if (slotType === "BMS") {
    let bms = Array.from(db.bmsUnits.values()).find(
      (b) => b.serialNumber.toLowerCase() === query.toLowerCase() || b.id.toLowerCase() === query.toLowerCase()
    );
    if (!bms) {
      bms = {
        id: `bms-${Date.now()}`,
        serialNumber: query,
        model: product?.bmsConfig?.model || product?.bmsModel || "PACE 51.2V",
        supplier: product?.bmsConfig?.manufacturer || "Power2Go Verified",
        firmwareVersion: "v1.2.0",
        hardwareVersion: "v2.0",
        protocol: product?.bmsConfig?.protocol || "CAN_2.0B",
        status: "IN_PROCESS",
        assignedToBatteryId: id,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      db.bmsUnits.set(bms.id, bms);
      db.addAuditLog(userId, `New BMS detected & registered on-the-fly: ${bms.serialNumber} for Battery ${battery.serialNumber}`, "BMS", bms.id);
    } else {
      if (bms.assignedToBatteryId && bms.assignedToBatteryId !== id) {
        return res.status(400).json({ error: `BMS ${bms.serialNumber} is already assembled in Battery ${bms.assignedToBatteryId}` });
      }
      if (bms.status === "QUARANTINED") {
        return res.status(400).json({ error: `BMS ${bms.serialNumber} is in QUARANTINE: ${bms.quarantineReason || "Failed test"}` });
      }
      bms.assignedToBatteryId = id;
      bms.status = "IN_PROCESS";
      db.addAuditLog(userId, `Scanned & Assigned BMS ${bms.serialNumber} to Battery ${battery.serialNumber}`, "BMS", bms.id);
    }
    battery.bms = bms;
    battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    return res.json({ success: true, itemType: "BMS", item: bms });
  }
  if (slotType === "BMU") {
    let bmu = Array.from(db.bmuUnits.values()).find(
      (b) => b.serialNumber.toLowerCase() === query.toLowerCase() || b.id.toLowerCase() === query.toLowerCase()
    );
    if (!bmu) {
      bmu = {
        id: `bmu-${Date.now()}`,
        serialNumber: query,
        model: product?.bmuConfig?.model || "Power2Go BMU-X1",
        manufacturer: product?.bmuConfig?.manufacturer || "Power2Go",
        protocol: product?.bmuConfig?.protocol || "CAN",
        status: "IN_PROCESS",
        assignedToBatteryId: id,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      db.bmuUnits.set(bmu.id, bmu);
      db.addAuditLog(userId, `New BMU detected & registered on-the-fly: ${bmu.serialNumber} for Battery ${battery.serialNumber}`, "BMS", bmu.id);
    } else {
      if (bmu.assignedToBatteryId && bmu.assignedToBatteryId !== id) {
        return res.status(400).json({ error: `BMU ${bmu.serialNumber} is already assembled in Battery ${bmu.assignedToBatteryId}` });
      }
      if (bmu.status === "QUARANTINED") {
        return res.status(400).json({ error: `BMU ${bmu.serialNumber} is in QUARANTINE: ${bmu.quarantineReason || "Failed test"}` });
      }
      bmu.assignedToBatteryId = id;
      bmu.status = "IN_PROCESS";
      db.addAuditLog(userId, `Scanned & Assigned BMU ${bmu.serialNumber} to Battery ${battery.serialNumber}`, "BMS", bmu.id);
    }
    battery.bmu = bmu;
    battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    return res.json({ success: true, itemType: "BMU", item: bmu });
  }
  const cell = Array.from(db.cells.values()).find(
    (c) => c.supplierBarcode.toLowerCase() === query.toLowerCase() || c.internalSerial.toLowerCase() === query.toLowerCase() || c.id.toLowerCase() === query.toLowerCase()
  );
  if (!cell) {
    return res.status(404).json({
      error: `Cell with barcode "${query}" not found in Supplier Manifest or Inventory. Import supplier batch first.`
    });
  }
  if (cell.assignedToModuleId) {
    const existingMod = db.modules.get(cell.assignedToModuleId);
    return res.status(400).json({
      error: `Cell ${cell.internalSerial} (${cell.supplierBarcode}) is already assigned to Module ${existingMod?.serialNumber || cell.assignedToModuleId}. Double allocation prevented.`
    });
  }
  if (cell.status === "QUARANTINED") {
    return res.status(400).json({
      error: `Cell ${cell.internalSerial} is QUARANTINED. Reason: ${cell.quarantineReason || "Grading/QC failure"}. Cannot assign.`
    });
  }
  const targetModule = battery.modules[moduleIndex || 0];
  if (!targetModule) {
    return res.status(400).json({ error: `Module index ${moduleIndex} out of range` });
  }
  cell.status = "SCANNED";
  cell.reservedForBatteryId = id;
  cell.assignedToModuleId = targetModule.id;
  cell.moduleSlotIndex = cellSlotIndex;
  cell.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const existingIdx = targetModule.cells.findIndex((c) => c.id === cell.id);
  if (existingIdx >= 0) {
    targetModule.cells[existingIdx] = cell;
  } else {
    targetModule.cells.push(cell);
  }
  db.modules.set(targetModule.id, targetModule);
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Identified Cell ${cell.internalSerial} (Supplier Barcode: ${cell.supplierBarcode}) \u2192 Module ${targetModule.serialNumber} Slot ${cellSlotIndex + 1}`, "CELL", cell.id);
  return res.json({
    success: true,
    itemType: "CELL",
    cell,
    supplierData: {
      manufacturer: cell.supplierName,
      supplierBarcode: cell.supplierBarcode,
      capacityAh: cell.supplierCapacityAh,
      ocvV: cell.supplierOcvV,
      irMilliOhm: cell.supplierIrMilliOhm,
      grade: cell.supplierGrade,
      pallet: cell.palletNumber,
      box: cell.boxNumber,
      mfgDate: cell.manufacturingDate
    }
  });
});
apiRouter.post("/batteries/:id/auto-match", requirePermission("assign_cell"), (req, res) => {
  const { id } = req.params;
  const { userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const product = db.products.find((p) => p.id === battery.productId);
  if (!product) return res.status(400).json({ error: "Product template missing" });
  let candidateCells = Array.from(db.cells.values()).filter(
    (c) => c.reservedForBatteryId === id || c.status === "RESERVED" || c.status === "AVAILABLE" || c.status === "SCANNED"
  );
  for (let m = 0; m < battery.modules.length; m++) {
    const mod = battery.modules[m];
    const matchResult = db.matchCellsForModule(candidateCells, product.cellsPerModule, product.gradingRules);
    if (!matchResult) {
      return res.status(400).json({
        error: `Could not match tight tolerance cells for Module ${m + 1}. Need ${product.cellsPerModule} cells with delta OCV < ${product.gradingRules.maxDeltaOcvMv}mV and delta IR < ${product.gradingRules.maxDeltaIrMilliOhm}m\u03A9.`
      });
    }
    mod.cells = matchResult.matched;
    mod.matchingScore = matchResult.score;
    mod.matchingMetrics = matchResult.metrics;
    mod.status = "IN_PROCESS";
    mod.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    matchResult.matched.forEach((c, idx) => {
      c.status = "ASSEMBLED";
      c.assignedToModuleId = mod.id;
      c.moduleSlotIndex = idx;
      c.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
      candidateCells = candidateCells.filter((cand) => cand.id !== c.id);
    });
    db.modules.set(mod.id, mod);
  }
  battery.stepResults.CELL_MATCHING = {
    stepName: "Module Cell Matching",
    status: "PASSED",
    mode: "AUTO",
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `All ${product.numModules} modules matched with average score ${(battery.modules.reduce((s, m) => s + m.matchingScore, 0) / battery.modules.length).toFixed(1)}%`
  };
  battery.stepResults.MODULE_ASSEMBLY = {
    stepName: "Module Assembly",
    status: "READY",
    mode: "MANUAL"
  };
  battery.currentStep = "MODULE_ASSEMBLY";
  battery.progressPercent = 40;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Completed Automated Cell Matching for Battery ${battery.serialNumber} across ${product.numModules} modules`, "BATTERY", id);
  res.json({
    success: true,
    battery,
    modules: battery.modules
  });
});
apiRouter.post("/batteries/:id/modules/:moduleId/weld", requirePermission("qc.perform"), async (req, res) => {
  const { id, moduleId } = req.params;
  const { mode = "AUTO", machineId = "MC-WELD-01", userId = "usr-3", manualParams, status = "PASSED" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (battery.currentStep === "MODULE_ASSEMBLY") {
    battery.stepResults.MODULE_ASSEMBLY = {
      stepName: "Module Assembly",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "Physical assembly auto-verified on weld initiation."
    };
    battery.currentStep = "LASER_WELDING";
    battery.progressPercent = 50;
  }
  const mod = db.modules.get(moduleId);
  if (!mod) return res.status(404).json({ error: "Module not found" });
  if (mod.cells.length === 0) {
    return res.status(400).json({ error: "Module has no cells assigned to weld" });
  }
  let weldResult;
  if (mode === "AUTO") {
    const exec = await MachineGateway.executeStep(machineId, "LASER_WELDING", { cellCount: mod.cells.length });
    if (!exec.success) {
      return res.status(500).json({ error: exec.error || "Machine execution failed" });
    }
    weldResult = {
      status,
      machineId: "MANUAL_OVERRIDE",
      laserPowerWatts: manualParams?.laserPowerWatts || 2800,
      weldTimeMs: manualParams?.weldTimeMs || 4200,
      pullForceKg: manualParams?.pullForceKg || 18.2,
      weldedAt: (/* @__PURE__ */ new Date()).toISOString(),
      operatorId: userId
    };
  } else {
    weldResult = {
      status: "BYPASSED",
      machineId: "SUPERVISOR_BYPASS",
      laserPowerWatts: 0,
      weldTimeMs: 0,
      pullForceKg: 0,
      weldedAt: (/* @__PURE__ */ new Date()).toISOString(),
      operatorId: userId
    };
  }
  mod.weldingResult = weldResult;
  mod.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.modules.set(moduleId, mod);
  const allWelded = battery.modules.every((m) => {
    const mRec = db.modules.get(m.id);
    return mRec?.weldingResult?.status === "PASSED" || mRec?.weldingResult?.status === "BYPASSED";
  });
  if (allWelded) {
    battery.stepResults.LASER_WELDING = {
      stepName: "Laser Busbar Welding",
      status: "PASSED",
      mode,
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId
    };
    battery.stepResults.MODULE_QC = {
      stepName: "Module QC Inspection",
      status: "READY",
      mode: "MANUAL"
    };
    battery.currentStep = "MODULE_QC";
    battery.progressPercent = 60;
  }
  db.addAuditLog(userId, `Laser Welded Module ${mod.serialNumber} via [${mode}] mode (Pull force: ${weldResult.pullForceKg}kg)`, "MODULE", moduleId);
  res.json({ success: true, module: mod, battery });
});
apiRouter.post("/batteries/:id/modules/:moduleId/qc", requirePermission("qc.perform"), (req, res) => {
  const { id, moduleId } = req.params;
  const { status = "PASSED", physicalVisualOk = true, busbarResistanceMilliOhm = 0.18, packVoltageV = 26.4, insulationResistanceMOhm = 450, notes, userId = "usr-4" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const mod = db.modules.get(moduleId);
  if (!mod) return res.status(404).json({ error: "Module not found" });
  mod.qcResult = {
    status,
    physicalVisualOk,
    busbarResistanceMilliOhm,
    packVoltageV,
    insulationResistanceMOhm,
    inspectedAt: (/* @__PURE__ */ new Date()).toISOString(),
    inspectorId: userId,
    notes
  };
  if (status === "FAILED") {
    mod.status = "QUARANTINED";
    db.quarantineRecords.push({
      id: `quar-${Date.now()}`,
      entityType: "MODULE",
      entityId: mod.id,
      entitySerial: mod.serialNumber,
      reason: notes || "Failed Module QC Inspection",
      stage: "MODULE_QC",
      quarantinedBy: userId,
      quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
      status: "OPEN"
    });
  }
  db.modules.set(moduleId, mod);
  const allPassed = battery.modules.every((m) => {
    const mRec = db.modules.get(m.id);
    return mRec?.qcResult?.status === "PASSED";
  });
  if (allPassed) {
    battery.stepResults.MODULE_QC = {
      stepName: "Module QC Inspection",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId
    };
    battery.stepResults.BATTERY_ASSEMBLY = {
      stepName: "Battery Enclosure Assembly",
      status: "READY",
      mode: "MANUAL"
    };
    battery.currentStep = "BATTERY_ASSEMBLY";
    battery.progressPercent = 70;
  }
  db.addAuditLog(userId, `QC Inspection on Module ${mod.serialNumber}: ${status}`, "MODULE", moduleId);
  res.json({ success: true, module: mod, battery });
});
apiRouter.post("/batteries/:id/modules/bulk-workflow", requirePermission("qc.perform"), (req, res) => {
  const { id } = req.params;
  const { modules, userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (!Array.isArray(modules) || modules.length === 0) {
    return res.status(400).json({ error: "No modules provided" });
  }
  let allWelded = true;
  let allQcPassed = true;
  modules.forEach((item) => {
    const mod = db.modules.get(item.moduleId);
    if (mod) {
      mod.weldingResult = {
        status: item.weldingStatus || "PASSED",
        machineId: "MANUAL_OVERRIDE",
        laserPowerWatts: item.laserPowerWatts || 2800,
        weldTimeMs: item.weldTimeMs || 4200,
        pullForceKg: item.pullForceKg || 18.5,
        weldedAt: (/* @__PURE__ */ new Date()).toISOString(),
        operatorId: userId
      };
      const qcPass = item.physicalVisualOk && item.voltageQcOk;
      mod.qcResult = {
        status: qcPass ? "PASSED" : "FAILED",
        physicalVisualOk: item.physicalVisualOk,
        busbarResistanceMilliOhm: item.busbarResistanceMilliOhm || 0.18,
        packVoltageV: item.packVoltageV || 26.4,
        insulationResistanceMOhm: item.insulationResistanceMOhm || 520,
        inspectedAt: (/* @__PURE__ */ new Date()).toISOString(),
        inspectorId: userId,
        notes: item.notes
      };
      if (!qcPass || item.weldingStatus === "FAILED") {
        mod.status = "QUARANTINED";
        db.quarantineRecords.push({
          id: `quar-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          entityType: "MODULE",
          entityId: mod.id,
          entitySerial: mod.serialNumber,
          reason: item.notes || "Module failed Welding or QC verification",
          stage: "MODULE_QC",
          quarantinedBy: userId,
          quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
          status: "OPEN"
        });
      } else {
        mod.status = "ASSEMBLED";
      }
      db.modules.set(mod.id, mod);
      const bModIdx = battery.modules.findIndex((m) => m.id === mod.id);
      if (bModIdx >= 0) {
        battery.modules[bModIdx] = mod;
      }
    }
  });
  allWelded = battery.modules.every((m) => {
    const mRec = db.modules.get(m.id);
    return mRec?.weldingResult?.status === "PASSED" || mRec?.weldingResult?.status === "BYPASSED";
  });
  allQcPassed = battery.modules.every((m) => {
    const mRec = db.modules.get(m.id);
    return mRec?.qcResult?.status === "PASSED";
  });
  if (allWelded) {
    battery.stepResults.LASER_WELDING = {
      stepName: "Laser Busbar Welding",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "All modules laser welding verified."
    };
  }
  if (allQcPassed) {
    battery.stepResults.MODULE_QC = {
      stepName: "Module QC Inspection",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "All modules physical and voltage QC verified."
    };
    battery.stepResults.BATTERY_ASSEMBLY = {
      stepName: "Battery Enclosure Assembly",
      status: "READY",
      mode: "MANUAL"
    };
    battery.currentStep = "BATTERY_ASSEMBLY";
    battery.progressPercent = 70;
  }
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Completed Bulk Module Workflow for Battery ${battery.serialNumber} (${battery.modules.length} modules processed)`, "BATTERY", id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/bms/test", requirePermission("qc.perform"), async (req, res) => {
  const { id } = req.params;
  const { mode = "AUTO", machineId = "MC-BMS-01", userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (!battery.bms) {
    return res.status(400).json({ error: "No BMS assigned to battery. Scan BMS first." });
  }
  let testResult;
  if (mode === "AUTO") {
    const exec = await MachineGateway.executeStep(machineId, "BMS_TEST", { cellCount: 16 });
    if (!exec.success) {
      return res.status(500).json({ error: exec.error || "BMS Rig communication error" });
    }
    testResult = {
      status: "PASSED",
      canCommsOk: exec.data.canCommsOk,
      tempSensorsOk: true,
      voltageDeltaMv: exec.data.deltaMv,
      testedAt: exec.data.testedAt,
      testedBy: userId
    };
  } else {
    testResult = {
      status: "PASSED",
      canCommsOk: true,
      tempSensorsOk: true,
      voltageDeltaMv: 2.1,
      testedAt: (/* @__PURE__ */ new Date()).toISOString(),
      testedBy: userId
    };
  }
  battery.bms.testResult = testResult;
  battery.bms.status = "ASSEMBLED";
  db.bmsUnits.set(battery.bms.id, battery.bms);
  battery.stepResults.BMS_INTEGRATION = {
    stepName: "BMS Harness & Comms Testing",
    status: "PASSED",
    mode,
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `CAN 2.0B Telemetry Verified, Delta V = ${testResult.voltageDeltaMv}mV`
  };
  battery.stepResults.FINAL_TESTING = {
    stepName: "Pack High-Pot & Dyn Load Test",
    status: "READY",
    mode: "AUTO"
  };
  battery.currentStep = "FINAL_TESTING";
  battery.progressPercent = 85;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `BMS Telemetry & Hardware Test Passed for BMS ${battery.bms.serialNumber}`, "BMS", battery.bms.id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/final-test", requirePermission("qc.perform"), async (req, res) => {
  const { id } = req.params;
  const { mode = "AUTO", machineId = "MC-DYN-01", userId = "usr-4", manualValues } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (battery.currentStep === "BATTERY_ASSEMBLY" || battery.currentStep === "BMS_INTEGRATION" || battery.currentStep === "MODULE_QC") {
    battery.stepResults.BATTERY_ASSEMBLY = {
      stepName: "Battery Enclosure Assembly",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "Physical enclosure and wiring auto-verified before testing."
    };
    battery.stepResults.BMS_INTEGRATION = {
      stepName: "BMS Harness & Comms Testing",
      status: "PASSED",
      mode: "AUTO",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "BMS Comms verified successfully."
    };
    battery.currentStep = "FINAL_TESTING";
  }
  let finalData;
  if (mode === "AUTO") {
    const exec = await MachineGateway.executeStep(machineId, "FINAL_TESTING", {});
    if (!exec.success) return res.status(500).json({ error: exec.error });
    finalData = exec.data;
  } else {
    finalData = {
      packVoltageV: manualValues?.packVoltageV !== void 0 ? Number(manualValues.packVoltageV) : 52.84,
      internalResistanceMilliOhm: manualValues?.batteryIrMohm !== void 0 ? Number(manualValues.batteryIrMohm) : 0.42,
      hiPotInsulationMOhm: manualValues?.hiPotInsulationMOhm !== void 0 ? Number(manualValues.hiPotInsulationMOhm) : 520,
      bmsTelemetryOk: manualValues?.bmsTelemetryOk !== void 0 ? Boolean(manualValues.bmsTelemetryOk) : true,
      thermalSensorDeltaC: 0.5,
      enclosureVisualOk: manualValues?.enclosureVisualOk !== void 0 ? Boolean(manualValues.enclosureVisualOk) : true,
      testedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  battery.finalQcResult = {
    status: manualValues?.qcTesting === "FAILED" ? "FAILED" : "PASSED",
    packVoltageV: finalData.packVoltageV,
    internalResistanceMilliOhm: finalData.internalResistanceMilliOhm,
    hiPotInsulationMOhm: finalData.hiPotInsulationMOhm,
    bmsTelemetryOk: finalData.bmsTelemetryOk,
    thermalSensorDeltaC: finalData.thermalSensorDeltaC,
    enclosureVisualOk: finalData.enclosureVisualOk,
    testedBy: userId,
    testedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  battery.stepResults.FINAL_TESTING = {
    stepName: "Pack High-Pot & Dyn Load Test",
    status: manualValues?.qcTesting === "FAILED" ? "FAILED" : "PASSED",
    mode,
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `Voltage: ${finalData.packVoltageV}V, Hi-Pot: ${finalData.hiPotInsulationMOhm} M\u03A9`
  };
  battery.stepResults.FINAL_QC = {
    stepName: "Final Quality Release & Label",
    status: "READY",
    mode: "MANUAL"
  };
  battery.currentStep = "FINAL_QC";
  battery.progressPercent = 95;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Final Pack Dynamic Load & Hi-Pot Test Passed for Battery ${battery.serialNumber}`, "BATTERY", id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/final-qc", requirePermission("qc.approve_final"), (req, res) => {
  const { id } = req.params;
  const { status = "PASSED", userId = "usr-4" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const product = db.products.find((p) => p.id === battery.productId);
  if (status === "PASSED" && product) {
    if (!battery.bms && !battery.bmu) return res.status(400).json({ error: "Cannot release battery: assign a BMS or BMU first." });
  }
  if (status === "PASSED") {
    const cellsComplete = battery.modules.length > 0 && battery.modules.every((module) => module.cells.length > 0);
    if (!cellsComplete) return res.status(400).json({ error: "Cannot release battery: all module cells must be assigned." });
    if (!battery.bms && !battery.bmu) return res.status(400).json({ error: "Cannot release battery: assign a BMS or BMU first." });
    if (battery.stepResults.FINAL_TESTING?.status !== "PASSED") return res.status(400).json({ error: "Cannot release battery: pack testing must pass first." });
    if (battery.modules.some((module) => module.qcResult?.status && module.qcResult.status !== "PASSED")) {
      return res.status(400).json({ error: "Cannot release battery: every module QC result must pass." });
    }
    if (db.quarantineRecords.some((record) => record.status === "OPEN" && (record.entityId === id || battery.modules.some((module) => module.id === record.entityId)))) {
      return res.status(400).json({ error: "Cannot release battery: an open quarantine record exists." });
    }
  }
  if (status === "PASSED") {
    battery.status = "FINISHED";
    battery.progressPercent = 100;
    battery.currentStep = "COMPLETED";
    battery.qrCode = `${battery.serialNumber}|${battery.productName}|PASSED|${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`;
    battery.stepResults.FINAL_QC = {
      stepName: "Final Quality Release & Label",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "Certified for customer dispatch & finished goods inventory"
    };
    const order = db.orders.get(battery.productionOrderId);
    if (order) {
      order.quantityCompleted += 1;
      order.quantityInProcess = Math.max(0, order.quantityInProcess - 1);
      if (order.quantityCompleted >= order.quantityPlanned) {
        order.status = "COMPLETED";
      }
      order.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
    db.addAuditLog(userId, `Approved Final Quality Release for Battery ${battery.serialNumber} \u2192 Moved to FINISHED INVENTORY`, "BATTERY", id);
  } else {
    battery.status = "QUARANTINED";
    db.quarantineRecords.push({
      id: `quar-${Date.now()}`,
      entityType: "BATTERY",
      entityId: battery.id,
      entitySerial: battery.serialNumber,
      reason: "Failed Final QC sign-off",
      stage: "FINAL_QC",
      quarantinedBy: userId,
      quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
      status: "OPEN"
    });
  }
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/cells/bulk-ocv-ir", requirePermission("manual"), (req, res) => {
  const { id } = req.params;
  const { measurements, userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (!Array.isArray(measurements) || measurements.length === 0) {
    return res.status(400).json({ error: "No cell measurements provided" });
  }
  measurements.forEach((m) => {
    const cell = db.cells.get(m.cellId);
    const ocv = Number(m.productionOcvV);
    const ir = Number(m.productionIrMilliOhm);
    if (cell) {
      cell.productionOcvV = isNaN(ocv) ? cell.supplierOcvV : ocv;
      cell.productionIrMilliOhm = isNaN(ir) ? cell.supplierIrMilliOhm : ir;
      cell.productionIrMohm = cell.productionIrMilliOhm;
      cell.productionCapacityAh = cell.supplierCapacityAh;
      cell.measurementMethod = "MANUAL";
      cell.testedAt = (/* @__PURE__ */ new Date()).toISOString();
      cell.testedBy = userId;
      cell.status = "PASSED";
      db.cells.set(cell.id, cell);
    }
    battery.modules.forEach((mod) => {
      const modCell = mod.cells.find((c) => c.id === m.cellId);
      if (modCell) {
        modCell.productionOcvV = isNaN(ocv) ? modCell.supplierOcvV : ocv;
        modCell.productionIrMilliOhm = isNaN(ir) ? modCell.supplierIrMilliOhm : ir;
        modCell.productionIrMohm = modCell.productionIrMilliOhm;
        modCell.productionCapacityAh = modCell.supplierCapacityAh;
        modCell.measurementMethod = "MANUAL";
        modCell.testedAt = (/* @__PURE__ */ new Date()).toISOString();
        modCell.testedBy = userId;
        modCell.status = "PASSED";
      }
    });
  });
  battery.stepResults.CELL_TESTING = {
    stepName: "OCV & IR Testing",
    status: "PASSED",
    mode: "MANUAL",
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `All ${measurements.length} cells verified for OCV & IR`
  };
  battery.stepResults.GRADING = {
    stepName: "Cell Grading",
    status: "READY",
    mode: "MANUAL"
  };
  battery.currentStep = "GRADING";
  battery.progressPercent = 25;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Completed Bulk OCV & IR Testing for ${measurements.length} cells on Battery ${battery.serialNumber}`, "BATTERY", id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/cells/bulk-grading", requirePermission("qc.perform"), (req, res) => {
  const { id } = req.params;
  const { grades, userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (!Array.isArray(grades) || grades.length === 0) {
    return res.status(400).json({ error: "No cell grades provided" });
  }
  let quarantinedCount = 0;
  grades.forEach((g) => {
    const cell = db.cells.get(g.cellId);
    const grade = g.grade || "GOOD";
    if (cell) {
      cell.productionGrade = grade;
      if (g.remarks) cell.quarantineReason = g.remarks;
      if (grade === "DAMAGED" || grade === "FAILED") {
        cell.status = "QUARANTINED";
        quarantinedCount++;
        db.quarantineRecords.push({
          id: `quar-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          entityType: "CELL",
          entityId: cell.id,
          entitySerial: cell.internalSerial,
          reason: g.remarks || "Flagged DAMAGED during Cell Grading",
          stage: "GRADING",
          quarantinedBy: userId,
          quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
          status: "OPEN"
        });
      }
      db.cells.set(cell.id, cell);
    }
    battery.modules.forEach((mod) => {
      const modCell = mod.cells.find((c) => c.id === g.cellId);
      if (modCell) {
        modCell.productionGrade = grade;
        if (g.remarks) modCell.quarantineReason = g.remarks;
        if (grade === "DAMAGED" || grade === "FAILED") {
          modCell.status = "QUARANTINED";
        }
      }
    });
  });
  battery.stepResults.GRADING = {
    stepName: "Cell Grading",
    status: "PASSED",
    mode: "MANUAL",
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `All ${grades.length} cells graded (${quarantinedCount} quarantined)`
  };
  battery.stepResults.DAMAGE_HISTORY = {
    stepName: "Damage History Inspection",
    status: "READY",
    mode: "MANUAL"
  };
  battery.currentStep = "DAMAGE_HISTORY";
  battery.progressPercent = 35;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Completed Bulk Cell Grading on Battery ${battery.serialNumber} (${grades.length} cells, ${quarantinedCount} quarantined)`, "BATTERY", id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/cells/bulk-damage-history", requirePermission("qc.perform"), (req, res) => {
  const { id } = req.params;
  const { items, userId = "usr-3" } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "No inspection records provided" });
  }
  let damagedCount = 0;
  items.forEach((item) => {
    const cell = db.cells.get(item.cellId);
    const isDamaged = item.condition === "DAMAGED";
    if (cell) {
      if (isDamaged) {
        cell.status = "QUARANTINED";
        cell.quarantineReason = item.remarks || "Visual/Mechanical damage detected";
        damagedCount++;
        db.quarantineRecords.push({
          id: `quar-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
          entityType: "CELL",
          entityId: cell.id,
          entitySerial: cell.internalSerial,
          reason: item.remarks || "Visual/mechanical damage detected during Damage History",
          stage: "DAMAGE_HISTORY",
          quarantinedBy: userId,
          quarantinedAt: (/* @__PURE__ */ new Date()).toISOString(),
          status: "OPEN"
        });
      }
      db.cells.set(cell.id, cell);
    }
    battery.modules.forEach((mod) => {
      const modCell = mod.cells.find((c) => c.id === item.cellId);
      if (modCell && isDamaged) {
        modCell.status = "QUARANTINED";
        modCell.quarantineReason = item.remarks || "Visual/Mechanical damage detected";
      }
    });
  });
  battery.stepResults.DAMAGE_HISTORY = {
    stepName: "Damage History Inspection",
    status: "PASSED",
    mode: "MANUAL",
    completedAt: (/* @__PURE__ */ new Date()).toISOString(),
    completedBy: userId,
    details: `Damage inspection complete for ${items.length} cells (${damagedCount} quarantined)`
  };
  battery.stepResults.MODULE_ASSEMBLY = {
    stepName: "Module Assembly",
    status: "READY",
    mode: "MANUAL"
  };
  battery.currentStep = "MODULE_ASSEMBLY";
  battery.progressPercent = 40;
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Completed Damage History Inspection on Battery ${battery.serialNumber} (${damagedCount} defects recorded)`, "BATTERY", id);
  res.json({ success: true, battery });
});
apiRouter.post("/batteries/:id/steps/:stepKey/execute", requirePermission("production.execute_step"), async (req, res) => {
  const { id, stepKey } = req.params;
  const { mode = "AUTO", reuseSupplierData = false, manualValues, bypassReason, bypassPin, userId = "usr-3", cellId, grade, remarks } = req.body;
  const battery = findBattery(id);
  if (!battery) return res.status(404).json({ error: "Battery not found" });
  const validTransitions = {
    "CELL_IDENTIFICATION": ["CELL_IDENTIFICATION", "CELL_TESTING", "OCV_IR"],
    "CELL_TESTING": ["CELL_TESTING", "OCV_IR", "GRADING"],
    "GRADING": ["GRADING", "DAMAGE_HISTORY", "MODULE_ASSEMBLY"],
    "DAMAGE_HISTORY": ["DAMAGE_HISTORY", "MODULE_ASSEMBLY"],
    "CELL_MATCHING": ["CELL_MATCHING", "MODULE_ASSEMBLY"],
    "MODULE_ASSEMBLY": ["MODULE_ASSEMBLY", "LASER_WELDING"],
    "LASER_WELDING": ["LASER_WELDING", "MODULE_QC"],
    "MODULE_QC": ["MODULE_QC", "BATTERY_ASSEMBLY"],
    "BATTERY_ASSEMBLY": ["BATTERY_ASSEMBLY", "BMS_INTEGRATION", "FINAL_TESTING"],
    "BMS_INTEGRATION": ["BMS_INTEGRATION", "FINAL_TESTING"],
    "FINAL_TESTING": ["FINAL_TESTING", "FINAL_QC"],
    "FINAL_QC": ["FINAL_QC", "COMPLETED"]
  };
  const allowedTargets = validTransitions[battery.currentStep] || [];
  if (!allowedTargets.includes(stepKey)) {
    return res.status(400).json({
      error: `State Machine Exception: Out-of-order transition blocked. Current battery step is [${battery.currentStep}], cannot execute [${stepKey}].`
    });
  }
  if (mode === "BYPASS") {
    if (!bypassReason) {
      return res.status(400).json({ error: "Bypass requires an explicit justification reason" });
    }
    battery.stepResults[stepKey] = {
      stepName: stepKey,
      status: "BYPASSED",
      mode: "BYPASS",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: `BYPASS AUTHORIZED: ${bypassReason}`
    };
    if (stepKey === "CELL_IDENTIFICATION") {
      battery.currentStep = "CELL_TESTING";
      battery.progressPercent = 15;
    } else if (stepKey === "CELL_TESTING" || stepKey === "OCV_IR") {
      battery.currentStep = "GRADING";
      battery.progressPercent = 25;
    } else if (stepKey === "GRADING") {
      battery.currentStep = "MODULE_ASSEMBLY";
      battery.progressPercent = 35;
    } else if (stepKey === "MODULE_ASSEMBLY") {
      battery.currentStep = "LASER_WELDING";
      battery.progressPercent = 50;
    } else if (stepKey === "BATTERY_ASSEMBLY") {
      battery.currentStep = "BMS_INTEGRATION";
      battery.progressPercent = 75;
    }
    battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    db.addAuditLog(userId, `SUPERVISOR BYPASS applied to Step [${stepKey}] on Battery ${battery.serialNumber}`, "BATTERY", id, "PENDING", "BYPASSED", bypassReason);
    return res.json({ success: true, battery });
  }
  if (stepKey === "CELL_IDENTIFICATION") {
    battery.stepResults.CELL_IDENTIFICATION = {
      stepName: "Cell Identification & Verification",
      status: "PASSED",
      mode: "AUTO",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "All component serials successfully scanned and verified."
    };
    battery.stepResults.CELL_TESTING = {
      stepName: "OCV & IR Testing",
      status: "READY",
      mode: "AUTO"
    };
    battery.currentStep = "CELL_TESTING";
    battery.progressPercent = 15;
  } else if (stepKey === "CELL_TESTING" || stepKey === "OCV_IR") {
    if (battery.currentStep === "CELL_IDENTIFICATION") {
      battery.stepResults.CELL_IDENTIFICATION = {
        stepName: "Cell Identification & Verification",
        status: "PASSED",
        mode: "AUTO",
        completedAt: (/* @__PURE__ */ new Date()).toISOString(),
        completedBy: userId,
        details: "All component serials successfully scanned and verified."
      };
      battery.currentStep = "CELL_TESTING";
      battery.progressPercent = 15;
    }
    const cellsToTest = [];
    battery.modules.forEach((m) => m.cells.forEach((c) => cellsToTest.push(c)));
    if (cellsToTest.length === 0) {
      Array.from(db.cells.values()).filter((c) => c.reservedForBatteryId === id).forEach((c) => cellsToTest.push(c));
    }
    if (cellId) {
      const singleCell = cellsToTest.find((c) => c.id === cellId);
      if (singleCell) {
        singleCell.productionOcvV = manualValues?.ocvV !== void 0 ? Number(manualValues.ocvV) : singleCell.supplierOcvV;
        singleCell.productionIrMilliOhm = manualValues?.irMilliOhm !== void 0 ? Number(manualValues.irMilliOhm) : singleCell.supplierIrMilliOhm;
        singleCell.productionIrMohm = manualValues?.irMilliOhm !== void 0 ? Number(manualValues.irMilliOhm) : singleCell.supplierIrMilliOhm;
        singleCell.productionCapacityAh = singleCell.supplierCapacityAh;
        singleCell.measurementMethod = "MANUAL";
        singleCell.testedAt = (/* @__PURE__ */ new Date()).toISOString();
        singleCell.testedBy = userId;
        singleCell.status = "PASSED";
      }
    }
    const allCellsTested = cellsToTest.length > 0 && cellsToTest.every((c) => c.productionOcvV !== void 0 && c.productionOcvV !== null);
    if (allCellsTested) {
      battery.stepResults.CELL_TESTING = {
        stepName: "OCV & IR Testing",
        status: "PASSED",
        mode: mode || "AUTO",
        completedAt: (/* @__PURE__ */ new Date()).toISOString(),
        completedBy: userId,
        details: `${cellsToTest.length} cells fully tested`
      };
      battery.stepResults.GRADING = {
        stepName: "Cell Grading",
        status: "READY",
        mode: "MANUAL"
      };
      battery.currentStep = "GRADING";
      battery.progressPercent = 25;
    } else {
      const testedCount = cellsToTest.filter((c) => c.productionOcvV !== void 0 && c.productionOcvV !== null).length;
      battery.stepResults.CELL_TESTING = {
        stepName: "OCV & IR Testing",
        status: "READY",
        mode: mode || "AUTO",
        details: `${testedCount}/${cellsToTest.length} cells verified.`
      };
    }
  } else if (stepKey === "GRADING") {
    let cellsToTest = [];
    battery.modules.forEach((m) => m.cells.forEach((c) => cellsToTest.push(c)));
    if (cellsToTest.length === 0) {
      cellsToTest = Array.from(db.cells.values()).filter((c) => c.reservedForBatteryId === id);
    }
    if (cellId) {
      const cell = cellsToTest.find((c) => c.id === cellId);
      if (cell) {
        cell.productionGrade = grade;
        if (remarks) cell.quarantineReason = remarks;
      }
    }
    const allCellsGraded = cellsToTest.length > 0 && cellsToTest.every((c) => !!c.productionGrade);
    if (allCellsGraded) {
      battery.stepResults.GRADING = {
        stepName: "Cell Grading",
        status: "PASSED",
        mode: "MANUAL",
        completedAt: (/* @__PURE__ */ new Date()).toISOString(),
        completedBy: userId,
        details: "All cells have been manually graded."
      };
      battery.stepResults.MODULE_ASSEMBLY = {
        stepName: "Module Assembly",
        status: "READY",
        mode: "MANUAL"
      };
      battery.currentStep = "MODULE_ASSEMBLY";
      battery.progressPercent = 35;
    } else {
      battery.stepResults.GRADING = {
        stepName: "Cell Grading",
        status: "READY",
        mode: "MANUAL"
      };
    }
  } else if (stepKey === "MODULE_ASSEMBLY") {
    battery.stepResults.MODULE_ASSEMBLY = {
      stepName: "Module Assembly",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "Cells physical positioning and busbar fitting verified."
    };
    battery.stepResults.LASER_WELDING = {
      stepName: "Laser Busbar Welding",
      status: "READY",
      mode: "AUTO"
    };
    battery.currentStep = "LASER_WELDING";
    battery.progressPercent = 50;
  } else if (stepKey === "BATTERY_ASSEMBLY") {
    battery.stepResults.BATTERY_ASSEMBLY = {
      stepName: "Battery Enclosure Assembly",
      status: "PASSED",
      mode: "MANUAL",
      completedAt: (/* @__PURE__ */ new Date()).toISOString(),
      completedBy: userId,
      details: "Physical enclosure and wiring confirmed."
    };
    battery.stepResults.BMS_INTEGRATION = {
      stepName: "BMS Harness & Comms Testing",
      status: "READY",
      mode: "AUTO"
    };
    battery.currentStep = "BMS_INTEGRATION";
    battery.progressPercent = 75;
  }
  battery.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  db.addAuditLog(userId, `Executed Step [${stepKey}] on Battery ${battery.serialNumber}`, "BATTERY", id);
  return res.json({ success: true, battery });
});
apiRouter.get("/machines", (req, res) => {
  res.json(Array.from(db.machines.values()));
});
apiRouter.post("/machines/:id/toggle", requirePermission("machines.edit"), (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  const updated = MachineGateway.toggleMachineStatus(id, status);
  if (!updated) return res.status(404).json({ error: "Machine not found" });
  db.addAuditLog("usr-6", `Changed Machine [${updated.name}] status to ${status}`, "SYSTEM", id);
  res.json(updated);
});
function traceAuditLogs(ids) {
  const idSet = new Set(ids.filter(Boolean).map((i) => String(i).toLowerCase()));
  return db.auditLogs.filter((l) => idSet.has(l.entityId.toLowerCase())).slice(0, 50);
}
apiRouter.get("/traceability/search/:query", (req, res) => {
  const q = (req.params.query || "").trim();
  if (!q) {
    return res.status(400).json({
      success: false,
      error: "INVALID_QUERY",
      message: "No identifier provided for traceability search."
    });
  }
  const ql = q.toLowerCase();
  try {
    const order = Array.from(db.orders.values()).find(
      (o) => o.orderNumber.toLowerCase() === ql || o.id.toLowerCase() === ql
    );
    if (order) {
      const batteries = order.batteryIds.map((id) => findBattery(id)).filter(Boolean);
      const modules = batteries.flatMap((b) => b.modules);
      const cells = modules.flatMap((m) => m.cells);
      const ids = [order.id, ...batteries.map((b) => b.id), ...modules.map((m) => m.id), ...cells.map((c) => c.id)];
      batteries.forEach((b) => {
        if (b.bms) ids.push(b.bms.id);
        if (b.bmu) ids.push(b.bmu.id);
      });
      return res.json({
        success: true,
        entityType: "PRODUCTION_ORDER",
        identifier: order.orderNumber,
        status: order.status,
        entity: order,
        product: db.products.find((p) => p.id === order.productId) || null,
        batteries,
        modules,
        cells,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const battery = Array.from(db.batteries.values()).find(
      (b) => b.serialNumber.toLowerCase() === ql || b.qrCode && b.qrCode.toLowerCase() === ql
    );
    if (battery) {
      const product = db.products.find((p) => p.id === battery.productId);
      const orderRef = db.orders.get(battery.productionOrderId);
      const modules = battery.modules;
      const cells = modules.flatMap((m) => m.cells);
      const ids = [battery.id, product?.id, orderRef?.id];
      modules.forEach((m) => {
        ids.push(m.id);
        m.cells.forEach((c) => ids.push(c.id));
      });
      if (battery.bms) ids.push(battery.bms.id);
      if (battery.bmu) ids.push(battery.bmu.id);
      return res.json({
        success: true,
        entityType: "BATTERY",
        identifier: battery.serialNumber,
        status: battery.status,
        entity: battery,
        product: product || null,
        order: orderRef || null,
        modules,
        cells,
        bms: battery.bms || null,
        bmu: battery.bmu || null,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const module = Array.from(db.modules.values()).find(
      (m) => m.serialNumber.toLowerCase() === ql || m.qrCode && m.qrCode.toLowerCase() === ql
    );
    if (module) {
      const batteryRef = module.batteryId ? db.batteries.get(module.batteryId) : null;
      const product = batteryRef ? db.products.find((p) => p.id === batteryRef.productId) : null;
      const ids = [module.id, batteryRef?.id, product?.id];
      module.cells.forEach((c) => ids.push(c.id));
      if (batteryRef?.bms) ids.push(batteryRef.bms.id);
      if (batteryRef?.bmu) ids.push(batteryRef.bmu.id);
      return res.json({
        success: true,
        entityType: "MODULE",
        identifier: module.serialNumber,
        status: module.status,
        entity: module,
        battery: batteryRef || null,
        product: product || null,
        cells: module.cells,
        bms: batteryRef?.bms || null,
        bmu: batteryRef?.bmu || null,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const bms = Array.from(db.bmsUnits.values()).find((b) => b.serialNumber.toLowerCase() === ql);
    if (bms) {
      const batteryRef = bms.assignedToBatteryId ? db.batteries.get(bms.assignedToBatteryId) : null;
      const product = batteryRef ? db.products.find((p) => p.id === batteryRef.productId) : null;
      const modules = batteryRef ? batteryRef.modules : [];
      const cells = modules.flatMap((m) => m.cells);
      const ids = [bms.id, batteryRef?.id, product?.id];
      modules.forEach((m) => {
        ids.push(m.id);
        m.cells.forEach((c) => ids.push(c.id));
      });
      return res.json({
        success: true,
        entityType: "BMS",
        identifier: bms.serialNumber,
        status: bms.status,
        entity: bms,
        battery: batteryRef || null,
        product: product || null,
        modules,
        cells,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const bmu = Array.from(db.bmuUnits.values()).find((b) => b.serialNumber.toLowerCase() === ql);
    if (bmu) {
      const batteryRef = bmu.assignedToBatteryId ? db.batteries.get(bmu.assignedToBatteryId) : null;
      const product = batteryRef ? db.products.find((p) => p.id === batteryRef.productId) : null;
      const modules = batteryRef ? batteryRef.modules : [];
      const cells = modules.flatMap((m) => m.cells);
      const ids = [bmu.id, batteryRef?.id, product?.id];
      modules.forEach((m) => {
        ids.push(m.id);
        m.cells.forEach((c) => ids.push(c.id));
      });
      return res.json({
        success: true,
        entityType: "BMU",
        identifier: bmu.serialNumber,
        status: bmu.status,
        entity: bmu,
        battery: batteryRef || null,
        product: product || null,
        modules,
        cells,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const cell = Array.from(db.cells.values()).find(
      (c) => c.internalSerial.toLowerCase() === ql || c.supplierBarcode.toLowerCase() === ql
    );
    if (cell) {
      const supplier = db.suppliers.find((s) => s.id === cell.supplierId) || null;
      const mod = cell.assignedToModuleId ? db.modules.get(cell.assignedToModuleId) : null;
      const batteryRef = mod?.batteryId ? db.batteries.get(mod.batteryId) : cell.reservedForBatteryId ? db.batteries.get(cell.reservedForBatteryId) : null;
      const product = batteryRef ? db.products.find((p) => p.id === batteryRef.productId) : null;
      const ids = [cell.id, supplier?.id, mod?.id, batteryRef?.id, product?.id];
      return res.json({
        success: true,
        entityType: "CELL",
        identifier: cell.internalSerial || cell.supplierBarcode,
        status: cell.status,
        entity: cell,
        supplier,
        module: mod || null,
        battery: batteryRef || null,
        product: product || null,
        bms: batteryRef?.bms || null,
        bmu: batteryRef?.bmu || null,
        auditTrail: traceAuditLogs(ids)
      });
    }
    const batchCells = Array.from(db.cells.values()).filter(
      (c) => c.batchNumber.toLowerCase() === ql || c.palletNumber.toLowerCase() === ql || c.boxNumber.toLowerCase() === ql
    );
    if (batchCells.length > 0) {
      const supplier = db.suppliers.find((s) => s.id === batchCells[0].supplierId) || null;
      const matchField = batchCells[0].batchNumber.toLowerCase() === ql ? "batchNumber" : batchCells[0].palletNumber.toLowerCase() === ql ? "palletNumber" : "boxNumber";
      const ids = batchCells.map((c) => c.id);
      if (supplier) ids.push(supplier.id);
      return res.json({
        success: true,
        entityType: "SUPPLIER_BATCH",
        identifier: q,
        status: "BATCH",
        entity: {
          batchIdentifier: q,
          matchField,
          cellCount: batchCells.length,
          supplierName: batchCells[0].supplierName
        },
        supplier,
        cells: batchCells,
        auditTrail: traceAuditLogs(ids)
      });
    }
    return res.status(404).json({
      success: false,
      error: "IDENTIFIER_NOT_FOUND",
      message: `No registered Cell, Module, Battery, BMS/BMU, Supplier record, or Production Order matches identifier "${q}".`
    });
  } catch (err) {
    console.error("Traceability search error", err);
    return res.status(500).json({
      success: false,
      error: "TRACEABILITY_ERROR",
      message: err.message || "Unexpected error during traceability search."
    });
  }
});
apiRouter.get("/audit-logs", (req, res) => {
  const { entityType, search, limit = 200 } = req.query;
  let logs = db.auditLogs;
  if (entityType && typeof entityType === "string") {
    logs = logs.filter((l) => l.entityType === entityType);
  }
  if (search && typeof search === "string") {
    const q = search.toLowerCase();
    logs = logs.filter(
      (l) => l.action.toLowerCase().includes(q) || l.userName.toLowerCase().includes(q) || l.entityId.toLowerCase().includes(q)
    );
  }
  res.json(logs.slice(0, Number(limit)));
});
apiRouter.use((req, res) => {
  res.status(404).json({
    success: false,
    error: "ROUTE_NOT_FOUND",
    message: `API route not found: ${req.method} ${req.originalUrl}`
  });
});

// server/app.ts
function createApiApp() {
  const app2 = express();
  app2.disable("x-powered-by");
  app2.use(express.json({ limit: "50mb" }));
  app2.use(express.urlencoded({ extended: true, limit: "50mb" }));
  app2.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: (/* @__PURE__ */ new Date()).toISOString() });
  });
  app2.use("/api", async (_req, _res, next) => {
    try {
      await db.ready();
      next();
    } catch (err) {
      next(err);
    }
  });
  app2.use("/api", apiRouter);
  app2.use((err, _req, res, _next) => {
    console.error(err);
    if (res.headersSent) return;
    const status = Number(err?.status || err?.statusCode) || 500;
    res.status(status).json({
      error: status >= 500 ? "Internal server error" : err?.message || "Request failed"
    });
  });
  return app2;
}

// api/index.ts
var app = createApiApp();
var index_default = app;
export {
  index_default as default
};
