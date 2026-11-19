/**
 * T4.1: the portal lists against real local D1: rows per status, ordering, pagination, search,
 * filters, hidden participants, and 1,000 results.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { contentSeedStatements } from "../app/db/seed";
import { ACTIVE_WINDOW_MS, listPortal, PAGE_SIZE, parsePortalQuery } from "../app/lib/portal";
import { applyMigrations, createTestDatabase, runStatements, type TestD1 } from "./d1";

let db: TestD1;
let dispose: () => Promise<void>;

const NOW = new Date("2026-11-12T12:00:00Z");
const MINUTE = 60_000;

beforeEach(async () => {
  ({ db, dispose } = await createTestDatabase());
  await applyMigrations(db);
  await runStatements(db, contentSeedStatements());
  runs = 0;
});

afterEach(async () => {
  await dispose();
});

type Person = { id: string; name: string; code: string; hidden?: boolean; seeded?: boolean };

const insertParticipant = (p: Person) =>
  db
    .prepare(
      `INSERT INTO participants (id, display_name, code, browser_id, consent_at, ip_hash, hidden, seeded, created_at, delete_after)
       VALUES (?1, ?2, ?3, ?1, 0, 'ip', ?4, ?5, 0, ?6)`,
    )
    .bind(
      p.id,
      p.name,
      p.code,
      p.hidden ? 1 : 0,
      p.seeded ? 1 : 0,
      NOW.getTime() + 90 * 86_400_000,
    );

type Run = {
  participantId: string;
  testId?: number;
  group?: string | null;
  /** Finalized this many minutes ago; omit for a run in progress. */
  finishedAgo?: number;
  status?: "auto" | "needs_review" | "reviewed";
  flags?: string[];
  wcpm?: number;
  startedAgo?: number;
};

let runs = 0;
const insertRun = (run: Run) => {
  runs++;
  const finished = run.finishedAgo === undefined ? null : NOW.getTime() - run.finishedAgo * MINUTE;
  return db
    .prepare(
      `INSERT INTO test_results (participant_id, test_id, session_id, group_code, started_at,
         final_wcpm, final_accuracy, final_fluency, review_status, flag_reasons, finalized_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 90, 80, ?7, ?8, ?9)`,
    )
    .bind(
      run.participantId,
      run.testId ?? 1,
      `run-${runs}`,
      run.group ?? null,
      NOW.getTime() - (run.startedAgo ?? 120) * MINUTE,
      finished === null ? null : (run.wcpm ?? 100),
      finished === null ? null : (run.status ?? "auto"),
      JSON.stringify(run.flags ?? []),
      finished,
    );
};

async function seed(people: Person[], list: Run[]) {
  await db.batch([...people.map(insertParticipant), ...list.map(insertRun)]);
}

const ANA: Person = { id: "ana", name: "Ana S.", code: "K7Q2" };
const BRUNO: Person = { id: "bruno", name: "Bruno L.", code: "M3X9" };
const HIDDEN: Person = { id: "hid", name: "Hidden H.", code: "H1D3", hidden: true };
const DEMO: Person = { id: "demo", name: "Demo D.", code: "D3M0", seeded: true };

const list = (query: Parameters<typeof listPortal>[1]) => listPortal(db, query, NOW);
const ids = async (query: Parameters<typeof listPortal>[1]) =>
  (await list(query)).items.map((i) => `${i.code}:${i.test.id}`);

