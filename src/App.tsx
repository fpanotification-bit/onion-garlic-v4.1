import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BarChart3,
  CreditCard,
  Database,
  Download,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Package,
  Receipt,
  RefreshCw,
  Settings,
  ShoppingCart,
  Sprout,
  TrendingUp,
  Truck,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { Bill, MenuId, ShopData, ShopUserRole } from './types/shop';
import {
  ApiError,
  api,
  getSessionToken,
  setOnSessionExpired,
  setSessionToken,
} from './services/apiClient';
import {
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
  updateSavedAuthSession,
} from './services/authPersistence';
import { directSheetsApi } from './services/directSheetsClient';
import {
  getGoogleAccessToken,
  googleSignIn,
  initGoogleAuth,
  setGoogleAccessToken,
  signOutGoogle,
} from './services/googleAuth';
import { DEFAULT_SPREADSHEET_ID } from './config/spreadsheetConfig';
import { LoginScreen } from './components/LoginScreen';
import { ToastContainer, type ToastMessage } from './components/ui/CommonUI';
import {
  computeLoadsWithStatus,
  downloadCsvRows,
  getTodayISO,
  niceDate,
} from './utils/calculations';
import { DashboardView } from './components/views/DashboardView';
import {
  PurchasesView,
  StockBalanceView,
} from './components/views/StockAndPurchasesViews';
import {
  BillModal,
  BillTxView,
  BillingView,
  LoadsView,
} from './components/views/LoadsAndBillsViews';
import {
  ClaimsView,
  CollectionsView,
  ExpensesView,
} from './components/views/CollectionsClaimsExpensesViews';
import {
  SalesProfitReportView,
  StockReportView,
} from './components/views/ReportsViews';
import {
  BackupRestoreView,
  DataManagementView,
  SettingsView,
} from './components/views/AdminViews';

interface MenuItem {
  id: MenuId;
  navLabel: string;
  pageTitle: string;
  icon: LucideIcon;
}

const MENU_ITEMS: MenuItem[] = [
  { id: 'dashboard', navLabel: 'ภาพรวม', pageTitle: 'ภาพรวมร้าน', icon: LayoutDashboard },
  { id: 'stock', navLabel: 'สต็อกคงเหลือ', pageTitle: '2. สต็อกคงเหลือ', icon: Package },
  { id: 'purchases', navLabel: 'บันทึกซื้อ', pageTitle: 'บันทึกซื้อสินค้า', icon: ShoppingCart },
  { id: 'loads', navLabel: 'ขึ้นรถ (ตัดสต็อก)', pageTitle: 'ขึ้นรถ (ตัดสต็อก)', icon: Truck },
  { id: 'billing', navLabel: 'ตัดบิลกลับ', pageTitle: 'ตัดบิลกลับจากขึ้นรถ', icon: Receipt },
  { id: 'billTx', navLabel: 'รายการตัดบิล', pageTitle: 'รายการตัดบิล (แต่ละ transaction)', icon: ListChecks },
  { id: 'collections', navLabel: 'เก็บเงิน', pageTitle: 'เก็บเงินตามบิล', icon: Wallet },
  { id: 'expenses', navLabel: 'ค่าใช้จ่ายอื่นๆ', pageTitle: 'ค่าใช้จ่ายอื่นๆ', icon: CreditCard },
  { id: 'claims', navLabel: 'เคลมของเสีย', pageTitle: 'เคลมของเสีย', icon: AlertCircle },
  { id: 'reports', navLabel: 'รายงานสต็อก', pageTitle: 'รายงานสต็อกแบบสมุด', icon: BarChart3 },
  { id: 'sales', navLabel: 'รายงานขาย', pageTitle: 'รายงานขาย / กำไร', icon: TrendingUp },
  { id: 'settings', navLabel: 'ตั้งค่า', pageTitle: 'ตั้งค่าข้อมูล', icon: Settings },
  { id: 'storage', navLabel: 'จัดการข้อมูล', pageTitle: 'จัดการพื้นที่ข้อมูล', icon: Database },
  { id: 'backup', navLabel: 'สำรองข้อมูล', pageTitle: 'สำรองและกู้คืนข้อมูล', icon: Archive },
];

