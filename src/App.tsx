import { useEffect, useState } from "react";
import {
  Film,
  Menu,
  Newspaper,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { Pipeline1Simulator } from "./components/Pipeline1Simulator";
import { Pipeline2Simulator } from "./components/Pipeline2Simulator";
import {
  PropertySearchView,
  type SelectedPropertyForShorts,
} from "./components/PropertySearchView";
import {
  AdminConsoleView,
  type AdminAuditEntry,
  type AdminTabId,
} from "./components/AdminConsoleView";
import type { PipelineId } from "./data/architectureData";

type SectionId = "pipeline1" | "search" | "pipeline2" | "admin";

const WORKSPACE_NAV_ITEMS: Array<{
  id: Exclude<SectionId, "admin">;
  label: string;
  breadcrumb: string;
  Icon: typeof Newspaper;
}> = [
  {
    id: "pipeline1",
    label: "뉴스 블로그",
    breadcrumb: "뉴스 블로그",
    Icon: Newspaper,
  },
  {
    id: "search",
    label: "매물 검색",
    breadcrumb: "매물 검색",
    Icon: Search,
  },
  {
    id: "pipeline2",
    label: "매물 쇼츠",
    breadcrumb: "매물 쇼츠",
    Icon: Film,
  },
];

const ADMIN_TAB_LABELS: Record<AdminTabId, string> = {
  architecture: "아키텍처 블루프린트",
  code: "Python · n8n 실행 코드",
  governance: "API 키 · 예외 · 승인 정책",
};

const AUDIT_STORAGE_KEY = "propflow_hitl_audit_v1";

function readInitialRoute(): { section: SectionId; adminTab: AdminTabId } {
  if (typeof window === "undefined") {
    return { section: "pipeline1", adminTab: "architecture" };
  }
  const path = window.location.pathname.toLowerCase();
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  const tabParam = params.get("tab");

  const resolvedTab: AdminTabId =
    tabParam === "code" || tabParam === "governance" || tabParam === "architecture"
      ? tabParam
      : hash.includes("code")
      ? "code"
      : hash.includes("governance")
      ? "governance"
      : "architecture";

  if (path === "/admin" || path.startsWith("/admin/") || hash.startsWith("#/admin")) {
    return { section: "admin", adminTab: resolvedTab };
  }
  return { section: "pipeline1", adminTab: "architecture" };
}

export default function App() {
  const initial = readInitialRoute();
  const [activeSection, setActiveSection] = useState<SectionId>(initial.section);
  const [adminTab, setAdminTab] = useState<AdminTabId>(initial.adminTab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedPropertyForShorts, setSelectedPropertyForShorts] =
    useState<SelectedPropertyForShorts | null>(null);
  const [auditLog, setAuditLog] = useState<AdminAuditEntry[]>(() => {
    try {
      const raw = localStorage.getItem(AUDIT_STORAGE_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(auditLog.slice(0, 8)));
    } catch {
      // Ignore storage quota errors
    }
  }, [auditLog]);

  useEffect(() => {
    const handlePopState = () => {
      const next = readInitialRoute();
      setActiveSection(next.section);
      setAdminTab(next.adminTab);
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  const syncUrl = (nextSection: SectionId, nextAdminTab: AdminTabId) => {
    try {
      if (nextSection === "admin") {
        const target =
          nextAdminTab === "architecture" ? "/admin" : `/admin?tab=${nextAdminTab}`;
        if (window.location.pathname + window.location.search !== target) {
          window.history.pushState(null, "", target);
        }
      } else if (window.location.pathname !== "/") {
        window.history.pushState(null, "", "/");
      }
    } catch {
      // Ignore history errors in restricted frames
    }
  };

  const handleRecordAudit = (entry: Omit<AdminAuditEntry, "id">) => {
    setAuditLog((prev) => [{ ...entry, id: `audit-${Date.now()}` }, ...prev].slice(0, 8));
  };

  const handleSelectNav = (id: SectionId, nextTab: AdminTabId = adminTab) => {
    setActiveSection(id);
    if (id === "admin") {
      setAdminTab(nextTab);
    }
    setMobileMenuOpen(false);
    syncUrl(id, nextTab);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleAdminTabChange = (tab: AdminTabId) => {
    setAdminTab(tab);
    syncUrl("admin", tab);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleJumpToSimulator = (pipeline: PipelineId) => {
    handleSelectNav(pipeline === "pipeline1" ? "pipeline1" : "pipeline2");
  };

  const handleSendToShorts = (payload: Omit<SelectedPropertyForShorts, "token">) => {
    setSelectedPropertyForShorts({ ...payload, token: Date.now() });
    handleSelectNav("pipeline2");
  };

  const breadcrumbText =
    activeSection === "admin"
      ? `관리자 페이지 / ${ADMIN_TAB_LABELS[adminTab]}`
      : WORKSPACE_NAV_ITEMS.find((i) => i.id === activeSection)?.breadcrumb ??
        WORKSPACE_NAV_ITEMS[0].breadcrumb;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar (260px) */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center border-b border-slate-200">
          <button
            type="button"
            onClick={() => handleSelectNav("pipeline1")}
            className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap cursor-pointer"
          >
            PropFlow Studio
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="주 메뉴">
          {WORKSPACE_NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = activeSection === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectNav(id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? "bg-blue-50 text-blue-800"
                    : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    active ? "text-blue-700" : "text-slate-400"
                  }`}
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>

        {/* Recent HITL Approval Audit Mini Log */}
        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-700">최근 HITL 승인 이력</span>
            {auditLog.length > 0 && (
              <button
                type="button"
                onClick={() => setAuditLog([])}
                className="text-[11px] text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                초기화
              </button>
            )}
          </div>
          {auditLog.length === 0 ? (
            <p className="text-[11px] text-slate-400 leading-relaxed">
              시뮬레이터에서 승인 또는 반려를 실행하면 이력이 기록됩니다.
            </p>
          ) : (
            <div className="space-y-2 max-h-36 overflow-y-auto">
              {auditLog.slice(0, 3).map((item) => (
                <div key={item.id} className="text-[11px] space-y-0.5">
                  <div className="font-medium text-slate-800 truncate">{item.title}</div>
                  <div className="text-slate-500 flex items-center justify-between gap-2">
                    <span className="truncate">{item.decision}</span>
                    <span className="font-mono tabular-nums shrink-0">{item.timestamp}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-72 max-w-[82vw] bg-white h-full border-r border-slate-200 flex flex-col z-10">
            <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold text-slate-900">PropFlow Studio</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900 cursor-pointer"
                aria-label="메뉴 닫기"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {WORKSPACE_NAV_ITEMS.map(({ id, label, Icon }) => {
                const active = activeSection === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleSelectNav(id)}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                      active
                        ? "bg-blue-50 text-blue-800"
                        : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Contextual Top Bar */}
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 cursor-pointer"
              aria-label="메뉴 열기"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
              <span className="hidden sm:inline whitespace-nowrap">PropFlow Studio</span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">
                {breadcrumbText}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              handleSelectNav(activeSection === "admin" ? "pipeline1" : "admin")
            }
            aria-label={activeSection === "admin" ? "시뮬레이터로 돌아가기" : "관리자 페이지"}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {activeSection === "admin" ? (
              <span>시뮬레이터로 돌아가기</span>
            ) : (
              <>
                <ShieldCheck className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                <span>관리자</span>
              </>
            )}
          </button>
        </header>

        <main className="flex-1 px-4 sm:px-8 py-7 max-w-[1280px] w-full mx-auto">
          {activeSection === "pipeline1" && (
            <Pipeline1Simulator onRecordAudit={handleRecordAudit} />
          )}
          {activeSection === "search" && (
            <PropertySearchView onSendToShorts={handleSendToShorts} />
          )}
          {activeSection === "pipeline2" && (
            <Pipeline2Simulator
              onRecordAudit={handleRecordAudit}
              initialPropertyFromSearch={selectedPropertyForShorts}
            />
          )}
          {activeSection === "admin" && (
            <AdminConsoleView
              activeTab={adminTab}
              onTabChange={handleAdminTabChange}
              onJumpToSimulator={handleJumpToSimulator}
              auditLog={auditLog}
              onClearAudit={() => setAuditLog([])}
            />
          )}
        </main>
      </div>
    </div>
  );
}