describe("portal lists (T4.1)", () => {
  it("each status gets its rows: completed newest first, needs review oldest first", async () => {
    await seed(
      [ANA, BRUNO],
      [
        { participantId: "ana", testId: 1, finishedAgo: 30 },
        {
          participantId: "ana",
          testId: 2,
          finishedAgo: 10,
          status: "needs_review",
          flags: ["wcpm_gap"],
        },
        { participantId: "bruno", testId: 1, finishedAgo: 50, status: "needs_review" },
        { participantId: "bruno", testId: 3, finishedAgo: 5, status: "reviewed" },
        { participantId: "bruno", testId: 4 }, // in progress, started 2 hours ago: not active
      ],
    );

    expect(await ids({ status: "completed" })).toEqual(["M3X9:3", "K7Q2:2", "K7Q2:1", "M3X9:1"]);
    expect(await ids({ status: "needs_review" })).toEqual(["M3X9:1", "K7Q2:2"]);

    const review = await list({ status: "needs_review" });
    expect(review.needsReviewCount).toBe(2);
    expect(review.items[1]).toMatchObject({
      displayName: "Ana S.",
      status: "needs_review",
      flagReasons: ["wcpm_gap"],
      test: { id: 2, cefr: "B1", title: "A Market Morning" },
      scores: { wcpm: 100, accuracy: 90, fluency: 80 },
    });
    expect((await list({ status: "completed" })).items.map((i) => i.status)).toEqual([
      "reviewed",
      "needs_review",
      "auto",
      "needs_review",
    ]);
  });

  it("active: runs with activity in the last hour, with the best scores so far", async () => {
    await seed(
      [ANA, BRUNO],
      [
        { participantId: "ana", testId: 1, startedAgo: 5 }, // run-1: just started, no attempts
        { participantId: "bruno", testId: 2, startedAgo: 90 }, // run-2: attempts recently
        { participantId: "bruno", testId: 3, startedAgo: 200 }, // run-3: abandoned
      ],
    );
    const attempt = (id: string, run: string, ago: number, dg: number | null, az: number | null) =>
      db
        .prepare(
          `INSERT INTO attempts (id, participant_id, test_id, session_id, step_number, attempt_number,
             deepgram_wcpm, deepgram_accuracy, deepgram_fluency, azure_wcpm, azure_accuracy, azure_fluency,
             passed, created_at)
           VALUES (?1, 'bruno', 2, ?2, 1, 1, ?3, ?3, ?3, ?4, ?4, ?4, 0, ?5)`,
        )
        .bind(id, run, dg, az, NOW.getTime() - ago * MINUTE);
    await db.batch([
      attempt("a1", "run-2", 20, 70, 80),
      attempt("a2", "run-2", 10, 90, null), // Azure failed on this one
      attempt("a3", "run-3", 150, 99, 99),
    ]);

    const active = await list({ status: "active" });
    expect(active.items.map((i) => i.code)).toEqual(["K7Q2", "M3X9"]);
    expect(active.items[0]).toMatchObject({ status: "in_progress", scores: null });
    expect(active.items[1]).toMatchObject({ scores: { wcpm: 90, accuracy: 90, fluency: 90 } });
    expect(active.items[1].at).toBe(NOW.getTime() - 10 * MINUTE);
    expect(ACTIVE_WINDOW_MS).toBe(60 * MINUTE);
  });

  it("hidden participants are never returned, in any list or search", async () => {
    await seed(
      [ANA, HIDDEN],
      [
        { participantId: "hid", finishedAgo: 1, status: "needs_review" },
        { participantId: "hid", testId: 2, startedAgo: 1 },
        { participantId: "ana", finishedAgo: 2 },
      ],
    );
    for (const status of ["active", "completed", "needs_review"] as const) {
      const page = await list({ status });
      expect(
        page.items.some((i) => i.code === "H1D3"),
        status,
      ).toBe(false);
      expect(page.needsReviewCount).toBe(0);
    }
    expect((await list({ status: "completed", search: "H1D3" })).total).toBe(0);
  });

  it("search by code finds exactly one; by part of a name; wildcards are literal", async () => {
    await seed(
      [ANA, BRUNO, { id: "ana2", name: "Anabel R.", code: "P4Z8" }],
      [
        { participantId: "ana", finishedAgo: 1 },
        { participantId: "bruno", finishedAgo: 2 },
        { participantId: "ana2", finishedAgo: 3 },
      ],
    );
    expect(await ids({ status: "completed", search: "k7q2" })).toEqual(["K7Q2:1"]);
    expect(await ids({ status: "completed", search: "Ana" })).toEqual(["K7Q2:1", "P4Z8:1"]);
    expect(await ids({ status: "completed", search: "bruno l." })).toEqual(["M3X9:1"]);
    expect((await list({ status: "completed", search: "%" })).total).toBe(0);
    expect((await list({ status: "completed", search: "_" })).total).toBe(0);
  });

  it("filters by test and by group code (normalised); an invalid group matches nothing", async () => {
    await seed(
      [ANA, BRUNO],
      [
        { participantId: "ana", testId: 1, group: "ENG-2026B", finishedAgo: 1 },
        { participantId: "ana", testId: 2, finishedAgo: 2 },
        { participantId: "bruno", testId: 1, finishedAgo: 3 },
      ],
    );
    expect(await ids({ status: "completed", testId: 1 })).toEqual(["K7Q2:1", "M3X9:1"]);
    expect(await ids({ status: "completed", groupCode: " eng-2026b " })).toEqual(["K7Q2:1"]);
    expect(await ids({ status: "completed", groupCode: "<x>" })).toEqual([]);
  });

  it("25 per page, with the total; a seeded result is marked demo", async () => {
    const people = Array.from({ length: 30 }, (_, i) => ({
      id: `p${i}`,
      name: `Person ${i}.`,
      code: `C${String(i).padStart(3, "0")}`,
    }));
    await seed(
      [...people, DEMO],
      [
        ...people.map((p, i) => ({ participantId: p.id, finishedAgo: i + 1 })),
        { participantId: "demo", finishedAgo: 100 },
      ],
    );
    const first = await list({ status: "completed" });
    expect(first).toMatchObject({ total: 31, page: 1, pageSize: PAGE_SIZE });
    expect(first.items).toHaveLength(25);
    expect(first.items[0].code).toBe("C000");
    const second = await list({ status: "completed", page: 2 });
    expect(second.items.map((i) => i.code)).toEqual([
      "C025",
      "C026",
      "C027",
      "C028",
      "C029",
      "D3M0",
    ]);
    expect(second.items.at(-1)?.demo).toBe(true);
    expect(first.items[0].demo).toBe(false);
  });

  it(
    "1,000 results: a list and a search each answer well under 1.5 seconds",
    { timeout: 60_000 },
    async () => {
      const people = Array.from({ length: 1000 }, (_, i) => ({
        id: `p${i}`,
        name: `Person ${i}.`,
        code: `Z${String(i).padStart(3, "0")}`,
      }));
      for (let i = 0; i < people.length; i += 100) {
        const chunk = people.slice(i, i + 100);
        await seed(
          chunk,
          chunk.map((p, j) => ({
            participantId: p.id,
            testId: ((i + j) % 4) + 1,
            finishedAgo: i + j + 1,
            status: (i + j) % 7 === 0 ? ("needs_review" as const) : ("auto" as const),
          })),
        );
      }
      for (const query of [
        { status: "completed" as const },
        { status: "needs_review" as const, page: 3 },
        { status: "completed" as const, search: "Z500" },
        { status: "active" as const },
      ]) {
        const started = performance.now();
        await list(query);
        expect(performance.now() - started, JSON.stringify(query)).toBeLessThan(1500);
      }
      expect((await list({ status: "completed" })).total).toBe(1000);
      expect((await list({ status: "completed", search: "Z500" })).total).toBe(1);
    },
  );
});

describe("parsePortalQuery", () => {
  const params = (text: string) => new URLSearchParams(text);
  it("reads the tab or status, filters and page", () => {
    expect(parsePortalQuery(params("q=Ana&test=2&group=X&page=3"), "needs-review")).toEqual({
      status: "needs_review",
      search: "Ana",
      testId: 2,
      groupCode: "X",
      page: 3,
    });
    expect(parsePortalQuery(params(""), null)).toMatchObject({ status: "completed", page: 1 });
    expect(parsePortalQuery(params("test=abc&page=-1"), "active")).toMatchObject({
      testId: undefined,
      page: 1,
    });
    expect(parsePortalQuery(params(""), "everything")).toBeNull();
  });
});