export default function App() {
  const [authState, setAuthState] = useState<{
    authenticated: boolean;
    email: string;
    name?: string;
    username?: string;
    role?: ShopUserRole;
    authMethod?: 'google' | 'password';
    spreadsheetId?: string;
    expiresAt: number;
  }>({ authenticated: false, email: '', expiresAt: 0 });
  const [restoringAuth, setRestoringAuth] = useState(true);
  const [needsGoogleReauth, setNeedsGoogleReauth] = useState(false);
  const [reauthing, setReauthing] = useState(false);

  const [activeMenu, setActiveMenu] = useState<MenuId>('dashboard');
  const [shopData, setShopData] = useState<ShopData | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Cross-menu V4 workflows
  const [preloadProductForLoad, setPreloadProductForLoad] = useState<string>('');
  const [billModalState, setBillModalState] = useState<{
    loadId: string;
    editBill?: Bill | null;
  } | null>(null);
  const [prefillCollectBill, setPrefillCollectBill] = useState<{
    billNo: string;
    billDate: string;
  } | null>(null);
  const [editingLegacyBillId, setEditingLegacyBillId] = useState<string | null>(null);

  const notify = useCallback(
    (type: ToastMessage['type'], text: string) => {
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, type, text }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4500);
    },
    []
  );

  const fetchShopData = useCallback(async () => {
    setLoadingData(true);
    setLoadError(null);
    try {
      const data = await api.getShopData();
      setShopData(data);
      setNeedsGoogleReauth(false);
      if (data.spreadsheetId) {
        updateSavedAuthSession({ spreadsheetId: data.spreadsheetId });
      }
    } catch (err: unknown) {
      const msg = (err as Error).message || 'โหลดข้อมูลจาก Google Sheets ไม่สำเร็จ';
      setLoadError(msg);
      if (err instanceof ApiError && err.status === 401) {
        setNeedsGoogleReauth(true);
      } else {
        notify('error', msg);
      }
    } finally {
      setLoadingData(false);
    }
  }, [notify]);

  const handleLogout = useCallback(async () => {
    clearAuthSession();
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setSessionToken(null);
    setGoogleAccessToken(null);
    try {
      await signOutGoogle();
    } catch {
      // ignore
    }
    setNeedsGoogleReauth(false);
    setAuthState({ authenticated: false, email: '', expiresAt: 0 });
    setShopData(null);
    notify('info', 'ออกจากระบบเรียบร้อยแล้ว');
  }, [notify]);

  const handleRenewGoogleAuth = useCallback(async () => {
    setReauthing(true);
    try {
      const { idToken, accessToken } = await googleSignIn(authState.email || '');
      const targetSheetId =
        shopData?.spreadsheetId || authState.spreadsheetId || DEFAULT_SPREADSHEET_ID;
      const res = await api.loginWithGoogle(idToken, targetSheetId, accessToken);
      setSessionToken(res.sessionToken);
      setGoogleAccessToken(accessToken);
      saveAuthSession({
        sessionToken: res.sessionToken,
        email: res.email,
        name: res.name,
        username: res.username,
        role: res.role || 'owner',
        authMethod: 'google',
        spreadsheetId: res.spreadsheetId,
        googleAccessToken: accessToken,
        expiresAt: res.expiresAt,
      });
      setAuthState({
        authenticated: true,
        email: res.email,
        name: res.name,
        username: res.username,
        role: res.role || 'owner',
        authMethod: 'google',
        spreadsheetId: res.spreadsheetId,
        expiresAt: res.expiresAt,
      });
      setNeedsGoogleReauth(false);
      notify('success', 'ต่ออายุสิทธิ์เชื่อมต่อ Google Sheets สำเร็จ');
      await fetchShopData();
    } catch (err: unknown) {
      notify('error', (err as Error).message || 'ต่ออายุสิทธิ์ Google Sheets ไม่สำเร็จ');
    } finally {
      setReauthing(false);
    }
  }, [authState.email, authState.spreadsheetId, shopData?.spreadsheetId, notify, fetchShopData]);

  useEffect(() => {
    setOnSessionExpired(() => {
      // Never auto-logout; prompt user to refresh Google OAuth token if expired
      setNeedsGoogleReauth(true);
    });
    const unsubscribe = initGoogleAuth();
    return () => {
      setOnSessionExpired(null);
      unsubscribe();
    };
  }, []);

  // Restore saved login session on page load/refresh and never auto-logout
  useEffect(() => {
    let cancelled = false;
    const restoreSession = async () => {
      const saved = loadAuthSession();
      if (saved) {
        setSessionToken(saved.sessionToken);
        if (saved.googleAccessToken) {
          setGoogleAccessToken(saved.googleAccessToken);
        }
        directSheetsApi.syncDirectAuthContext({
          email: saved.email,
          expiresAt: saved.expiresAt,
          spreadsheetId: saved.spreadsheetId || DEFAULT_SPREADSHEET_ID,
        });
        if (!cancelled) {
          setAuthState({
            authenticated: true,
            email: saved.email,
            name: saved.name,
            username: saved.username,
            role: saved.role || 'owner',
            authMethod: saved.authMethod || 'google',
            spreadsheetId: saved.spreadsheetId || DEFAULT_SPREADSHEET_ID,
            expiresAt: saved.expiresAt,
          });
          setRestoringAuth(false);
        }
        await fetchShopData();
        return;
      }

      // Also check server-side HttpOnly session cookie if client storage had no record
      try {
        const res = await api.verifySession();
        if (!cancelled && res.valid && res.email) {
          const sheetId = res.spreadsheetId || DEFAULT_SPREADSHEET_ID;
          setAuthState({
            authenticated: true,
            email: res.email,
            name: res.name,
            username: res.username,
            role: res.role || 'owner',
            authMethod: res.authMethod || 'google',
            spreadsheetId: sheetId,
            expiresAt: res.expiresAt,
          });
          setRestoringAuth(false);
          await fetchShopData();
          return;
        }
      } catch {
        // Not signed in yet
      }

      if (!cancelled) {
        setRestoringAuth(false);
      }
    };

    restoreSession();
    return () => {
      cancelled = true;
    };
  }, [fetchShopData]);

  const handleAuthenticated = async (info: {
    email: string;
    name?: string;
    username?: string;
    role?: ShopUserRole;
    authMethod?: 'google' | 'password';
    spreadsheetId?: string;
    expiresAt: number;
    createdNewSpreadsheet: boolean;
  }) => {
    const token = getSessionToken();
    const gToken = getGoogleAccessToken() || undefined;
    const sheetId = info.spreadsheetId || DEFAULT_SPREADSHEET_ID;
    setAuthState({
      authenticated: true,
      email: info.email,
      name: info.name,
      username: info.username,
      role: info.role || 'owner',
      authMethod: info.authMethod || 'google',
      spreadsheetId: sheetId,
      expiresAt: info.expiresAt,
    });
    saveAuthSession({
      sessionToken: token || `sess_${Date.now()}`,
      email: info.email,
      name: info.name,
      username: info.username,
      role: info.role || 'owner',
      authMethod: info.authMethod || 'google',
      spreadsheetId: sheetId,
      googleAccessToken: gToken,
      expiresAt: info.expiresAt,
    });
    setNeedsGoogleReauth(false);
    if (info.createdNewSpreadsheet) {
      notify('success', 'สร้าง Google Spreadsheet ใหม่พร้อม 11 แท็บเรียบร้อยแล้ว');
    } else {
      notify('success', 'เข้าสู่ระบบและเชื่อมต่อ Google Sheets สำเร็จ');
    }
    await fetchShopData();
  };

  if (restoringAuth) {
    return (
      <div className="min-h-screen bg-[#F3EFEA] flex items-center justify-center p-6">
        <div className="panel" style={{ maxWidth: 420, textAlign: 'center' }}>
          <div className="empty">กำลังตรวจสอบสถานะการเข้าสู่ระบบ...</div>
        </div>
      </div>
    );
  }

  if (!authState.authenticated) {
    return (
      <>
        <LoginScreen onAuthenticated={handleAuthenticated} />
        <ToastContainer
          toasts={toasts}
          onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
        />
      </>
    );
  }

  const currentMenuObj = MENU_ITEMS.find((m) => m.id === activeMenu) || MENU_ITEMS[0];

  const selectMenu = (id: MenuId, productIdForLoad?: string) => {
    setActiveMenu(id);
    setPreloadProductForLoad(productIdForLoad || '');
    if (id !== 'collections') {
      setEditingLegacyBillId(null);
    }
  };

  const handleExportLoadsCsv = () => {
    if (!shopData) return;
    const prodMap = new Map(shopData.products.map((p) => [p.id, p.name]));
    const custMap = new Map(shopData.customers.map((c) => [c.id, c.name]));
    const loadsWithStatus = computeLoadsWithStatus(shopData.loads, shopData.bills);
    const rows: (string | number)[][] = [
      ['วันที่', 'ประเภท', 'สินค้า', 'ลูกค้า', 'ขึ้นรถ กก.', 'ตัดบิลแล้ว', 'เหลือ', 'สถานะ', 'รถ', 'หมายเหตุ'],
      ...loadsWithStatus.map((r) => [
        r.date || '',
        r.loadType || 'ส่งลูกค้า',
        prodMap.get(r.productId) || 'ไม่พบสินค้า',
        custMap.get(r.customerId) || '-',
        r.totalKg,
        r.billedKg,
        r.remainingKg,
        r.status,
        r.vehicle || '',
        r.note || '',
      ]),
    ];
    if (rows.length <= 1) rows.push(['(ยังไม่มีข้อมูล)']);
    downloadCsvRows(rows, `loads-${getTodayISO()}.csv`);
  };

  return (
    <div className="app-stage">
      <div className="shell">
        <aside className="sidebar">
          <div className="sidebar-top">
            <div className="brand">
              <div className="brand-avatar" aria-hidden="true">
                <Sprout className="w-7 h-7" />
              </div>
              <div>
                <div className="brand-title">หอม &amp; กระเทียม</div>
                <small>
                  {authState.username
                    ? `${authState.name || authState.username} (${authState.role === 'owner' ? 'Owner' : 'พนักงาน'})`
                    : authState.email}
                </small>
              </div>
            </div>
            <nav className="nav" aria-label="เมนูหลักร้านค้า">
              {MENU_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={activeMenu === item.id ? 'active' : ''}
                    onClick={() => selectMenu(item.id)}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.navLabel}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="sidebar-logout">
            <button type="button" onClick={() => handleLogout()}>
              <LogOut className="w-4 h-4 shrink-0" />
              <span>ออกจากระบบ</span>
            </button>
          </div>
        </aside>

        <main className="main">
          <div className="top">
            <div>
              <h1>{currentMenuObj.pageTitle}</h1>
              <div className="muted">วันที่ {niceDate(getTodayISO())} · Google Sheets ออนไลน์</div>
            </div>
            <div className="quick-actions no-print">
              <button
                type="button"
                className="v4-btn secondary"
                onClick={handleExportLoadsCsv}
                disabled={!shopData}
              >
                <Download className="w-4 h-4" />
                <span>ส่งออกขึ้นรถ CSV</span>
              </button>
              <button
                type="button"
                className="v4-btn"
                onClick={fetchShopData}
                disabled={loadingData}
              >
                <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
                <span>{loadingData ? 'กำลังซิงก์...' : 'ซิงก์ Google Sheets'}</span>
              </button>
              <button
                type="button"
                className="v4-btn secondary min-[1001px]:hidden"
                onClick={() => handleLogout()}
              >
                <LogOut className="w-4 h-4" />
                <span>ออกจากระบบ</span>
              </button>
            </div>
          </div>

        {needsGoogleReauth && (
          <div className="panel" style={{ borderColor: '#F5DC93', background: '#FFFDF5' }}>
            <div className="section-head" style={{ marginBottom: 0 }}>
              <div>
                <div style={{ fontWeight: 700, color: '#593F10' }}>
                  สิทธิ์เชื่อมต่อ Google Sheets หมดอายุชั่วคราว (ครบ 1 ชม.)
                </div>
                <div className="muted">
                  ระบบยังคงล็อกอินค้างไว้ให้โดยไม่ออกจากระบบ กดปุ่มด้านขวาเพื่อต่ออายุสิทธิ์ Google Sheets ต่อได้ทันที
                </div>
              </div>
              <button
                type="button"
                className="v4-btn"
                onClick={handleRenewGoogleAuth}
                disabled={reauthing}
              >
                {reauthing ? 'กำลังต่ออายุสิทธิ์...' : 'ต่ออายุสิทธิ์ Google Sheets'}
              </button>
            </div>
          </div>
        )}

        {loadingData && !shopData ? (
          <div className="panel">
            <div className="empty">กำลังโหลดข้อมูลทั้งหมดจาก Google Sheets...</div>
          </div>
        ) : loadError && !shopData ? (
          <div className="panel">
            <div className="notice bad">{loadError}</div>
            <div className="flex flex-wrap gap-2 mt-3">
              {needsGoogleReauth ? (
                <button
                  type="button"
                  className="v4-btn"
                  onClick={handleRenewGoogleAuth}
                  disabled={reauthing}
                >
                  {reauthing ? 'กำลังต่ออายุสิทธิ์...' : 'ต่ออายุสิทธิ์ Google Sheets'}
                </button>
              ) : (
                <button type="button" className="v4-btn" onClick={fetchShopData}>
                  ลองโหลดใหม่อีกครั้ง
                </button>
              )}
              <button
                type="button"
                className="v4-btn secondary"
                onClick={() => handleLogout()}
              >
                ออกจากระบบ
              </button>
            </div>
          </div>
        ) : shopData ? (
          <>
            {activeMenu === 'dashboard' && (
              <DashboardView
                data={shopData}
                onNavigate={(target, productId) => selectMenu(target, productId)}
                onOpenBillModal={(loadId) => setBillModalState({ loadId })}
                onGoCollectGroup={(billNo, billDate) => {
                  setPrefillCollectBill({ billNo, billDate });
                  selectMenu('collections');
                }}
              />
            )}
            {activeMenu === 'stock' && (
              <StockBalanceView
                data={shopData}
                onNavigate={(target, productId) => selectMenu(target, productId)}
              />
            )}
            {activeMenu === 'purchases' && (
              <PurchasesView
                data={shopData}
                onNavigate={(target) => selectMenu(target)}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'loads' && (
              <LoadsView
                data={shopData}
                preloadProductId={preloadProductForLoad}
                onClearPreloadProduct={() => setPreloadProductForLoad('')}
                onNavigate={(target) => selectMenu(target)}
                onOpenBillModal={(loadId) => setBillModalState({ loadId })}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'billing' && (
              <BillingView
                data={shopData}
                onNavigate={(target) => selectMenu(target)}
                onOpenBillModal={(loadId, editBill) => setBillModalState({ loadId, editBill })}
                onGoCollect={(billNo, billDate) => {
                  setPrefillCollectBill({ billNo, billDate });
                  selectMenu('collections');
                }}
                onEditLegacyBill={(billId) => {
                  setEditingLegacyBillId(billId);
                  selectMenu('collections');
                }}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'billTx' && (
              <BillTxView
                data={shopData}
                onNavigate={(target) => selectMenu(target)}
                onOpenBillModal={(loadId, editBill) => setBillModalState({ loadId, editBill })}
                onGoCollect={(billNo, billDate) => {
                  setPrefillCollectBill({ billNo, billDate });
                  selectMenu('collections');
                }}
                onEditLegacyBill={(billId) => {
                  setEditingLegacyBillId(billId);
                  selectMenu('collections');
                }}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'collections' && (
              <CollectionsView
                data={shopData}
                prefillBill={prefillCollectBill}
                editingLegacyBillId={editingLegacyBillId}
                onClearPrefill={() => setPrefillCollectBill(null)}
                onClearEditingLegacyBill={() => setEditingLegacyBillId(null)}
                onNavigate={(target) => selectMenu(target)}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'expenses' && (
              <ExpensesView
                data={shopData}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'claims' && (
              <ClaimsView
                data={shopData}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'reports' && <StockReportView data={shopData} />}
            {activeMenu === 'sales' && <SalesProfitReportView data={shopData} />}
            {activeMenu === 'settings' && (
              <SettingsView
                data={shopData}
                currentEmail={authState.email}
                onSwitchGmail={() => handleLogout()}
                onRefresh={fetchShopData}
                notify={notify}
              />
            )}
            {activeMenu === 'storage' && (
              <DataManagementView
                data={shopData}
                onRefresh={fetchShopData}
                onGoBackup={() => selectMenu('backup')}
                notify={notify}
              />
            )}
            {activeMenu === 'backup' && (
              <BackupRestoreView
                data={shopData}
                onRefresh={fetchShopData}
                onGoStorage={() => selectMenu('storage')}
                notify={notify}
              />
            )}
          </>
        ) : null}

        <div className="footer-note no-print">
          บันทึกและอ่านข้อมูลออนไลน์ 100% บน Google Sheets ของบัญชี{' '}
          {authState.username ? `${authState.username} (${authState.email})` : authState.email} (ไม่พักข้อมูลไว้ที่เครื่อง) · ควรสำรอง JSON เป็นประจำ · เช็คสถานะแท็บได้ที่ จัดการข้อมูล
        </div>
      </main>

      {shopData && billModalState && (
        <BillModal
          data={shopData}
          loadId={billModalState.loadId}
          editBill={billModalState.editBill || null}
          onClose={() => setBillModalState(null)}
          onSaved={async () => {
            setBillModalState(null);
            await fetchShopData();
          }}
          notify={notify}
        />
      )}

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))}
      />
      </div>
    </div>
  );
}
