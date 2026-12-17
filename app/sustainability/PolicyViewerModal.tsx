"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ZoomIn, ZoomOut, Loader2 } from "lucide-react";

export interface PolicyItem {
    title: string;
    href: string;
}

interface PolicyViewerModalProps {
    policy: PolicyItem | null;
    onClose: () => void;
}

export default function PolicyViewerModal({ policy, onClose }: PolicyViewerModalProps) {
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [numPages, setNumPages] = useState<number>(0);
    const [scale, setScale] = useState<number>(1.15);
    const [loading, setLoading] = useState<boolean>(false);
    const [error, setError] = useState<string | null>(null);

    // Reset zoom when switching policies
    useEffect(() => {
        setScale(1.15);
        setNumPages(0);
        setError(null);
    }, [policy?.href]);

    // Lock body scroll & block Escape / Ctrl+S / Ctrl+P while modal is open
    useEffect(() => {
        if (!policy) return;

        const prevOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                onClose();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "s" || e.key.toLowerCase() === "p")) {
                e.preventDefault();
            }
        };

        window.addEventListener("keydown", handleKeyDown);
        return () => {
            document.body.style.overflow = prevOverflow;
            window.removeEventListener("keydown", handleKeyDown);
        };
    }, [policy, onClose]);

    // Render PDF pages lazily via IntersectionObserver so large reports open fast
    useEffect(() => {
        if (!policy) return;
        let cancelled = false;
        let loadingTask: { destroy: () => void } | null = null;
        let observer: IntersectionObserver | null = null;

        async function renderPdf() {
            if (!policy || !containerRef.current) return;
            setLoading(true);
            setError(null);
            containerRef.current.innerHTML = "";

            try {
                const pdfjsLib = await import("pdfjs-dist");
                pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

                const task = pdfjsLib.getDocument({ url: policy.href });
                loadingTask = task;
                const pdf = await task.promise;
                if (cancelled) return;

                setNumPages(pdf.numPages);
                const outputScale = Math.min(window.devicePixelRatio || 1, 2);

                const firstPage = await pdf.getPage(1);
                if (cancelled) return;
                const defaultViewport = firstPage.getViewport({ scale });

                const renderedPages = new Set<number>();
                let renderChain = Promise.resolve();

                const renderPageIntoWrapper = (pageNum: number, canvasSlot: HTMLDivElement) => {
                    if (cancelled || renderedPages.has(pageNum)) return;
                    renderedPages.add(pageNum);

                    renderChain = renderChain.then(async () => {
                        if (cancelled) return;
                        try {
                            const page = pageNum === 1 ? firstPage : await pdf.getPage(pageNum);
                            if (cancelled) return;

                            const viewport = page.getViewport({ scale });
                            const canvas = document.createElement("canvas");
                            const context = canvas.getContext("2d");
                            if (!context) return;

                            canvas.width = Math.floor(viewport.width * outputScale);
                            canvas.height = Math.floor(viewport.height * outputScale);
                            canvas.style.width = `${Math.floor(viewport.width)}px`;
                            canvas.style.height = `${Math.floor(viewport.height)}px`;
                            canvas.className = "block max-w-full h-auto";

                            const transform = outputScale !== 1 ? [outputScale, 0, 0, outputScale, 0, 0] : undefined;
                            await page.render({
                                canvasContext: context,
                                viewport,
                                transform,
                                canvas,
                            }).promise;

                            if (cancelled) return;
                            canvasSlot.style.minHeight = "";
                            canvasSlot.innerHTML = "";
                            canvasSlot.appendChild(canvas);
                        } catch (err) {
                            if (!cancelled) {
                                console.error(`Failed to render page ${pageNum}:`, err);
                            }
                        }
                    });
                };

                const pageSlots: { pageNum: number; wrapper: HTMLDivElement; slot: HTMLDivElement }[] = [];

                for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
                    const pageWrapper = document.createElement("div");
                    pageWrapper.className = "relative bg-white shadow-lg rounded-lg overflow-hidden border border-[#E2E8F0] mb-6 last:mb-0 max-w-full";
                    pageWrapper.style.width = `${Math.floor(defaultViewport.width)}px`;
                    pageWrapper.dataset.pageNum = String(pageNum);

                    const canvasSlot = document.createElement("div");
                    canvasSlot.className = "flex items-center justify-center bg-white text-xs text-[#94A3B8]";
                    canvasSlot.style.minHeight = `${Math.floor(defaultViewport.height)}px`;
                    canvasSlot.textContent = `Loading page ${pageNum}...`;

                    const pageBadge = document.createElement("div");
                    pageBadge.className = "text-xs font-medium text-[#64748B] bg-[#F8FAFC] border-t border-[#E2E8F0] px-4 py-1.5 text-right";
                    pageBadge.textContent = `Page ${pageNum} of ${pdf.numPages}`;

                    pageWrapper.appendChild(canvasSlot);
                    pageWrapper.appendChild(pageBadge);
                    containerRef.current?.appendChild(pageWrapper);
                    pageSlots.push({ pageNum, wrapper: pageWrapper, slot: canvasSlot });
                }

                // Render page 1 immediately and hide spinner once ready
                renderPageIntoWrapper(1, pageSlots[0].slot);
                await renderChain;
                if (!cancelled) {
                    setLoading(false);
                }

                if (pdf.numPages > 1) {
                    observer = new IntersectionObserver(
                        (entries) => {
                            for (const entry of entries) {
                                if (!entry.isIntersecting) continue;
                                const target = entry.target as HTMLDivElement;
                                const pageNum = Number(target.dataset.pageNum);
                                const match = pageSlots[pageNum - 1];
                                if (match) {
                                    renderPageIntoWrapper(pageNum, match.slot);
                                    observer?.unobserve(target);
                                }
                            }
                        },
                        {
                            root: scrollContainerRef.current,
                            rootMargin: "900px 0px",
                        }
                    );

                    for (let i = 1; i < pageSlots.length; i++) {
                        observer.observe(pageSlots[i].wrapper);
                    }
                }
            } catch (err) {
                if (!cancelled) {
                    console.error("Failed to render policy PDF:", err);
                    setError("Unable to load this document. Please try again.");
                    setLoading(false);
                }
            }
        }

        renderPdf();

        return () => {
            cancelled = true;
            observer?.disconnect();
            if (loadingTask) {
                try {
                    loadingTask.destroy();
                } catch {
                    // ignore cleanup errors
                }
            }
        };
    }, [policy, scale]);

    if (!policy || typeof document === "undefined") return null;

    return createPortal(
        <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6 select-none"
            onContextMenu={(e) => e.preventDefault()}
            onClick={onClose}
            role="dialog"
            aria-modal="true"
            aria-label={policy.title}
        >
            <div
                className="relative flex flex-col w-full max-w-5xl h-[90vh] bg-[#F1F5F9] rounded-2xl shadow-2xl overflow-hidden border border-white/20"
                onClick={(e) => e.stopPropagation()}
            >
                {/* Header */}
                <div className="flex items-center justify-between gap-4 px-5 py-4 bg-white border-b border-[#E2E8F0] shrink-0">
                    <div className="min-w-0">
                        <h3 className="text-base sm:text-lg font-bold text-[#1E3A8A] truncate">
                            {policy.title}
                        </h3>
                        {numPages > 0 && (
                            <span className="text-xs font-medium text-[#64748B]">
                                {numPages} {numPages === 1 ? "page" : "pages"}
                            </span>
                        )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-1.5 py-1">
                            <button
                                type="button"
                                onClick={() => setScale((s) => Math.max(0.75, +(s - 0.15).toFixed(2)))}
                                className="p-1.5 rounded-md text-[#475569] hover:text-[#1E3A8A] hover:bg-white transition-colors"
                                aria-label="Zoom out"
                            >
                                <ZoomOut className="w-4 h-4" />
                            </button>
                            <span className="text-xs font-semibold text-[#1E3A8A] w-12 text-center">
                                {Math.round(scale * 100)}%
                            </span>
                            <button
                                type="button"
                                onClick={() => setScale((s) => Math.min(2.0, +(s + 0.15).toFixed(2)))}
                                className="p-1.5 rounded-md text-[#475569] hover:text-[#1E3A8A] hover:bg-white transition-colors"
                                aria-label="Zoom in"
                            >
                                <ZoomIn className="w-4 h-4" />
                            </button>
                        </div>

                        <button
                            type="button"
                            onClick={onClose}
                            className="p-2 rounded-lg text-[#475569] hover:text-[#1E3A8A] hover:bg-[#F1F5F9] transition-colors"
                            aria-label="Close policy viewer"
                        >
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                {/* Canvas Scroll Area */}
                <div ref={scrollContainerRef} className="flex-1 overflow-y-auto p-4 sm:p-8 flex flex-col items-center">
                    {loading && (
                        <div className="flex flex-col items-center justify-center py-20 text-[#475569] gap-3">
                            <Loader2 className="w-8 h-8 animate-spin text-[#10B981]" />
                            <p className="text-sm font-medium">Loading policy document...</p>
                        </div>
                    )}

                    {error && (
                        <div className="bg-red-50 border border-red-200 text-red-700 rounded-xl px-6 py-4 text-sm font-medium my-8">
                            {error}
                        </div>
                    )}

                    <div ref={containerRef} className="flex flex-col items-center w-full" />
                </div>
            </div>
        </div>,
        document.body
    );
}

