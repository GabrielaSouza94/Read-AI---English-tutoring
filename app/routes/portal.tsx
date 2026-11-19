/**
 * /portal (T4.1, UC-2 steps 1-2): the public professor portal's lists. Tabs Active, Completed and
 * Needs review; search by name or code; filters by test and group code; 25 per page. No login.
 */
import { env } from "cloudflare:workers";
import { Form, Link, useNavigation, useRevalidator, useSearchParams } from "react-router";

import { listTests } from "~/lib/catalog";
import { FLAG_LABELS, listPortal, parsePortalQuery, type PortalItem } from "~/lib/portal";

import type { Route } from "./+types/portal";

export function meta() {
  return [{ title: "Professor portal · Read AI" }];
}

const TABS = [
  { tab: "active", label: "Active" },
  { tab: "completed", label: "Completed" },
  { tab: "needs-review", label: "Needs review" },
] as const;
type Tab = (typeof TABS)[number]["tab"];

const EMPTY: Record<Tab, string> = {
  active: "Nobody is taking a test right now.",
  completed: "No finished tests yet.",
  "needs-review": "No tests need review.",
};

export async function loader({ request }: Route.LoaderArgs) {
  const params = new URL(request.url).searchParams;
  const tab: Tab = TABS.some((t) => t.tab === params.get("tab"))
    ? (params.get("tab") as Tab)
    : "completed";
  const query = parsePortalQuery(params, tab);
  if (!query) throw new Error("unreachable: every tab is a status");
  const [list, tests] = await Promise.all([
    listPortal(env.DB, query, new Date()),
    listTests(env.DB),
  ]);
  return {
    tab,
    list,
    tests: tests.map((t) => ({ id: t.id, label: `${t.cefr} · ${t.title}` })),
    filtered: Boolean(query.search || query.testId || query.groupCode),
  };
}

const STATUS_LABELS: Record<PortalItem["status"], { text: string; className: string }> = {
  in_progress: { text: "In progress", className: "bg-primary-light text-primary-dark" },
  auto: { text: "Auto", className: "bg-success-light text-success" },
  needs_review: { text: "Needs review", className: "bg-warning-light text-warning" },
  reviewed: { text: "Reviewed", className: "bg-gray-100 text-gray-900" },
};

// The same text on the server and in every browser: a fixed locale and UTC.
const WHEN = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

const round = (value: number) => Math.round(value);

function Row({ item }: { item: PortalItem }) {
  const status = STATUS_LABELS[item.status];
  return (
    <tr className="border-t border-gray-200 align-top">
      <th scope="row" className="py-3 pr-4 text-left font-semibold text-gray-900">
        {item.displayName} · {item.code}
        {item.demo && (
          <span className="ml-2 rounded-control bg-gray-100 px-2 py-0.5 text-sm font-medium text-gray-700">
            Demo
          </span>
        )}
      </th>
      <td className="py-3 pr-4 text-gray-900">
        {item.test.cefr} · {item.test.title}
      </td>
      <td className="py-3 pr-4 text-gray-600">{item.groupCode ?? "--"}</td>
      <td className="py-3 pr-4 text-right tabular-nums">
        {item.scores ? round(item.scores.wcpm) : "--"}
      </td>
      <td className="py-3 pr-4 text-right tabular-nums">
        {item.scores ? round(item.scores.accuracy) : "--"}
      </td>
      <td className="py-3 pr-4 text-right tabular-nums">
        {item.scores ? round(item.scores.fluency) : "--"}
      </td>
      <td className="py-3 pr-4">
        <span
          className={`rounded-control px-2 py-0.5 text-sm font-semibold whitespace-nowrap ${status.className}`}
        >
          {status.text}
        </span>
        {item.status === "needs_review" && item.flagReasons.length > 0 && (
          <ul className="mt-1 text-sm text-gray-600">
            {item.flagReasons.map((flag) => (
              <li key={flag}>{FLAG_LABELS[flag] ?? flag}</li>
            ))}
          </ul>
        )}
      </td>
      <td className="py-3 pr-4 whitespace-nowrap text-gray-600">{WHEN.format(item.at)} UTC</td>
      <td className="py-3">
        {item.status !== "in_progress" && (
          <Link
            to={`/portal/results/${item.id}`}
            aria-label={`View details for ${item.displayName} · ${item.code}, ${item.test.title}`}
            className="font-semibold whitespace-nowrap text-primary underline"
          >
            View details
          </Link>
        )}
      </td>
    </tr>
  );
}

function Skeleton() {
  return (
    <div data-testid="portal-loading" aria-hidden="true" className="mt-6 space-y-3">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="h-10 animate-pulse rounded-control bg-gray-100" />
      ))}
    </div>
  );
}

