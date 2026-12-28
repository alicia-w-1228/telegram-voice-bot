import { AlertTriangle, Lock, RefreshCw, ShieldAlert } from 'lucide-react';

export interface SecurityViolationItem {
  id: string;
  phase: 'startup' | 'runtime';
  title: string;
  reason: string;
  remediation: string;
}

export interface SecurityGateStatus {
  passed: boolean;
  startupPassed: boolean;
  checkedAt: string;
  violations: SecurityViolationItem[];
}

interface SecurityGatePanelProps {
  status: SecurityGateStatus;
  checking: boolean;
  onRecheck: () => void;
}

export function SecurityGatePanel({
  status,
  checking,
  onRecheck,
}: SecurityGatePanelProps) {
  return (
    <section
      role="alert"
      aria-live="assertive"
      className="max-w-3xl mx-auto bg-white border-2 border-[#991B1B]/30 rounded-2xl p-6 sm:p-8 shadow-sm space-y-6"
    >
      <div className="flex items-start gap-4">
        <div className="w-12 h-12 rounded-xl bg-[#991B1B]/10 text-[#991B1B] flex items-center justify-center shrink-0">
          <ShieldAlert className="w-6 h-6" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#991B1B]">
            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            <span>後端強制安全閘門（Fail-Closed）</span>
          </div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-slate-900">
            必要安全驗證未完成，系統已禁止繼續操作
          </h1>
          <p className="text-sm text-slate-600">
            後端伺服器偵測到以下必要安全設定尚未通過，已自動封鎖所有 AI 對話、語音上傳與即時通話端點（HTTP 403）。請依指示修正並重啟伺服器後再重新驗證。
          </p>
        </div>
      </div>

      <div className="space-y-3">
        {status.violations.map((v) => (
          <div
            key={v.id}
            className="rounded-xl border border-red-200 bg-red-50/70 p-4 space-y-1.5"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-red-900">
              <AlertTriangle className="w-4 h-4 shrink-0 text-[#991B1B]" aria-hidden="true" />
              <span>{v.title}</span>
              <code className="ml-auto text-[11px] font-mono px-1.5 py-0.5 rounded bg-red-100 text-red-800">
                {v.id}
              </code>
            </div>
            <p className="text-sm text-red-800">{v.reason}</p>
            <p className="text-xs font-medium text-slate-800 bg-white/90 border border-red-200/80 rounded-lg px-3 py-2">
              修正方式：{v.remediation}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
        <span className="text-xs text-slate-500">
          上次後端檢查時間：{new Date(status.checkedAt).toLocaleTimeString()}
        </span>
        <button
          type="button"
          onClick={onRecheck}
          disabled={checking}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#14532D] hover:bg-[#166534] text-white text-sm font-semibold transition-colors cursor-pointer disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
          {checking ? '重新驗證中…' : '我已修正，重新驗證安全狀態'}
        </button>
      </div>
    </section>
  );
}
