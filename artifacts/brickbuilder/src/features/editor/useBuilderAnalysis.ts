import { useEffect, useRef, useState } from "react";
import type { Brick } from "./model";
import type { BuilderCore } from "./useBuilderCore";
import type { ModelAnalysis } from "./builder-document";

interface AnalysisResponse extends ModelAnalysis {
  requestId: number;
}

export function useBuilderAnalysis({ history }: BuilderCore) {
  const [modelAnalysis, setModelAnalysis] = useState<ModelAnalysis>({
    count: 0,
    bounds: null,
    overlapCount: 0,
  });
  const analysisIdRef = useRef(0);
  const analysisWorkerRef = useRef<Worker | null>(null);

  useEffect(() => {
    const worker = new Worker(
      new URL("../engine/model-analysis.worker.ts", import.meta.url),
      { type: "module" },
    );
    analysisWorkerRef.current = worker;
    worker.addEventListener("message", (event: MessageEvent<AnalysisResponse>) => {
      if (event.data.requestId !== analysisIdRef.current) return;
      setModelAnalysis({
        count: event.data.count,
        bounds: event.data.bounds,
        overlapCount: event.data.overlapCount,
      });
    });
    return () => {
      worker.terminate();
      analysisWorkerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const requestId = ++analysisIdRef.current;
    const bricks: Brick[] = history.document.bricks;
    analysisWorkerRef.current?.postMessage({ requestId, bricks });
  }, [history.document.bricks]);

  return modelAnalysis;
}
