import React, { useState } from 'react';
import { ShieldCheck, Sprout, AlertCircle, Mail } from 'lucide-react';
import type { ShopUserRole } from '../types/shop';
import { googleSignIn, signOutGoogle } from '../services/googleAuth';
import { api, setSessionToken } from '../services/apiClient';
import { DEFAULT_CONNECT_EMAIL, DEFAULT_SPREADSHEET_ID } from '../config/spreadsheetConfig';

interface LoginScreenProps {
  onAuthenticated: (info: {
    email: string;
    name?: string;
    username?: string;
    role?: ShopUserRole;
    authMethod?: 'google' | 'password';
    expiresAt: number;
    createdNewSpreadsheet: boolean;
  }) => void;
}

export const LoginScreen: React.FC<LoginScreenProps> = ({ onAuthenticated }) => {
  const [connectEmailHint, setConnectEmailHint] = useState(DEFAULT_CONNECT_EMAIL);
  const [customSheetOpen, setCustomSheetOpen] = useState(false);
  const [customSpreadsheetId, setCustomSpreadsheetId] = useState(DEFAULT_SPREADSHEET_ID);
  const [confirmCustomSheet, setConfirmCustomSheet] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeTargetId = customSpreadsheetId.trim() || DEFAULT_SPREADSHEET_ID;

  const handleGoogleLogin = async () => {
    setError(null);
    const trimmedSheetId = customSheetOpen ? customSpreadsheetId.trim() : DEFAULT_SPREADSHEET_ID;
    if (trimmedSheetId && customSheetOpen && !confirmCustomSheet) {
      setError('กรุณาติ๊กยืนยันการเชื่อมต่อและสร้างแท็บข้อมูลที่ขาดหายใน Spreadsheet ID ที่ระบุ');
      return;
    }
    setBusy(true);
    try {
      const { idToken, accessToken } = await googleSignIn(connectEmailHint);
      const res = await api.loginWithGoogle(
        idToken,
        trimmedSheetId || DEFAULT_SPREADSHEET_ID,
        accessToken
      );
      setSessionToken(res.sessionToken);
      onAuthenticated({
        email: res.email,
        name: res.name,
        username: res.username,
        role: res.role || 'owner',
        authMethod: 'google',
        expiresAt: res.expiresAt,
        createdNewSpreadsheet: Boolean(res.createdNewSpreadsheet),
      });
    } catch (err: unknown) {
      const msg = (err as Error).message || 'เข้าสู่ระบบด้วยอีเมล Gmail ไม่สำเร็จ';
      setError(msg);
      try {
        await signOutGoogle();
      } catch {
        // ignore
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F3EFEA] flex flex-col justify-center items-center p-4 sm:p-6">
      <div className="w-full max-w-md bg-white border border-[#ECE7E1] rounded-[26px] shadow-[0_24px_60px_rgba(59,48,72,0.11)] overflow-hidden">
        <div className="bg-[#4B4256] text-white px-7 py-6">
          <div className="flex items-center gap-3.5">
            <div
              className="w-11 h-11 rounded-full flex items-center justify-center shrink-0 text-[#241F2B] border-2 border-white/25 shadow-md"
              style={{ background: 'linear-gradient(135deg, #FBC756 0%, #EF7976 100%)' }}
            >
              <Sprout className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold tracking-tight text-white">หอม &amp; กระเทียม</h1>
              <p className="text-xs text-[#DFD8E6] mt-0.5">
                ระบบจัดการร้านค้า · เชื่อมต่อ Google Sheets
              </p>
            </div>
          </div>
        </div>

        <div className="p-7 space-y-5">
          {error && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-[#FDECEB] border border-[#F5C9C6] text-[#C0392B] text-sm">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-4">
            <div className="space-y-2.5">
              <h2 className="text-base font-bold text-[#241F2B]">
                เข้าสู่ระบบด้วยอีเมล Gmail
              </h2>
              <p className="text-sm text-[#766E80] leading-relaxed">
                เข้าสู่ระบบด้วยบัญชี Gmail เพื่อดึงข้อมูลและบันทึกลงใน Google Sheets ออนไลน์โดยตรง
                (ไม่จำกัดเฉพาะอีเมลเจ้าของร้าน)
              </p>

              <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#ECE7E1] space-y-1.5">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#4B4256]">
                  <Mail className="w-3.5 h-3.5" />
                  <span>บัญชี Gmail ที่ต้องการเชื่อมต่อ</span>
                </label>
                <input
                  type="email"
                  value={connectEmailHint}
                  onChange={(e) => setConnectEmailHint(e.target.value)}
                  placeholder="ระบุอีเมล Gmail (หรือปล่อยว่างเพื่อเลือกในหน้าต่าง Google)"
                  className="w-full px-3 py-2 text-xs font-mono border border-[#DFD8CF] rounded-lg bg-white text-[#241F2B] focus:outline-none focus:border-[#4B4256]"
                />
              </div>

              <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#ECE7E1] text-xs text-[#493F52] space-y-1">
                <div className="font-semibold text-[#4B4256]">ฐานข้อมูล Google Sheets ที่เชื่อมต่อ:</div>
                <div className="font-mono break-all text-[11px] text-[#766E80]">{activeTargetId}</div>
              </div>
              <div className="p-3.5 rounded-xl bg-[#FFF6DF] border border-[#F5DC93] text-xs text-[#593F10] leading-relaxed">
                <strong>สำคัญ:</strong> เมื่อหน้าต่าง Google แสดงรายการขอสิทธิ์ กรุณา{' '}
                <strong>ติ๊กถูก (✓) อนุญาตทั้ง Google Sheets และ Google Drive</strong>{' '}
                ให้ครบทุกช่องก่อนกด &quot;ดำเนินการต่อ&quot;
              </div>
            </div>

            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={busy}
              className="gsi-material-button"
            >
              <div className="gsi-material-button-state" />
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <svg
                    version="1.1"
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 48 48"
                    style={{ display: 'block' }}
                  >
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                    <path fill="none" d="M0 0h48v48H0z" />
                  </svg>
                </div>
                <span className="gsi-material-button-contents">
                  {busy ? 'กำลังเข้าสู่ระบบด้วยอีเมล Gmail...' : 'Sign in with Google'}
                </span>
              </div>
            </button>

            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setCustomSheetOpen((v) => !v)}
                className="text-xs font-semibold text-[#4B4256] hover:text-[#EF7976] transition-colors"
              >
                {customSheetOpen
                  ? 'ซ่อนช่องเปลี่ยน Spreadsheet ID'
                  : 'เปลี่ยน Spreadsheet ID อื่น'}
              </button>

              {customSheetOpen && (
                <div className="p-3.5 rounded-xl bg-[#FAF8F5] border border-[#ECE7E1] space-y-2.5">
                  <label className="block text-xs font-medium text-[#493F52]">
                    Spreadsheet ID หรือ URL ของ Google Sheets
                  </label>
                  <input
                    type="text"
                    value={customSpreadsheetId}
                    onChange={(e) => {
                      setCustomSpreadsheetId(e.target.value);
                      setConfirmCustomSheet(true);
                    }}
                    placeholder={DEFAULT_SPREADSHEET_ID}
                    className="w-full px-3 py-2 text-xs font-mono border border-[#DFD8CF] rounded-lg bg-white text-[#241F2B] focus:outline-none focus:border-[#4B4256]"
                  />
                  {customSpreadsheetId.trim() && (
                    <label className="flex items-start gap-2 text-xs text-[#493F52] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={confirmCustomSheet}
                        onChange={(e) => setConfirmCustomSheet(e.target.checked)}
                        className="mt-0.5 accent-[#4B4256]"
                      />
                      <span>
                        ยืนยันให้ระบบเชื่อมต่อสเปรดชีตนี้ และเพิ่มแท็บข้อมูลที่ยังไม่มี
                        (ระบบจะไม่ลบข้อมูลเดิมที่มีอยู่)
                      </span>
                    </label>
                  )}
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-[#ECE7E1] flex items-center gap-2 text-xs text-[#766E80]">
              <ShieldCheck className="w-4 h-4 text-[#4B4256] shrink-0" />
              <span>เข้าสู่ระบบด้วยบัญชี Gmail ใดก็ได้ที่มีสิทธิ์ใช้งาน Google Sheets นี้</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
