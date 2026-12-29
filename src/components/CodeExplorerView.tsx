import { useState } from "react";
import JSZip from "jszip";
import { Check, Copy, Download, FileCode2, FolderArchive } from "lucide-react";
import { PYTHON_FASTAPI_FILES, type CodeFileEntry } from "../data/pythonCodebase";
import { N8N_WORKFLOW_FILES } from "../data/n8nWorkflows";

type StackFilter = "python" | "n8n";

interface CodeExplorerViewProps {
  embedded?: boolean;
}

export function CodeExplorerView({ embedded = false }: CodeExplorerViewProps) {
  const [stack, setStack] = useState<StackFilter>("python");
  const files: CodeFileEntry[] = stack === "python" ? PYTHON_FASTAPI_FILES : N8N_WORKFLOW_FILES;
  const [selectedPath, setSelectedPath] = useState<string>(PYTHON_FASTAPI_FILES[0].path);
  const [copied, setCopied] = useState(false);
  const [zipping, setZipping] = useState(false);

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0];

  const handleSwitchStack = (next: StackFilter) => {
    setStack(next);
    const nextList = next === "python" ? PYTHON_FASTAPI_FILES : N8N_WORKFLOW_FILES;
    setSelectedPath(nextList[0].path);
    setCopied(false);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleDownloadSingle = () => {
    const blob = new Blob([activeFile.content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = activeFile.path.split("/").pop() || "code.txt";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadZip = async () => {
    setZipping(true);
    try {
      const zip = new JSZip();
      for (const f of PYTHON_FASTAPI_FILES) {
        zip.file(f.path, f.content);
      }
      for (const f of N8N_WORKFLOW_FILES) {
        zip.file(f.path, f.content);
      }
      zip.file(
        "README.md",
        `# PropFlow Real Estate Automation Package\n\n## 1. Python (FastAPI) 실행 방법\n1. \`.env.example\`을 \`.env\`로 복사하고 각 API 키를 입력합니다.\n2. \`docker compose up -d --build\` 또는 \`pip install -r requirements.txt && uvicorn app.main:app --port 8000\`을 실행합니다.\n3. 매일 08:00 KST에 파이프라인 1이 자동 실행되며, \`POST /api/v1/pipeline2/listings\` 또는 \`POST /webhooks/telegram\`으로 매물 쇼츠 파이프라인이 동작합니다.\n\n## 2. n8n 워크플로우 가져오기\n- n8n 대시보드에서 \`n8n/pipeline1_daily_real_estate_blog.json\` 및 \`n8n/pipeline2_property_shorts_sns.json\` 파일을 Import하세요.\n`
      );

      const blob = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "propflow-real-estate-automation.zip";
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setZipping(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div
        className={`flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between ${
          embedded ? "pb-2" : "border-b border-slate-200 pb-6"
        }`}
      >
        {embedded ? (
          <div className="space-y-1">
            <h2 className="text-base font-bold text-slate-900">
              Python(FastAPI) &amp; n8n 실행 코드 패키지
            </h2>
            <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
              FastAPI {PYTHON_FASTAPI_FILES.length}개 파일과 n8n 워크플로우 JSON {N8N_WORKFLOW_FILES.length}개 파일을 즉시 복사하거나 ZIP으로 내려받을 수 있습니다.
            </p>
          </div>
        ) : (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-slate-500">
              프로덕션 실행 코드 패키지 · FastAPI {PYTHON_FASTAPI_FILES.length}개 파일 + n8n JSON {N8N_WORKFLOW_FILES.length}개 파일
            </p>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Python(FastAPI) &amp; n8n 실행 코드
            </h1>
            <p className="text-sm text-slate-600 max-w-2xl leading-relaxed">
              Gemini Google Search 실시간 뉴스 수집, 국토부 건축물대장·실거래가 매핑, 주소 오입력 재요청,
              자체 FFmpeg 렌더링, HITL 승인 콜백 및 로컬 아카이브·Telegram·Instagram·YouTube 배포 코드를 즉시 복사하거나 ZIP으로 내려받을 수 있습니다.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => handleSwitchStack("python")}
              className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                stack === "python"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              Python FastAPI ({PYTHON_FASTAPI_FILES.length})
            </button>
            <button
              type="button"
              onClick={() => handleSwitchStack("n8n")}
              className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                stack === "n8n"
                  ? "bg-white text-slate-900 shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              n8n 워크플로우 JSON ({N8N_WORKFLOW_FILES.length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleDownloadZip}
            disabled={zipping}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FolderArchive className="w-4 h-4 shrink-0" />
            {zipping ? "압축 생성 중..." : "전체 패키지 ZIP 다운로드"}
          </button>
        </div>
      </div>

      {/* Explorer Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 border border-slate-200 rounded-lg bg-white overflow-hidden">
        {/* Left File Tree */}
        <div className="lg:col-span-4 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-50/60 flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">
            {stack === "python" ? "FastAPI 프로젝트 구조" : "n8n Import용 워크플로우"}
          </div>
          <div className="divide-y divide-slate-100 overflow-y-auto max-h-[640px]">
            {files.map((file) => {
              const selected = file.path === activeFile.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => {
                    setSelectedPath(file.path);
                    setCopied(false);
                  }}
                  className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                    selected ? "bg-blue-50/70" : "hover:bg-white"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <FileCode2
                      className={`w-4 h-4 shrink-0 ${
                        selected ? "text-blue-700" : "text-slate-400"
                      }`}
                    />
                    <span
                      className={`font-mono text-xs font-semibold truncate ${
                        selected ? "text-blue-900" : "text-slate-800"
                      }`}
                    >
                      {file.path}
                    </span>
                  </div>
                  <p className="mt-1 pl-6 text-xs text-slate-500 leading-relaxed">
                    {file.summary}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right Code Viewer */}
        <div className="lg:col-span-8 flex flex-col bg-slate-950 min-w-0">
          <div className="px-5 py-3 border-b border-slate-800 flex items-center justify-between gap-4 bg-slate-900">
            <div className="min-w-0">
              <div className="font-mono text-xs font-semibold text-slate-100 truncate">
                {activeFile.path}
              </div>
              <div className="text-xs text-slate-400 truncate mt-0.5">
                {activeFile.summary}
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    복사됨
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    코드 복사
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleDownloadSingle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                파일 저장
              </button>
            </div>
          </div>

          <pre className="p-5 text-xs leading-relaxed font-mono text-slate-100 overflow-auto max-h-[640px] code-scroll">
            <code>{activeFile.content}</code>
          </pre>
        </div>
      </div>
    </div>
  );
}
