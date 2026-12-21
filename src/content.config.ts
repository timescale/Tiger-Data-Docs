import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { docsLoader } from "@astrojs/starlight/loaders";
import { docsSchema } from "@astrojs/starlight/schema";

import {
  INTEGRATION_TECHNOLOGY_KEYS,
  type IntegrationTechnologyKey
} from "./lib/integration-technologies";

const integrationTechnologyZodEnum = z.enum(
  INTEGRATION_TECHNOLOGY_KEYS as unknown as [
    IntegrationTechnologyKey,
    ...IntegrationTechnologyKey[]
  ]
);

/** Optional description shown in the nav dropdown for this section’s overview link. */
const overviewDescriptionSchema = z.object({
  overviewDescription: z.string().optional(),
});

/**
 * SEO/social summary only: injected into `<meta name="description">` and `og:description` via
 * `src/components/Head.astro`. Does not appear in the sidebar (unlike `description`).
 * If both `description` and `seoDescription` are set, `description` is used for meta and sidebar;
 * `seoDescription` is ignored for injection.
 */
const seoDescriptionSchema = z.object({
  seoDescription: z.string().optional(),
});

/**
 * Page labels – tags at the top of the page to define/categorize content (Figma 3387-1829, 1817, 1833, 1845, 1850).
 * Each string is one tag; variant is inferred: "Experimental" → error, "Popular feature" | "Optional" → highlight, else neutral.
 */
const pageLabelsSchema = z.object({
  pageLabels: z.array(z.string()).optional(),
});

/**
 * Which Tiger Data products this page applies to. Drives Pagefind search weighting
 * (see `src/plugins/rehype-pagefind-weight.ts`): cloud-only pages boost, self-hosted /
 * MST pages demote — so `{C.CLOUD_LONG}` content ranks above TimescaleDB content for
 * cross-cutting queries.
 */
const productsSchema = z.object({
  products: z.array(z.enum(["cloud", "mst", "self_hosted"])).optional(),
});

/**
 * Right-rail "Learn more" card (Figma 3588-7875, -7948, -7974, -8047).
 * All fields optional — card is hidden if nothing is set. Href accepts relative
 * (`/build/foo`) or absolute URLs; absolute ones open in a new tab.
 */
const learnMoreLinkSchema = z.object({
  label: z.string(),
  href: z.string(),
});

