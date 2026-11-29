import { createContext, useContext, useEffect } from "react";
import type {
  AccountsResponse,
  Cluster,
  JobResponse,
  JobsResponse,
  NodeResponse,
  NodesResponse,
  PartitionsResponse,
  QosResponse,
  ReservationsResponse,
  TopologyResponse,
} from "./types";
import { retryIfFailed, useResource, type ResourceState } from "./store";

export const CLUSTERS_PATH = "/api/clusters";

export function clusterPath(cluster: string, rest: string): string {
  return `/api/clusters/${encodeURIComponent(cluster)}/${rest}`;
}

export interface ClusterCtx {
  cluster: Cluster;
  /** Poll interval in seconds. */
  interval: number;
}

export const ClusterContext = createContext<ClusterCtx | null>(null);

export function useCluster(): ClusterCtx {
  const c = useContext(ClusterContext);
  if (!c) throw new Error("useCluster outside of a cluster");
  return c;
}

interface Payloads {
  nodes: NodesResponse;
  jobs: JobsResponse;
  partitions: PartitionsResponse;
  reservations: ReservationsResponse;
  qos: QosResponse;
  accounts: AccountsResponse;
  topology: TopologyResponse;
}

/** Subscribes to one of the per-cluster collection endpoints of the active cluster. */
export function useClusterData<K extends keyof Payloads>(kind: K, enabled = true): ResourceState<Payloads[K]> {
  const { cluster, interval } = useCluster();
  // The topology rarely changes; poll it less often.
  const every = kind === "topology" ? Math.max(interval * 6, 120) : interval;
  const path = enabled ? clusterPath(cluster.id, kind) : null;
  useRetryOnRecovery(path);
  return useResource<Payloads[K]>(path, every);
}

/**
 * After failures the poller backs off; when the cluster list reports a newer snapshot
 * (e.g. the cluster went from 503 to ok), retry right away instead of waiting.
 */
function useRetryOnRecovery(path: string | null) {
  const { cluster } = useCluster();
  const stamp = cluster.updated_at;
  useEffect(() => {
    if (path && stamp !== null) retryIfFailed(path);
  }, [path, stamp]);
}

export function useNodeDetail(name: string | null): ResourceState<NodeResponse> {
  const { cluster, interval } = useCluster();
  const path = name ? clusterPath(cluster.id, `nodes/${encodeURIComponent(name)}`) : null;
  useRetryOnRecovery(path);
  return useResource<NodeResponse>(path, interval);
}

export function useJobDetail(id: string | null): ResourceState<JobResponse> {
  const { cluster, interval } = useCluster();
  const path = id ? clusterPath(cluster.id, `jobs/${encodeURIComponent(id)}`) : null;
  useRetryOnRecovery(path);
  return useResource<JobResponse>(path, interval);
}
