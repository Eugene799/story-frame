import { pickDeploys, type DeployRecord } from "./runbook-state";

/**
 * Read the service's recent deploys from the Render API.
 *
 * The baseline needs two different deploys: the one the runbook records and the
 * one that shipped the commit `/api/version` serves. A deploy that is still
 * starting ships its own, newer commit, so the newest entry in the list is not
 * necessarily the live one. `pickDeploys` owns that selection; this module only
 * owns the request and the response shape. It takes the fetch implementation so
 * the selection can be tested without a network.
 */

export type RenderDeployEntry = {
  deploy?: {
    id?: unknown;
    status?: unknown;
    commit?: { id?: unknown };
    createdAt?: unknown;
    finishedAt?: unknown;
  };
};

export type DeployRead = {
  checked: boolean;
  latest: DeployRecord | null;
  recorded: DeployRecord | null;
  liveDeploy: DeployRecord | null;
};

const UNCHECKED: DeployRead = { checked: false, latest: null, recorded: null, liveDeploy: null };

function toDeployRecord(entry: RenderDeployEntry): DeployRecord | null {
  const deploy = entry.deploy;
  const id = typeof deploy?.id === "string" ? deploy.id : null;
  const commit = typeof deploy?.commit?.id === "string" ? deploy.commit.id.toLowerCase() : null;
  if (!id || !commit) return null;
  return {
    id,
    commit,
    createdAt: typeof deploy?.createdAt === "string" ? deploy.createdAt : null,
    finishedAt: typeof deploy?.finishedAt === "string" ? deploy.finishedAt : null,
  };
}

/** Map the Render response body, or `null` when it is not a deploy list. */
export function parseDeploys(body: unknown): DeployRecord[] | null {
  if (!Array.isArray(body)) return null;
  return body
    .map((entry) => toDeployRecord(entry as RenderDeployEntry))
    .filter((deploy): deploy is DeployRecord => deploy !== null);
}

export type ReadDeploysOptions = {
  recordedId: string | null;
  /** The commit `/api/version` reported: the named deploy must have shipped it. */
  liveCommit: string;
  apiKey: string | null;
  serviceId: string | null;
  fetchImpl?: typeof fetch;
};

/**
 * Read the service's recent deploys so the recorded id can be tied to the
 * recorded commit, and so `--fix` can name the deploy that shipped the live
 * commit. Without credentials or a usable response it reports the deploy as not
 * checked rather than guessing.
 */
export async function readDeploys(options: ReadDeploysOptions): Promise<DeployRead> {
  if (!options.apiKey || !options.serviceId) return UNCHECKED;
  try {
    const response = await (options.fetchImpl ?? fetch)(
      `https://api.render.com/v1/services/${options.serviceId}/deploys?limit=20`,
      {
        headers: { accept: "application/json", authorization: `Bearer ${options.apiKey}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok) return UNCHECKED;
    const deploys = parseDeploys(await response.json());
    if (!deploys) return UNCHECKED;
    return {
      checked: true,
      ...pickDeploys(deploys, options.recordedId, options.liveCommit),
    };
  } catch {
    return UNCHECKED;
  }
}