export default function Portal({ loaderData }: Route.ComponentProps) {
  const { tab, list, tests, filtered } = loaderData;
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const revalidator = useRevalidator();
  const loading =
    (navigation.state === "loading" && navigation.location.pathname === "/portal") ||
    revalidator.state === "loading";

  /** This page's URL with some parameters changed; null removes one. */
  const href = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    return `/portal?${next.toString()}`;
  };
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  /** The CSV reports follow the test and group filters (not the tab or the name search). */
  const exportHref = (report: "attempts" | "results") => {
    const filters = new URLSearchParams();
    for (const key of ["test", "group"]) {
      const value = params.get(key);
      if (value) filters.set(key, value);
    }
    const query = filters.toString();
    return `/api/export/${report}.csv${query ? `?${query}` : ""}`;
  };

  return (
    <main id="main" tabIndex={-1} className="mx-auto max-w-wide px-8 py-12">
      <h1 className="text-h1 font-bold text-gray-900">Professor portal</h1>
      <p className="mt-4 text-gray-600">
        Every result is public. Find one by name or code, and open it to see how both scorers rated
        each part. Anyone can review a result.
      </p>

      <nav aria-label="Lists" className="mt-8 flex flex-wrap gap-2 border-b-2 border-gray-200">
        {TABS.map((t) => (
          <Link
            key={t.tab}
            to={href({ tab: t.tab, page: null })}
            aria-current={t.tab === tab ? "page" : undefined}
            className={`-mb-0.5 border-b-2 px-4 py-2 font-semibold ${
              t.tab === tab
                ? "border-primary text-primary-dark"
                : "border-transparent text-gray-600 hover:text-gray-900"
            }`}
          >
            {t.label}
            {t.tab === "needs-review" && (
              <span className="ml-2 rounded-full bg-warning-light px-2 py-0.5 text-sm text-warning">
                {list.needsReviewCount}
                <span className="sr-only"> waiting</span>
              </span>
            )}
          </Link>
        ))}
      </nav>

      {/* Keyed by the query, so the fields show it again after a client-side navigation (Clear). */}
      <Form
        key={params.toString()}
        method="get"
        role="search"
        className="mt-6 flex flex-wrap items-end gap-4"
      >
        <input type="hidden" name="tab" value={tab} />
        <label className="flex flex-col gap-1 font-semibold text-gray-900">
          Name or code
          <input
            type="search"
            name="q"
            defaultValue={params.get("q") ?? ""}
            maxLength={60}
            className="rounded-control border-2 border-input-border px-3 py-2 font-normal"
          />
        </label>
        <label className="flex flex-col gap-1 font-semibold text-gray-900">
          Test
          <select
            name="test"
            defaultValue={params.get("test") ?? ""}
            className="rounded-control border-2 border-input-border px-3 py-2 font-normal"
          >
            <option value="">All tests</option>
            {tests.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 font-semibold text-gray-900">
          Group code
          <input
            type="text"
            name="group"
            defaultValue={params.get("group") ?? ""}
            maxLength={40}
            className="rounded-control border-2 border-input-border px-3 py-2 font-normal"
          />
        </label>
        <button
          type="submit"
          className="rounded-button bg-primary px-5 py-2 font-semibold text-white hover:bg-primary-hover"
        >
          Search
        </button>
        {filtered && (
          <Link
            to={href({ q: null, test: null, group: null, page: null })}
            className="py-2 font-semibold text-primary underline"
          >
            Clear
          </Link>
        )}
        <button
          type="button"
          onClick={() => void revalidator.revalidate()}
          className="ml-auto rounded-button border-2 border-gray-300 px-5 py-2 font-semibold text-gray-900 hover:bg-gray-50"
        >
          {revalidator.state === "loading" ? "Refreshing…" : "Refresh"}
        </button>
      </Form>

      <p className="mt-4 text-gray-600">
        Download CSV report{filtered ? " (for the chosen test and group)" : ""}:{" "}
        <a href={exportHref("attempts")} download className="font-semibold text-primary underline">
          Attempts
        </a>{" "}
        ·{" "}
        <a href={exportHref("results")} download className="font-semibold text-primary underline">
          Final results
        </a>
      </p>

      <p role="status" className="mt-6 text-gray-600">
        {loading ? "Loading…" : list.total === 1 ? "1 result" : `${list.total} results`}
      </p>

      {loading ? (
        <Skeleton />
      ) : list.items.length === 0 ? (
        <p className="mt-4 rounded-card bg-gray-50 p-6 text-gray-900">
          {filtered ? "No results match your search." : EMPTY[tab]}
        </p>
      ) : (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[56rem] text-left">
            <caption className="sr-only">{TABS.find((t) => t.tab === tab)?.label} results</caption>
            <thead className="text-sm text-gray-600">
              <tr>
                <th scope="col" className="pb-2 pr-4 font-semibold">
                  Participant
                </th>
                <th scope="col" className="pb-2 pr-4 font-semibold">
                  Test
                </th>
                <th scope="col" className="pb-2 pr-4 font-semibold">
                  Group
                </th>
                <th scope="col" className="pb-2 pr-4 text-right font-semibold">
                  WCPM
                </th>
                <th scope="col" className="pb-2 pr-4 text-right font-semibold">
                  Accuracy
                </th>
                <th scope="col" className="pb-2 pr-4 text-right font-semibold">
                  Fluency
                </th>
                <th scope="col" className="pb-2 pr-4 font-semibold">
                  Status
                </th>
                <th scope="col" className="pb-2 pr-4 font-semibold">
                  {tab === "active" ? "Last activity" : "Finished"}
                </th>
                <th scope="col" className="pb-2 font-semibold">
                  <span className="sr-only">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((item) => (
                <Row key={item.id} item={item} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 && !loading && (
        <nav aria-label="Pages" className="mt-6 flex items-center gap-4">
          {list.page > 1 && (
            <Link
              to={href({ page: String(list.page - 1) })}
              className="font-semibold text-primary underline"
            >
              Previous
            </Link>
          )}
          <span className="text-gray-600">
            Page {list.page} of {pages}
          </span>
          {list.page < pages && (
            <Link
              to={href({ page: String(list.page + 1) })}
              className="font-semibold text-primary underline"
            >
              Next
            </Link>
          )}
        </nav>
      )}
    </main>
  );
}
