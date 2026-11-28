import { randomUUID } from "node:crypto";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { createStoryframeServer } from "../server/app";
import { emptyDocument } from "../shared/project-defaults";
import type { AdConceptVariantsResponse, ProductAdConceptRecord } from "../shared/ad-concept-contract";
import type { CampaignRecord, ProductRecord } from "../shared/product-contract";
import type { ProjectRecord } from "../shared/project-contract";

/**
 * Opt-in Phase 11 acceptance check. One disposable user creates a product-ad
 * project, uploads a product image and logo, creates a product and campaign,
 * generates three concepts with the real ad-concept route, selects one, applies
 * its manifest, generates one real Deepgram narration, and exports the selected
 * concept's three hook variants through JSON2Video.
 *
 * It asserts the failures found in the first live run: a 9:16 campaign must
 * produce a portrait MP4, the applied document must carry the logo and the
 * exact price, and all three hooks must be submitted as separate variants.
 *
 * This spends real provider credit (one concept generation, one narration, and
 * three 15-second renders by default). It never runs in CI and never prints
 * keys or signed URLs.
 *
 * Requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, a publishable key,
 * OLLAMA_API_KEY, DEEPGRAM_API_KEY, JSON2VIDEO_API_KEY, and the R2
 * endpoint/bucket/credentials (or the CLOUDFLARE_* fallbacks).
 */
