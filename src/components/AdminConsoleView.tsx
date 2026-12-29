import { Code2, KeyRound, Layers, Trash2 } from "lucide-react";
import { ArchitectureView } from "./ArchitectureView";
import { CodeExplorerView } from "./CodeExplorerView";
import { GovernanceView } from "./GovernanceView";
import type { PipelineId } from "../data/architectureData";

export type AdminTabId = "architecture" | "code" | "governance";

export interface AdminAuditEntry {
  id: string;
  pipeline: string;
  title: string;
  decision: string;
  timestamp: string;
}

interface AdminConsoleViewProps {
  activeTab: AdminTabId;
  onTabChange: (tab: AdminTabId) => void;
  onJumpToSimulator: (pipeline: PipelineId) => void;
  auditLog: AdminAuditEntry[];
  onClearAudit: () => void;
}

const ADMIN_TABS: Array<{
  id: AdminTabId;
  label: string;
  Icon: typeof Layers;
}> = [
  { id: "architecture", label: "아키텍처 블루프린트", Icon: Layers },
  { id: "code", label: "Python · n8n 실행 코드", Icon: Code2 },
  { id: "governance", label: "API 키 · 예외 · 승인 정책", Icon: KeyRound },
];

export function AdminConsoleView({
  activeTab,
  onTabChange,
  onJumpToSimulator,
  auditLog,
  onClearAudit,
}: AdminConsoleViewProps) {
  return (
    <div className="space-y-6">
      {/* Admin Page Header + Segmented Navigation */}
      <div className="border-b border-slate-200 pb-5 space-y-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-500">
              관리자 전용 페이지 · 직접 주소 <span className="font-mono text-slate-700">/admin</span>
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              시스템 아키텍처 &amp; 운영 관리 콘솔
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              전체 파이프라인 아키텍처 블루프린트, 자체 서버용 Python(FastAPI)·n8n 실행 코드,
              API 키 명세 및 예외·HITL 승인 정책을 한곳에서 관리합니다.
            </p>
          </div>

          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg self-start lg:self-auto shrink-0"
            role="tablist"
            aria-label="관리자 페이지 섹션"
          >
            {ADMIN_TABS.map(({ id, label, Icon }) => {
              const selected = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onTabChange(id)}
                  className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      selected ? "text-blue-700" : "text-slate-400"
                    }`}
                  />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Active Admin Section */}
      {activeTab === "architecture" && (
        <ArchitectureView
          embedded
          onJumpToSimulator={onJumpToSimulator}
          onJumpToCode={() => onTabChange("code")}
        />
      )}

      {activeTab === "code" && <CodeExplorerView embedded />}

      {activeTab === "governance" && (
        <div className="space-y-8">
          <GovernanceView embedded />

          {/* HITL Audit Log Management Table */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  04. 최근 HITL 승인·반려 감사 로그 ({auditLog.length}건)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  시뮬레이터에서 승인, 초안 보관, 반려를 실행한 최근 기록입니다.
                </p>
              </div>
              {auditLog.length > 0 && (
                <button
                  type="button"
                  onClick={onClearAudit}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  이력 초기화
                </button>
              )}
            </div>

            {auditLog.length === 0 ? (
              <div className="px-5 py-10 text-center space-y-3">
                <p className="text-xs text-slate-500">
                  아직 기록된 HITL 승인 또는 반려 이력이 없습니다.
                </p>
                <button
                  type="button"
                  onClick={() => onJumpToSimulator("pipeline1")}
                  className="inline-flex items-center px-4 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg cursor-pointer"
                >
                  파이프라인 1 시뮬레이터에서 첫 브리핑 생성하기
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="py-3 px-5 font-semibold whitespace-nowrap">시각</th>
                      <th className="py-3 px-5 font-semibold whitespace-nowrap">파이프라인</th>
                      <th className="py-3 px-5 font-semibold">콘텐츠 제목</th>
                      <th className="py-3 px-5 font-semibold whitespace-nowrap">승인 결정</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {auditLog.map((entry) => (
                      <tr key={entry.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-5 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                          {entry.timestamp}
                        </td>
                        <td className="py-3 px-5 font-medium text-slate-800 whitespace-nowrap">
                          {entry.pipeline}
                        </td>
                        <td className="py-3 px-5 font-medium text-slate-900">
                          {entry.title}
                        </td>
                        <td className="py-3 px-5 text-slate-700 whitespace-nowrap">
                          {entry.decision}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
