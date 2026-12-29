import { FormEvent, useEffect, useState } from 'react';
import { KeyRound, ShieldAlert } from 'lucide-react';
import {
  API_AUTH_REQUIRED_EVENT,
  API_SERVER_TOKEN_UNCONFIGURED_EVENT,
  setApiToken,
} from '../services/apiAuth';

type PromptMode = 'closed' | 'token_required' | 'server_unconfigured';

/**
 * 處理兩種遠端驗證狀態：
 * 1) `token_required`（HTTP 401）：伺服器已設定 `WEB_API_TOKEN`，需要使用者輸入同一組自訂管理密碼。
 * 2) `server_unconfigured`（HTTP 403）：伺服器尚未設定 `WEB_API_TOKEN`（fail-closed Security Gate），
 *    顯示「如何到雲端 Secrets 或 .env 新增 WEB_API_TOKEN」的操作步驟，而不是無效的密碼輸入框。
 */
export function ApiTokenPrompt() {
  const [mode, setMode] = useState<PromptMode>('closed');
  const [value, setValue] = useState('');

  useEffect(() => {
    const showTokenPrompt = () => {
      setMode('token_required');
    };
    const showServerUnconfigured = () => {
      setMode((prev) => (prev === 'token_required' ? prev : 'server_unconfigured'));
    };
    window.addEventListener(API_AUTH_REQUIRED_EVENT, showTokenPrompt);
    window.addEventListener(API_SERVER_TOKEN_UNCONFIGURED_EVENT, showServerUnconfigured);
    return () => {
      window.removeEventListener(API_AUTH_REQUIRED_EVENT, showTokenPrompt);
      window.removeEventListener(API_SERVER_TOKEN_UNCONFIGURED_EVENT, showServerUnconfigured);
    };
  }, []);

  if (mode === 'closed') return null;

  if (mode === 'server_unconfigured') {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="api-token-unconfigured-title"
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[2px]"
      >
        <div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl border border-amber-200 space-y-4">
          <div className="flex items-center gap-2.5">
            <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0" aria-hidden="true" />
            <h2 id="api-token-unconfigured-title" className="text-base font-semibold text-slate-900">
              伺服器尚未設定 WEB_API_TOKEN（安全閘門已鎖定）
            </h2>
          </div>
          <p className="text-sm text-slate-600 leading-relaxed">
            為防止未授權存取，非本機／雲端環境在未設定{' '}
            <code className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">WEB_API_TOKEN</code>{' '}
            前會鎖定所有 API（HTTP 403）。這<strong>不是</strong> Telegram Bot Token 或 Gemini API
            Key，而是您<strong>自行產生的 32+ 字元隨機管理密碼</strong>：
          </p>
          <ol className="list-decimal list-inside text-sm text-slate-700 space-y-2 bg-slate-50 border border-slate-200 rounded-lg p-3.5">
            <li>
              在終端機產生一組隨機密碼：
              <code className="block mt-1 font-mono text-xs bg-white border border-slate-200 rounded px-2 py-1 text-slate-800 select-all">
                openssl rand -hex 32
              </code>
            </li>
            <li>
              到 <strong>AI Studio / Cloud Run Secrets（環境變數）</strong> 或本機{' '}
              <code className="font-mono text-xs">.env</code> 新增{' '}
              <code className="font-mono text-xs">WEB_API_TOKEN</code>（雲端部署不需要編輯{' '}
              <code className="font-mono text-xs">.env</code> 檔），同時確認已設定非{' '}
              <code className="font-mono text-xs">123456</code> 的{' '}
              <code className="font-mono text-xs">ALLOWED_USER_IDS</code>。
            </li>
            <li>重新啟動／重新部署服務後，點擊下方按鈕重新載入頁面並輸入同一組密碼。</li>
          </ol>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setMode('closed');
              }}
              className="px-3 py-1.5 text-sm rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              先查看畫面
            </button>
            <button
              type="button"
              onClick={() => {
                window.location.reload();
              }}
              className="px-3 py-1.5 text-sm rounded-md bg-amber-600 text-white hover:bg-amber-700 cursor-pointer"
            >
              重新檢查並載入
            </button>
          </div>
        </div>
      </div>
    );
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    setApiToken(value);
    window.location.reload();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-token-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[2px]"
    >
      <form
        onSubmit={submit}
        className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl border border-slate-200 space-y-4"
      >
        <div className="flex items-center gap-2.5">
          <KeyRound className="w-5 h-5 text-blue-600" aria-hidden="true" />
          <h2 id="api-token-title" className="text-base font-semibold text-slate-900">
            需要 API Token（WEB_API_TOKEN）
          </h2>
        </div>
        <p className="text-sm text-slate-600 leading-relaxed">
          這個伺服器已啟用遠端驗證。請輸入您在伺服器 <strong>Secrets / 環境變數</strong> 或{' '}
          <code className="font-mono text-xs">.env</code> 中自行設定的{' '}
          <code className="font-mono text-xs">WEB_API_TOKEN</code>（可用{' '}
          <code className="font-mono text-xs">openssl rand -hex 32</code> 產生；這不是 Telegram 或
          Gemini 金鑰）。Token 只保存在這個分頁（關閉即清除）。
        </p>
        <input
          type="password"
          autoFocus
          autoComplete="off"
          placeholder="輸入伺服器設定的 WEB_API_TOKEN"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
          aria-label="WEB_API_TOKEN"
          className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setMode('closed');
            }}
            className="px-3 py-1.5 text-sm rounded-md border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            稍後
          </button>
          <button
            type="submit"
            className="px-3 py-1.5 text-sm rounded-md bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
          >
            儲存並重新載入
          </button>
        </div>
      </form>
    </div>
  );
}