try {
  loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch {
  // .env is optional when the variables already exist in the environment.
}

const base = process.env.SUPABASE_URL?.replace(/\/+$/, "");
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const publishableKey = process.env.SUPABASE_PUBLISHABLE_KEY ?? process.env.SUPABASE_ANON_KEY;
const r2 = {
  endpoint: process.env.R2_ENDPOINT ?? process.env.CLOUDFLARE_S3_ENDPOINT_URL,
  bucket: process.env.R2_BUCKET_NAME ?? process.env.CLOUDFLARE_R2_BUCKET_NAME,
  accessKeyId: process.env.R2_ACCESS_KEY_ID ?? process.env.CLOUDFLARE_ACCESS_ID,
  secretAccessKey: process.env.R2_SECRET_ACCESS_KEY ?? process.env.CLOUDFLARE_SECRET_ACCESS_KEY,
};

if (!base || !serviceRoleKey || !publishableKey) {
  console.error(
    "verify:phase11-live requires SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, and SUPABASE_PUBLISHABLE_KEY.",
  );
  process.exit(1);
}
for (const [name, value] of [
  ["OLLAMA_API_KEY", process.env.OLLAMA_API_KEY],
  ["DEEPGRAM_API_KEY", process.env.DEEPGRAM_API_KEY],
  ["JSON2VIDEO_API_KEY", process.env.JSON2VIDEO_API_KEY],
] as const) {
  if (!value?.trim()) {
    console.error(`verify:phase11-live requires ${name}.`);
    process.exit(1);
  }
}
if (!r2.endpoint || !r2.bucket || !r2.accessKeyId || !r2.secretAccessKey) {
  console.error("verify:phase11-live requires the R2 endpoint, bucket, access key, and secret.");
  process.exit(1);
}

const adminHeaders = {
  apikey: serviceRoleKey,
  Authorization: `Bearer ${serviceRoleKey}`,
  "Content-Type": "application/json",
};
const serviceHeaders = { apikey: serviceRoleKey, Authorization: `Bearer ${serviceRoleKey}` };
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PRICE = 24.5;
const CURRENCY = "USD";
const ASPECT_RATIO = "9:16";

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ""): void {
  if (ok) {
    passed += 1;
    console.log(`PASS ${name}`);
  } else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` - ${detail}` : ""}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createUser(): Promise<{ id: string; token: string }> {
  const email = `storyframe-phase11-${Date.now()}-${randomUUID().slice(0, 8)}@example.com`;
  const password = `R${randomUUID()}a1!`;
  const created = await fetch(`${base}/auth/v1/admin/users`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  const createdBody = (await created.json().catch(() => ({}))) as { id?: string; user?: { id?: string } };
  const id = createdBody.id ?? createdBody.user?.id;
  if (!created.ok || typeof id !== "string") {
    throw new Error(`could not create a disposable user (HTTP ${created.status})`);
  }
  const login = await fetch(`${base}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: publishableKey!, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const session = (await login.json().catch(() => ({}))) as { access_token?: string };
  if (!login.ok || typeof session.access_token !== "string") {
    throw new Error(`could not sign in the disposable user (HTTP ${login.status})`);
  }
  return { id, token: session.access_token };
}

/**
 * Refuses before spending unless both variant columns exist. This mirrors the
 * service probe: the columns come from one migration, and only PostgREST 42703
 * (unknown selected column) means the migration is missing. Any other failure
 * is an unavailable database, not an outdated schema.
 */
async function variantSchemaProblem(): Promise<string | null> {
  for (const table of ["render_snapshots", "provider_jobs"] as const) {
    let response: Response;
    try {
      response = await fetch(`${base}/rest/v1/${table}?select=variant_index&limit=1`, {
        headers: serviceHeaders,
      });
    } catch {
      return `the ${table} schema read is unreachable`;
    }
    if (response.ok) continue;
    const detail = (await response.json().catch(() => null)) as { code?: unknown } | null;
    if (response.status === 400 && detail?.code === "42703") {
      return `migration 20261127130000_allow_ad_concept_variants.sql is not applied (${table}.variant_index does not exist)`;
    }
    return `the ${table} schema read failed (HTTP ${response.status})`;
  }
  return null;
}

async function main(): Promise<number> {
  // Refuse before spending if the variant-slot migration is not on the hosted
  // database; a missing column would otherwise fail after the first paid call.
  const schemaProblem = await variantSchemaProblem();
  if (schemaProblem) {
    console.error(`verify:phase11-live cannot run: ${schemaProblem}.`);
    return 1;
  }

  const server = createStoryframeServer({
    env: { ...process.env, VIDEO_SWEEP_INTERVAL_MS: process.env.VIDEO_SWEEP_INTERVAL_MS ?? "3000" },
    logger: { error: () => undefined },
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no loopback port assigned");
  const appUrl = `http://127.0.0.1:${address.port}`;

  async function api(
    token: string | null,
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any }> {
    const response = await fetch(`${appUrl}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  }

  async function serviceRows(query: string): Promise<any[]> {
    const response = await fetch(`${base}/rest/v1/${query}`, { headers: serviceHeaders });
    if (!response.ok) return [];
    const payload = await response.json().catch(() => null);
    return Array.isArray(payload) ? payload : [];
  }

  async function uploadImage(
    token: string,
    projectId: string,
  ): Promise<{ id: string; status: string; contentType: string; byteSize: number }> {
    const initiated = await api(token, "POST", `/api/projects/${projectId}/media`, {
      kind: "image",
      contentType: "image/png",
      byteSize: PNG.length,
    });
    if (initiated.status !== 201) throw new Error(`media initiation failed (HTTP ${initiated.status})`);
    const put = await fetch(initiated.body.upload.url, {
      method: "PUT",
      headers: initiated.body.upload.headers,
      body: new Uint8Array(PNG),
    });
    if (!put.ok) throw new Error(`R2 upload failed (HTTP ${put.status})`);
    const completed = await api(
      token,
      "POST",
      `/api/projects/${projectId}/media/${initiated.body.media.id}/complete`,
      {},
    );
    if (completed.status !== 200) throw new Error(`media completion failed (HTTP ${completed.status})`);
    return completed.body.media;
  }

  async function waitForExport(
    token: string,
    projectId: string,
    exportId: string,
    timeoutMs = 6 * 60 * 1000,
  ): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    let last: any = null;
    while (Date.now() < deadline) {
      const current = await api(token, "GET", `/api/projects/${projectId}/exports/video/${exportId}`);
      last = current.body?.export ?? last;
      if (last?.status === "ready" || last?.status === "failed") return last;
      await sleep(3000);
    }
    return last;
  }

  let user: { id: string; token: string } | null = null;
  let productId: string | null = null;
  let projectId: string | null = null;

  try {
    user = await createUser();

    const createdProject = await api(user.token, "POST", "/api/projects", {
      projectType: "product-ad",
      title: "Phase 11 acceptance — Harbor Serum",
      document: emptyDocument("product-ad"),
    });
    projectId = createdProject.body?.project?.id ?? null;
    check("project is created through the real route", createdProject.status === 201 && projectId !== null);
    if (!projectId) throw new Error("project creation is required for the rest of the run");

    const productImage = await uploadImage(user.token, projectId);
    const logoImage = await uploadImage(user.token, projectId);
    check(
      "the product image and logo are ready media in the render project",
      productImage.status === "ready" && logoImage.status === "ready",
    );

    const productResponse = await api(user.token, "POST", "/api/products", {
      name: "Harbor Serum",
      variant: "30 ml",
      brandSettings: {
        voice: "calm and precise",
        colors: "deep blue and sand",
        notes: "Keep the bottle label legible.",
      },
      approvedClaims: [
        {
          text: "Fragrance free",
          evidence: "Final formula sheet revision 7, signed 2026-11-20.",
        },
      ],
      prohibitedWording: ["cures", "miracle"],
      assetMediaIds: [productImage.id],
      logoMediaId: logoImage.id,
    });
    const product = productResponse.body?.product as ProductRecord | undefined;
    productId = product?.id ?? null;
    check("the product is created with its image and logo", productResponse.status === 201 && productId !== null);
    if (!productId) throw new Error("product creation is required for the rest of the run");

    const campaignResponse = await api(user.token, "POST", "/api/campaigns", {
      productId,
      projectId,
      audience: "Adults with sensitive skin",
      offer: "20% off the starter kit",
      price: PRICE,
      currency: CURRENCY,
      promotionStart: "2026-12-01T00:00:00.000Z",
      promotionEnd: "2026-12-15T00:00:00.000Z",
      timezone: "America/New_York",
      cta: "Shop the kit",
      destination: "https://example.com/starter-kit",
      durationSeconds: 15,
      aspectRatio: ASPECT_RATIO,
      disclaimer: "Offer ends December 15.",
    });
    const campaign = campaignResponse.body?.campaign as CampaignRecord | undefined;
    check(
      "the campaign pins the 9:16 ratio and exact price",
      campaignResponse.status === 201 &&
        campaign?.aspectRatio === ASPECT_RATIO &&
        campaign?.price === PRICE &&
        campaign?.currency === CURRENCY,
    );

    const generated = await api(
      user.token,
      "POST",
      `/api/products/${productId}/ad-concepts`,
      { campaignId: campaign?.id },
      { "Idempotency-Key": `phase11-concepts-${randomUUID()}` },
    );
    const conceptSet = generated.body?.conceptSet as ProductAdConceptRecord | undefined;
    check(
      "the real ad-concept route returns three grounded concepts",
      generated.status === 201 && conceptSet?.concepts.length === 3,
      `status=${generated.status} code=${generated.body?.error?.code ?? "none"}`,
    );
    if (!conceptSet) throw new Error("concept generation is required for the rest of the run");

    const selectedResponse = await api(user.token, "POST", `/api/ad-concepts/${conceptSet.id}/select`, {
      index: 0,
    });
    const selected = selectedResponse.body?.conceptSet as ProductAdConceptRecord | undefined;
    check(
      "the selected manifest carries three hooks, the logo, and the price",
      selectedResponse.status === 200 &&
        selected?.manifest?.hooks.length === 3 &&
        selected?.manifest.logoMediaId === logoImage.id &&
        selected?.manifest.price === PRICE &&
        selected?.manifest.currency === CURRENCY &&
        selected?.manifest.aspectRatio === ASPECT_RATIO,
    );
    if (!selected?.manifest) throw new Error("manifest selection is required for the rest of the run");

    const applied = await api(user.token, "POST", `/api/ad-concepts/${conceptSet.id}/project`, {});
    const appliedProject = applied.body?.project as ProjectRecord | undefined;
    const projectRevision = applied.body?.projectRevision as number | undefined;
    check(
      "apply writes the frozen logo, price, and ratio into the project document",
      applied.status === 200 &&
        appliedProject?.document.productAd?.logoMediaId === logoImage.id &&
        appliedProject?.document.productAd?.price === PRICE &&
        appliedProject?.document.productAd?.currency === CURRENCY &&
        appliedProject?.document.productAd?.aspectRatio === ASPECT_RATIO &&
        typeof projectRevision === "number",
      `status=${applied.status} code=${applied.body?.error?.code ?? "none"}`,
    );
    if (!projectRevision) throw new Error("the applied revision is required for the rest of the run");

    const narration = await api(user.token, "POST", `/api/projects/${projectId}/narration`, {
      voiceModel: "aura-2-thalia-en",
    });
    check(
      "real Deepgram narration becomes an active measured track",
      narration.status === 201 &&
        narration.body?.track?.status === "active" &&
        narration.body?.track?.durationSeconds > 0 &&
        narration.body?.media?.status === "ready",
      `status=${narration.status} code=${narration.body?.error?.code ?? "none"}`,
    );

    const variantsResponse = await api(
      user.token,
      "POST",
      `/api/ad-concepts/${conceptSet.id}/variants`,
      { projectRevision },
      { "Idempotency-Key": `phase11-variants-${randomUUID()}` },
    );
    const variants = variantsResponse.body as AdConceptVariantsResponse | undefined;
    check(
      "the variant route accepts three renders for one applied revision",
      variantsResponse.status === 202 &&
        variants?.variants.length === 3 &&
        new Set(variants.variants.map((variant) => variant.hook)).size === 3,
      `status=${variantsResponse.status} code=${variantsResponse.body?.error?.code ?? "none"}`,
    );
    if (!variants) throw new Error("variant submission is required for the rest of the run");

    const jobs = await serviceRows(
      `provider_jobs?select=request&project_id=eq.${projectId}&kind=eq.video-export&order=created_at.asc`,
    );
    const hooks = jobs
      .map((job) => job.request?.adHook)
      .filter((hook: unknown): hook is string => typeof hook === "string");
    check(
      "all three provider jobs record their distinct variant hook",
      hooks.length === 3 && new Set(hooks).size === 3,
      `hooks=${JSON.stringify(hooks)}`,
    );

    const dimensions: string[] = [];
    for (const variant of variants.variants) {
      const finished = await waitForExport(user.token, projectId, variant.export.id);
      const playback = await api(
        user.token,
        "GET",
        `/api/projects/${projectId}/exports/video/${variant.export.id}/url`,
      );
      const bytes = playback.body?.url
        ? Buffer.from(await (await fetch(playback.body.url)).arrayBuffer())
        : Buffer.alloc(0);
      dimensions.push(`${finished?.width}x${finished?.height}`);
      check(
        `variant ${variant.index + 1} exports a portrait MP4 at the 9:16 ratio`,
        finished?.status === "ready" &&
          typeof finished.width === "number" &&
          typeof finished.height === "number" &&
          finished.height > finished.width &&
          playback.status === 200 &&
          bytes.length === finished.byteSize &&
          bytes.subarray(4, 8).toString() === "ftyp",
        `status=${finished?.status} code=${finished?.failureCode ?? "none"} ${finished?.width}x${finished?.height}`,
      );
    }
    check(
      "no variant is the old 1920x1080 output",
      dimensions.length === 3 && dimensions.every((size) => size !== "1920x1080"),
      dimensions.join(", "),
    );

    const stored = await api(user.token, "GET", `/api/projects/${projectId}`);
    const storedAd = (stored.body?.project as ProjectRecord | undefined)?.document.productAd;
    check(
      "the reloaded project still carries the logo, price, and ratio",
      stored.status === 200 &&
        storedAd?.logoMediaId === logoImage.id &&
        storedAd?.price === PRICE &&
        storedAd?.currency === CURRENCY &&
        storedAd?.aspectRatio === ASPECT_RATIO,
    );

    const removedProduct = await api(user.token, "DELETE", `/api/products/${productId}`);
    productId = null;
    const removedProject = await api(user.token, "DELETE", `/api/projects/${projectId}`);
    const afterDelete = await api(user.token, "GET", `/api/projects/${projectId}`);
    const mediaLeft = await serviceRows(`media_metadata?select=id&project_id=eq.${projectId}`);
    const conceptsLeft = await serviceRows(`product_ad_concepts?select=id&campaign_id=eq.${campaign?.id}`);
    check(
      "cleanup removes the product, project, concept set, and media rows",
      removedProduct.status === 200 &&
        removedProject.status === 200 &&
        afterDelete.status === 404 &&
        mediaLeft.length === 0 &&
        conceptsLeft.length === 0,
      `product=${removedProduct.status} project=${removedProject.status} read=${afterDelete.status} media=${mediaLeft.length} concepts=${conceptsLeft.length}`,
    );
    projectId = null;
  } finally {
    if (user && productId) {
      await api(user.token, "DELETE", `/api/products/${productId}`).catch(() => undefined);
    }
    if (user && projectId) {
      await api(user.token, "DELETE", `/api/projects/${projectId}`).catch(() => undefined);
    }
    if (user) {
      await fetch(`${base}/auth/v1/admin/users/${user.id}`, {
        method: "DELETE",
        headers: adminHeaders,
      }).catch(() => undefined);
      const probe = await fetch(`${base}/auth/v1/admin/users/${user.id}`, { headers: adminHeaders });
      check("cleanup removes the disposable user", probe.status === 404, `probe=${probe.status}`);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\n${passed}/${passed + failed} checks passed`);
  return failed === 0 ? 0 : 1;
}

process.exit(await main());
