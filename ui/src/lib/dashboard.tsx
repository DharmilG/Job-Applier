import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, type CompaniesData, type EngineStatus, type Needs, type ProfileData, type QueueView, type ReportData, type Watchlist, type OutreachView } from "@/lib/api";

type Dashboard = {
  status: EngineStatus | null;
  report: ReportData | null;
  needs: Needs | null;
  queue: QueueView[];
  outreach: OutreachView[];
  profile: ProfileData | null;
  watchlist: Watchlist;
  companies: CompaniesData;
};
const empty: Dashboard = {
  status: null, report: null, needs: null, queue: [], outreach: [],
  profile: null, watchlist: { version: 1, accounts: [] }, companies: { boards: [], ycSlugs: [] },
};
type Ctx = Dashboard & { loaded: boolean; refresh: () => Promise<void> };
const DashboardContext = createContext<Ctx>({ ...empty, loaded: false, refresh: async () => undefined });
export const useDashboard = () => useContext(DashboardContext);

/** One place that reads every route the screens need. A failed read keeps the last good value. */
/** Live job events. The stream is opened only while the calling screen is mounted. */
export function useJobEvents(onJob?: (event: { jobId: string; state: string; counts?: Record<string, number>; pack?: string }) => void) {
  const { refresh } = useDashboard();
  const callback = useRef(onJob);
  callback.current = onJob;
  useEffect(() => {
    const source = new EventSource("/api/live/stream");
    source.onmessage = (message) => {
      try {
        const event = JSON.parse(message.data) as { type?: string; jobId?: string; state?: string; counts?: Record<string, number>; pack?: string };
        if (event.type !== "job" || !event.jobId) return;
        callback.current?.({ jobId: event.jobId, state: event.state ?? "", counts: event.counts, pack: event.pack });
        void refresh();
      } catch {
        /* a malformed event is dropped */
      }
    };
    return () => source.close();
  }, [refresh]);
}

export function DashboardProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<Dashboard>(empty);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    const [status, report, needs, queue, outreach, profile, watchlist, companies] = await Promise.allSettled([
      api.get<EngineStatus>("/api/engine/status"),
      api.get<ReportData>("/api/data"),
      api.get<Needs>("/api/needs"),
      api.get<QueueView[]>("/api/queue"),
      api.get<OutreachView[]>("/api/outreach"),
      api.get<ProfileData>("/api/profile"),
      api.get<Watchlist>("/api/watchlist"),
      api.get<CompaniesData>("/api/companies"),
    ]);
    const value = <T,>(result: PromiseSettledResult<T>, previous: T): T => result.status === "fulfilled" ? result.value : previous;
    setData((old) => ({
      status: value(status, old.status),
      report: value(report, old.report),
      needs: value(needs, old.needs),
      queue: value(queue, old.queue),
      outreach: value(outreach, old.outreach),
      profile: value(profile, old.profile),
      watchlist: value(watchlist, old.watchlist),
      companies: value(companies, old.companies),
    }));
    setLoaded(true);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    const id = window.setInterval(() => {
      void api.get<EngineStatus>("/api/engine/status").then((status) => setData((old) => ({ ...old, status }))).catch(() => undefined);
    }, 8000);
    return () => window.clearInterval(id);
  }, []);

  const context = useMemo(() => ({ ...data, loaded, refresh }), [data, loaded, refresh]);
  return <DashboardContext.Provider value={context}>{children}</DashboardContext.Provider>;
}