const learnMoreSchema = z.object({
  learnMore: z
    .object({
      /** Card heading. Defaults to "Learn more". */
      title: z.string().optional(),
      /** Tutorial-style links (internal, shown with right-arrow icon). */
      tutorials: z.array(learnMoreLinkSchema).optional(),
      /** Section heading for tutorials list. Defaults to "Tutorials". */
      tutorialsHeading: z.string().optional(),
      /** Related blog posts or external references (shown with external-link icon). */
      relatedPosts: z.array(learnMoreLinkSchema).optional(),
      /** Section heading for related posts list. Defaults to "Related blog posts". */
      relatedPostsHeading: z.string().optional(),
      /** Optional primary CTA button at the bottom of the card. */
      cta: z
        .object({
          label: z.string(),
          href: z.string(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * Integration-specific frontmatter for the Integrate section.
 * Used to power the integrate index views: by category, by industry, Tiger Data connectors, and external tools.
 */
const integrationSchema = z.object({
  /**
   * Optional keywords for search and for inferring the Integrate overview "Technology" filter when
   * `integrationTechnologies` is not set. Must be listed in the content schema or Zod strips them.
   */
  keywords: z.array(z.string()).optional(),
  /**
   * Explicit technology tags for the /integrate card grid filter. When omitted, technologies are
   * inferred from `keywords` using substring patterns (see `src/lib/integration-technologies.ts`).
   */
  integrationTechnologies: z.array(integrationTechnologyZodEnum).optional(),
  /** Category slug (e.g. data-engineering-etl). Derivable from path but can be set for override. */
  integrationCategory: z.string().optional(),
  /** Industries this integration is relevant for (e.g. ["IoT", "Finance"]). Used for "By industry" view. */
  integrationIndustry: z.array(z.string()).optional(),
  /** Whether this is a Tiger Data native connector or an external tool integration. */
  connectorType: z.enum(["tiger-data", "external"]).optional(),
  /** Sort order within Tiger Data / External lists (lower = first). */
  sortOrder: z.number().optional(),
  /** Short name for integration cards: displayed as "{integrationCardTitle} and Tiger Cloud". */
  integrationCardTitle: z.string().optional(),
  /** Platforms this integration is available on; shown as chips and used for filtering. */
  integrationPlatforms: z.array(z.enum(["aws", "azure", "self-hosted"])).optional(),
  /**
   * Optional raster logo file under `src/assets/images/integrate/card-logos/` (for example `kafka.png`).
   * Used in light mode (or as the only logo when `integrationCardLogoDark` is absent).
   * When omitted, the overview shows initials in a colored badge.
   */
  integrationCardLogo: z.string().optional(),
  /**
   * Dark-mode variant of the card logo (for example `kafka-dark.png`).
   * When omitted but `integrationCardLogo` is set, the light logo is used for both themes.
   */
  integrationCardLogoDark: z.string().optional(),
  /** Accessible label for the logo; defaults to the card title. */
  integrationCardLogoAlt: z.string().optional(),
  /** Override initials in the placeholder badge (for example `λ` for AWS Lambda). */
  integrationCardInitials: z.string().optional(),
  /**
   * When true, this page is omitted from the `/integrate` card grid and filter chips only.
   * The page remains in the sidebar and is reachable by URL.
   */
  integrationHideFromOverviewCards: z.boolean().optional(),
});

/**
 * When true, emit `<meta name="robots" content="noindex">` via `src/components/Head.astro`
 * so search engines skip the page. Use for internal or test pages (for example, the component
 * kitchen sink) that should stay out of search results.
 */
const noindexSchema = z.object({
  noindex: z.boolean().optional(),
});

/** When true, hide the right rail and let the page content use that space. */
const layoutSchema = z.object({
  widePage: z.boolean().optional(),
});

/**
 * Opts the page in to the SQL tests in `tests/docs/`: the test runs every `sql` fence of the page.
 * `vars` gives the values for the `<NAME>` placeholders in the fences; in a value, `<TEST_ID>` is a
 * name that is unique to the page and the run, for a role. `skipCloud` gives the reason
 * why the Tiger Cloud target does not run the page. The test stops the job scheduler of the
 * database, so a job or a policy runs only when a fence runs it; `backgroundJobs: true` lets the
 * scheduler run, for a page about jobs that run on their schedule. The object is strict, so an
 * unknown key fails the build. See `tests/docs/README.md`.
 *
 * A page with `bash`, `shell` or `sh` fences names the machine that they run on in `machine`. A
 * page with tabs gives one variant for each path through the tabs in `variants` instead: the key
 * joins the tab labels with " > ", and the value is a machine, `{ machine, vars }` when the variant
 * needs other values for some placeholders, or `{ skip: "the reason" }`.
 * `tests/docs/lib/machines.ts` defines the machines.
 */
const machineName = z.string().regex(/^[a-z][a-z0-9-]*$/);
// TEST_ID is the placeholder that the test fills: a name unique to the page and the run.
const testVars = z
  .record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string())
  .refine((vars) => !Object.hasOwn(vars, "TEST_ID"), {
    message: "TEST_ID is set by the test; use it in a value, for example ROLE_NAME: <TEST_ID>_reader",
  });
const testSchema = z.object({
  test: z
    .strictObject({
      vars: testVars.optional(),
      skipCloud: z.string().trim().min(1).optional(),
      backgroundJobs: z.literal(true).optional(),
      machine: machineName.optional(),
      variants: z
        .record(
          z.string().regex(/^[^>]*[^>\s][^>]*(>[^>]*[^>\s][^>]*)*$/),
          z.union([
            machineName,
            z.strictObject({ machine: machineName, vars: testVars.optional() }),
            z.strictObject({ skip: z.string().trim().min(1) }),
          ]),
        )
        .optional(),
    })
    .refine((test) => !(test.machine && test.variants), {
      message: "test takes machine or variants, not both",
    })
    .optional(),
});

export const collections = {
  docs: defineCollection({
    loader: docsLoader(),
    schema: docsSchema({
      extend: overviewDescriptionSchema
        .merge(seoDescriptionSchema)
        .merge(integrationSchema)
        .merge(pageLabelsSchema)
        .merge(productsSchema)
        .merge(learnMoreSchema)
        .merge(noindexSchema)
        .merge(layoutSchema)
        .merge(testSchema),
    }),
  }),
};
